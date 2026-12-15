// QuantLibre: one-call page extraction for the WebAssembly build of PDFium.
// Added to PDFium as fpdfsdk/ql_extract.cpp; no PDFium file is changed (only fpdfsdk/BUILD.gn lists the file).
//
// FPDF_QL_ExtractPage walks the page object tree (paths, text, images, shadings, form XObjects, nested forms)
// and then the normal appearance of every visible annotation, and writes one little-endian buffer of 32-bit
// words (floats and integers share the words; read it through Uint32Array and Float32Array views of the same
// memory). Coordinates are those of the page as shown: PDF points, origin at the lower left corner of the crop
// box, y up, /Rotate applied; every form, path and text matrix is applied. Strings and tables go to a JSON
// string (UTF-8).
//
// Buffer (version 2): header [0x47504C51 'QLPG', 2, page width f32, page height f32], then records.
//   PATH    [1, n, flags, strokeRGBA, fillRGBA, lineWidth f32, layer, clip, form, dash, paint]
//           n*(x f32, y f32), types: ceil(n/4) words, one byte per point: 0 line, 1 bezier (cubic, 3 points),
//           2 move, |4 closes the figure
//           flags: 1 stroke, 2 fill even-odd, 4 fill winding, 8 fill is a pattern, 16 stroke is a pattern,
//                  32 fill alpha < 1, 64 stroke alpha < 1
//   TEXT    [2, n, layer, clip, form, fillRGBA, font, renderMode, size f32, a b c d e f f32, endX f32, endY f32]
//           n*(unicode, x f32, y f32): the origin of each character; (endX, endY) is where the run ends.
//           unicode 0 = none, 0xFFFFFFFE = more than one code point (json.multi, in order),
//           bit 30 set = recovered through the embedded font program's Unicode cmap (glyph -> Unicode),
//           bit 31 set = no Unicode at all: the low bits are the raw character code
//   IMAGE   [3, layer, clip, form, index, a b c d e f f32]   unit square -> page; index for FPDF_QL_GetImageObject
//   SHADING [4, layer, clip, form, paint, left, bottom, right, top f32]
//   FORM    [5, xobject object number, instance, layer, clip, a b c d e f f32]  begins a form; [6] ends it
//   CLIP    [7, id, parent, nPaths, nTexts] nPaths*([fillType, n] n*(x, y) types)  written before first use;
//           an object is inside clip `id` and all its parents (form object clips)
// layer, clip, form, dash, font, paint: 0 = none, else 1-based (layer, font, dash, paint index the JSON tables;
// form is the instance number of the enclosing FORM record). Annotation appearances come last, each on the
// layer of its /OC or on a layer of type "Annot" named by its subtype.
#ifndef PUBLIC_QL_EXTRACT_H_
#define PUBLIC_QL_EXTRACT_H_

#include "fpdfview.h"

#ifdef __cplusplus
extern "C" {
#endif

// Extracts the page; returns the buffer length in 32-bit words (0 on failure). The buffer, the JSON and the
// image objects stay valid until the next call or FPDF_QL_Release; call FPDF_QL_Release before closing the page.
// flags: 1 = leave out annotations.
FPDF_EXPORT int FPDF_CALLCONV FPDF_QL_ExtractPage(FPDF_PAGE page, int flags);
FPDF_EXPORT const unsigned int* FPDF_CALLCONV FPDF_QL_GetBuffer();
// {"layers":[...], "fonts":[...], "dashes":[...], "paints":[...], "vp":..., "multi":[...], "stats":{...}}
FPDF_EXPORT const char* FPDF_CALLCONV FPDF_QL_GetJson();
// The image object of IMAGE record `index` (for FPDFImageObj_GetBitmap and the like).
FPDF_EXPORT FPDF_PAGEOBJECT FPDF_CALLCONV FPDF_QL_GetImageObject(int index);
// The picture of IMAGE record `index` decoded with its mask (soft mask, stencil mask, colour key) as BGRA
// (FPDF bitmap format 4); a stencil (/ImageMask true) as BGRA in the object's fill colour, transparent where it
// does not paint; without a mask in the formats FPDFImageObj_GetBitmap gives. Null when it cannot be decoded, or —
// without unpacking any pixels, *too_big = 1 — when the picture or its mask has more than `max_pixels` pixels, by
// its dictionary or by the size a JPEG states in its own header. The caller destroys the bitmap
// (FPDFBitmap_Destroy).
FPDF_EXPORT FPDF_BITMAP FPDF_CALLCONV FPDF_QL_GetImageBitmap(int index, int max_pixels, int* too_big);
// Document-level: {"pages": n, "ocProperties": ..., "ocgs": {"objnum": "name"}}
FPDF_EXPORT const char* FPDF_CALLCONV FPDF_QL_GetDocumentJson(FPDF_DOCUMENT document);
FPDF_EXPORT void FPDF_CALLCONV FPDF_QL_Release();

#ifdef __cplusplus
}
#endif

#endif  // PUBLIC_QL_EXTRACT_H_
