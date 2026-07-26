// Content script for NotebookLM Exporter - Bulk source deletion
// Shows a floating action bar when multiple sources are selected.
//
// The button uses position:fixed anchored to the bottom of the viewport,
// so it never overlaps NotebookLM's own toolbar buttons and never moves
// when the page layout changes.

(function() {
  'use strict';

  let deleteButton = null;
  let isEnabled = true;
  let observer = null;
  let debounceTimer = null;

  // Localized string helper. Uses the shared NLMI18n module, which follows
  // the LANGUAGE CHOSEN IN THE EXTENSION SETTINGS (browser.storage.sync),
  // falling back to the browser UI language via native i18n.
  function t(key, substitutions) {
    if (window.NLMI18n) return window.NLMI18n.t(key, substitutions);
    try {
      return browser.i18n.getMessage(key, substitutions) || key;
    } catch (e) {
      return key;
    }
  }

  // Check if feature is enabled in settings
  async function checkEnabled() {
    try {
      const result = await browser.storage.sync.get(['enableBulkDelete']);
      isEnabled = result.enableBulkDelete !== false; // Default to true
      return isEnabled;
    } catch (e) {
      return true;
    }
  }

  // Get selected source IDs from the page
  function getSelectedSources() {
    const selected = new Set();
    const containers = document.querySelectorAll('.single-source-container');

    containers.forEach(container => {
      const checkbox = container.querySelector('mat-checkbox');
      const isChecked = checkbox?.classList?.contains('mat-mdc-checkbox-checked') ||
                        container.querySelector('input[type="checkbox"]:checked') !== null;

      if (!isChecked) return;

      // Primary: extract source ID from menu button id: source-item-more-button-{UUID}
      const menuButton = container.querySelector('[id^="source-item-more-button-"]');
      if (menuButton) {
        const sourceId = menuButton.id.replace('source-item-more-button-', '');
        if (/^[a-f0-9-]{36}$/i.test(sourceId)) {
          selected.add(sourceId);
          return;
        }
      }

      // Fallback: look for a UUID anywhere in the container HTML
      const uuidMatch = container.outerHTML.match(/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/i);
      if (uuidMatch) {
        selected.add(uuidMatch[0]);
      }
    });

    return [...selected];
  }

  // Get notebook ID from URL
  function getNotebookId() {
    const match = window.location.pathname.match(/\/notebook\/([a-f0-9-]+)/i);
    return match ? match[1] : null;
  }

  // Center the button horizontally over the Sources panel.
  // Source rows span the panel width, so the first row's rect gives us
  // the panel's horizontal bounds. Fallback: viewport center.
  function positionButton() {
    if (!deleteButton) return;
    let centerX = window.innerWidth / 2;
    const row = document.querySelector('.single-source-container');
    if (row) {
      const rect = row.getBoundingClientRect();
      if (rect.width > 0) {
        centerX = rect.left + rect.width / 2;
      }
    }
    deleteButton.style.left = Math.round(centerX) + 'px';
  }

  // Remove deleted source rows from DOM so list updates without page reload
  function removeDeletedSourcesFromDOM(sourceIds) {
    sourceIds.forEach(sourceId => {
      const menuButton = document.getElementById('source-item-more-button-' + sourceId);
      if (menuButton) {
        const container = menuButton.closest('.single-source-container');
        if (container) container.remove();
        return;
      }
      document.querySelectorAll('.single-source-container').forEach(container => {
        if (container.outerHTML.includes(sourceId)) {
          container.remove();
        }
      });
    });
  }

  // Create the floating delete button (once). It lives in a fixed-position
  // layer at the bottom-center of the viewport — independent from
  // NotebookLM's DOM, so it can't collide with or be pushed around by
  // the app's own UI.
  // Material Symbols "delete" icon (matches NotebookLM's icon style)
  const TRASH_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 21q-.825 0-1.412-.587Q5 19.825 5 19V6H4V4h5V3h6v1h5v2h-1v13q0 .825-.587 1.413Q17.825 21 17 21Zm2-4h2V8H9Zm4 0h2V8h-2Z"/></svg>';

  let labelSpan = null;

  // MD3 error-container palette, matching NotebookLM's light/dark theme.
  // Theme is detected from the page background luminance.
  function getPalette() {
    let dark = true;
    try {
      const bg = getComputedStyle(document.body).backgroundColor;
      const m = bg.match(/(\d+),\s*(\d+),\s*(\d+)/);
      if (m) {
        const lum = 0.2126 * m[1] + 0.7152 * m[2] + 0.0722 * m[3];
        dark = lum < 128;
      }
    } catch (e) { /* default dark */ }

    return dark
      ? { bg: '#8C1D18', bgHover: '#9C2B25', fg: '#F9DEDC' }
      : { bg: '#F9DEDC', bgHover: '#F2CFC9', fg: '#410E0B' };
  }

  function applyPalette() {
    if (!deleteButton) return;
    const p = getPalette();
    deleteButton.style.background = p.bg;
    deleteButton.style.color = p.fg;
    deleteButton.dataset.bg = p.bg;
    deleteButton.dataset.bgHover = p.bgHover;
  }

  // Create the floating delete button (once). Styled to match NotebookLM's
  // own Material 3 pill buttons (Create notebook / Share / Add note):
  // 40px tall, fully rounded, Google Sans, leading icon.
  // It lives in a fixed-position layer at the bottom of the Sources panel —
  // independent from NotebookLM's DOM, so it can't collide with or be
  // pushed around by the app's own UI.
  function createDeleteButton() {
    // Remove stale buttons left over from a previous extension version
    // (e.g. the old header/top-right button that stays in the DOM until
    // the page is reloaded after an extension update).
    document.querySelectorAll('#nlm-bulk-delete-btn').forEach(el => {
      if (el !== deleteButton) el.remove();
    });

    if (deleteButton) return deleteButton;

    deleteButton = document.createElement('button');
    deleteButton.id = 'nlm-bulk-delete-btn';
    deleteButton.type = 'button';
    deleteButton.style.cssText = `
      display: none;
      position: fixed;
      bottom: 18px;
      left: 50%;
      transform: translateX(-50%);
      z-index: 2147483646;
      align-items: center;
      justify-content: center;
      gap: 6px;
      height: 34px;
      border: none;
      border-radius: 100px;
      padding: 0 16px 0 12px;
      font-family: 'Google Sans', 'Google Sans Text', Roboto, sans-serif;
      font-size: 13px;
      font-weight: 500;
      letter-spacing: 0.1px;
      cursor: pointer;
      box-shadow: 0 1px 3px 1px rgba(0,0,0,0.15), 0 1px 2px rgba(0,0,0,0.30);
      transition: background 0.15s, box-shadow 0.15s, opacity 0.15s;
      white-space: nowrap;
      line-height: 1;
      pointer-events: auto;
    `;

    const iconSpan = document.createElement('span');
    iconSpan.style.cssText = 'display:flex;align-items:center;';
    // Parse the static icon markup without touching innerHTML
    iconSpan.appendChild(
      new DOMParser().parseFromString(TRASH_SVG, 'image/svg+xml').documentElement
    );

    labelSpan = document.createElement('span');
    labelSpan.textContent = t('content_deleteSelected');

    deleteButton.appendChild(iconSpan);
    deleteButton.appendChild(labelSpan);

    applyPalette();

    deleteButton.addEventListener('mouseenter', () => {
      if (deleteButton.disabled) return;
      deleteButton.style.background = deleteButton.dataset.bgHover;
      deleteButton.style.boxShadow = '0 2px 6px 2px rgba(0,0,0,0.15), 0 1px 2px rgba(0,0,0,0.30)';
    });

    deleteButton.addEventListener('mouseleave', () => {
      if (deleteButton.disabled) return;
      deleteButton.style.background = deleteButton.dataset.bg;
      deleteButton.style.boxShadow = '0 1px 3px 1px rgba(0,0,0,0.15), 0 1px 2px rgba(0,0,0,0.30)';
    });

    deleteButton.addEventListener('click', handleDeleteClick);

    // documentElement instead of body: Angular re-renders inside body,
    // this keeps the button out of the framework's way entirely.
    document.documentElement.appendChild(deleteButton);

    return deleteButton;
  }

  // Handle delete button click
  async function handleDeleteClick() {
    const selectedSources = getSelectedSources();
    const notebookId = getNotebookId();

    if (selectedSources.length === 0 || !notebookId) {
      return;
    }

    if (!confirm(t('content_confirmDelete', [String(selectedSources.length)]))) {
      return;
    }

    // Show loading state
    deleteButton.disabled = true;
    labelSpan.textContent = t('content_deleting');
    deleteButton.style.opacity = '0.7';
    deleteButton.style.cursor = 'wait';

    try {
      // Check if extension context is still valid (after extension update)
      if (!browser.runtime?.id) {
        alert(t('content_reloadPage'));
        resetButton();
        return;
      }

      const response = await browser.runtime.sendMessage({
        cmd: 'delete-sources',
        notebookId: notebookId,
        sourceIds: selectedSources
      });

      if (response && response.error) {
        alert('Error: ' + response.error);
      } else if (!response) {
        alert(t('content_noResponse'));
      } else {
        removeDeletedSourcesFromDOM(selectedSources);
        if (response.failCount > 0) {
          alert(t('content_partialDelete', [String(response.successCount), String(response.failCount)]));
        }
      }
    } catch (error) {
      console.error('Delete error:', error);
      if (error.message && (error.message.includes('sendMessage') || error.message.includes('Extension context'))) {
        alert(t('content_reloadPage'));
      } else {
        alert('Error: ' + error.message);
      }
    } finally {
      resetButton();
    }
  }

  // Reset button to default state
  function resetButton() {
    if (!deleteButton) return;
    deleteButton.disabled = false;
    deleteButton.style.opacity = '1';
    deleteButton.style.cursor = 'pointer';
    applyPalette();
    updateButtonVisibility();
  }

  // Update button visibility based on selection
  function updateButtonVisibility() {
    if (!isEnabled) {
      if (deleteButton) deleteButton.style.display = 'none';
      return;
    }

    // Only show inside a notebook
    if (!getNotebookId()) {
      if (deleteButton) deleteButton.style.display = 'none';
      return;
    }

    const count = getSelectedSources().length;

    if (!deleteButton) {
      createDeleteButton();
    }

    if (count > 0) {
      if (!deleteButton.disabled) {
        labelSpan.textContent = t('content_deleteCount', [String(count)]);
      }
      applyPalette();
      positionButton();
      deleteButton.style.display = 'flex';
    } else {
      deleteButton.style.display = 'none';
    }
  }

  function scheduleUpdate() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(updateButtonVisibility, 150);
  }

  // Watch for DOM changes (source selection changes, SPA navigation)
  function startObserver() {
    if (observer) return;

    let lastUrl = location.href;

    observer = new MutationObserver(() => {
      // SPA navigation detection: NotebookLM is an Angular app, URL changes
      // without a page reload. Content scripts can't intercept the page's
      // history.pushState (Xray sandbox), but any navigation mutates the DOM,
      // so this observer catches it reliably.
      if (location.href !== lastUrl) {
        lastUrl = location.href;
      }
      scheduleUpdate();
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'aria-checked']
    });
  }

  // Initialize
  async function init() {
    const enabled = await checkEnabled();

    if (enabled) {
      createDeleteButton();
      startObserver();
      setTimeout(updateButtonVisibility, 500);

      // Checkboxes toggle on click — update shortly after
      document.addEventListener('click', scheduleUpdate);
      window.addEventListener('popstate', scheduleUpdate);
      window.addEventListener('resize', scheduleUpdate);
    }

    // Re-label live when the language is changed in the extension settings
    if (window.NLMI18n) {
      window.NLMI18n.onChange(() => {
        if (labelSpan && !deleteButton?.disabled) {
          const count = getSelectedSources().length;
          labelSpan.textContent = count > 0
            ? t('content_deleteCount', [String(count)])
            : t('content_deleteSelected');
        }
      });
    }

    // React to the setting being toggled (works both ways without reload)
    browser.storage.onChanged.addListener((changes, namespace) => {
      if (namespace === 'sync' && changes.enableBulkDelete) {
        isEnabled = changes.enableBulkDelete.newValue !== false;
        if (isEnabled) {
          createDeleteButton();
          startObserver();
          document.addEventListener('click', scheduleUpdate);
        }
        updateButtonVisibility();
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
