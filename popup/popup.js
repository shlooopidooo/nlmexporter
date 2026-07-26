// Popup script for NotebookLM Exporter — compact all-in-one window

// Apply saved theme as early as possible to avoid a flash of the wrong theme
browser.storage.sync.get(['theme']).then(st => {
  document.documentElement.setAttribute('data-theme', st.theme || 'dark');
}).catch(() => {});

document.addEventListener('DOMContentLoaded', init);

// ── State ──
let currentTab = null;
let notebooks = [];
let selectedNotebookId = null;
let accounts = [];
let selectedAccountIndex = 0;
let allTabs = [];
let tabsLoaded = false;
let selectedTabs = new Set();
let youtubePageType = null; // 'video' | 'playlist' | 'playlist_video' | 'channel' | null
let activePanel = 'page';

const AVATAR_COLORS = ['#7b1fa2', '#1a73e8', '#188038', '#d93025', '#e37400', '#0097a7', '#5e35b1', '#c2185b'];

// ── Elements ──
const $ = id => document.getElementById(id);
let statusDiv;

async function init() {
  if (window.I18n) await I18n.init();

  statusDiv = $('status');

  // One parallel read of everything the first paint needs
  const [st, localSt] = await Promise.all([
    browser.storage.sync.get(['theme', 'autoOpenNotebook', 'enableBulkDelete', 'lastNotebook', 'selectedAccount']),
    browser.storage.local.get(['bulkLinksDraft', 'uiSnapshot'])
  ]);
  applyTheme(st.theme || 'dark');
  $('auto-open-switch').checked = !!st.autoOpenNotebook;
  $('bulk-delete-switch').checked = st.enableBulkDelete !== false;
  selectedNotebookId = st.lastNotebook || null;
  selectedAccountIndex = st.selectedAccount || 0;

  // Panel tabs
  document.querySelectorAll('.tab[data-panel]').forEach(tab => {
    tab.addEventListener('click', () => switchPanel(tab.dataset.panel));
  });

  // Avatar menu
  $('avatar-btn').addEventListener('click', toggleMenu);
  document.addEventListener('click', (e) => {
    const menu = $('menu');
    // e.target may be a child of the avatar button (img/initial span),
    // so containment must be checked — not identity
    if (!menu.classList.contains('hidden') &&
        !menu.contains(e.target) && !$('avatar-btn').contains(e.target)) {
      menu.classList.add('hidden');
      $('acc-dropdown').classList.add('hidden');
      $('acc-current').classList.remove('open');
    }
  });

  // Menu: account dropdown toggle
  $('acc-current').addEventListener('click', () => {
    $('acc-current').classList.toggle('open');
    $('acc-dropdown').classList.toggle('hidden');
  });

  // Menu: theme segmented control
  renderThemeSeg();
  $('theme-seg').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-val]');
    if (!btn) return;
    applyTheme(btn.dataset.val);
    await browser.storage.sync.set({ theme: btn.dataset.val });
    renderThemeSeg();
  });

  // Menu: toggles (whole row is clickable)
  const wireToggle = (rowId, switchId, key) => {
    $(switchId).addEventListener('change', () =>
      browser.storage.sync.set({ [key]: $(switchId).checked }));
    $(rowId).addEventListener('click', (e) => {
      if (e.target.closest('.switch')) return;
      const sw = $(switchId);
      sw.checked = !sw.checked;
      browser.storage.sync.set({ [key]: sw.checked });
    });
  };
  wireToggle('auto-open-row', 'auto-open-switch', 'autoOpenNotebook');
  wireToggle('bulk-delete-row', 'bulk-delete-switch', 'enableBulkDelete');

  $('open-nlm-item').addEventListener('click', () =>
    browser.tabs.create({ url: 'https://notebooklm.google.com' }));

  renderLanguageSeg();

  // Page panel
  $('add-btn').addEventListener('click', handleAddToNotebook);

  // Tabs panel
  $('tabs-filter').addEventListener('input', applyTabsFilter);
  $('select-all-tabs').addEventListener('change', handleSelectAllTabs);
  $('import-tabs-btn').addEventListener('click', handleImportTabs);

  // Bulk panel
  $('links-input').addEventListener('input', () => {
    updateLinkCount();
    saveLinksDraft();
  });
  $('import-links-btn').addEventListener('click', handleImportLinks);

  // Chips row: mouse wheel scrolls horizontally
  $('notebook-chips').addEventListener('wheel', (e) => {
    const wrap = $('notebook-chips');
    if (wrap.scrollWidth <= wrap.clientWidth) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      wrap.scrollLeft += e.deltaY;
    }
  }, { passive: false });

  // Notebook sheet
  $('nb-sheet-close').addEventListener('click', closeNotebookSheet);
  $('nb-sheet').addEventListener('click', (e) => { if (e.target === $('nb-sheet')) closeNotebookSheet(); });
  $('nb-search').addEventListener('input', renderNotebookList);

  // Create notebook modal
  $('modal-cancel').addEventListener('click', hideNewNotebookModal);
  $('modal-create').addEventListener('click', handleCreateNotebook);
  $('new-notebook-name').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleCreateNotebook();
    if (e.key === 'Escape') hideNewNotebookModal();
  });
  $('new-notebook-modal').addEventListener('click', (e) => {
    if (e.target === $('new-notebook-modal')) hideNewNotebookModal();
  });

  // Restore bulk-import draft
  if (localSt.bulkLinksDraft) {
    $('links-input').value = localSt.bulkLinksDraft;
    updateLinkCount();
  }

  // Stale-while-revalidate: paint the last known accounts/notebooks instantly,
  // then refresh from the background (which has its own network-level cache)
  const snap = localSt.uiSnapshot;
  let hasSnapshot = false;
  if (snap) {
    if (Array.isArray(snap.accounts) && snap.accounts.length) {
      accounts = snap.accounts;
      renderAccountsUI();
    }
    if (snap.account === selectedAccountIndex &&
        Array.isArray(snap.notebooks) && snap.notebooks.length) {
      notebooks = snap.notebooks;
      if (!selectedNotebookId || !notebooks.some(n => n.id === selectedNotebookId)) {
        selectedNotebookId = notebooks[0].id;
      }
      renderNotebookChips();
      hasSnapshot = true;
    }
  }

  // Tabs are loaded lazily when the panel is first opened (see switchPanel)
  await Promise.all([
    loadCurrentTab(),
    loadAccounts(),
    loadNotebooks(hasSnapshot) // silent refresh when stale data is already on screen
  ]);
}

// ── i18n helper ──
function t(key, fallback) {
  if (window.I18n) return I18n.get(key) || fallback || key;
  return fallback || key;
}

// Translate a background error (response object or message string) into the
// interface language. Known codes → i18n keys; then English patterns; else raw.
function errorText(respOrMsg) {
  const code = respOrMsg && typeof respOrMsg === 'object' ? respOrMsg.errorCode : null;
  const msg = typeof respOrMsg === 'string' ? respOrMsg : (respOrMsg?.error || '');

  const byCode = {
    login_required: 'popup_loginRequired',
    create_failed: 'error_createFailed',
    rpc_failed: 'error_network'
  };
  if (code && byCode[code]) {
    let out = t(byCode[code], msg);
    if (code === 'rpc_failed') {
      const status = (msg.match(/\d+/) || [''])[0];
      if (status) out += ` (HTTP ${status})`;
    }
    return out;
  }

  if (/login to NotebookLM/i.test(msg)) return t('popup_loginRequired', msg);
  if (/failed to create notebook/i.test(msg)) return t('error_createFailed', msg);
  if (/RPC call failed/i.test(msg)) {
    const status = (msg.match(/\d+/) || [''])[0];
    return t('error_network', msg) + (status ? ` (HTTP ${status})` : '');
  }
  if (/abort/i.test(msg) || /timed?\s*out/i.test(msg)) return t('error_timeout', msg);
  if (/NetworkError|Failed to fetch/i.test(msg)) return t('error_network', msg);

  return msg || t('popup_error', 'Error');
}

// ── THEME ──
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
}
function renderThemeSeg() {
  const current = document.documentElement.getAttribute('data-theme') || 'dark';
  $('theme-seg').querySelectorAll('button[data-val]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.val === current);
  });
}

// ── LANGUAGE ──
function renderLanguageSeg() {
  const seg = $('lang-seg');
  seg.textContent = '';
  if (!window.I18n) return;
  const langs = I18n.getAvailableLanguages();
  const current = I18n.getLanguage();
  const short = { uk: 'Укр', en: 'Eng', es: 'Esp' };
  Object.keys(langs).forEach(code => {
    const btn = document.createElement('button');
    btn.classList.toggle('active', code === current);
    btn.textContent = short[code] || code;
    btn.title = langs[code];
    btn.addEventListener('click', async () => {
      await I18n.setLanguage(code);
      renderLanguageSeg();
      renderNotebookChips();
      updateLinkCount();
      updateTabsCount();
      updateAddButton();
      renderAccountsUI();
      detectYouTubePageType(currentTab?.url);
    });
    seg.appendChild(btn);
  });
}

// ── PANEL SWITCHING ──
function switchPanel(name) {
  activePanel = name;
  document.querySelectorAll('.tab[data-panel]').forEach(tab => {
    tab.classList.toggle('active', tab.dataset.panel === name);
  });
  $('panel-page').classList.toggle('hidden', name !== 'page');
  $('panel-tabs').classList.toggle('hidden', name !== 'tabs');
  $('panel-bulk').classList.toggle('hidden', name !== 'bulk');
  hideStatus();

  // Browser tabs are fetched only when the panel is actually opened
  if (name === 'tabs' && !tabsLoaded) {
    tabsLoaded = true;
    loadTabs();
  }
}

// ── ACCOUNT MENU ──
function toggleMenu() {
  $('menu').classList.toggle('hidden');
}

async function loadAccounts() {
  try {
    const response = await sendMessage({ cmd: 'list-accounts' });
    if (Array.isArray(response.accounts) && response.accounts.length) {
      accounts = response.accounts;
    }
  } catch (error) {
    console.error('Error loading accounts:', error);
  }
  renderAccountsUI();
  saveSnapshot();
}

// Persist the last known accounts + notebooks so the next popup open
// paints instantly instead of waiting for the network
let snapshotTimer = null;
function saveSnapshot() {
  if (snapshotTimer) clearTimeout(snapshotTimer);
  snapshotTimer = setTimeout(() => {
    browser.storage.local.set({
      uiSnapshot: { accounts, account: selectedAccountIndex, notebooks }
    }).catch(() => {});
  }, 50);
}

function accountLabel(acc, index) {
  return (acc && (acc.email || acc.name)) || `Account ${index + 1}`;
}

function accountList() {
  return accounts.length > 0
    ? accounts.map((acc, i) => ({
        index: acc.index !== undefined ? acc.index : i,
        label: accountLabel(acc, i),
        avatar: acc.avatar || null
      }))
    : [{ index: 0, label: 'Default', avatar: null }];
}

// avatar element: real photo if available, otherwise colored initial
function makeAvatar(acc, cls) {
  if (acc.avatar && /^https:/i.test(acc.avatar)) {
    const img = document.createElement('img');
    img.className = cls === 'dot' ? 'acc-avatar' : cls;
    img.alt = '';
    img.src = acc.avatar;
    img.onerror = () => {
      img.replaceWith(makeInitialDot(acc));
    };
    return img;
  }
  return makeInitialDot(acc);
}
function makeInitialDot(acc) {
  const dot = document.createElement('span');
  dot.className = 'acc-dot';
  dot.style.background = AVATAR_COLORS[acc.index % AVATAR_COLORS.length];
  dot.textContent = acc.label.charAt(0).toUpperCase();
  return dot;
}

function renderAccountsUI() {
  const list = accountList();
  const selected = list.find(a => a.index === selectedAccountIndex) || list[0];

  // Top bar avatar
  const img = $('avatar-img');
  const initial = $('avatar-initial');
  const avatarBtn = $('avatar-btn');
  if (selected.avatar && /^https:/i.test(selected.avatar)) {
    img.src = selected.avatar;
    img.classList.remove('hidden');
    initial.style.display = 'none';
    avatarBtn.style.background = 'transparent';
    img.onerror = () => {
      img.classList.add('hidden');
      initial.style.display = '';
      avatarBtn.style.background = AVATAR_COLORS[selected.index % AVATAR_COLORS.length];
    };
  } else {
    img.classList.add('hidden');
    initial.style.display = '';
    initial.textContent = selected.label.charAt(0).toUpperCase();
    avatarBtn.style.background = AVATAR_COLORS[selected.index % AVATAR_COLORS.length];
  }
  avatarBtn.title = selected.label;

  // Current-account row in menu
  const curAvatar = $('acc-current-avatar');
  const curDot = $('acc-current-dot');
  if (selected.avatar && /^https:/i.test(selected.avatar)) {
    curAvatar.src = selected.avatar;
    curAvatar.classList.remove('hidden');
    curDot.style.display = 'none';
    curAvatar.onerror = () => {
      curAvatar.classList.add('hidden');
      curDot.style.display = '';
    };
  } else {
    curAvatar.classList.add('hidden');
    curDot.style.display = '';
    curDot.textContent = selected.label.charAt(0).toUpperCase();
    curDot.style.background = AVATAR_COLORS[selected.index % AVATAR_COLORS.length];
  }
  $('acc-current-email').textContent = selected.label;
  $('acc-current-email').title = selected.label;
  const hint = $('menu').querySelector('.acc-hint');
  if (hint) hint.textContent = t('popup_switchAccount', 'Switch account');

  // Dropdown options
  const dd = $('acc-dropdown');
  dd.textContent = '';
  list.forEach(acc => {
    const item = document.createElement('button');
    item.className = 'acc-option' + (acc.index === selectedAccountIndex ? ' selected' : '');

    item.appendChild(makeAvatar(acc, 'dot'));

    const label = document.createElement('span');
    label.className = 'grow';
    label.textContent = acc.label;
    label.title = acc.label;
    item.appendChild(label);

    const check = iconNode(Icons.check);
    check.classList.add('check');
    item.appendChild(check);

    item.addEventListener('click', () => handleAccountChange(acc.index));
    dd.appendChild(item);
  });
}

async function handleAccountChange(index) {
  await browser.storage.sync.set({ selectedAccount: index });
  selectedAccountIndex = index;
  renderAccountsUI();
  $('acc-dropdown').classList.add('hidden');
  $('acc-current').classList.remove('open');
  $('menu').classList.add('hidden');
  selectedNotebookId = null;
  await loadNotebooks();
}

// ── CURRENT PAGE ──
async function loadCurrentTab() {
  try {
    const response = await sendMessage({ cmd: 'get-current-tab' });
    if (response.tab) {
      currentTab = response.tab;
      $('page-title').textContent = currentTab.title || currentTab.url;
      $('page-title').title = currentTab.url;
      try {
        $('page-domain').textContent = new URL(currentTab.url).hostname.replace(/^www\./, '');
      } catch (_) {
        $('page-domain').textContent = '';
      }

      const favicon = $('page-favicon');
      if (favicon && currentTab.favIconUrl && /^https?:/i.test(currentTab.favIconUrl)) {
        favicon.src = currentTab.favIconUrl;
        favicon.style.display = 'block';
        favicon.onerror = () => { favicon.style.display = 'none'; };
      }

      detectYouTubePageType(currentTab.url);
    }
  } catch (error) {
    $('page-title').textContent = t('popup_error', 'Unable to get current page');
  }
}

// Detect YouTube page type — changes the tile label
function detectYouTubePageType(url) {
  youtubePageType = null;
  if (!url || !url.includes('youtube.com')) { updateAddButton(); return; }

  let hasPlaylistParam = false;
  try {
    hasPlaylistParam = new URL(url).searchParams.has('list');
  } catch (_) { updateAddButton(); return; }

  const kind = $('page-kind');
  if (url.includes('/playlist')) {
    youtubePageType = 'playlist';
    kind.textContent = t('popup_playlist', 'Playlist');
  } else if (url.includes('/watch') && hasPlaylistParam) {
    youtubePageType = 'playlist_video';
    kind.textContent = `${t('popup_playlist', 'Playlist')} — ${t('popup_clickToAddAll', 'all videos will be added')}`;
  } else if (url.includes('/watch')) {
    youtubePageType = 'video';
    kind.textContent = t('popup_video', 'Video');
  } else if (url.includes('/@') || url.includes('/channel/') || url.includes('/c/')) {
    youtubePageType = 'channel';
    kind.textContent = `${t('popup_channel', 'Channel')} — ${t('popup_clickToAddAll', 'all videos will be added')}`;
  }
  updateAddButton();
}

// ── NOTEBOOKS ──
async function loadNotebooks(silent = false) {
  try {
    if (!silent) showStatus('loading', t('popup_loadingNotebooks', 'Loading notebooks…'));
    const response = await sendMessage({ cmd: 'list-notebooks' });

    if (response.error) {
      // If stale data is already on screen, keep it on a failed silent refresh
      if (silent && notebooks.length) {
        console.warn('Silent notebooks refresh failed:', response.error);
        return;
      }
      showStatusWithLink('error', errorText(response), 'https://notebooklm.google.com');
      notebooks = [];
      renderNotebookChips();
      return;
    }

    notebooks = response.notebooks || [];
    if (!silent) hideStatus();

    // Restore last used notebook if it still exists
    if (!selectedNotebookId || !notebooks.some(n => n.id === selectedNotebookId)) {
      const storage = await browser.storage.sync.get(['lastNotebook']);
      selectedNotebookId = notebooks.some(n => n.id === storage.lastNotebook)
        ? storage.lastNotebook
        : (notebooks[0]?.id || null);
    }

    renderNotebookChips();
    saveSnapshot();
  } catch (error) {
    console.error('Error loading notebooks:', error);
    showStatus('error', t('popup_error', 'Failed to load notebooks'));
    notebooks = [];
    renderNotebookChips();
  }
}

async function selectNotebook(id) {
  selectedNotebookId = id;
  await browser.storage.sync.set({ lastNotebook: id });
  renderNotebookChips();
}

// Chips: selected notebook + up to 2 recent others + "all" + "new"
function renderNotebookChips() {
  const wrap = $('notebook-chips');
  wrap.textContent = '';

  if (notebooks.length === 0) {
    const chip = document.createElement('button');
    chip.className = 'chip';
    chip.disabled = true;
    chip.textContent = t('popup_noNotebooks', 'No notebooks found');
    wrap.appendChild(chip);
  } else {
    // Selected notebook first, then the next few
    const ordered = [
      ...notebooks.filter(n => n.id === selectedNotebookId),
      ...notebooks.filter(n => n.id !== selectedNotebookId)
    ].slice(0, 10);

    ordered.forEach(nb => {
      const chip = document.createElement('button');
      chip.className = 'chip' + (nb.id === selectedNotebookId ? ' active' : '');
      const text = document.createElement('span');
      text.className = 'chip-text';
      text.textContent = `${nb.emoji ? nb.emoji + ' ' : ''}${nb.name}`;
      text.title = nb.name;
      chip.appendChild(text);
      chip.addEventListener('click', () => selectNotebook(nb.id));
      wrap.appendChild(chip);
    });

    // "All notebooks" chip
    if (notebooks.length > 1) {
      const more = document.createElement('button');
      more.className = 'chip';
      const text = document.createElement('span');
      text.className = 'chip-text';
      text.textContent = `${t('popup_allNotebooks', 'All')} (${notebooks.length})`;
      more.appendChild(text);
      more.addEventListener('click', openNotebookSheet);
      wrap.appendChild(more);
    }
  }

  // "+ new" chip
  const add = document.createElement('button');
  add.className = 'chip';
  add.appendChild(iconNode(Icons.add));
  const addText = document.createElement('span');
  addText.className = 'chip-text';
  addText.textContent = t('popup_newNotebook', 'New');
  add.appendChild(addText);
  add.addEventListener('click', showNewNotebookModal);
  wrap.appendChild(add);

  updateAddButton();
  updateImportButtons();
}

function selectedNotebook() {
  return notebooks.find(n => n.id === selectedNotebookId) || null;
}

// Big primary button text: Додати до «X»
function updateAddButton() {
  const btn = $('add-btn');
  const nb = selectedNotebook();
  const label = $('add-btn-text');

  if (!nb || !currentTab) {
    btn.disabled = true;
    label.textContent = t('popup_addToNotebook', 'Add to notebook');
    return;
  }

  btn.disabled = false;
  const addTo = t('popup_addTo', 'Add to');
  label.textContent = `${addTo} «${nb.name}»`;
  label.title = nb.name;
}

// ── NOTEBOOK SHEET (full searchable picker) ──
function openNotebookSheet() {
  $('nb-search').value = '';
  renderNotebookList();
  $('nb-sheet').classList.remove('hidden');
  $('nb-search').focus();
}
function closeNotebookSheet() {
  $('nb-sheet').classList.add('hidden');
}

function renderNotebookList() {
  const list = $('nb-list');
  const q = $('nb-search').value.trim().toLowerCase();
  list.textContent = '';

  const sourcesText = t('common_sources', 'sources');

  notebooks
    .filter(nb => !q || (nb.name || '').toLowerCase().includes(q))
    .forEach(nb => {
      const item = document.createElement('button');
      item.className = 'nb-item' + (nb.id === selectedNotebookId ? ' selected' : '');

      const emoji = document.createElement('span');
      emoji.className = 'nb-emoji';
      emoji.textContent = nb.emoji || '📔';

      const name = document.createElement('span');
      name.className = 'nb-name';
      name.textContent = nb.name;
      name.title = nb.name;

      const count = document.createElement('span');
      count.className = 'nb-count';
      count.textContent = `${nb.sources} ${sourcesText}`;

      item.append(emoji, name, count);
      item.addEventListener('click', async () => {
        await selectNotebook(nb.id);
        closeNotebookSheet();
      });
      list.appendChild(item);
    });

  // Create-new row
  const create = document.createElement('button');
  create.className = 'nb-item create-row';
  create.appendChild(iconNode(Icons.add));
  const label = document.createElement('span');
  label.className = 'nb-name';
  label.textContent = t('popup_createNotebook', 'Create new notebook');
  create.appendChild(label);
  create.addEventListener('click', () => {
    closeNotebookSheet();
    showNewNotebookModal();
  });
  list.appendChild(create);
}

// ── CREATE NOTEBOOK ──
function showNewNotebookModal() {
  $('new-notebook-modal').classList.remove('hidden');
  $('new-notebook-name').value = (activePanel === 'page' && currentTab?.title) || '';
  $('new-notebook-name').focus();
  $('new-notebook-name').select();
}
function hideNewNotebookModal() {
  $('new-notebook-modal').classList.add('hidden');
  $('new-notebook-name').value = '';
}

async function handleCreateNotebook() {
  const name = $('new-notebook-name').value.trim();
  if (!name) { $('new-notebook-name').focus(); return; }

  const createBtn = $('modal-create');
  try {
    createBtn.disabled = true;
    createBtn.textContent = t('popup_loading', 'Creating…');

    const isYouTube = currentTab?.url?.includes('youtube.com');
    const response = await sendMessage({
      cmd: 'create-notebook',
      title: name,
      emoji: isYouTube ? '📺' : '📔'
    });

    if (response.error) {
      showStatusWithLink('error', errorText(response), 'https://notebooklm.google.com');
      return;
    }

    hideNewNotebookModal();
    await loadNotebooks();
    await selectNotebook(response.notebook.id);
    showStatus('success', t('popup_success', 'Created!'));
  } catch (error) {
    showStatus('error', t('popup_error', 'Failed to create notebook'));
  } finally {
    createBtn.disabled = false;
    createBtn.textContent = t('popup_create', 'Create');
  }
}

// ── ADD CURRENT PAGE ──
async function handleAddToNotebook() {
  const nb = selectedNotebook();
  if (!nb || !currentTab) return;
  const addBtn = $('add-btn');

  try {
    addBtn.disabled = true;

    if (youtubePageType === 'playlist' || youtubePageType === 'playlist_video' || youtubePageType === 'channel') {
      const typeLabel = youtubePageType === 'channel' ? t('popup_channel', 'channel') : t('popup_playlist', 'playlist');
      showStatus('loading', `${t('popup_extractingVideos', 'Extracting videos from')} ${typeLabel}…`);

      const videoUrls = await getYouTubeVideoUrls();
      if (!videoUrls || videoUrls.length === 0) {
        showStatus('error', t('popup_noVideosFound', 'No videos found. Scroll the page to load more, then retry.'));
        return;
      }

      showStatus('loading', `${t('popup_addingVideos', 'Adding videos…')} (${videoUrls.length})`);
      const response = await sendMessage({ cmd: 'add-sources', notebookId: nb.id, urls: videoUrls });

      if (response.error) {
        showStatus('error', errorText(response));
      } else {
        await afterAddSuccess(nb, `${videoUrls.length} ${t('popup_videosAdded', 'videos added!')}`);
      }
    } else {
      showStatus('loading', t('popup_adding', 'Adding…'));
      const response = await sendMessage({ cmd: 'add-source', notebookId: nb.id, url: currentTab.url });

      if (response.error) {
        showStatus('error', errorText(response));
      } else {
        await afterAddSuccess(nb, `${t('popup_addedTo', 'Added to')} «${nb.name}»`);
      }
    }
  } catch (error) {
    showStatus('error', t('popup_error', 'Failed to add to notebook'));
  } finally {
    addBtn.disabled = false;
    updateAddButton();
  }
}

async function afterAddSuccess(nb, message) {
  await browser.storage.sync.set({ lastNotebook: nb.id });
  const url = `https://notebooklm.google.com/notebook/${nb.id}`;
  showStatusWithLink('success', message, url);

  const storage = await browser.storage.sync.get(['autoOpenNotebook']);
  if (storage.autoOpenNotebook) {
    browser.tabs.create({ url });
  }
}

// ── YOUTUBE EXTRACTION (unchanged logic) ──
async function getYouTubeVideoUrls() {
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    const results = await browser.tabs.executeScript(tab.id, {
      code: `(${extractYouTubeUrls.toString()})('${youtubePageType}')`
    });
    return results[0] || [];
  } catch (error) {
    console.error('Error getting video URLs:', error);
    return [];
  }
}

function extractYouTubeUrls(pageType) {
  const urls = [];

  if (pageType === 'playlist') {
    const videos = document.querySelectorAll('ytd-playlist-video-renderer a#video-title');
    videos.forEach(video => {
      const href = video.getAttribute('href');
      if (href) {
        const url = new URL(href, 'https://www.youtube.com');
        url.searchParams.delete('list');
        url.searchParams.delete('index');
        urls.push(url.toString());
      }
    });
  } else if (pageType === 'playlist_video') {
    const selectors = [
      'ytd-playlist-panel-renderer ytd-playlist-panel-video-renderer a#wc-endpoint',
      'ytd-playlist-panel-renderer a#video-title',
      '#playlist-items ytd-playlist-panel-video-renderer a',
      'ytd-watch-flexy ytd-playlist-panel-video-renderer a#wc-endpoint'
    ];

    for (const selector of selectors) {
      const videos = document.querySelectorAll(selector);
      if (videos.length > 0) {
        videos.forEach(video => {
          const href = video.getAttribute('href');
          if (href && href.includes('/watch')) {
            const url = new URL(href, 'https://www.youtube.com');
            url.searchParams.delete('list');
            url.searchParams.delete('index');
            url.searchParams.delete('pp');
            urls.push(url.toString());
          }
        });
        break;
      }
    }

    if (urls.length === 0) {
      const miniPlaylist = document.querySelectorAll('#items ytd-playlist-panel-video-renderer a');
      miniPlaylist.forEach(video => {
        const href = video.getAttribute('href');
        if (href && href.includes('/watch')) {
          const url = new URL(href, 'https://www.youtube.com');
          url.searchParams.delete('list');
          url.searchParams.delete('index');
          urls.push(url.toString());
        }
      });
    }
  } else if (pageType === 'channel') {
    const videos = document.querySelectorAll('ytd-rich-grid-media a#video-title-link, ytd-grid-video-renderer a#video-title');
    videos.forEach(video => {
      const href = video.getAttribute('href');
      if (href && href.includes('/watch')) {
        urls.push(`https://www.youtube.com${href.split('&')[0]}`);
      }
    });
  }

  return [...new Set(urls)].slice(0, 50);
}

// ── BROWSER TABS PANEL ──
async function loadTabs() {
  try {
    const response = await sendMessage({ cmd: 'get-all-tabs' });
    allTabs = response.tabs || [];
    renderTabs();
  } catch (error) {
    renderTabsPlaceholder(t('bulk_failedToLoad', 'Failed to load tabs'));
  }
}

function renderTabsPlaceholder(text) {
  const container = $('tabs-container');
  container.textContent = '';
  const box = document.createElement('div');
  box.className = 'list-empty';
  box.textContent = text;
  container.appendChild(box);
}

function renderTabs() {
  const container = $('tabs-container');

  if (allTabs.length === 0) {
    renderTabsPlaceholder(t('bulk_noTabs', 'No tabs found'));
    return;
  }

  const FALLBACK_FAVICON = 'data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%22.9em%22 font-size=%2290%22>🌐</text></svg>';

  container.textContent = '';

  allTabs.forEach(tab => {
    const item = document.createElement('div');
    item.className = 'tab-item' + (selectedTabs.has(tab.id) ? ' selected' : '');
    item.dataset.id = tab.id;
    item.dataset.q = `${tab.title || ''} ${tab.url}`.toLowerCase();

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = selectedTabs.has(tab.id);

    const favicon = document.createElement('img');
    favicon.alt = '';
    favicon.src = (tab.favIconUrl && /^https?:/i.test(tab.favIconUrl)) ? tab.favIconUrl : FALLBACK_FAVICON;
    favicon.onerror = () => { favicon.src = FALLBACK_FAVICON; };

    const info = document.createElement('div');
    info.className = 'tab-item-info';
    const title = document.createElement('div');
    title.className = 'tab-item-title';
    title.textContent = tab.title || 'Untitled';
    const url = document.createElement('div');
    url.className = 'tab-item-url';
    url.textContent = tab.url;
    info.append(title, url);

    item.append(checkbox, favicon, info);

    item.addEventListener('click', (e) => {
      if (e.target !== checkbox) checkbox.checked = !checkbox.checked;
      toggleTab(tab.id);
    });

    container.appendChild(item);
  });

  updateTabsCount();
  applyTabsFilter();
}

function toggleTab(tabId) {
  if (selectedTabs.has(tabId)) selectedTabs.delete(tabId);
  else selectedTabs.add(tabId);
  updateTabsCount();
  updateSelectAllState();
}

function handleSelectAllTabs() {
  if ($('select-all-tabs').checked) allTabs.forEach(tab => selectedTabs.add(tab.id));
  else selectedTabs.clear();
  renderTabs();
  updateSelectAllState();
}

function updateSelectAllState() {
  const cb = $('select-all-tabs');
  cb.checked = selectedTabs.size === allTabs.length && allTabs.length > 0;
  cb.indeterminate = selectedTabs.size > 0 && selectedTabs.size < allTabs.length;
}

function applyTabsFilter() {
  const q = $('tabs-filter').value.trim().toLowerCase();
  document.querySelectorAll('#tabs-container .tab-item').forEach(item => {
    item.style.display = (!q || (item.dataset.q || '').includes(q)) ? '' : 'none';
  });
}

function updateTabsCount() {
  $('tabs-count').textContent = `${selectedTabs.size} ${t('common_tabs', 'tabs')}`;
  updateImportButtons();
}

// ── BULK LINKS PANEL ──
let draftTimer = null;
function saveLinksDraft() {
  if (draftTimer) clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    const value = $('links-input').value;
    if (value.trim()) {
      browser.storage.local.set({ bulkLinksDraft: value });
    } else {
      browser.storage.local.remove('bulkLinksDraft');
    }
  }, 150);
}

function parseLinks(text) {
  const links = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed && (trimmed.startsWith('http://') || trimmed.startsWith('https://'))) {
      try { new URL(trimmed); links.push(trimmed); } catch (_) {}
    }
  }
  return [...new Set(links)];
}

function updateLinkCount() {
  const links = parseLinks($('links-input').value);
  $('link-count').textContent = `${links.length} ${t('common_links', 'links')}`;
  updateImportButtons();
}

function updateImportButtons() {
  const hasNotebook = !!selectedNotebookId;
  const links = parseLinks($('links-input').value);

  $('import-links-btn').disabled = !hasNotebook || links.length === 0;
  $('import-links-btn').querySelector('span').textContent =
    `${t('bulk_importLinks', 'Import links')} (${links.length})`;

  $('import-tabs-btn').disabled = !hasNotebook || selectedTabs.size === 0;
  $('import-tabs-btn').querySelector('span').textContent =
    `${t('bulk_importTabs', 'Import selected tabs')} (${selectedTabs.size})`;
}

async function handleImportLinks() {
  const links = parseLinks($('links-input').value);
  if (!selectedNotebookId || links.length === 0) return;
  await importUrls(selectedNotebookId, links, 'links');
}

async function handleImportTabs() {
  const urls = allTabs.filter(tab => selectedTabs.has(tab.id)).map(tab => tab.url);
  if (!selectedNotebookId || urls.length === 0) return;
  await importUrls(selectedNotebookId, urls, 'tabs');
}

async function importUrls(notebookId, urls, source) {
  const importLinksBtn = $('import-links-btn');
  const importTabsBtn = $('import-tabs-btn');

  try {
    importLinksBtn.disabled = true;
    importTabsBtn.disabled = true;
    showProgress(0, urls.length);
    hideStatus();

    const batchSize = 10;
    let imported = 0;
    let failed = 0;

    for (let i = 0; i < urls.length; i += batchSize) {
      const batch = urls.slice(i, i + batchSize);
      try {
        const response = await sendMessage({ cmd: 'add-sources', notebookId, urls: batch });
        if (response.error) failed += batch.length;
        else imported += batch.length;
      } catch (_) {
        failed += batch.length;
      }
      showProgress(Math.min(i + batchSize, urls.length), urls.length);
    }

    await browser.storage.sync.set({ lastNotebook: notebookId });
    hideProgress();

    const notebookUrl = `https://notebooklm.google.com/notebook/${notebookId}`;

    if (failed === 0) {
      showStatusWithLink('success', `${t('popup_success', 'Imported!')} (${imported})`, notebookUrl);
      if (source === 'links') {
        $('links-input').value = '';
        updateLinkCount();
        browser.storage.local.remove('bulkLinksDraft');
      } else {
        selectedTabs.clear();
        renderTabs();
        updateSelectAllState();
      }
      const storage = await browser.storage.sync.get(['autoOpenNotebook']);
      if (storage.autoOpenNotebook) browser.tabs.create({ url: notebookUrl });
    } else if (imported > 0) {
      showStatusWithLink('error', `${imported} OK, ${failed} ✕`, notebookUrl);
    } else {
      showStatus('error', t('popup_error', 'Failed to import items. Please try again.'));
    }

    await loadNotebooks(true);
  } catch (error) {
    hideProgress();
    showStatus('error', t('popup_error', 'Import failed'));
  } finally {
    updateImportButtons();
  }
}

// ── PROGRESS ──
function showProgress(current, total) {
  $('progress').classList.add('visible');
  $('progress-fill').style.width = `${Math.round((current / total) * 100)}%`;
  $('progress-text').textContent = `${current} / ${total}`;
}
function hideProgress() {
  $('progress').classList.remove('visible');
  $('progress-fill').style.width = '0%';
}

// ── STATUS ──
let statusTimeout = null;
function showStatus(type, message) {
  if (statusTimeout) { clearTimeout(statusTimeout); statusTimeout = null; }
  statusDiv.className = `status ${type}`;
  statusDiv.textContent = '';

  if (type === 'loading') {
    const sp = document.createElement('div');
    sp.className = 'spinner';
    statusDiv.appendChild(sp);
  } else if (type === 'success') {
    statusDiv.appendChild(iconNode(Icons.check));
  }

  const text = document.createElement('span');
  text.textContent = message;
  statusDiv.appendChild(text);

  if (type === 'success') {
    statusTimeout = setTimeout(hideStatus, 6000);
  }
}

function showStatusWithLink(type, message, href) {
  showStatus(type, message);
  const link = document.createElement('button');
  link.className = 'status-link';
  link.textContent = t('popup_openNotebook', 'Open') + ' →';
  link.addEventListener('click', () => browser.tabs.create({ url: href }));
  statusDiv.appendChild(link);
}

function hideStatus() {
  if (statusTimeout) { clearTimeout(statusTimeout); statusTimeout = null; }
  statusDiv.className = 'status';
  statusDiv.textContent = '';
}
