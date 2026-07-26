# Privacy Policy

**NotebookLM Exporter** — last updated July 2026.

## Summary

The add-on collects nothing. There is no backend server, no account, no analytics,
no telemetry, no advertising, and no third-party SDKs. On Mozilla Add-ons it is
published with `data_collection_permissions: none`.

## What the add-on accesses, and why

| Data | Purpose | Where it goes |
| :--- | :--- | :--- |
| Current page URL and title | To add the page as a source when you click Add | Sent to NotebookLM only, on your action |
| Open tab titles and URLs | To render the Tabs panel so you can choose what to import | Stays in the browser unless you import a tab |
| Video links on a YouTube playlist or channel page | To import a playlist in one action | Sent to NotebookLM only, on your action |
| Signed-in Google account list | So you can pick which account to work with | Read from Google, stays in the browser |
| NotebookLM session tokens | Required to call NotebookLM on your behalf | Kept in browser session storage, never transmitted anywhere except NotebookLM |
| Chat messages and studio notes | To build the file you asked to export | Processed locally; the file is written to your downloads |

## Where data goes

All network requests are made directly from your browser to Google
(`notebooklm.google.com` and `accounts.google.com`) using the session you are already
signed in with. The author of this add-on operates no servers and receives no data of
any kind.

## Storage

Settings (theme, language, selected account, last used notebook) are stored with
`storage.sync`, so Firefox may sync them across your own devices if you use a Firefox
Account. Caches, UI snapshots and the bulk-import draft are stored locally in
`storage.local` and `storage.session`. Uninstalling the add-on removes all of it.

## Exports

Exported files (PDF, Markdown, DOCX, HTML, JSON, TXT, PNG) are generated entirely
inside your browser and saved by Firefox's own download mechanism. Their contents are
never uploaded.

## Contact

Questions or concerns: open an issue at
<https://github.com/shlooopidooo/nlmexporter/issues>.
