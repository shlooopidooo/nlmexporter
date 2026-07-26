<div align="center">

<img src="icons/icon128.png" alt="NotebookLM Exporter" width="96" height="96">

# NotebookLM Exporter

**A Firefox companion for Google NotebookLM — capture pages in one click, import sources in bulk, and export your chats and notes to PDF, Markdown, DOCX, HTML, JSON or TXT.**

[![Firefox Add-on](https://img.shields.io/amo/v/nlmexporter?label=Firefox%20Add-on&logo=firefoxbrowser&logoColor=white&color=FF7139)](https://addons.mozilla.org/firefox/addon/nlmexporter/)
[![Users](https://img.shields.io/amo/users/nlmexporter?label=users&color=0B57D0)](https://addons.mozilla.org/firefox/addon/nlmexporter/)
[![Rating](https://img.shields.io/amo/stars/nlmexporter?label=rating)](https://addons.mozilla.org/firefox/addon/nlmexporter/reviews/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Firefox 140+](https://img.shields.io/badge/Firefox-140%2B-FF7139?logo=firefoxbrowser&logoColor=white)](https://www.mozilla.org/firefox/new/)
[![No data collection](https://img.shields.io/badge/data%20collection-none-2E7D32)](PRIVACY.md)

[Install from AMO](https://addons.mozilla.org/firefox/addon/nlmexporter/) · [Report a bug](https://github.com/shlooopidooo/nlmexporter/issues/new?template=bug_report.yml) · [Request a feature](https://github.com/shlooopidooo/nlmexporter/issues/new?template=feature_request.yml) · [Changelog](CHANGELOG.md)

</div>

<!--
  Screenshots (optional):
  Drop PNGs into docs/screenshots/ and uncomment the block below.

  <div align="center">
    <img src="docs/screenshots/popup.png" alt="Popup" width="360">
    <img src="docs/screenshots/export-menu.png" alt="Export menu" width="360">
  </div>
-->

---

## Why

NotebookLM is a great place to think, but getting things *into* it is a page-by-page chore, and getting things *out* of it is not supported at all. This extension closes both gaps: a popup that adds whatever you're looking at (or dozens of tabs, or a whole YouTube playlist) to any notebook, and an **Export** button inside NotebookLM that saves your conversation and studio notes as a real file.

Everything runs locally in your browser against Google's own endpoints. There is no backend, no account, and no telemetry.

## Features

### Import into NotebookLM

- **One-click capture** — add the current page to any notebook straight from the toolbar popup.
- **YouTube aware** — on a video page it adds the video; on a playlist, a playlist-video or a channel page it extracts every video link on the page (up to 50) and adds them in one go.
- **Open tabs** — pick from a searchable list of your open tabs and import the selection.
- **Bulk URL import** — paste a list of links, one per line. Duplicates and non-HTTP lines are dropped automatically, and your draft is preserved if the popup closes.
- **Create notebooks** without leaving the popup.
- **Context menu** — right-click any page or link and send it over.

### Export out of NotebookLM

An **Export** pill appears in the chat header on any notebook page. Choose a scope — *Chat*, *Studio* or *All* — and a format:

| Format | Extension | Notes |
| :--- | :--- | :--- |
| PDF | via print dialog | Opens a print-ready document; use "Save as PDF" |
| Markdown | `.md` | Headings, lists, tables, links and code blocks preserved |
| DOCX | `.docx` | Real OOXML package, no external libraries |
| HTML | `.html` | Self-contained, styled, sanitized |
| JSON | `.json` | Structured export with both plain text and Markdown per message |
| TXT | `.txt` | Plain text transcript |
| Screenshot | `.png` | Capture of the visible area |

### Manage sources

- **Bulk delete** — select several sources in a notebook and a floating delete button appears; removals are batched and the list updates without a page reload.
- **Multi-account** — switch between signed-in Google accounts from the popup; notebooks reload for the account you pick.

### Interface

- Light and dark themes; the in-page buttons follow NotebookLM's own theme automatically.
- Available in **English**, **Ukrainian** and **Spanish**, independent of your browser's UI language.

## Installation

### From Mozilla Add-ons (recommended)

<a href="https://addons.mozilla.org/firefox/addon/nlmexporter/"><img src="https://img.shields.io/badge/Get%20it%20for-Firefox-FF7139?style=for-the-badge&logo=firefoxbrowser&logoColor=white" alt="Get it for Firefox"></a>

Requires Firefox 140 or newer (Firefox for Android 142+).

### From source (temporary install)

```bash
git clone https://github.com/shlooopidooo/nlmexporter.git
```

1. Open `about:debugging#/runtime/this-firefox` in Firefox.
2. Click **Load Temporary Add-on…**.
3. Select `manifest.json` from the cloned folder.

The add-on stays loaded until Firefox restarts.

## Usage

1. Sign in to [NotebookLM](https://notebooklm.google.com) in the same browser profile.
2. Click the toolbar icon and pick a target notebook — the last one you used is remembered.
3. Use **Page** to add what you're viewing, **Tabs** to import open tabs, or **Bulk** to paste a list of links.
4. Inside a notebook, use the **Export** button in the chat header to save your conversation or studio notes.

> [!NOTE]
> Sources are processed by NotebookLM asynchronously. The extension reports success as soon as Google accepts the request — the notebook itself shows the indexing progress.

## Permissions

Every permission maps to a visible feature. Nothing is requested "just in case".

| Permission | Why it's needed |
| :--- | :--- |
| `tabs` | Read titles and URLs of your open tabs for the Tabs panel, and open a notebook after import |
| `activeTab` | Read the current page's URL and title; collect video links on YouTube pages when you ask for it |
| `storage` | Store your settings, the selected account, the last used notebook, and local caches/drafts |
| `contextMenus` | Add the right-click "Send to NotebookLM Exporter" entry |
| `notebooklm.google.com` | Create notebooks, add and delete sources, and inject the Export / bulk-delete UI |
| `www.youtube.com` | Read the list of videos on a playlist or channel page you're viewing |
| `accounts.google.com` | Detect which Google accounts are signed in so you can choose one |

## Privacy

No data is collected, stored remotely, or shared — the add-on ships with `data_collection_permissions: none` on AMO. All network requests go directly from your browser to Google, using your existing session; exports are generated entirely on your machine. See [PRIVACY.md](PRIVACY.md) for the full statement.

## Development

Requires [Node.js](https://nodejs.org) 18+.

```bash
npm install        # install web-ext
npm run lint       # validate against Mozilla's add-on linter
npm start          # launch a clean Firefox profile with the add-on loaded
npm run build      # produce a signed-ready package in web-ext-artifacts/
```

`npm run lint` must report **0 errors, 0 warnings, 0 notices** before a release.

### Project structure

```
.
├── manifest.json           # Manifest V2, Firefox-targeted
├── background.js           # Event page: NotebookLM RPC client, caching, messaging
├── content/
│   ├── i18n-content.js     # Locale loader for content scripts (settings-driven)
│   ├── notebooklm.js       # Floating bulk-delete button
│   └── export.js           # Export pill, extraction, sanitizer, format builders
├── popup/                  # Toolbar popup (page / tabs / bulk panels)
├── app/                    # Full-page UI and settings
├── lib/
│   ├── common.js           # Shared DOM helpers and messaging
│   └── i18n.js             # Locale system for extension pages
├── _locales/{en,uk,es}/    # Translations
└── icons/
```

### How it works

NotebookLM has no public API. The extension calls the same internal `batchexecute` RPC endpoints that the web app itself uses, reading the required tokens (`cfb2h`, `SNlM0e`) from the NotebookLM page in your authenticated session. The RPC identifiers and response shapes are documented at the top of [`background.js`](background.js).

Because these are internal endpoints, **Google can change them at any time**. If imports suddenly stop working, that's the first place to look.

### Contributing

Bug reports, translations and pull requests are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). For security issues, please follow [SECURITY.md](SECURITY.md) instead of opening a public issue.

## License

[MIT](LICENSE) © 2026 shlooopidooo

This project is not affiliated with, endorsed by, or sponsored by Google. NotebookLM is a trademark of Google LLC.
