# Contributing

Thanks for taking an interest in the project. Issues and pull requests are welcome.

## Reporting bugs

Open a [bug report](https://github.com/shlooopidooo/nlmexporter/issues/new?template=bug_report.yml) and include your Firefox
version, the add-on version, and — where relevant — a screenshot. NotebookLM changes its
markup regularly, so "the Export button disappeared" reports with a screenshot of the page
are genuinely useful.

## Development setup

```bash
git clone https://github.com/shlooopidooo/nlmexporter.git
cd nlmexporter
npm install
npm start        # opens a clean Firefox profile with the add-on loaded
```

Before opening a pull request:

```bash
npm run lint     # must report 0 errors, 0 warnings, 0 notices
```

## Code conventions

- **Manifest V2, Firefox-flavoured.** Use the promise-based `browser.*` APIs — never
  Chrome-style callbacks.
- **No dynamic `innerHTML`.** Build DOM nodes, or use the helpers in `lib/common.js`.
  Anything that ends up in an exported document must pass through `sanitizeTree()`.
- **No external dependencies at runtime.** The add-on ships plain JavaScript; `web-ext`
  is a development tool only.
- **No new permissions** without a matching user-visible feature, and update the
  permissions table in `README.md` when one changes.
- Comments explain *why*, not *what* — especially around the reverse-engineered RPC
  calls in `background.js`.

## Translations

Locales live in `_locales/{en,uk,es}/messages.json`. All locales must stay
key-synchronised, including `placeholders` definitions. To add a language, copy the `en`
folder, translate the `message` values, and register the language in `lib/i18n.js`.

## Security

Please do not open public issues for security problems — see [SECURITY.md](SECURITY.md).
