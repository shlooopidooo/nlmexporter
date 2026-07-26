// Shared utilities for popup and app pages

// SVG Icons (static, safe for innerHTML)
const Icons = {
  add: '<svg class="icon" viewBox="0 0 24 24"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>',
  check: '<svg class="icon" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg>',
  loading: '<div class="spinner"></div>',
  box: '<svg class="icon" viewBox="0 0 24 24"><polyline points="21 8 21 21 3 21 3 8"></polyline><rect x="1" y="3" width="22" height="5"></rect><line x1="10" y1="12" x2="14" y2="12"></line></svg>'
};

// Send a message to the background script.
// Firefox's browser.* APIs are promise-based and do NOT accept callbacks.
function sendMessage(message) {
  return browser.runtime.sendMessage(message).then(response => response || {});
}

// ── Safe DOM helpers (no dynamic innerHTML anywhere) ──

// Parse trusted static markup (our own icon constants) into a DOM node.
function iconNode(markup) {
  const doc = new DOMParser().parseFromString(markup, 'text/html');
  return doc.body.firstElementChild;
}

// Replace element content with an optional icon followed by plain text.
function setLabel(el, iconMarkup, text) {
  el.textContent = '';
  if (iconMarkup) el.appendChild(iconNode(iconMarkup));
  if (text) el.appendChild(document.createTextNode(text));
}

// Create an <option> with safe text content.
function makeOption(value, text, selected = false) {
  const opt = document.createElement('option');
  opt.value = value;
  opt.textContent = text;
  opt.selected = !!selected;
  return opt;
}
