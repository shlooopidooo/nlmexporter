# Security Policy

## Supported versions

Only the latest released version receives security fixes.

| Version | Supported |
| :--- | :--- |
| 2.0 | ✅ |
| < 2.0 | ❌ |

## Reporting a vulnerability

Please **do not** open a public issue.

Report privately through GitHub's
[security advisory form](https://github.com/shlooopidooo/nlmexporter/security/advisories/new).
Include reproduction steps and the affected version. You can expect an initial response
within a few days; confirmed issues are fixed and released as soon as practical, and
credit is given in the changelog unless you prefer otherwise.

## Scope

In scope: anything that lets a web page or another extension escalate through this
add-on — script injection into extension pages or exported documents, leakage of
NotebookLM session tokens, unintended cross-origin requests, or permission misuse.

Out of scope: vulnerabilities in Firefox or in Google's services themselves, and the
inherent fact that the add-on uses NotebookLM's undocumented internal endpoints.
