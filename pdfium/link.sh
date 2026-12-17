#!/bin/bash -eu
# Links libpdfium.a into two ES module factories (createPdfium), run by build.sh:
#   src/cad/pdfium/vendor/pdfium-ql.{mjs,wasm}  the application's: only the functions the worker calls, -Oz,
#                                                web and worker
#   pdfium/out/pdfium-ql-full.{mjs,wasm}         every FPDF*/FSDK*/FORM* function, -O2, also for Node (tests,
#                                                experiments); not part of the application
LIB="$1"
APP=_FPDF_InitLibrary,_FPDF_LoadMemDocument,_FPDF_CloseDocument,_FPDF_GetPageCount,_FPDF_GetPageLabel,_FPDF_LoadPage,_FPDF_ClosePage,_FPDF_GetLastError
APP=$APP,_FPDF_QL_ExtractPage,_FPDF_QL_GetBuffer,_FPDF_QL_GetJson,_FPDF_QL_GetImageBitmap,_FPDF_QL_GetDocumentJson,_FPDF_QL_Release
APP=$APP,_FPDFBitmap_GetWidth,_FPDFBitmap_GetHeight,_FPDFBitmap_GetStride
APP=$APP,_FPDFBitmap_GetFormat,_FPDFBitmap_GetBuffer,_FPDFBitmap_Destroy,_malloc,_free
# a page drawn as a picture (the preview of a print blank)
APP=$APP,_FPDF_GetPageWidthF,_FPDF_GetPageHeightF,_FPDFBitmap_Create,_FPDFBitmap_FillRect,_FPDF_RenderPageBitmap
COMMON=(-s WASM=1 -s MODULARIZE=1 -s EXPORT_ES6=1 -s EXPORT_NAME=createPdfium
  -s ALLOW_MEMORY_GROWTH=1 -s ALLOW_TABLE_GROWTH=1 -s LLD_REPORT_UNDEFINED -s INCOMING_MODULE_JS_API=wasmBinary,locateFile
  -s EXPORTED_RUNTIME_METHODS=HEAPU8,UTF8ToString,UTF16ToString)
VENDOR=/host/src/cad/pdfium/vendor
OUT=/host/pdfium/out
mkdir -p "$VENDOR" "$OUT"
time em++ -Oz --no-entry "$LIB" -o "$VENDOR/pdfium-ql.mjs" "${COMMON[@]}" -s ENVIRONMENT=web,worker -s EXPORTED_FUNCTIONS="$APP"
FULL=$(llvm-nm "$LIB" --format=just-symbols | grep '^FPDF\|^FSDK\|^FORM' | sort -u | sed 's/^/_/' | paste -sd , -)
[ -n "$FULL" ]
time em++ -O2 --no-entry "$LIB" -o "$OUT/pdfium-ql-full.mjs" "${COMMON[@]}" -s ENVIRONMENT=web,worker,node -s EXPORTED_FUNCTIONS="$FULL,_free,_malloc"
ls -la "$VENDOR" "$OUT"
