# QuantLibre File Formats

QuantLibre keeps everything in the browser, but what it writes to files is an open format: other programs can read the quantities without QuantLibre and without a server. The formats are described by JSON Schemas (draft 2020-12) in [`docs/format/`](format/); the test suite checks that what the application writes matches them (`tests/format.test.ts`).

| File | What it is | Schema |
|---|---|---|
| `<name>.quantlibre.json` | A project without its drawings (**Export**) | [project.schema.json](format/project.schema.json) |
| `<name>.quantlibre` | A package: a zip with the project, the drawings and more (**Save package**) | [package.schema.json](format/package.schema.json) for its `manifest.json` |
| `<name>.quantities.json` | What the project adds up to, computed (**Quantities (JSON)**; also inside every package) | [quantities.schema.json](format/quantities.schema.json) |
| `<name>.print.json` | A print template with its logo or blank (**Export** in the print window) | `printTemplate` in [project.schema.json](format/project.schema.json) |

## Which file to read

- **To use the quantities** (cost systems, reports, BI), read `quantities.json`. Everything is computed already: group totals with only the measurements that count (accepted, not left out by the user) and with multipliers, derived quantities (perimeter, wall area, volume…), group formula results, the workbook with quantities, rates and amounts, and every measurement with its quantity. Units are codes: `m`, `m2`, `m3`, `pcs`, or the unit typed for a group formula. The file is written for reading; QuantLibre never reads it back.
- **To work with the measurements themselves** (geometry, revisions, zones, history), read the project. Its numbers are raw: a measurement's `value` is exact and does not include multipliers, a measurement with a `review` status is not counted until it is accepted, and one with `excluded` is not counted until it is included again. The rules are in the schema descriptions; `quantities.json` is the reference for what they give.

## Project (`quantlibre-project`)

A JSON object with `"format": "quantlibre-project"` and `"schema"`, the version of the data model. A reader should check both: the schema states the version it describes as a constant.

- Identifiers are UUIDs made by the application; references between records use them (`groupId`, `drawingId`, `parentId`, …).
- Drawings are referred to by the SHA-256 of their files (`fileId`), never by path. A drawing has revisions; measurements belong to a drawing and a sheet (`layoutId`, `layoutName`).
- Measurement points are in the coordinates of the sheet, in drawing units; `rawValue` is in drawing units, `value` in metres, square metres, cubic metres or pieces after the sheet's scale (or a scale region's).
- Groups and drawings live in folder trees (`groupFolders`, `drawingFolders`); zones are categories of zones, and a measurement has at most one zone per category.
- The workbook is a flat list of rows with `parentId`; a row links groups (`groupIds`) with an optional zone filter, and its quantity and rate are numbers or formulas. Variables and group formulas use the same formula language (see the [User Guide](USER-GUIDE.md#formulas)).
- `boqs` lists the Excel bills of quantities linked to the project: the file by SHA-256, the sheet and columns, and which rows take the quantity of which workbook row or group.
- Revisions and releases: a measurement awaiting review after a revision has `review` (`pending`, `check`, `invalid`) and `reviewReason` (`deleted`, `modified`, `area`, `sheet`, `xref` — an external reference it shows changed, `notCompared` — its PDF page was not compared). A revision may keep `before`, the group totals its drawing gave just before it was added; a release keeps `totals` of the whole project. Both are lists of `{ groupId, name, kind, value, pending }`, `value` counting the measurements that count and `pending` those not accepted yet (measurements left out by the user are in neither).
- Print templates: `printTemplates` lists the project's page layouts for printing (paper, margin, legend place, title block cells, header and footer, an optional logo, or a `blank`: a page of a PDF with the drawing window, legend box and texts placed on it, in millimetres from its top left corner). The logo and the blank are files referred to by SHA-256, like drawings. Texts may hold fields in braces (`{sheet}`, `{scale}`, …).
- Approval statuses: `statuses` lists the project's statuses in order (`id`, `name`, `color`, `builtin` for the three default ones, `locks` when a status freezes its measurements); a measurement's `status` names one of them, and a measurement without it has the first status.

Files coming from outside are untrusted for QuantLibre: it validates a project field by field (types, lengths, counts, references) before using it, and refuses a file from a newer version.

## Package (`.quantlibre`)

A zip with:

| Entry | Contents |
|---|---|
| `project.json` | The project |
| `manifest.json` | `format: quantlibre-package`, version, creation time and the list of files below with their SHA-256, original name and size |
| `drawings/<sha256>.dwg`, `.dxf`, `.pdf`, `.png` or `.jpg` | Drawing files: DWG, DXF, PDF, pictures (none, current revisions, or all revisions — chosen when saving) |
| `boq/<sha256>.xlsx` | Bills of quantities linked to the project |
| `print/<sha256>.pdf`, `.png` or `.jpg` | Logos and blanks of the print templates |
| `quantities.json` | The computed quantities |

Every file is named by its SHA-256 and checked against it when the package is opened; entries with other names are ignored. Drawings are stored uncompressed.

## Print template (`quantlibre-print-template`)

A JSON object with `"format": "quantlibre-print-template"`, `"version": 1`, `template` (a print template as in the project's `printTemplates`) and `files`: its logo or blank as `{ fileId, name, data }`, `data` in base64. On import each file is checked against its SHA-256 (`fileId`), its size limit and its kind (PNG or JPEG for a logo, PDF for a blank).

## Quantities (`quantlibre-quantities`)

The top level holds `generatedAt`, `generator` (the application and its version), a summary of the `project` (id, name, schema, change counter, currency), then `groups`, `workbook` (rows in tree order with their `level`), `workbookTotal`, `lines`, `drawings`, `zoneCategories` and `variables`. A formula that gives no value carries `error` (`syntax`, `name`, `group`, `cycle`, `divZero`, `range`, `args`, `tooLong`, `empty`) instead of a value. Each measurement carries its approval `status` (`id` and the `name` shown).
