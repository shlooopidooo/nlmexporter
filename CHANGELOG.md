# Changelog

All notable changes to this project are documented here.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.0] — 2026-07

A security, cleanup and performance release. No feature regressions.

### Security

- **Exported HTML and PDF documents are now fully sanitized.** Message markup taken
  from the page is passed through a strict allow-list sanitizer that removes all
  active elements (`script`, `iframe`, `object`, `embed`, form controls, media, …),
  strips every attribute except a small allow-list, and drops `href` values that are
  not `http(s):` or `mailto:`. Previously only a few tags were removed, so event-handler
  attributes and `javascript:` URLs could survive into an exported file.
- **PDF export no longer uses `document.write`.** The print-ready document is handed to
  the new window as a `blob:` URL, which keeps it inert.
- **Explicit Content Security Policy** added to the manifest:
  `script-src 'self'; object-src 'none'`.
- **`web_accessible_resources` narrowed** from `icons/*` to only the locale files that
  content scripts actually fetch, reducing what web pages can probe.

### Changed

- Exported HTML now declares the document's real language instead of a hardcoded one.
- Header-anchor lookup in the export script is cached, so DOM mutations during answer
  streaming no longer trigger a full icon scan on every observer tick.
- The tab filter precomputes its searchable text at render time, removing two DOM
  queries and two `toLowerCase()` calls per row per keystroke.

### Removed

- Test-only global (`window.__nlmExport`) exposed by the export content script.
- Startup `console.log` in the background script.
- 39 unused translation keys per locale (136 → 97 in each of `en`, `uk`, `es`).

### Fixed

- Stray `await` on a synchronous cache-invalidation call in the background script.

## [1.10.2] and earlier

Feature development of the import pipeline (single page, open tabs, bulk URLs,
YouTube playlists and channels), the export pipeline (PDF, Markdown, DOCX, HTML,
JSON, TXT, screenshot), bulk source deletion, multi-account support, theming and
the English / Ukrainian / Spanish localisations. See the commit history for details.

[2.0]: https://github.com/shlooopidooo/nlmexporter/releases/tag/v2.0
