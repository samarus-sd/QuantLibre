# QuantLibre

**Browser-based DWG/DXF viewer and quantity takeoff for Quantity Surveying.**
Open a drawing → measure areas, lengths and counts → organise them in groups and zones → track drawing revisions → export.

QuantLibre runs entirely in the browser: drawings are parsed and rendered locally (WebAssembly + WebGL) and, together with projects, are stored only in the browser's IndexedDB. There is no backend, no account and no upload.

> **Status:** early development (`0.x`). Data formats may still change.

To look around without drawings of your own, open the app and press **Open the demo project**: a made-up office building with its measurements and a priced workbook.

## Features

- **Drawings** — DWG (R14–2018, via LibreDWG) and DXF; model space and paper layouts; external references (nested ones too) resolved from files you add; hierarchical drawing tree with folders and short names; duplicate detection by SHA-256.
- **Measuring** — areas, lengths, counts and volumes by points (with object snap: end, middle, centre, quadrant, intersection, perpendicular, tangent, nearest, insertion; ortho and polar) or by picking objects, including nested blocks and objects seen through paper viewports; cut-outs (holes and notches) in areas; heights and widths giving wall areas, volumes and perimeters; room by click (experimental); copy and paste of measurements; a check of overlapping areas; "All such blocks" counts every visible insertion of a block (dynamic blocks with all their states); sheet calibration.
- **Editing** — drag measurement points, insert a point by dragging a side's middle, delete a point; undo/redo with a persistent history.
- **Groups and zones** — measurement groups (area, length, count with marker shapes, volume) in folders; templates of groups and zone lists shared by the projects of a browser, groups from CSV; zone categories (e.g. floor, room) with per-drawing default or locked zones, required categories and multi-zone filters.
- **Revisions** — replace a drawing with a new revision; QuantLibre compares the versions object by object, highlights added / changed / deleted objects and flags the measurements they touch; every measurement must be accepted again before it counts in the totals. Project releases keep a snapshot of the totals.
- **Workbook** — priced rows (code, description, quantity, unit, rate, amount) in levels, quantities taken from groups with a zone filter and recalculated by themselves; formulas and project variables, group formulas (kg/m × length); a Check panel listing what can make the quantities wrong.
- **Output** — Excel reports (`.xlsx`, one at a time with the columns you choose: the workbook with live formulas, quantities by groups optionally by zones, measurements to check); a client's bill of quantities (`.xlsx`) filled in with only its quantity cells changed; computed quantities as JSON for other programs; an error log.
- **Exchange** — project package `.quantlibre` (project plus optionally its drawings), JSON project export/import, quantities as CSV; the project, package and quantities formats are described by [JSON Schemas](docs/FORMAT.md).
- **Languages** — English, Español, Русский; switch at runtime.

See the [User Guide](docs/USER-GUIDE.md) for details.

## Running locally

Requirements: [Node.js](https://nodejs.org/) 22 or newer and npm.

```sh
npm ci
npm run dev          # http://127.0.0.1:5180
```

## Documentation

| Document | Contents |
|---|---|
| [User Guide](docs/USER-GUIDE.md) | How to use the application |
| [File formats](docs/FORMAT.md) | Project, package and quantities files; JSON Schemas |
| [Security](SECURITY.md) | How data is kept, how to report a vulnerability |

## Privacy

- Drawings and projects never leave the browser. The only network requests are the application files, font files from the font repository (unless disabled) and, in the hosted version, the visit statistics.
- The hosted version counts visits with Vercel Web Analytics: no cookies, no stored IP addresses, nothing about drawings or projects — only the page address, the referring site, the browser, the operating system and the country. Local and self-hosted builds do not include it.
- No cookies, no scripts from other sites.
- Clearing the site data in the browser deletes the projects: use project packages as backups.

## License

Copyright © 2026 Sergei Sorvenkov

QuantLibre is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

QuantLibre is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the [GNU General Public License](LICENSE) for more details.

This repository is the complete source code of the application, including its build configuration; the published web application is built from it.

### Third-party components

The application includes the following components under their own licenses:

| Component | License | Source |
|---|---|---|
| LibreDWG DWG parser: `@mlightcad/libredwg-web` (WebAssembly build of [LibreDWG](https://github.com/LibreDWG/libredwg)) and `@mlightcad/libredwg-converter` | GPL-3.0 | [libredwg-web](https://github.com/mlightcad/libredwg-web), [realdwg-web](https://github.com/mlightcad/realdwg-web) |
| mlightcad viewer, renderer, data model, PDF and text components | MIT | [cad-viewer](https://github.com/mlightcad/cad-viewer), [realdwg-web](https://github.com/mlightcad/realdwg-web) |
| `emf-converter` (OLE pictures), with its WebP decoder from libwebp and inflate from pako | Apache-2.0; libwebp BSD-3-Clause; pako MIT and Zlib | [emf-converter](https://github.com/ChristopherVR/emf-converter) |
| PDFium (WebAssembly build, reads PDF files), with FreeType, HarfBuzz, ICU, libjpeg-turbo, OpenJPEG, Little CMS, libpng, zlib, Brotli, Abseil, Highway and other libraries linked into it; full texts in [public/licenses/pdfium.txt](public/licenses/pdfium.txt); built from the sources and scripts in [pdfium/](pdfium/README.md) | BSD-3-Clause; the libraries BSD-style, MIT, FreeType, ICU, IJG, zlib, Apache-2.0 | [pdfium](https://pdfium.googlesource.com/pdfium/) |
| three.js, immer, fflate, lodash-es, pdf-lib, opentype.js, polygon-clipping, splaytree and their dependencies | MIT | npm |
| idb | ISC | npm |
| polybool, tslib | 0BSD | npm |
| pako | MIT and Zlib | npm |
| robust-predicates | Unlicense | npm |

The exact versions are pinned in `package-lock.json`. Icons are drawn after [Lucide](https://lucide.dev) shapes (ISC).

## Contributing

Bug reports and suggestions are welcome as issues. Code and documentation contributions are accepted under the [Contributor License Agreement](CLA.md): you keep the copyright in your contribution and allow it to be used in QuantLibre under the GPL and other licenses. You will be asked to accept it on your first pull request.
