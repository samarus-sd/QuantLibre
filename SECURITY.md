# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately through the repository's **Security → Report a vulnerability** (GitHub private vulnerability reporting), not in public issues. Include the steps to reproduce and the affected version or commit. We aim to acknowledge reports within a few working days.

## Security model

- **Local-first.** Drawings and projects are processed and stored only in the user's browser (IndexedDB). The application has no backend and sends no project data anywhere.
- **Visit statistics.** The hosted version counts visits with Vercel Web Analytics: no cookies, no stored IP addresses, no data about drawings or projects — only the page address, the referring site, the browser, the operating system and the country. The script and its requests stay on the application's own origin. Local and self-hosted builds do not include it.
- **Untrusted input.** Imported projects, project packages and drawings are treated as untrusted: projects are validated field by field; packages are read with entry-name allow-lists, size and count limits and a SHA-256 check of every drawing. The DOM is built without `innerHTML`.
- **Content-Security-Policy** (defined in `vercel.json`, sent as HTTP headers by path, and copied into `index.html`): scripts only from the application's own origin (plus WebAssembly), no inline scripts, no plugins, no forms, no framing; network access only to the application and the font repository. The engine's workers (`/workers`) additionally allow `'unsafe-eval'`, which the WebAssembly glue of the DWG parser requires; they run no third-party content.
- **HTTP headers** (`vercel.json`, also used by the local servers): cross-origin isolation (COOP / COEP / CORP), `frame-ancestors 'none'` and `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, HSTS, a restrictive `Permissions-Policy`.
- **Robustness.** Drawing data is untrusted too: angles, transforms and sizes from a drawing must never hang or exhaust the page (angles are normalised without loops, package sizes are counted as unpacked).
- **Build.** Production builds contain no source maps. Dependencies are pinned to exact versions and checked with `npm audit`.

