// Shared i18n for content scripts.
//
// browser.i18n.getMessage() always follows the BROWSER UI language and
// ignores the extension's own "language" setting (browser.storage.sync).
// This module loads _locales/{lang}/messages.json for the language chosen
// in the extension settings, falls back to native i18n when no explicit
// language is set, and notifies listeners when the setting changes so the
// injected buttons can re-label themselves live (no page reload needed).

window.NLMI18n = (function() {
  'use strict';

  let table = null;        // parsed messages.json for the chosen language, or null
  const listeners = [];

  function nativeT(key, subs) {
    try {
      return browser.i18n.getMessage(key, subs) || key;
    } catch (e) {
      return key;
    }
  }

  async function load() {
    let lang = null;
    try {
      const st = await browser.storage.sync.get(['language']);
      lang = st.language || null;
    } catch (e) { /* ignore */ }

    if (!lang) {
      // No explicit choice — follow the browser (native i18n)
      table = null;
      notify();
      return;
    }

    try {
      const url = browser.runtime.getURL('_locales/' + lang + '/messages.json');
      const resp = await fetch(url);
      table = await resp.json();
    } catch (e) {
      table = null; // fall back to native
    }
    notify();
  }

  // Resolves Chrome-style placeholders:
  //   "message": "Видалити ($COUNT$)",
  //   "placeholders": { "count": { "content": "$1" } }
  function t(key, subs) {
    if (!table || !table[key] || !table[key].message) {
      return nativeT(key, subs);
    }
    const entry = table[key];
    let text = entry.message;
    if (entry.placeholders) {
      const arr = subs == null ? [] : (Array.isArray(subs) ? subs : [subs]);
      for (const [name, def] of Object.entries(entry.placeholders)) {
        const idx = parseInt(String(def.content || '').replace(/\$/g, ''), 10) - 1;
        const val = (idx >= 0 && arr[idx] != null) ? String(arr[idx]) : '';
        text = text.split('$' + name.toUpperCase() + '$').join(val);
      }
    }
    return text;
  }

  let loadedOnce = false;

  function onChange(fn) {
    listeners.push(fn);
    // If the initial load already finished before this listener registered,
    // fire it once immediately so labels are corrected right away.
    if (loadedOnce) { try { fn(); } catch (e) { /* ignore */ } }
  }

  function notify() {
    loadedOnce = true;
    listeners.forEach(fn => { try { fn(); } catch (e) { /* ignore */ } });
  }

  try {
    browser.storage.onChanged.addListener((changes, ns) => {
      if (ns === 'sync' && changes.language) load();
    });
  } catch (e) { /* ignore */ }

  const ready = load();

  return { t, onChange, ready };
})();
