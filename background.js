// Background script for NotebookLM Exporter
// Handles NotebookLM API calls and message passing between content scripts and pages

// ============================================
// Utilities
// ============================================

async function fetchWithTimeout(url, options = {}, timeout = 30000) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeout);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(id);
  }
}

// ============================================
// NotebookLM internal API configuration
// ============================================
// NotebookLM has no public API. These are internal batchexecute RPC ids
// and array indices reverse-engineered from the web app. Google can change
// them at any time — if something stops working, check here first.

const RPC = {
  LIST_NOTEBOOKS: 'wXbhsf',   // params: [null, 1, null, [2]]
  CREATE_NOTEBOOK: 'CCqFvf',  // params: [title]
  ADD_SOURCES: 'izAoDd',      // params: [sources, notebookId]
  GET_NOTEBOOK: 'rLM1Ne',     // params: [notebookId, null, [2], ...]
  DELETE_SOURCES: 'tGMBJ'     // params: [[[id], [id], ...]], notebook via source-path
};

const TOKEN_TTL_MS = 10 * 60 * 1000;      // Re-fetch auth tokens every 10 min
const NOTEBOOKS_TTL_MS = 90 * 1000;       // Notebook list cache
const ACCOUNTS_TTL_MS = 15 * 60 * 1000;   // Google accounts cache

// The background script is a non-persistent event page: Firefox unloads it
// after ~30s idle, wiping all in-memory state. Without a persistent cache,
// almost every popup open re-fetches the heavy NotebookLM page for tokens.
// storage.session survives event-page restarts and clears on browser exit.
const SessionCache = {
  store() {
    return browser.storage.session || browser.storage.local;
  },
  async get(key, ttlMs) {
    try {
      const obj = await this.store().get(key);
      const hit = obj[key];
      if (hit && (Date.now() - hit.at) < ttlMs) return hit.value;
    } catch (e) { /* cache miss */ }
    return null;
  },
  async set(key, value) {
    try {
      await this.store().set({ [key]: { value, at: Date.now() } });
    } catch (e) { /* non-fatal */ }
  },
  async del(...keys) {
    try {
      await this.store().remove(keys);
    } catch (e) { /* non-fatal */ }
  }
};

// ============================================
// NotebookLM API Client
// ============================================

const NotebookLMAPI = {
  BASE_URL: 'https://notebooklm.google.com',
  tokens: null,           // { bl, at, authuser, fetchedAt }
  desiredAuthuser: 0,     // Set per-message from storage.selectedAccount

  // Get authentication tokens from the NotebookLM page (cached with TTL)
  async getTokens(authuser = 0, forceRefresh = false) {
    const cached = this.tokens;
    const fresh = cached &&
      cached.authuser === authuser &&
      (Date.now() - cached.fetchedAt) < TOKEN_TTL_MS;

    if (fresh && !forceRefresh) {
      return cached;
    }

    // Survives background restarts — avoids re-fetching the NotebookLM page
    if (!forceRefresh) {
      const stored = await SessionCache.get(`tokens:${authuser}`, TOKEN_TTL_MS);
      if (stored) {
        this.tokens = stored;
        return stored;
      }
    }

    // Candidate URLs to try, in order. Redirects are FOLLOWED (the
    // default): with redirect:'manual' any Google-side redirect produces
    // an opaque response with an unreadable body, which used to look
    // exactly like "not logged in" even for authorized users.
    const candidates = authuser > 0
      ? [`${this.BASE_URL}/?authuser=${authuser}&pageId=none`,
         `${this.BASE_URL}/?authuser=${authuser}`,
         this.BASE_URL]
      : [this.BASE_URL];

    let lastReason = 'unknown';

    for (const url of candidates) {
      try {
        const response = await fetchWithTimeout(url, { credentials: 'include' });
        const finalUrl = response.url || '';
        const html = await response.text();

        const bl = this.extractToken('cfb2h', html);
        const at = this.extractToken('SNlM0e', html);

        if (bl && at) {
          this.tokens = { bl, at, authuser, fetchedAt: Date.now() };
          await SessionCache.set(`tokens:${authuser}`, this.tokens);
          return this.tokens;
        }

        // Diagnose why tokens are missing
        if (finalUrl.includes('accounts.google.com') || html.includes('ServiceLogin')) {
          lastReason = 'redirected to Google sign-in (no active session for this account)';
        } else if (finalUrl.includes('consent.google.com') || html.includes('consent.google.com')) {
          lastReason = 'redirected to Google consent page';
        } else if (!response.ok) {
          lastReason = `HTTP ${response.status}`;
        } else {
          lastReason = 'tokens not found in page (' + finalUrl + ')';
        }
        console.warn('getTokens: no tokens via', url, '—', lastReason);
      } catch (error) {
        lastReason = error.message;
        console.warn('getTokens: fetch failed via', url, '—', error);
      }
    }

    this.tokens = null;
    console.error('getTokens failed:', lastReason);
    const err = new Error('Please login to NotebookLM first');
    err.code = 'login_required';
    throw err;
  },

  invalidateTokens() {
    const authuser = this.tokens?.authuser ?? 0;
    this.tokens = null;
    SessionCache.del(`tokens:${authuser}`);
  },

  // Extract token from HTML using regex
  extractToken(key, html) {
    const regex = new RegExp(`"${key}":"([^"]+)"`);
    const match = regex.exec(html);
    return match ? match[1] : null;
  },

  // List all notebooks
  async listNotebooks() {
    const response = await this.rpc(RPC.LIST_NOTEBOOKS, [null, 1, null, [2]]);
    return this.parseNotebookList(response);
  },

  // Parse notebook list from RPC response
  parseNotebookList(responseText) {
    try {
      // Response format: )]}'\n\nXX[[["wrb.fr","wXbhsf","[...]",...
      const lines = responseText.split('\n');
      const dataLine = lines.find(line => line.includes('wrb.fr'));
      if (!dataLine) return [];

      const parsed = JSON.parse(dataLine);
      const innerData = JSON.parse(parsed[0][2]);

      if (!innerData || !innerData[0]) return [];

      return innerData[0]
        .filter(item => item && item.length >= 3)
        .filter(item => {
          // Filter out shared notebooks (type 3)
          const metadata = item[5];
          return !(Array.isArray(metadata) && metadata.length > 0 && metadata[0] === 3);
        })
        .map(item => ({
          id: item[2],
          name: item[0]?.trim() || 'Untitled notebook',
          sources: Number(item[1]?.length) || 0,
          emoji: item[3] || '📔'
        }));
    } catch (error) {
      console.error('parseNotebookList error:', error);
      return [];
    }
  },

  // Create a new notebook. NOTE: the emoji is local-only — the RPC only
  // accepts a title, NotebookLM assigns its own emoji server-side.
  async createNotebook(title, emoji = '📔') {
    const UUID_RE = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/;

    // CCqFvf's full parameter shape is [title, emoji]; some server builds
    // accepted the legacy [title]. Try both before giving up.
    let response = '';
    for (const params of [[title, emoji], [title]]) {
      response = await this.rpc(RPC.CREATE_NOTEBOOK, params);
      const uuidMatch = response.match(UUID_RE);
      if (uuidMatch) {
        return { id: uuidMatch[0], name: title, emoji };
      }
      console.warn('createNotebook: no UUID with params', JSON.stringify(params),
        '— response head:', response.slice(0, 300));
    }

    const err = new Error('Failed to create notebook');
    err.code = 'create_failed';
    throw err;
  },

  // Add a single source to notebook
  async addSource(notebookId, url) {
    return this.addSources(notebookId, [url]);
  },

  // Add multiple sources to notebook
  async addSources(notebookId, urls) {
    const sources = urls.map(url => {
      if (url.includes('youtube.com') || url.includes('youtu.be')) {
        return [null, null, null, null, null, null, null, [url]];
      }
      return [null, null, [url]];
    });

    return this.rpc(RPC.ADD_SOURCES, [sources, notebookId], `/notebook/${notebookId}`);
  },

  // Add text content as source
  async addTextSource(notebookId, text, title = 'Imported content') {
    const source = [[text, title]];
    return this.rpc(RPC.ADD_SOURCES, [source, notebookId], `/notebook/${notebookId}`);
  },

  // Execute RPC call to NotebookLM (retries once with fresh tokens on failure)
  async rpc(rpcId, params, sourcePath = '/', isRetry = false) {
    const authuser = this.desiredAuthuser ?? 0;
    await this.getTokens(authuser);

    const url = new URL(`${this.BASE_URL}/_/LabsTailwindUi/data/batchexecute`);
    const reqId = Math.floor(Math.random() * 900000 + 100000).toString();

    url.searchParams.set('rpcids', rpcId);
    url.searchParams.set('source-path', sourcePath);
    url.searchParams.set('bl', this.tokens.bl);
    url.searchParams.set('_reqid', reqId);
    url.searchParams.set('rt', 'c');

    if (this.tokens.authuser > 0) {
      url.searchParams.set('authuser', this.tokens.authuser);
    }

    const body = new URLSearchParams({
      'f.req': JSON.stringify([[[rpcId, JSON.stringify(params), null, 'generic']]]),
      'at': this.tokens.at
    });

    const response = await fetchWithTimeout(url.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      credentials: 'include',
      body: body.toString()
    });

    if (!response.ok) {
      // Tokens may have expired — refresh once and retry
      if (!isRetry && (response.status === 400 || response.status === 401 || response.status === 403)) {
        await this.getTokens(authuser, true);
        return this.rpc(rpcId, params, sourcePath, true);
      }
      const err = new Error(`RPC call failed: ${response.status}`);
      err.code = 'rpc_failed';
      throw err;
    }

    return response.text();
  },

  // Get list of Google accounts (filter out YouTube channels/profiles)
  async listAccounts() {
    try {
      const response = await fetchWithTimeout(
        'https://accounts.google.com/ListAccounts?json=standard&source=ogb&md=1&cc=1&mn=1&mo=1&gpsia=1&fwput=860&listPages=1&origin=https%3A%2F%2Fwww.google.com',
        { credentials: 'include' }
      );

      const text = await response.text();

      const match = text.match(/postMessage\('([^']*)'\s*,\s*'https:/);
      if (!match) return [];

      const decoded = match[1]
        .replace(/\\x5b/g, '[')
        .replace(/\\x5d/g, ']')
        .replace(/\\x22/g, '"');

      const parsed = JSON.parse(decoded);
      const accounts = parsed[1] || [];

      // Only keep entries with valid email addresses (real Google accounts).
      // YouTube channels/profiles don't have email in acc[3].
      //
      // IMPORTANT: the authuser value must be the ORIGINAL position in the
      // ListAccounts array (Google's session order). Filtering first and
      // numbering afterwards shifts the indices whenever a channel/profile
      // sits between two real accounts, which points requests at the wrong
      // account and breaks authorization.
      return accounts
        .map((acc, originalIndex) => ({
          name: acc[2] || null,
          email: acc[3] || null,
          avatar: acc[4] || null,
          isActive: acc[5] || false,
          isDefault: acc[6] || false,
          index: originalIndex
        }))
        .filter(acc => acc.email && acc.email.includes('@'));
    } catch (error) {
      console.error('listAccounts error:', error);
      return [];
    }
  },

  // Get notebook URL
  getNotebookUrl(notebookId, authuser = 0) {
    const base = `${this.BASE_URL}/notebook/${notebookId}`;
    return authuser > 0 ? `${base}?authuser=${authuser}` : base;
  },

  // Get notebook details with sources list
  async getNotebook(notebookId) {
    const response = await this.rpc(RPC.GET_NOTEBOOK, [notebookId, null, [2], null, 0], `/notebook/${notebookId}`);
    return this.parseNotebookDetails(response);
  },

  // Parse notebook details from RPC response
  parseNotebookDetails(responseText) {
    try {
      const lines = responseText.split('\n');
      const dataLine = lines.find(line => line.includes('wrb.fr'));
      if (!dataLine) return { sources: [] };

      const parsed = JSON.parse(dataLine);
      const innerData = JSON.parse(parsed[0][2]);

      if (!innerData || !innerData[0]) return { sources: [] };

      const notebookData = innerData[0];
      const sourcesArray = notebookData[3] || [];

      const sources = sourcesArray
        .filter(source => source && source[0])
        .map(source => {
          const sourceType = source[3]?.[0] || 0;
          const typeNames = {
            1: 'url',
            3: 'text',
            4: 'youtube',
            7: 'pdf',
            8: 'audio'
          };

          return {
            id: source[0],
            title: source[2] || 'Untitled',
            type: typeNames[sourceType] || 'unknown',
            typeCode: sourceType,
            url: source[3]?.[1] || null,
            status: source[4] || 0
          };
        });

      return {
        id: notebookData[0],
        title: notebookData[1],
        sources
      };
    } catch (error) {
      console.error('parseNotebookDetails error:', error);
      return { sources: [] };
    }
  },

  // Delete a single source from notebook
  async deleteSource(notebookId, sourceId) {
    // notebook_id is passed via source-path, NOT in params.
    // Payload structure: [[[source_id]]] (triple-nested)
    return this.rpc(RPC.DELETE_SOURCES, [[[sourceId]]], `/notebook/${notebookId}`);
  },

  // Delete multiple sources from notebook (batched, max ~20 per request)
  async deleteSources(notebookId, sourceIds) {
    if (sourceIds.length === 0) {
      return { deletedCount: 0, failedCount: 0 };
    }

    const BATCH_SIZE = 20;
    let deletedCount = 0;
    let failedCount = 0;

    for (let i = 0; i < sourceIds.length; i += BATCH_SIZE) {
      const batch = sourceIds.slice(i, i + BATCH_SIZE);
      const batchPayload = [batch.map(id => [id])];

      try {
        await this.rpc(RPC.DELETE_SOURCES, batchPayload, `/notebook/${notebookId}`);
        deletedCount += batch.length;
      } catch (error) {
        console.error('deleteSources batch error:', error);
        failedCount += batch.length;
      }
    }

    return { deletedCount, failedCount };
  }
};

// ============================================
// Background Logic
// ============================================

let currentAuthuser = 0;

// Initialize on install
browser.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    browser.storage.sync.set({
      selectedAccount: 0,
      lastNotebook: null,
      autoOpenNotebook: false
    });
  }

  // Setup context menus (browser.* APIs are promise-based — no callbacks)
  browser.contextMenus.removeAll().then(() => {
    browser.contextMenus.create({
      id: 'send-to-notebooklm',
      title: 'Send to NotebookLM Exporter',
      contexts: ['page', 'link']
    });
  });
});

// Handle messages from popup, app page and content scripts.
// Returning a Promise is the recommended pattern in Firefox.
browser.runtime.onMessage.addListener((request, sender) => {
  return handleMessage(request, sender).catch(error => {
    console.error('Message handler error:', error);
    return { error: error.message, errorCode: error.code };
  });
});

// Main message handler
async function handleMessage(request, sender) {
  const { cmd, ...params } = request;

  const storage = await browser.storage.sync.get(['selectedAccount']);
  currentAuthuser = storage.selectedAccount || 0;
  NotebookLMAPI.desiredAuthuser = currentAuthuser;

  switch (cmd) {
    case 'ping':
      return { ok: true };

    case 'list-accounts':
      return listAccounts();

    case 'list-notebooks':
      return listNotebooks();

    case 'create-notebook':
      return createNotebook(params.title, params.emoji);

    case 'add-source':
      if (params.notebookId == null || params.url == null) {
        return { error: 'Missing parameters: notebookId, url' };
      }
      return addSource(params.notebookId, params.url);

    case 'add-sources':
      if (params.notebookId == null || !Array.isArray(params.urls)) {
        return { error: 'Missing parameters: notebookId, urls (array)' };
      }
      return addSources(params.notebookId, params.urls);

    case 'add-text-source':
      if (params.notebookId == null) {
        return { error: 'Missing parameters: notebookId' };
      }
      return addTextSource(params.notebookId, params.text, params.title);

    case 'get-current-tab':
      return getCurrentTab();

    case 'get-all-tabs':
      return getAllTabs();

    case 'capture-screenshot':
      return captureScreenshot(sender);

    case 'save-to-notebook':
      return saveToNotebook(params);

    case 'get-notebook':
      if (params.notebookId == null) {
        return { error: 'Missing parameters: notebookId' };
      }
      return getNotebook(params.notebookId);

    case 'get-sources':
      if (params.notebookId == null) {
        return { error: 'Missing parameters: notebookId' };
      }
      return getSources(params.notebookId);

    case 'delete-source':
      if (params.notebookId == null || params.sourceId == null) {
        return { error: 'Missing parameters: notebookId, sourceId' };
      }
      return deleteSource(params.notebookId, params.sourceId);

    case 'delete-sources':
      if (params.notebookId == null || !Array.isArray(params.sourceIds)) {
        return { error: 'Missing parameters: notebookId, sourceIds (array)' };
      }
      return deleteSources(params.notebookId, params.sourceIds);

    default:
      console.warn('Unknown command:', cmd);
      return { error: `Unknown command: ${cmd}` };
  }
}

// List Google accounts (session-cached — the set of signed-in accounts
// changes rarely)
async function listAccounts() {
  const cached = await SessionCache.get('accounts', ACCOUNTS_TTL_MS);
  if (cached) {
    return { accounts: cached, fromCache: true };
  }

  try {
    const accounts = await NotebookLMAPI.listAccounts();
    if (accounts.length > 0) {
      await SessionCache.set('accounts', accounts);
    }
    return { accounts };
  } catch (error) {
    return { error: error.message, errorCode: error.code, accounts: [] };
  }
}

// List notebooks (session-cached; invalidated by any mutation)
async function listNotebooks() {
  const cacheKey = `notebooks:${currentAuthuser}`;

  const cached = await SessionCache.get(cacheKey, NOTEBOOKS_TTL_MS);
  if (cached) {
    return { notebooks: cached, fromCache: true };
  }

  try {
    const notebooks = await NotebookLMAPI.listNotebooks();
    await SessionCache.set(cacheKey, notebooks);
    return { notebooks };
  } catch (error) {
    return { error: error.message, errorCode: error.code, notebooks: [] };
  }
}

// Any operation that changes notebooks must drop the cached list
function invalidateNotebooksCache() {
  SessionCache.del(`notebooks:${currentAuthuser}`);
}

// Create new notebook
// Capture the visible area of the sender's tab (host permission for
// notebooklm.google.com covers this in Firefox 91+)
async function captureScreenshot(sender) {
  try {
    const windowId = sender?.tab?.windowId;
    const dataUrl = await browser.tabs.captureVisibleTab(windowId, { format: 'png' });
    return { dataUrl };
  } catch (error) {
    return { error: error.message, errorCode: error.code };
  }
}

async function createNotebook(title, emoji = '📔') {
  try {
    const notebook = await NotebookLMAPI.createNotebook(title, emoji);
    invalidateNotebooksCache();
    return { notebook };
  } catch (error) {
    return { error: error.message, errorCode: error.code };
  }
}

// Add single source
async function addSource(notebookId, url) {
  try {
    await NotebookLMAPI.addSource(notebookId, url);
    invalidateNotebooksCache();
    return { success: true };
  } catch (error) {
    return { error: error.message, errorCode: error.code };
  }
}

// Add multiple sources. Returns as soon as Google accepts the request —
// NotebookLM processes sources asynchronously and shows its own progress.
async function addSources(notebookId, urls) {
  try {
    await NotebookLMAPI.addSources(notebookId, urls);
    invalidateNotebooksCache();

    return {
      success: true,
      notebookUrl: NotebookLMAPI.getNotebookUrl(notebookId, currentAuthuser)
    };
  } catch (error) {
    return { error: error.message, errorCode: error.code };
  }
}

// Add text content as source
async function addTextSource(notebookId, text, title) {
  try {
    await NotebookLMAPI.addTextSource(notebookId, text, title);
    invalidateNotebooksCache();
    return { success: true };
  } catch (error) {
    return { error: error.message, errorCode: error.code };
  }
}

// Get notebook details with sources
async function getNotebook(notebookId) {
  try {
    const notebook = await NotebookLMAPI.getNotebook(notebookId);
    return { notebook };
  } catch (error) {
    return { error: error.message, errorCode: error.code };
  }
}

// Get sources list for a notebook
async function getSources(notebookId) {
  try {
    const notebook = await NotebookLMAPI.getNotebook(notebookId);
    return { sources: notebook.sources || [] };
  } catch (error) {
    return { error: error.message, errorCode: error.code, sources: [] };
  }
}

// Delete single source
async function deleteSource(notebookId, sourceId) {
  try {
    await NotebookLMAPI.deleteSource(notebookId, sourceId);
    invalidateNotebooksCache();
    return { success: true };
  } catch (error) {
    return { error: error.message, errorCode: error.code };
  }
}

// Delete multiple sources (batch)
async function deleteSources(notebookId, sourceIds) {
  try {
    const result = await NotebookLMAPI.deleteSources(notebookId, sourceIds);
    invalidateNotebooksCache();
    return {
      success: result.failedCount === 0,
      successCount: result.deletedCount,
      failCount: result.failedCount
    };
  } catch (error) {
    return { error: error.message, errorCode: error.code };
  }
}

// Get current active tab
async function getCurrentTab() {
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    return {
      tab: {
        id: tab.id,
        url: tab.url,
        title: tab.title,
        favIconUrl: tab.favIconUrl
      }
    };
  } catch (error) {
    return { error: error.message, errorCode: error.code };
  }
}

// Get all open tabs
async function getAllTabs() {
  try {
    const tabs = await browser.tabs.query({});
    return {
      tabs: tabs
        .filter(tab => tab.url && tab.url.startsWith('http'))
        .map(tab => ({
          id: tab.id,
          url: tab.url,
          title: tab.title,
          favIconUrl: tab.favIconUrl,
          windowId: tab.windowId
        }))
    };
  } catch (error) {
    return { error: error.message, tabs: [] };
  }
}

// Save URL(s) to notebook (main workflow)
async function saveToNotebook({ title, urls, notebookId, createNew }) {
  try {
    let targetNotebookId = notebookId;

    if (createNew || !notebookId) {
      const emoji = urls.some(url => url.includes('youtube.com')) ? '📺' : '📔';
      const result = await NotebookLMAPI.createNotebook(title || 'Imported content', emoji);
      targetNotebookId = result.id;
    }

    await NotebookLMAPI.addSources(targetNotebookId, urls);
    invalidateNotebooksCache();

    const settings = await browser.storage.sync.get(['autoOpenNotebook']);

    if (settings.autoOpenNotebook) {
      const notebookUrl = NotebookLMAPI.getNotebookUrl(targetNotebookId, currentAuthuser);
      browser.tabs.create({ url: notebookUrl });
    }

    return {
      success: true,
      notebookId: targetNotebookId,
      notebookUrl: NotebookLMAPI.getNotebookUrl(targetNotebookId, currentAuthuser)
    };
  } catch (error) {
    return { error: error.message, errorCode: error.code };
  }
}

// Handle context menu clicks
browser.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === 'send-to-notebooklm') {
    const url = info.linkUrl || info.pageUrl;

    await browser.storage.local.set({
      pendingUrl: url,
      pendingTitle: tab.title
    });

    browser.tabs.create({
      url: browser.runtime.getURL(`app/app.html?url=${encodeURIComponent(url)}`)
    });
  }
});
