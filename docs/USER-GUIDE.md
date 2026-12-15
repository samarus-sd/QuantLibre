# QuantLibre User Guide

QuantLibre is a browser-based application for viewing DWG and DXF drawings and taking quantity-surveying (QS) measurements: areas, lengths and counts. You open a drawing, measure on it, sort the measurements into groups and zones, follow drawing revisions, price the quantities in a workbook, and export them to Excel or JSON.

## Contents

1. [Introduction](#1-introduction)
2. [Interface overview](#2-interface-overview)
3. [Drawings](#3-drawings)
4. [Viewing](#4-viewing)
5. [Measurement groups](#5-measurement-groups)
6. [Measuring](#6-measuring)
7. [Editing measurements](#7-editing-measurements)
8. [Measurements table and totals](#8-measurements-table-and-totals)
9. [Zones](#9-zones)
10. [Revisions](#10-revisions)
11. [Projects and exchange](#11-projects-and-exchange)
12. [Workbook and reports](#12-workbook-and-reports)
13. [Keyboard shortcuts](#13-keyboard-shortcuts)
14. [Limitations](#14-limitations)

---

## 1. Introduction

QuantLibre runs entirely in your browser. There is no server to install, no registration and no account.

**Where your data lives**

- Drawings are parsed and drawn in the browser (WebAssembly and WebGL).
- Drawing files and projects are stored in the browser's own storage (IndexedDB). They stay on your computer and are **never uploaded anywhere**.
- The only thing the application may download is **font files**, from a font repository URL (by default an open public repository, or your own server). Only fonts are requested; drawings are never sent. You can also switch to "only fonts in this browser" and work fully offline (see [Fonts](#fonts-panel)).
- Because storage belongs to one browser profile, moving a project to another computer or browser needs a [project package](#project-package-quantlibre).

**Demo project.** To try QuantLibre without drawings of your own, press **Open the demo project** on the empty drawing area. It loads a made-up two-storey office building: two floor plans (DWG) and a PDF with the site plan and the elevations, about 440 measurements in group folders (slabs and columns, walls, doors and windows, floor finishes and ceilings, sanitary ware, furniture, external works, façades), the PDF's viewports at 1:200, 1:100 and 1:20 as scale regions, zones by floor, room and use, variables, group and workbook formulas and a priced workbook. It opens like a [project package](#project-package-quantlibre) and is stored in this browser like any other project; you can change it freely. Opening it again replaces it with the original (QuantLibre asks first).

**Languages.** The interface is available in English (default), Spanish and Russian. Switch the language at any time from the top bar; the open drawing stays open. Your choice is remembered in the browser.

**Supported browsers.** Modern browsers with WebGL and WebAssembly (tested in Chromium).

**License.** QuantLibre is free software under the GNU General Public License, version 3 or later, and comes with no warranty. **File → About** shows the license, a link to the source code and the licenses of the components it includes.

---

## 2. Interface overview

**Top bar**

- **File** menu: project, drawings, import and export.
- **Quick access** toolbar: Undo, Redo, and saving the project to a file.
- Ribbon tabs.
- The project name and the open drawing.
- Language selector, keyboard shortcut list, and ribbon collapse (Ctrl+F1, or double-click a tab).

On a narrow window the tabs scroll sideways (mouse wheel over them).

**Ribbon tabs**

| Tab | Purpose |
|---|---|
| Home | The main workflow in one place: add drawings, navigate, create groups, measure |
| Drawings | Adding drawings, short names, folders, missing drawings, fonts, drawing cache |
| Measure | Groups, measuring tools, snap, calibration, count markers, editing |
| View | Selection, pan, zoom, layers, saved views, background, show or hide panels |
| Revisions | New revision, comparison, review of measurements, releases |
| Project | Projects list, rename, undo history, import and export, package, CSV |

Large buttons, stacks of small buttons and drop-down menus (colour, marker, snap modes, **More**) are grouped under captions. A command that is unavailable is greyed out and its tooltip explains why, for example "Open a drawing first". Tooltips also show the key.

The ribbon fits the width of the window. When a tab does not fit, small buttons lose their labels first (from the right-hand groups), then whole groups fold into one button with the group's name that opens a menu of the same commands, and on a very narrow window the large buttons lose their labels too. Every command stays one click away; tooltips keep the names.

**Panels**

- **Drawings** (left, top): a tree of the drawings of the project, with folders. Under the open drawing you see its sheets (Model and layouts).
- **Measurement groups** (left, bottom): a tree of groups with folders. The properties of a group open in a small window (see [Groups](#5-measurement-groups)).
- **Drawing view** (centre): the drawing, with the view toolbar at its right edge (select, pan, window, fit, zoom, rotate, [tape measure](#tape-measure), layers, background) and a banner above it when something needs attention (missing drawings, missing external references, an older revision shown).
- **Measurements** (bottom): the table of measurements of the active group or folder, with the zone filter above it, the **Zones** tab (totals by zone) and **Details** on the right (the open drawing and the selected measurements).
- **Notification bell** (on the drawing, bottom right): messages that stay while their cause lasts — missing fonts, a scale not checked, measurements in a region not to scale, scale regions whose viewport is gone, drawings of the project missing in this browser, changes that could not be saved. A message goes by itself when the cause is fixed; closing it hides it until it changes or another drawing is opened.
- **Status bar**: messages (with "Undo" after a deletion), the open drawing and its revision, the sheet (with its multiplier and the turn of the view), the scale a measurement would get under the cursor (of the scale region there, or of the sheet), cursor coordinates in metres (by the scale under the cursor: of the scale region there, or of the sheet), font status, key hints for the current tool and the storage used.

**Resizing.** Drag the borders to change the left panel width, bottom panel height, Details width and the split between the two trees. Double-click a border to restore the default size. Panels can be hidden on the View tab ("Reset layout" restores the default). Sizes are remembered in the browser.

---

## 3. Drawings

### Adding drawings

Use **Add** (Home or Drawings tab), or drag DWG/DXF files into the window (PDF files and pictures too, see [PDF files and pictures](#pdf-files-and-pictures)). A dialog lists the files:

- **Add this file** – tick the files you want.
- **Short name** – the name shown in the tree and tables (default: the file name). The file name stays visible in **Details**.
- **Folder** – the target folder in the drawings tree.
- **Add as** – when the file has the same name as an existing drawing but different content, choose "New revision of …" or "A separate drawing" (see [Revisions](#10-revisions)).

The file is copied into the browser, keyed by a SHA-256 hash of its content.

### Short names

Change a short name later with **F2** in the tree, "Short name…" in the context menu, or "Short name…" on the Drawings tab. An empty name goes back to the file name.

### Folders

The drawings tree supports folders and sub-folders. A name like `A\B` creates sub-folder `B` inside `A`. You can:

- drag drawings into a folder, or use the context menu (right click) and "Move to folder…";
- use "New folder", "New sub-folder", "Rename", "Delete folder", "Expand all" and "Collapse all";
- navigate by keyboard (arrows, Enter, F2, Delete).

Deleting a folder deletes nothing: its content moves one level up. New drawings go into the selected folder. Removing a drawing from the project asks for confirmation and mentions how many measurements go with it; the status bar then offers "Undo".

### Duplicates

- The same file (identical content) is never added twice. The application tells you under which name it already exists.
- A file with the same name but different content is added as a separate drawing, with a warning, unless you choose to add it as a new revision.

### Missing drawings and "Find in folder…"

A project brought from another computer (for example from a `.quantlibre.json` file) has measurements but not the drawing files. A banner then says the drawings are not in this browser.

1. Press **Find in folder…** and select the folder that holds the drawings (a flash drive, for example). Files are matched by name, including sub-folders, and verified by content.
2. If a file has the right name but different content, you are asked whether to use it anyway as a new version. Measurements are kept; they need to be checked (see [Revisions](#10-revisions)).
3. Alternatively use **Add files…**, or simply drag the files into the window: they attach to the project drawings by content.

This works in all browsers. A project package (`.quantlibre`) avoids the step altogether when it includes the drawings.

### External references

A drawing may reference other drawings (xrefs).

- When a drawing is opened, QuantLibre looks for the unloaded external references and searches for their files among the files kept in the browser: by the reference name (usually the file name without extension), or else by the file name in the path the drawing saved for it.
- Found references are loaded into the drawing: their geometry is copied into the host drawing, and their layers, blocks and text styles get names of the form `xref|name`, so their texts keep the xref's own fonts. They are therefore visible on sheets and in the model, and measuring by object, snap and "All such blocks" work on them too.
- If files are missing, a banner lists them with **Add files…** and **Choose folder…** (sub-folders up to three levels are searched). Added files are stored in the project, tagged "xref", in an "xref" sub-folder of the drawing's folder, and are loaded automatically next time.
- A reference **unloaded** in the drawing (Unload in AutoCAD) is not loaded and not asked for, as AutoCAD does not show it either: the status bar names it after opening ("Unloaded in this drawing, not shown: …").
- The files of a drawing's references are read while the drawing itself opens, and a reference file read once stays ready for the session: the other sheets of a set that use it open faster.
- **Nested external references** (an xref inside an xref, up to eight levels) are loaded with their outer reference when their files are in the project; their layers and blocks are named after the nested reference (`B|walls`), as in AutoCAD. A nested reference whose file is missing is listed in the same banner; one nested deeper than eight levels is not loaded, and the status bar names it; when you add its file, it appears inside the outer reference without reopening the drawing.

### Opening a drawing

Click a drawing in the tree. A progress panel shows the stages (reading the file, parsing, building objects, drawing, external references "k of n") and elapsed time. Clicking the same drawing again while it opens does not start a second opening. The last drawing and sheet you worked on reopen when you start the application. Each sheet opens with the view it had when you last looked at it (kept in this browser, per project); a sheet never shown before is fitted to the drawing. Parsed drawings are cached to open faster next time; **Clear drawing cache** on the Drawings tab frees that space (drawings and projects are not affected).

### PDF files and pictures

Besides DWG and DXF, a drawing can be a **PDF** file or a **picture** (PNG, JPEG): add them like any drawing.

- **PDF.** Each page is a sheet of the drawing, named "Page 1", "Page 2", … with the page label of the file when it has one ("Page 3 (A-101)"). Like the layout names of a DWG, these names come from the file and are the same in every interface language, so measurements, checks and exports always name the sheet the same way. Opening a page turns its vector content into drawing objects: lines, polylines, arcs, circles and curves, texts, filled areas (with their gradients and transparency), pictures (their transparent parts stay transparent; a picture over 50 million pixels is left out), and a content repeated on the page (a symbol drawn the same way many times) into blocks. Only what the page shows is kept: content cut off by a clipping frame is cut there too. A dashed line that the PDF draws dash by dash becomes one dashed line. Text stays text, also when the PDF does not say which characters its font draws. Text in Helvetica, a standard PDF font that the file does not include, is drawn with Arial (same widths) and is not reported as a missing font; other fonts the file does not include are listed as missing in **Fonts**, where you choose their replacement. The layers of the PDF become layers, with their names, their tree and their visibility as the file opens them; comments and other markups of the page go on a layer of their own, `PDF_MARKUPS`. Measuring by object, snap, "All such blocks" and "Room by click" therefore work on a vector PDF as on a DWG. Only the page shown is converted; switching to another page converts that one ("Preparing the page…"). Each page keeps its own view and rotation, and layers you switch off stay off on the other pages. If a page cannot be shown, a message says so and the page shown before stays; click the page again to retry. At most 500 pages of a file are offered as sheets — a message says how many are left out. A PDF protected by a password cannot be opened: save a copy without the password. A scanned page is a picture inside the PDF: it is shown, and you measure on it by points.
- **Picture.** A PNG or JPEG is one sheet with the picture on it. There are no objects: measure by points. A photo is shown upright as the camera recorded it. Pictures of more than 150 million pixels (an A0 scan at 300 dpi is about 140 million) are not opened: scale them down first.
- **Scale.** A PDF page is in millimetres of the paper (1 point = 0.3528 mm); a picture is sized by the resolution its file states (96 dpi if it states none). When the PDF states the scale of its views (many CAD programs write it for each viewport of a sheet), each of them becomes a [scale region](#scale-regions) with that scale, as the viewports of a DWG paper sheet do; a scale that is a hair off a whole ratio (1:19.99) is taken as that ratio. These scales come from the file and are *not checked*. Anywhere else on the page, and on a picture, calibrate the sheet (see [Calibration](#calibration)) — on a plan at 1:100, a known dimension of 5 m — before measuring.
- **Revisions** of a PDF or a picture are added as for a DWG, but they are not compared: every measurement of the drawing is marked to check (see [Revisions](#10-revisions)). A new revision must be a file of the same kind.
- TIFF pictures are not supported: save the scan as PNG or PDF.

**3D solids and regions.** Solids (ACIS bodies: 3D solids, regions, surfaces) are drawn by their edges when the drawing stores them, otherwise only as their bounding boxes, and a few cannot be drawn at all. When a drawing has such objects that are not drawn as they are, a message in the notification bell (bottom right of the drawing) says how many; do not measure or snap on them, check against the source drawing.

---

## 4. Viewing

### Navigation

| Action | How |
|---|---|
| Zoom | Mouse wheel, **+** / **−**, "Zoom in" / "Zoom out" |
| Pan | Middle mouse button in any mode; **P** or the Pan tool with the left button; **Space** + drag while measuring |
| Fit to the drawing | **F** ("Fit") |
| Zoom to a rectangle | **Z** or "Window": click two corners |
| Zoom to selection | Shows the selected measurements, or the whole active group; counted objects by their own extent |
| Select | The Select tool (left button selects and stops the current tool) |
| Sheets | Click Model or a layout under the open drawing |
| Background | Toggle dark or light drawing background |
| Rotate 90° | Turns the view of the sheet by a quarter (each press), for drawings drawn sideways. Measurements turn with the drawing; saved views remember the turn. Not available on a paper sheet with viewports |

### Layers

Open the layers panel with **L** (or View → Layers). It lists the layers with a search field and a switch for each. A PDF page shows the layer tree of its file first (a branch has a switch and **Only this layer** for all the layers under it), then the other layers.

- **Show all**, **Hide all** and **Invert** (they apply to the search result when the list is filtered).
- **Only this layer** isolates one layer.
- **Hide by click**: click objects on the drawing to hide their layers (Esc to stop).
- **Isolate by click**: click an object and only its layer stays visible.

### Monochrome and working area

- **Monochrome** (View tab, group *Display*) draws the drawing in grey: coloured measurements stand out. Your choice is kept in this browser.
- **Working area** (View tab): drag a frame. Measuring, snapping, pasting and "Room" stay inside it, measurements outside it are not drawn, and the rest of the sheet is shaded; "All such blocks" counts only the inserts whose insertion point is inside it — each copy of an array and each nested insert by its own point (the status bar says so). Calibration, the scale check, scale regions and base points may be picked outside it, for example on a scale bar in the title block. **Whole sheet** removes it. The working area belongs to its sheet and to this session.

### Saved views

A view remembers the part of the sheet shown and the layers switched off, under a name.

- **Save view** (View tab) stores the current view.
- **Views** shows the saved views of this sheet and of other sheets; choosing one shows it.
- **Manage views…** lets you show, rename and delete views.

### Fonts panel

**Fonts** (Drawings tab, also a status bar indicator) shows the fonts used by the open drawing: type, number of texts, status and what each is drawn with.

- **Where fonts come from.** Choose "Font repository" (an open public repository, or your own font server) or "Only fonts in this browser" (no downloads). A change applies after reloading the page.
- Missing fonts are drawn with a replacement. You can choose a replacement per font, set the default replacement for missing TrueType and SHX fonts, or add your own font files with **Add font files…**, **Load file…** or **Find in folder…** (`.shx`, `.ttf`, `.otf`, `.woff`).
- Added fonts stay in this browser. Add only fonts you are licensed to use.
- While fonts are missing, the notification bell on the drawing holds one message listing them with their replacements.
- **Replacement table.** Every replacement you choose is kept in the replacement table of this browser and used for all drawings. The table lists the entries (remove one with ×); **Import table…** adds the lines of a file and **Export table…** saves yours. The file has one line per font, `font;replacement` (for example `romans__.ttf;romans.shx`); folders, extensions and letter case do not matter, lines starting with `#` are comments. This is the format of CAD font mapping files, so an `acad.fmp` can be imported as it is. A replacement that is not available is marked, and the default replacement is used instead.
- Fonts installed in Windows cannot be picked from `C:\Windows\Fonts` in the browser's file dialog (it is a system folder). Copy the font files to an ordinary folder first, then use **Load file…**.
- Texts drawn with a replacement may have different sizes and widths than the original.

---

## 5. Measurement groups

A measurement group collects measurements of one kind and one purpose (for example "Floor tiles").

### Kinds

| Kind | Unit |
|---|---|
| Area | m² |
| Length | m |
| Count | pcs |
| Volume | m³ — an area on the drawing times a depth |

Create a group with **New area group**, **New length group**, **New count group** or **New volume group** (Home or Measure tab, the buttons of the groups pane, or its context menu). A small window asks for the type, the name, the colour, for a count group the marker, and the height (for a volume, its depth) and, for a length group, the width. **Create** makes the group active and starts measuring; Esc or a click outside cancels. A group is named "Area 1", "Length 2" and so on until you rename it.

### Group properties

The same window edits a group: click the colour square (or the marker) at the right of the group in the tree, press **F2**, or choose **Properties…** in its context menu. Change the name, colour, marker, height and width, then **OK**; the changes are one undo step. A new depth of a volume group computes its volumes again.

### Height, width and derived quantities

A group can have a **height** and a length group a **width** (metres). They give quantities derived from each measurement, shown in its Details and callout, as columns of the measurements table (with totals) and in the CSV:

| Group | With a height | With a width |
|---|---|---|
| Length | area of walls (length × height) | area (length × width); with both, a volume |
| Area | volume (area × height) | — |
| Count | length (count × height: columns, risers) | — |
| Volume | the depth of every measurement | — |

An area or a volume always shows its **perimeter** (cut-outs included) and a volume its **base area**. A measurement can have its own height or width (Details, or **Height / width…** in Measure tab → **More** and the row's menu); empty means the group's. Multipliers apply to derived quantities as they do to the quantity. The group total in the tree lists the derived totals in its tooltip; Details of a group without a selected measurement lists them too.

### Copying a group and templates

- **Copy group…** (group menu, Measure tab → **More**) makes a copy of a group — name with "(copy)", colour, marker, height and width — with or without its measurements. Copied measurements keep what makes their quantity (points, multiplier, height, zones, note, *Not in totals*) but are new work: they start with the first approval status, without the revision review, and their author is you.
- **Templates…** (Project tab, or Measure tab → **More**) keeps standard groups (with their folders, colours, markers, heights) and zone lists in this browser for all its projects. **Save** makes one of the current project; **Apply** adds to the project only what it does not have yet (groups by folder, name and kind; zone lists and zones by name) as one undo step. A template marked **New projects** is applied to every new project. Templates can be exported and imported as files to share them.
- **Groups from CSV…** adds groups listed in a CSV file. A header row names the columns — name, kind, folder, colour, height, width, in English, Spanish or Russian — or, without a header, they come in that order. The kind can be a word (`area`, `площадь`…) or a unit (`m²`, `m`, `pcs`, `m3`); a folder is a path `Finishes\Floors`. The window shows what was read and which rows were not; groups the project already has stay as they are.

### Colours

Pick one of the named colours (Blue, Red, Green, Purple, Orange, Teal, Mustard, Slate, Pink, Dark cyan) in the group window or with the **Colour** drop-down (ribbon). For a colour of your own, use the last square of the palette in the group window, which opens the colour window described next (the square then shows the colour, and the markers of a count group take it), or **Other colour…** in the drop-down: a window in the middle of the screen shows a sample, the system colour picker and the code (`#RRGGBB`, which you can type); **Apply** sets the colour, **Close** leaves it as it was. The drop-down shows the code of a group's own colour. The selected group is highlighted on the drawing (thicker lines with a glow in the group colour) while the others are dimmed. Double-click a group to show its measurements.

### Callouts on the drawing

Point at a measurement on the drawing to see a callout on a short green leader: the group with its folders, the value, the perimeter of an area, the zones, the note and the review status. Only highlighted measurements answer: when a group or a folder is selected, the dimmed ones do not. Markers and lines win over the inside of an area, and of nested areas the smallest one is shown.

A count by object (and "All such blocks") is shown as the counted objects themselves: a door block is drawn in the group colour line by line (an array insert with all its copies), and pointing anywhere on it shows its callout. This works on paper sheets too, for objects counted through a viewport. A marker is drawn only where there is no object to show: counts by points, objects no longer found on the sheet, and "all such blocks" counted through a viewport before 3 December 2026 (count again to get the objects) keep their markers.

Callouts appear only under the cursor (a few pixels around a line or marker are enough). The measurement under the cursor gets a white outline and a stronger glow. Callouts are hidden while a measuring tool is active and while points are dragged.

### Labels

**Labels** (View tab, group Display) keeps the value of every measurement on the drawing: an area in its middle, a length above its middle segment, a count over its marker with its number in the group ("#3"). **With group names** puts the group name before the value. Only the highlighted groups are labelled; the selected measurement and the one under the cursor show their own value or callout instead. Where labels would cover each other, the later ones are left out until you zoom in. The setting is kept in this browser.

### Count markers

A count without an object to show (a count by points, an object no longer found) is marked on the sheet by a marker. Markers are shown while you count; otherwise only for the selected measurements, the counts of the selected group (or of the groups of the selected folder), the one under the cursor, counts that have a label (**Labels** on) and counts a new revision touched, so the drawing stays clean (pointing at the place of a count still shows its marker and callout). An older revision is shown by markers, as it was counted. On the current drawing, counted objects are shown as themselves. Choose the shape (Circle, Square, Triangle, Diamond, Cross, X mark, Star, Hexagon) and the size (6–40 px) in the group window or with **Marker** (Measure tab).

### Folders

The groups tree has folders and sub-folders, just like the drawings tree (`A\B` for a sub-folder, drag and drop, "Move to folder…", keyboard navigation). New groups go into the selected folder. A folder row shows the total of its groups and sub-folders, one per unit (for example `120.50 m² · 36.00 m`; the zone filter applies). Units with nothing measured yet are left out of the row; its tooltip lists all the units with the number of groups. Selecting a folder highlights all its groups on the drawing, and the table shows all their measurements with a **Group** column (a total is shown when all of them have the same unit).

### Multi-select

Use Ctrl and Shift in the trees to select several groups, folders or drawings, then use the context menu: "Delete selected…" or "Remove selected from the project…". The confirmation states how many measurements go with them.

### Moving measurements

Select measurements in the table and use **Move to group…**, or drag them onto a group in the tree. Only measurements of the same kind can go to a group; the others stay where they were and the status bar says so.

---

## 6. Measuring

Press **Measure** (or **M**). A banner above the drawing says which group receives the measurements. Create or select a group first.

### By points

Click points on the drawing.

- **Area:** click the corners; close the outline with **Enter**, a right click, or by clicking the first point.
- **Length:** click the points; finish with **Enter**, a right click, or **Finish**.
- **Backspace** or **Ctrl+Z** removes the last point ("Undo point").
- **Shift** held at the first click starts a rectangle (see below) without changing the mode.
- The sheet must be calibrated for correct units (see [Calibration](#calibration)).

### Rectangle

**Rectangle** (next to By points and By object; Home and Measure tabs, and the banner above the drawing) takes a figure by two opposite corners, its sides along the sheet's axes. The rectangle follows the cursor with its value until the second click (with snap). In an area or volume group it is an area; in a length group, the perimeter of the rectangle. **Backspace** or **Esc** after the first corner takes it back. Cut-outs can be rectangles too.

### By object

Click a line, polyline (with arcs), arc, circle, hatch or dimension. This works inside nested blocks and through the viewports of a layout. Before you click, the object is highlighted with its type, layer and value. **Tab** and **Shift+Tab** choose among several objects under the cursor. An object already measured in the group is not added a second time. A hatch gives its area and its outline; holes in it become cut-outs of the measurement, and of a hatch made of separate parts the click takes the part under the cursor. Inside a hatch's bounding box but outside the hatch (a hole, the empty corner of an L-shaped hatch) the hatch is not picked.

### Count

- **Count by object:** click a block or an object for +1 pcs. Clicking the same object again does not count it twice. **Tab** / **Shift+Tab** changes the nesting level of the block.
- **Count by points:** each click is +1 pcs without any object.

### All such blocks

**All such blocks** (Measure tab): click a block and QuantLibre counts every insert of it on the sheet, including nested inserts (multiplied through levels), arrays, and, on a layout, inserts in the model seen through viewports. A new count group named after the block is created and the found inserts are outlined.

- Inserts on layers that are switched off (or frozen) do not count, nor the ones inside a block whose insert is on such a layer; the status bar says how many were left out. Switch layers off first to exclude, for example, a demolition layer.
- A **dynamic block** counts with all its states: its anonymous blocks (`*U…`) belong to it, and the group is named after the dynamic block. A count made by an earlier version into a group named after one state (`*U…`) is replaced when you count the block again on that sheet, and that group takes the block's name. **Same state only** (next to the button) counts only the inserts in the state of the one you click.
- In a [working area](#monochrome-and-working-area) only the inserts inside it count; each copy of an array (MINSERT) and each nested insert counts by its own insertion point.

### Cut-outs

**Cut-out** (key **X**; Home and Measure tabs) cuts a polygon out of areas and volumes: of the areas selected on the sheet, or else of every area of the active group on it.

When areas on other sheets are selected too (in the table, with the drawing filter off), the tool asks once for that selection whether to cut the same outline from them at the same coordinates. If you decline and no area of this sheet is selected, the tool stops and says so rather than cutting the whole active group. This suits sheets drawn on one base, such as floors over one external reference; on a sheet whose coordinates differ the cut simply misses.

- **By points:** click the corners and close as for an area. **Rectangle:** two opposite corners. **By object:** click a closed polyline or circle.
- A cut inside an area makes a hole; one over its edge a notch. The value, the perimeter and the derived quantities follow. The tool stays on for the next cut until **Esc**.
- An area cut into separate pieces becomes one measurement per piece (with the group, zones, note, multiplier and height of the original); one cut away entirely is deleted.
- The table marks an area with cut-outs; Details shows the outline before the cut-outs and what they take away. **Take back cut-outs** (Details, row menu) makes the whole outline count again. Dragging points of the outline keeps the cut-outs. Each cut is one undo step.
- **Editing a cut-out:** select the area; its cut-outs have red handles. Drag a corner to move it, drag the middle of a side to add a corner, right click a corner to delete it or to **Take back this cut-out** alone. A change that would leave the area in pieces, take all of it, or move the cut-out off the area (where it takes nothing) is refused and the status bar says why (cut across an area with the tool instead).

### Merging areas

**Merge areas** (row menu of the table and of the drawing; Measure tab) makes the selected areas one measurement: their outline together, an overlap counted once, a gap left between them a cut-out. Select two or more areas (or volumes) that share an edge or overlap. They must be in one group and on one sheet, have the same multiplier, height and zones, lie in the same scale region and not wait for review after a revision; otherwise the status bar says what differs and nothing changes. The first of them keeps its number, note and zones; the notes of the others are added to its note. An area measured by object becomes "by points". One undo step.

### Room by click (experimental)

**Room** (key **R**; Measure tab) measures a room into the active area or volume group with one click inside it. The room is bounded by the lines visible on the screen (block contents and xrefs too): switch off the layers that are not walls first (furniture, doors, hatches), or they bound the room as well. Openings up to the width set in **Opening closed** (1 m by default, for doors) are closed with a straight line from jamb to jamb; islands inside the room (columns) become cut-outs. Only what is in the view (or the working area) is searched: zoom out when the room goes past the edge of the screen. On a paper sheet the plan seen through a viewport counts too, cut at the viewport frame, which bounds the room as well. The outline is an ordinary measurement: check it and drag its points when needed. Curved walls give a polygon close to the curve.

### Copy and paste

- **Copy** (Ctrl+C) copies the selected measurements of one sheet; the base point is their lower left corner. **Copy with base point** (Ctrl+Shift+C) asks for it.
- **Paste** (Ctrl+V; Measure tab) shows the copy under the cursor; each click puts its base point there (with snap), until **Esc**. It works on the same sheet, on another sheet and in another project of this browser tab.
- The pasted measurements go into their groups: in another project a group of the same name and kind, else a new one with the same folders and look. They are measured again by the scale where they land (the size on the drawing is kept; the status bar warns when the copy comes from another scale) and take the current zones. What was measured by object becomes "by points", a count of all such blocks a count by points; a measurement landing in a part that is not to scale is left out.

### Overlapping areas

Two areas of one group lying over each other count the same floor twice. When a new area (or a pasted or found room) overlaps another of its group, the status bar says by how much, with **Show**. **Check overlaps** (Measure tab) lists every overlap of the groups shown in the table (of all groups when none is shown) and hatches them red on the drawing until you switch it off; **Show** in the list opens the sheet with the pair selected.

### Tape measure

**Tape measure** (key **D**; the button on the view toolbar at the right edge of the drawing) measures a distance on the drawing without saving anything, and needs no group. Click points; **Enter** or a right click ends it and the status bar shows the length and the number of segments. The last length stays on the drawing, dashed, until the next one is ended or the tool stops (**Esc**). Shift at the first point gives the perimeter of a rectangle. The scale is the one a measurement in that place would get (its scale region, else the sheet). The tape measure works on an earlier revision too.

### Snap

Object snap is toggled with **F3** (group **Snap** on the Measure tab). Modes: End, Mid (including arc segments), Center, Quadrant, Intersection, Perpendicular, Tangent, Nearest, Insertion. The defaults are End, Mid and Center. Pick modes in **Snap modes** (Measure tab, or the arrow next to Snap on the Home tab); enabling more modes can be slower on large drawings. A marker shows the snap point as you move. Snap works on lines, polylines, arcs, circles, ellipses and curves, and on the edges of filled areas (a PDF draws many walls and rooms as fills): their corners are ends, and each edge between two corners, straight or curved, has one middle.

- **Perpendicular** — the foot of the perpendicular from the last point of the figure to a line, an arc or a circle; **Tangent** — the tangent point from the last point to an arc or a circle. Both need a last point (from the second point on).
- **Ortho** (**F8**) keeps the next point straight across or along from the last one; **Polar** (**F10**) keeps it on directions in steps of an angle (15° by default; **Polar angle** sets 5°–90°). A dashed guide shows the direction. An object snap wins over ortho and polar. The status bar shows which is on; both are kept in this browser.

### Calibration

Points picked on a sheet are measured in the sheet's drawing units, so the sheet needs a scale in metres per drawing unit.

- By default the scale comes from the drawing's insertion units (INSUNITS), shown in **Details** as the source.
- **Calibrate:** pick two points of known distance and enter the distance in metres. All measurements of the sheet are recalculated. When both points lie in one scale region (see below), that region is calibrated instead of the sheet.
- **Scale:** type metres per drawing unit directly (for millimetre drawings, 0.001).

### Scale control

A wrong scale makes every value of the sheet wrong, so QuantLibre shows how far each scale can be trusted:

- **Not checked** — the scale comes from the drawing units (INSUNITS) and nobody confirmed it. The sheet gets a warning sign in the drawings tree, the status bar shows **Scale not checked** (click it to check the scale), and **Details → Check** says so. A scale region is not checked when it is a viewport following a model sheet that is not checked. When you start measuring on such a sheet, the status bar reminds you once, and the notification bell on the drawing keeps the reminder while the sheet has measurements.
- **Entered** — set by hand (**Scale**, or 1 : N for a region): no warning, but not checked against the drawing either.
- **Calibrated** or **checked** — a tick in the drawings tree; Details shows when the scale was checked and with what distance.

On a paper sheet whose viewports are scale regions, the sheet's own scale only counts when something is measured by it (outside the viewports).

**Check scale** (Drawings tab, group *Sheet scale*; also a button on each row of the **Scale regions** window): pick two points of a distance you know — a dimension, a grid spacing — and enter it in metres. If the scale measures it within 0.5 %, the scale (of the region both points lie in, otherwise of the sheet) is marked as checked; the mark holds while that scale stays the same. Otherwise QuantLibre shows the difference and offers to calibrate by the same two points.

**Changing a scale after measuring.** Calibrating, entering a scale, making, rescaling or deleting a scale region, and **From viewports** first show what the change does when it changes measured values: the group totals and every measurement, was → now, with the scale before and after. Nothing changes until you confirm; values are computed again from the measured points, which stay where they are, and the change can be undone. A measurement keeps the scale it was measured with: when it was recalculated since, **Details → Measured at** shows both scales (for example "1:100; recalculated for 1:50").

### Scale regions

A part of a sheet can have its own scale: a detail drawn at 1:20 next to a plan at 1:100, or each viewport of a paper sheet. A measurement uses the scale of the region its points lie in; outside the regions it uses the sheet scale.

- **Scale region** (Drawings tab, group *Sheet scale*): draw its outline — **By points** (click the corners, close with **Enter**, a right click or the first point; **Shift** at the first corner makes a rectangle), **Rectangle** (two opposite corners) or **By object** (a closed polyline or circle around the detail) — then choose the scale: **1 : N** against the drawing units (a detail at 1:20 on a millimetre sheet is 1 : 20), **Calibrate by two points** inside the region, or **Not to scale**.
- **Viewports of a paper sheet** become regions by themselves the first time the sheet is shown, as long as nothing is measured on it yet. Their scale is the viewport scale applied to the model sheet's scale, so calibrating the model updates them too. On a PDF page, the views whose scale the file states become regions the same way, with the stated scale (there is no model sheet to calibrate: check or change it in **Scale regions**). On a sheet that already has measurements use **From viewports**; the status bar tells you when such a sheet is shown.
- A measurement picked by object through a viewport always uses that viewport's region, even when the object runs outside its frame.
- **Not to scale** regions refuse lengths and areas by points or by object (counts are allowed), and points of a measurement cannot be dragged into them. A region that already holds measurements cannot be marked not to scale, and a region cannot be deleted when that would leave its measurements in a region that is not to scale. A measurement that still ends up there (for example in a project from a file) is reported in the status bar and marked in Details and in its callout: its value uses the sheet scale and should be moved or deleted.
- When a new file of the drawing has another viewport scale or frame, showing the sheet recalculates its measurements as one undo step and says so in the status bar. A region whose viewport is no longer in the drawing is deleted when nothing is measured in it; otherwise it keeps its old frame and scale, the status bar tells you, and the **Scale regions** window marks it.
- When the points of a new measurement are not all in one region, the status bar warns you: it is computed by the region holding most of its points (at least half), otherwise by the sheet. The value shown while you draw or drag points already uses the scale it will be saved with.
- **Scale regions** (Drawings tab) lists the regions of the sheet with their scale and the number of measurements in each: show, change the scale, edit the frame, rename, delete, and switch the frames on the drawing on or off.
- **Edit the frame on the drawing** (a button on the region's row): the frame gets handles. Drag a corner (with snap), drag the middle of a side to add a corner, right click a corner to delete it; **Esc**, **Done** or a click beside the frame ends the editing. When the new frame changes measured values, they are listed first (was → now). The frame of a viewport region follows its viewport and is not edited by hand. Deleting a region or changing its scale recalculates its measurements; each change is one undo step.
- **Details** shows the region a selected measurement was computed by.

### Manual values

Some quantities cannot be measured on the drawing: a detail that is not to scale, a dimension written in a schedule, an item drawn elsewhere. Type them instead: **Manual** (key **N**; Home and Measure tabs, the measuring bar, or "Enter manually into this group" in the group's menu).

1. Click where the value belongs on the sheet — a tag with the value is drawn there — or press **Enter** to type it without a place.
2. Type the value or its dimensions in the units of the group (m, m², pieces): `12.5`, `3.2 × 4.5`, `3 × 4 + 2 × 1.5`, `2.1 + 3.6 + 1.7`. Numbers take a point or a comma as the decimal separator; `+ − × ÷` (also `* x /`) and brackets are allowed. The window shows the value as you type and does not accept an input that gives none; a count must come out whole.
3. Optionally add a note saying where the value comes from, and press **OK**. The tool asks for the next value until you press **Esc**.

A manual value is marked as manual everywhere: the *Manual* badge in the table (its input in the tooltip of the value), the tag ✎ on the drawing and its callout (with the input), a ✎ next to the group total in the groups tree, "manual N: value" in the table total, and in CSV the *Input* column and an "of which manual" row under each group total. It does not depend on any scale: calibrating the sheet never changes it. To change it, use **Edit value…** in Details or in the row's menu (one undo step). After a new revision of the drawing a manual value waits for acceptance like any other measurement.

When a length or area is refused because it lies in a region that is not to scale, the status bar suggests typing it with Manual.

### Multipliers

The same thing measured once can count several times: a typical room, identical floors drawn on one sheet. Give it a multiplier instead of measuring it again.

- **A measurement**: select it (or several) and type the multiplier in the *Multiplier* field of Details, or use **Multiplier…** (Measure tab → **More**, the row's menu).
- **A drawing**: **Multiplier of the drawing…** in the drawing's menu (or Drawings tab → **Multiplier**). Every measurement on it counts that many times.
- **A sheet**: **Multiplier of the sheet…** in the menu of the sheet under the drawing. It applies on top of the drawing's.

Type `3`, `1,5` or `2 × 3`; leave it empty (or 1) for none. The quantity of a measurement is its measured value × its own multiplier × its drawing's × its sheet's. Totals of groups and zones, releases and the CSV use the quantity; the measured value is kept and shown next to it. A multiplied drawing or sheet is marked `×3` in the drawings tree and in the status bar; Details and the callout on the drawing say where a multiplier comes from ("×6 (measurement ×3 · drawing ×2)"). Every change can be undone.

### Keyboard during measuring

| Key | Action |
|---|---|
| Enter or right click | Finish the line or close the outline; with Manual, type a value without a place |
| Typing coordinates, Enter | Enter the point by coordinates in the box next to the cursor (see below); Enter then enters the point instead of finishing |
| Shift + first click | A rectangle by two corners (By points) |
| Backspace, Ctrl+Z | Remove the last point (once you type in the coordinate box, Backspace corrects the number) |
| Esc | Cancel the current measurement or exit the tool |
| Tab / Shift+Tab | Next or previous object or block level under the cursor |
| Space + drag, middle button | Pan without interrupting the measurement |
| Mouse wheel, view buttons | Zoom and navigate without interrupting the measurement |
| F3 | Snap on or off |
| F8 / F10 | Ortho / polar on or off |

**Typing coordinates.** While a point is asked for, the box next to the cursor shows its X and Y; type into it instead of clicking:

- `12` Tab `3.5` — X and Y;
- `12;3.5` in X alone — both at once;
- `@5;0` or `@5` Tab `0` — relative to the last point;
- `10<90` — distance and angle (degrees, counter-clockwise from the X axis); `@10<90` from the last point.

The decimal sign is the one of the interface language, as the box shows its numbers: in English `3.5`, and a comma may also separate X from Y (`12,3.5`, `@5,0`); in Russian and Spanish `3,5`, and only `;` separates (`12;3,5`, `@5;0`).

Coordinates are in metres, whatever units the drawing is in: on a drawing in millimetres type 2.5 for 2500 mm. The scale is the one of the figure: at its last point (of the scale region there, otherwise of the sheet), so inside a detail at 1:20 `@1;0` is one metre of that detail even when the cursor has left it; for the first point, the scale under the cursor, as the status bar shows. A typed point is exact: snap, ortho and polar do not move it. To close an outline by typing, type its first point again as the box shows it (or press Enter in an empty box). Text the box cannot read is marked red and the status bar shows what it accepts; clear the box to finish with Enter as usual.

---

## 7. Editing measurements

Select a measurement on the drawing (or in the table) to see handles on its points.

- **Drag a point** to move it (snap applies).
- **Drag the middle of a side** to insert a new point there.
- **Right click a point** to delete it.
- **Esc** cancels the edit in progress.

The value is recalculated at once. A measurement made by object becomes a measurement by points and is no longer tied to the object. For count measurements only moving a point is available. Each edit is a step in the undo history.

---

## 8. Measurements table and totals

The bottom panel shows the measurements of the active group (or of the selected folder). Columns include Drawing, Sheet, Method, Zones, **Exact**, **Up** and Note.

- **Exact** is the stored value with no rounding. **Up** is the value rounded up — to a whole number by default; **Settings** (Project tab, File menu) can round up to 0.01 instead, or not at all (then the column is left out). Rounding is a setting of the project and only happens for display and export.
- **Exact** is the quantity: when a shown measurement has a multiplier, the table adds a *Measured* column (the value measured) and a *×* column (the multiplier, with its parts in the tooltip). See [Multipliers](#multipliers).
- A single click selects a measurement and shows it on the drawing: on another sheet it opens and zooms to it, on this sheet the view moves to it when it is off screen. A double click zooms to it. Ctrl and Shift select several; **Delete** removes the selection (after confirmation, with undo).
- **The other way round**: a click on a measurement on the drawing selects it and the table scrolls to its row (switching to its group when the table shows another group); Ctrl+click adds or removes it; a click on nothing clears the selection. When the filters of the table hide it, the status bar says so and offers "Clear filters".
- **Filter by drawing**: the *Drawing* chip above the table shows all measurements, those of the open drawing or of the open sheet (they follow what is on screen), or of a chosen drawing and one of its sheets. It applies to the table and to the totals of the Zones tab. The ✕ next to the chips clears the drawing and zone filters.
- **Go to measurement…** (Ctrl+G): type a measurement ID as in the CSV export or the *Line ID* column of the Excel report, or its first characters. Its drawing and sheet open, the view zooms to it and the table shows its row. Several IDs at once — for example a column of IDs copied from Excel and pasted into the box — select all those measurements; the drawing and sheet of the first one open, and the status bar says how many were found, how many are on other sheets and which IDs are not in the project (several IDs are matched whole, not by their first characters).
- **Details** shows the selected measurement: sheet and scale (and where the scale came from), method, measured value and multiplier (when there is one), exact and rounded values, value in drawing units, points, when it was created and by whom, when it was last changed and by whom, object, layer, path, zones and note. You can edit the zones and the note. With several measurements selected, their zones can be changed together.
- The totals show the sum per group. When a folder mixes units, only a count of measurements is shown here; the folder row in the groups tree shows a total per unit.
- **Manual values** are marked *Manual* in the Method column and in italics in Exact; the total line says how much of it was typed by hand ("manual N: value"), and Details shows the input and whether the value is placed on the drawing (see [Manual values](#manual-values)).
- **Measurements not accepted after a revision are excluded from totals.** The table shows "not accepted N: value" next to the total so you can see what is held back (see [Revisions](#10-revisions)).
- **Not in totals**: to leave a measurement out of the quantities without deleting it (an option, an alternative, a part still under discussion), choose **Not in totals** in its context menu, or clear **In totals** in Details; several selected measurements change together, with one undo step. Such a measurement stays in the table — greyed out, its quantity struck through and marked Σ — and on the drawing, drawn faint. It counts nowhere: not in the group totals, the zones, the workbook, the reports or releases. The total line of the table says "not in totals N: value". The CSV and the Excel *Measurements* report mark it in the *Status* column, *Quantities by groups* with **Measured in detail** shows its part apart, and the Check panel lists it as a note. The same command or the box counts it again. A measurement whose approval status locks it cannot be left out or counted again until its status is changed.

---

## 9. Zones

Zones classify measurements, for example by floor and room, so you can total them by location. Each part of the work with zones is where you need it: the zone of a new measurement is chosen in the measuring bar, the zone of existing measurements in the table and **Details**, the filter above the table, and the totals by zone in the **Zones** tab.

### Categories and zones

- By default there are two categories, "Floor" and "Room". Add your own with **+ Category** in the Zones tab, and add zones with **New zone** (also in the zone menu of the measuring bar).
- Rename and delete categories and zones from their action menus (the ☰ button or a right click). Deleting a zone offers to move its measurements to another zone or leave them without a zone.

### Current zone

The measuring bar above the drawing shows the **current zone** of each category, for example `Floor Level 1  Room Kitchen`. Every new measurement gets these zones. Click a zone to pick another one, "(without a zone)", or "New zone…". The current zone is also marked with a dot in the Zones tab, and its menu has "Current zone".

### Required categories

Mark a category as **Required** (category menu): a measurement cannot be started until a zone of that category is chosen. Its zone in the measuring bar is shown in red until then.

### Zones of measurements

Select measurements in the table and either:

- choose the zone of each category in **Details** (when the selected measurements have different zones, the list shows "(different)"); or
- use **Set zone…** in the context menu of the table.

A drawing that locks a zone keeps it: its measurements are not changed and the status bar says how many were skipped.

### Drawing zones

A drawing can have its own zone in each category:

- **Default:** the zone is made current every time the drawing is opened.
- **Locked:** every measurement of the drawing belongs to that zone and it cannot be changed for them. Locking offers to move existing measurements of the drawing into that zone first.

The quickest way is the zone menu in the measuring bar: pick the zone, then **Default for "…"** or **Lock for "…"** (choose it again to unlock). The window **Zones of the drawing** shows all categories at once, with a lock button next to each zone; open it with **Drawing zones** (Drawings tab), **Zones of the drawing…** in the drawing's context menu in the tree (for any drawing, open or not), or the same item in the measuring bar menu. A drawing that locks zones has a lock in the tree (the tooltip names the zones) and in the measuring bar.

### Totals by zone and filter

The **Zones** tab has a tab for each category (with the number of its zones, and a filter mark when it filters the table); **+ Category** adds one, and the menu of a category tab (right click, or ☰ beside **New zone**) renames, marks required or deletes it. The table of the category shown lists its zones across the panel: the number of measurements and the total of the groups in the table by zone (the filters of the other categories apply), the current zone marked with a dot. Click a zone to filter by it; click more zones to add them, "show all" to clear the category.

The zone filter is also shown above the measurements table as `Floor: all ▾` buttons. You can pick several zones of a category at once, and "(without a zone)" for measurements that have none. The filter limits the totals in the groups tree, the table and the CSV export; while it is on, a filter mark appears next to **Measurement groups** (click it to show all).

---

## 10. Revisions

When a drawing is re-issued, you keep the new file as a **revision** of the same drawing. The measurements stay attached to it, QuantLibre compares the revisions, and tells you which measurements are affected by the changes.

### Making a new revision

Either:

- **Add** a file with the same name as an existing drawing and different content, and in the dialog choose "New revision of …"; or
- open the **Revisions** tab and press **New revision…**.

Enter a revision label (A, B, C…) and an optional note, and choose whether to compare with the previous revision. The same file (same SHA-256) is never a new revision.

After a replacement, **all measurements of the drawing must be accepted again**. Until then they are **not included in totals**. A message tells you whether objects changed and how many measurements they affected.

### Comparison and statuses

The comparison finds changed, added and deleted objects, including objects inside blocks. Each measurement gets a status:

| Status | Meaning |
|---|---|
| Not accepted (pending) | Nothing changed under it, but it still awaits acceptance |
| Check | Changes in the area of the measurement, or its object changed |
| Invalid | Its object or its sheet no longer exists |

Affected measurements are drawn with a yellow halo and unaccepted ones with a dashed line. Icons mark the group and the drawing that have unaccepted measurements.

Objects are matched by their DWG handles. When few handles are found again (a sheet redrawn from scratch), QuantLibre matches the objects by content and place instead and says so; the revision list marks such a revision "compared by geometry". Check the measurements in the changed places carefully.

**PDF revisions** are compared by geometry too, page by page: the pages that have measurements (and the page on screen) are read again from both files, so this takes a few seconds per page. A measurement on a PDF page is judged by its area: changes inside it make it "Check". At most 60 pages are read again (the pages with measurements first, in page order); measurements on pages that were not compared, or on a page that could not be read, are marked "Check" (reason: page not compared) rather than left untouched. **Show changes** on another page compares that page when you open it. Pictures are not compared: all their measurements must be checked again.

**External references.** When a drawing that other drawings use as an external reference gets a new revision, QuantLibre looks through the other DWG/DXF drawings of the project that have measurements, finds the ones that insert it, and marks the measurements lying over its changes "Check" (reason: the external reference changed). This happens in the same step as the revision, so one Undo takes both back. A reference inside another reference is followed too (a drawing inserts B, B inserts the revised drawing), when those drawings are in the project. Drawings whose files are not in this browser cannot be read; the message says how many were skipped. Reading the other drawings takes a while on a large project.

### Reviewing measurements

Select measurements and use:

| Command | Effect |
|---|---|
| **Accept** | The selected measurements count in totals again |
| **Accept untouched** | Accepts all measurements of this drawing that the changes did not touch |
| **Delete invalid** | Deletes the measurements of this drawing whose object or sheet is gone (asks first) |
| **Restore** | Returns a measurement to what it was before the revision, not accepted |
| **Next to check** | Goes to the next measurement that needs attention, affected ones first |
| **Only not accepted** | Table filter: show only measurements not accepted |

To correct an affected measurement, drag its points to the new position (see [Editing measurements](#7-editing-measurements)); it becomes not accepted and waits for acceptance. You can start measuring on the new revision straight away.

### Show changes

**Show changes** highlights what changed in the latest revision: added in green, changed in orange, deleted in red.

**Overlay previous** (DWG and DXF) draws the previous revision over the current one in colour: unchanged objects grey, added green, changed orange, and on the model sheet the previous revision's deleted objects and old versions of changed ones red. Changes inside blocks are framed rather than coloured (colouring a block would colour all of it). Paper sheets get the colours of the current revision only. Monochrome display pauses while the overlay is on. Press the button again, or open another drawing, to turn it off.

### Totals A → B

**Totals A → B** (Revisions tab, also in the Releases and Revisions lists) puts the group totals of two moments side by side with the change of each group, in units and per cent. A moment is the project now, a release, or a revision of a drawing — an earlier revision as its measurements stood just before the next revision was added, the current one as they stand now. It opens on the previous and current revision of the drawing on screen, or on the last release and now. Quantities not accepted after a revision are not in the totals; they are marked with an asterisk and shown in the tooltip. **Save as Excel** writes the table to a workbook.

### Approval status

Besides the review after a revision, each measurement has an **approval status** of your own: **Draft**, **Checked** and **Approved** by default. Set it with **Approval status** (Revisions tab), in the measurement's context menu or in the details panel; the table gets an Approval column and a filter as soon as a status other than the first is used, and the CSV and Excel exports include it.

A status can **freeze** measurements (Approved does by default): a frozen measurement cannot be moved, re-measured, regrouped or deleted until its status is changed, but its note can still be edited. Its quantity is frozen too: a change of the scale of its sheet (calibration, scale regions, scale from viewports), of the height of its volume group or of a multiplier of its drawing or sheet is refused while it would change a frozen quantity — change the status of those measurements first. **Approval statuses…** lets you rename, recolour, reorder, add (up to 20) and remove statuses; the first status is the default and never freezes, and the measurements of a removed status return to it. Reordering keeps every measurement in the status it has. A new revision that marks a measurement for checking or acceptance puts its approval status back to the first one.

### Viewing an earlier revision

**Revisions…** lists the revisions with dates, notes and a summary of what changed. Choose one to view it. It is read-only, the measurements appear where they were, and a banner says so. **Back to current** returns to the latest revision at the same position of the view.

### Releases

**Releases…** (Revisions tab) marks a moment of the project, for example a tender issue or a cost plan, with a name and a note, and **keeps the group totals at that moment**. Drawings and measurements are not copied. The list shows earlier releases and any measurements not accepted at the time. Use **Make release** to add one and **Delete release** to remove one.

---

## 11. Projects and exchange

### Autosave

Every change is saved to the browser at once. Nothing needs to be saved manually. The **Projects** command lists the projects stored in this browser, and **New** starts another one. Projects can be renamed and deleted.

**Close** (File menu, Project tab) closes the project — it stays in **Projects** — and shows the start screen. With no project open the title bar shows no name, and only what opens or starts a project is available: **Projects**, **New**, **Open package**, importing a project file, the demo project, and **Add**: adding drawings (or dropping files into the window) starts a new project. The app also starts here the first time, and after a project was closed it starts here again.

### Settings

**Settings** (Project tab, File menu):

- **Your name** — kept in this browser and stored with every measurement you make or change (Details, CSV). There is no sign-in: anyone working in this browser works under this name.
- **Rounded column** — of this project: up to a whole number, up to 0.01, or no rounding. Shown only while a project is open.

### Several tabs

A project is edited in one browser tab at a time. When you open a project that another tab is editing, this tab shows it **read only**: a banner says so, commands that change the project are greyed out, and the changes the other tab saves appear here. When the other tab is closed or opens another project, this tab can edit (a message says so). **Edit here** on the banner asks the other tab to save and hand the project over. When the other tab was closed right after a change, this tab waits a few seconds for that change to be saved; if it is not found, a message asks you to check it. A project that another tab is editing cannot be deleted, or replaced by an import or a package, from here.

### Undo and redo

**Ctrl+Z** and **Ctrl+Y** undo and redo each change. The drop-down next to the Undo and Redo buttons (**Undo history**, **Redo history**) lets you go back or forward several steps at once. The project also keeps a log of actions. The undo history is saved with the project and works after the page is reloaded.

### Project package (`.quantlibre`)

A package is a single zip file with the project and, optionally, the drawing files. It is the way to move a project to another computer or browser.

- **Save package** (File menu, Project tab). Choose what to include:
  - **Without drawings** – the project only; small. On another computer the drawings are found with "Find in folder…".
  - **Current drawings** – the current revision of every drawing.
  - **All revisions** – also the files of earlier revisions, so they can be viewed and compared elsewhere.
- **Open package** (File menu, Project tab), or drag the file into the window. Every drawing is verified against its SHA-256 hash. If the same project already exists in the browser, you are asked whether to replace it (its current measurements and undo history are lost).

Drawings that are in the project but not in this browser are not included in a package; the message lists them. A package also carries the bill-of-quantities files linked to the project (see [Bill of quantities from Excel](#bill-of-quantities-from-excel)) and a `quantities.json` with the computed quantities, for other programs (see [Quantities for other programs](#quantities-for-other-programs-json)).

### JSON export and import

- **Export** saves the project to a `.quantlibre.json` file, without drawings.
- **Import** loads such a file. Drawings are matched by SHA-256; missing drawings are reported, and you can bring them with [Find in folder…](#missing-drawings-and-find-in-folder).
- Imported files are validated; a file that is not a project, is too large (over 100 MB) or comes from a newer version is rejected with a message that names the offending field.

### CSV

**CSV** exports the quantities as UTF-8 text with `;` as the separator, respecting the zone filter. Headers follow the interface language, and so does the decimal separator of the numbers (a comma in Spanish and Russian, which is what spreadsheets of those languages expect). Measurements not accepted after a revision are listed separately and are not part of the totals. *Measured* is the value measured, *×* its multiplier and *Exact* the quantity (measured × multiplier); the rounded column follows the rounding of the project. When groups have heights or widths, or areas, the CSV has *Height* and *Width* columns and one column per derived quantity (perimeter, area × height, volume…), multiplied like the quantity and summed in the total rows. *Changed* and *By* say when the measurement was last changed (or made) and by whom. The *Input* column holds what was typed for a manual value (`3.2 × 4.5`), and each group with manual values has an "of which manual (N)" row under its total.

### Print to PDF

**Print to PDF** (File menu, the Output group of the Project tab, or **Ctrl+P**) saves the sheet shown as a one-page PDF: the drawing with the measurements drawn over it. Choose:

- **Paper** (A4 to A0, Letter, Tabloid) and **orientation**.
- **What to print**: what is shown now, the whole sheet (the objects on layers that are on), or where the measurements are. The drawing is fitted to the page and is never enlarged beyond its own scale.
- **Drawing**: in colour on white, or black and white. The measurements keep their group colours either way.
- **Labels with the values** (optionally **with group names**), as on the screen, and a **legend with totals**: each group drawn on the sheet with what it adds up to there. When the groups do not fit, the legend ends with "… and N more".

The measurements of the sheet are printed, the zone filter applied. The page also has a title block with the project, the drawing, the sheet and the date. The drawing stays vector, and its text stays text when the font source has a TrueType font for it (the font is embedded in the PDF); text no available font can write is printed as a picture. The first print in a session loads the print module, which takes a few seconds.

---

## 12. Workbook and reports

### Workbook

The workbook is a priced list of items: *Code*, *Description*, *Quantity*, *Unit*, *Rate* and *Amount* (quantity × rate). Its quantities come from the measurement groups and follow every change of the measurements, so the workbook is never out of date.

The **Drawing | Workbook** switch in the title bar (also **Workbook** on the Project tab) shows the workbook in place of the drawing and the bottom panel, so it has the whole working area; the trees on the left stay. Back to the drawing: **Drawing** on the switch, or anything that needs the drawing — opening a drawing or a sheet, starting a measuring tool, **Show on the drawing** for a group (also from a row's linked groups), going to measurements from the Check panel. The drawing stays open meanwhile, at the same place.

- **Row** adds a row after the selected one (Insert), **Sub-row** a row inside it. A row with sub-rows is a **heading**: its amount is the sum of its sub-rows. **Up**, **Down**, **Indent** and **Outdent** reorder the rows; **Delete** removes a row with its sub-rows. The ▾ next to a heading folds its sub-rows.
- **From groups** adds a row for every group that is not in the workbook yet, in two levels: a heading per top group folder and a row per group.
- **Drag groups from the tree** (one, several selected, or a folder with its groups): dropped onto a row, they are linked to it (not to a heading: link groups to its sub-rows); dropped onto free space, each becomes a new row, after the selected row and at its level.
- Select a row to edit it on the right: code, unit, description, quantity, rate, note, the **linked groups** (search by group or folder name) and **zones**. Double-click a cell of the table to change it in place; Enter keeps the change, Esc cancels it, Tab goes to the next cell.
- A **description** may have several lines (a specification of the item, up to 2000 characters): on the right, Enter starts a new line; in the table, Shift+Enter or Alt+Enter starts a new line and Enter keeps the text. The table shows every line; messages and lists name the row by its first line. In the Excel report the cell wraps.
- **Quantity.** Left empty, a row's quantity is the total of its linked groups (accepted measurements, with multipliers). With zones chosen, only measurements in those zones count (a category with no zone chosen counts whole). Linking groups of different units is allowed but marked as a warning. A formula in the quantity replaces the total; see [Formulas](#formulas).
- **Rate** is a number or a formula. **Currency** (a short text such as EUR) is shown next to rates and amounts; the total of the workbook is above the table.
- A row whose formula gives no value shows **#ERROR** in red, with the reason in its tooltip and in the editor, and the [Check](#check-panel) panel lists it.

### Formulas

Workbook quantities and rates, group formulas and variables accept formulas:

- numbers (a comma between digits is a decimal comma: `1,5`), `+ − * / ^`, brackets;
- functions `min`, `max`, `abs`, `sqrt`, `round`, `roundup`, `rounddown` (arguments separated by `;`) and `pi`;
- in a workbook row: what the linked groups measured — `qty` (their total), `n` (number of measurements), `perimeter`, `baseArea`, `wallArea`, `planArea`, `heightLength`, `volume` (see [Height, width and derived quantities](#height-width-and-derived-quantities));
- project **variables** by name;
- another group's quantity as `{Group name}` (the name must belong to one group only). A group named automatically, such as *Length 3*, is found by its name in any interface language, so a formula keeps working after the language is changed.

A formula that refers to itself through other formulas, divides by zero or uses an unknown name gives an error instead of a number.

**Variables** (workbook toolbar, Project tab) are named values used by formulas: a name, a number or a formula, a unit and a note — for example `thickness = 0,2` m or `steel = 7,85` kg/m.

**Group formula.** A group can work out its own quantity from what was measured: **Formula…** in the group's context menu (or Measure tab → **More**) — for example `qty * 7.85` with the unit *kg* gives the weight of steel measured as a length, `baseArea * 0.2` the volume of a screed. The window shows the result as you type. A group with a formula shows its result where its quantity is used: in workbook rows linked to it, in `{Group name}`, in the Excel report and in the quantities file; the measured total stays in the groups tree and the table.

### Check panel

The **Check** tab of the bottom panel lists what can make the quantities wrong, the errors first; the number on the tab counts errors and warnings. It finds:

- errors: formulas that give no value (variables, group formulas, workbook quantities and rates), measurements in a region that is not to scale, measurements broken by a revision;
- warnings: sheets whose scale was not checked, measurements not accepted after a revision, measurements without a zone of a required category, drawings whose file is not in this browser, workbook rows adding up groups of different units, workbook rows without a quantity, and — when some rows have a rate — rows with a quantity but no rate;
- notes: groups without measurements, groups that are not in the workbook, measurements left out of the totals.

Click an item to go to it: the measurements are shown on their sheet, the workbook opens with the row selected, a formula opens in its window.

The **Excel report** window says at the top how many errors and warnings the Check panel finds; **Look first** closes the window and opens the panel. The report can still be saved.

### Excel report

**Excel report** (Project tab, File menu, workbook toolbar) saves one report as an `.xlsx` file. Choose the report in its window; what you choose is remembered in the browser. Each report is a snapshot: its sheet starts with the project name and the date and time it was made.

- **Workbook** — the bill: code, description, quantity, unit, rate and amount, with the project name and date at the top. Amounts and heading sums are Excel formulas, so the sheet can be worked on further (a heading sums the rows under it with `SUBTOTAL`, which does not count the sums of the headings inside it). Options: how many **levels** to show (a heading at the last level shown carries its amount); **Rates and amounts** (off: quantities only, a bill for others to price); **Where the quantities come from** (the linked groups or the formula); **Notes**.
- **Quantities by groups** — every group under its folders with its quantity and unit (a group formula applied). Options: **Columns by zones** (a column per zone of the chosen category, plus measurements without a zone); **Measured in detail** (number of measurements, manual and not accepted parts, the part not in totals, heights and widths, derived quantities, the formula).
- **Measurements** — one row per measurement to check where the quantities come from: group, drawing, sheet, zones, quantity, unit, the revision of the drawing it was measured on (when the drawing has revisions), status (not accepted, not in totals), approval status, note and the measurement ID — paste IDs into **Go to measurement…** (Ctrl+G) to find them in the app. Options: **How measured** (method, input, measured value, multiplier, scale region, derived quantities); **Who and when**.

**Also add sheets**: **Drawings and revisions** (files, revisions, what changed) and **Variables**. Columns with nothing in them are left out. Numbers are written as numbers. For a complete machine-readable copy of the quantities use [Quantities (JSON)](#quantities-for-other-programs-json).

### Bill of quantities from Excel

When a client sends a bill of quantities as an Excel file, QuantLibre can fill its quantity column without changing anything else in it.

1. **BOQ from Excel** (Project tab, workbook toolbar) → **Open .xlsx…**. The file is kept with the project.
2. Choose the **sheet** and the columns of the **code**, **description** and **quantity** (they are guessed from the header row in English, Spanish or Russian).
3. Rows are linked automatically: the same code as a workbook row, else the same description as a workbook row or a group name. **Match** links the rows still free; for any row you can choose the workbook row or group it takes its quantity from, or none. The table shows what is in the file now and what will be written.
4. **Save filled** saves a copy named `<file> — QuantLibre.xlsx`: only the quantity cells of linked rows change, a cell holding an Excel formula is left as it is (the message lists such cells), and Excel recalculates the file when it opens it.

The links follow the project: when the quantities change, save the filled file again. **Remove** takes the file out of the project.

### Quantities for other programs (JSON)

**Quantities (JSON)** (Project tab, File menu) saves `<project>.quantities.json`: every group with its total, manual and not accepted parts, derived quantities and formula result; the workbook with quantities, rates and amounts; every measurement with its multiplier and quantity; drawings, zones and variables. Units are codes (`m`, `m2`, `m3`, `pcs`). The same file is put in every project package. The format of this file, of the project file and of the package is described by JSON Schemas in the repository (`docs/format/`, see [FORMAT.md](FORMAT.md)).

### Error log

What goes wrong — a file that cannot be imported, a drawing that cannot be opened, a save or an export that fails, a formula that stops giving a value — is kept in the **Error log** as well as said in the status bar. The status bar shows **Log: N** when there are entries you have not read; click it (or **Error log** on the Project tab or in the File menu) to read them, newest first, with the time, the project and the details. **Save as text** saves the log for a bug report; **Clear** empties it. The log is kept in this browser (the last 200 entries); the same message repeated within a minute is counted, not repeated.

---

## 13. Keyboard shortcuts

Press **?** in the application for the full list.

| Key | Action |
|---|---|
| M | Measure |
| N | Manual value |
| X | Cut-out |
| R | Room by click |
| D | Tape measure |
| F | Fit (show everything) |
| + / − | Zoom in / out |
| Z | Zoom window |
| P | Pan |
| L | Layers panel |
| F3 | Object snap on / off |
| F8 / F10 | Ortho / polar on / off |
| Ctrl+C / Ctrl+Shift+C | Copy the selected measurements / with a base point |
| Ctrl+V | Paste measurements |
| F2 | Rename (in trees); for a group, its properties window |
| Enter | Finish the line or close the outline; after typing coordinates, enter that point |
| Right click | Finish or close while measuring |
| Backspace | Remove the last point while measuring |
| Tab / Shift+Tab | Next / previous object or block level under the cursor |
| Space + drag | Pan while measuring |
| Esc | Cancel the tool or edit, close a panel |
| Delete | Delete the selected item or measurements |
| Ctrl+Z / Ctrl+Y | Undo / redo |
| Ctrl+S | Save the project to a file |
| Ctrl+P | Print the sheet to PDF |
| Ctrl+G | Go to a measurement by its ID |
| Ctrl+click, Shift+click | Multi-select in trees and the table |
| Ctrl+F1 | Collapse or expand the ribbon |
| ↑ / ↓, Home / End (trees) | Move the focus without opening anything |
| → / ← (trees) | Expand / collapse, or go to the child / parent |
| Space (trees) | Select the focused item (a drawing opens, a sheet is shown) |
| Enter (trees) | Open the drawing / show the group's measurements |
| ? | Show the shortcut list |

---

## 14. Limitations

- **DWG parsing speed.** DWG files are read by an open-source parser, which is slower than commercial engines on heavy files. DWG versions from R14 to 2018 are supported as far as the parser allows. Parsing runs in a Web Worker, but drawing a large sheet happens on the main thread, so the interface may briefly freeze.
- **Hidden browser tab.** Browsers slow down timers and animation in a hidden tab; opening a drawing can then take much longer. Keep the tab visible while a drawing opens.
- **Fonts.** Text fonts are downloaded on demand from the configured font repository; drawings are never sent. For a fully offline setup, use "Only fonts in this browser" or point the build at your own font location.
- **Hatches.** The area comes from the hatch itself. Its outline is its boundary; holes inside it become cut-outs of the measurement. A hatch made of separate parts is measured one part at a time: a click takes the part under the cursor (each part can be measured into the same group once), whose area is then computed from its boundary (arcs taken as short straight pieces), not read from the hatch. A hatch tilted out of the drawing plane, or one with a very large number of boundary points, is outlined by its bounding box. Used as a cut-out, a hatch cuts its whole outline, its holes included.
- **Sheets are in sheet units.** Measuring on a layout uses sheet units: inside a viewport region the viewport scale applies, elsewhere calibrate the sheet. Viewport regions are rectangles (a clipped viewport keeps its rectangular frame) and ignore a view twist.
- **Clipped blocks and references (XCLIP).** Only the part inside the clip boundary is shown, and only that part is picked, snapped to, counted (a block counts where its insertion point is), highlighted and used by Room by click: a line crossing the boundary is measured by object up to it (the piece under the cursor). A hatch or text crossing the boundary is taken whole. A clip that hides the inside of its boundary ("invert") is not always read correctly from the file.
- **Dynamic blocks.** "All such blocks" tells the states of a dynamic block apart by their anonymous blocks: two states that AutoCAD stores in the same anonymous block count as one. The family is known only when the drawing carries the dynamic-block data (most DWG files do).
- **Room by click** is experimental: it works on the lines visible on the screen, so layers that are not walls must be switched off (through a viewport, a layer frozen only in that viewport still counts as a wall); an opening wider than the gap leaves the room open; very large views lower the precision (zoom to the floor you measure).
- **Turning the view** works in quarter turns and not on paper sheets with viewports.
- **Several tabs** coordinate through the browser (Web Locks); in a browser without them every tab edits and the last one to save wins.
- **Revision comparison** matches objects by handle; a redrawn sheet and PDF pages are compared by content and place, which is slower and less exact (see Revisions).
- **Bills of quantities from Excel** must be `.xlsx` files (not `.xls`); quantities are written as values into the chosen column, and cells of that column holding formulas are left as they are.
- **Storage is per browser.** Projects live in the browser profile; use a [project package](#project-package-quantlibre) to move them between computers. Templates and the clipboard of measurements are per browser (the clipboard per tab) as well.
