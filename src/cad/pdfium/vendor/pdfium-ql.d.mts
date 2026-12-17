// Our PDFium build (pdfium-ql.mjs: an Emscripten ES module factory). Only what the app calls is exported.
export interface PdfiumModule {
  HEAPU8: Uint8Array
  UTF8ToString(ptr: number): string
  UTF16ToString(ptr: number): string
  _malloc(size: number): number
  _free(ptr: number): void
  _FPDF_InitLibrary(): void
  _FPDF_LoadMemDocument(data: number, size: number, password: number): number
  _FPDF_CloseDocument(doc: number): void
  _FPDF_GetLastError(): number
  _FPDF_GetPageCount(doc: number): number
  _FPDF_GetPageLabel(doc: number, index: number, buffer: number, length: number): number
  _FPDF_LoadPage(doc: number, index: number): number
  _FPDF_ClosePage(page: number): void
  _FPDF_QL_ExtractPage(page: number, flags: number): number
  _FPDF_QL_GetBuffer(): number
  _FPDF_QL_GetJson(): number
  _FPDF_QL_GetImageBitmap(index: number, maxPixels: number, tooBig: number): number
  _FPDF_QL_GetDocumentJson(doc: number): number
  _FPDF_QL_Release(): void
  _FPDFBitmap_GetWidth(bitmap: number): number
  _FPDFBitmap_GetHeight(bitmap: number): number
  _FPDFBitmap_GetStride(bitmap: number): number
  _FPDFBitmap_GetFormat(bitmap: number): number
  _FPDFBitmap_GetBuffer(bitmap: number): number
  _FPDFBitmap_Destroy(bitmap: number): void
  _FPDF_GetPageWidthF(page: number): number
  _FPDF_GetPageHeightF(page: number): number
  _FPDFBitmap_Create(width: number, height: number, alpha: number): number
  _FPDFBitmap_FillRect(bitmap: number, left: number, top: number, width: number, height: number, color: number): number
  _FPDF_RenderPageBitmap(bitmap: number, page: number, startX: number, startY: number, sizeX: number, sizeY: number, rotate: number, flags: number): void
}

export default function createPdfium(options?: { wasmBinary?: ArrayBuffer | Uint8Array; locateFile?: (path: string, dir: string) => string }): Promise<PdfiumModule>
