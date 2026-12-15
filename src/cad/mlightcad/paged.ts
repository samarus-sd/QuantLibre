// Pictures (PNG, JPEG) shown in place of a drawing: one raster image in the model space of an empty document.
// A PDF page is put into such a document by pdfImport.ts.
import { type AcDbDatabase, AcDbRasterImage, AcDbRasterImageDef, AcGePoint2d, AcGePoint3d } from '@mlightcad/data-model'

import { DEFAULT_IMAGE_DPI, imageDpi, imageHeader, shownImageSize } from '../../core/fileKinds'
import { CadError } from '../engine'

/** An empty drawing in millimetres (INSUNITS 4): the base a PDF page or a picture is put into. */
export const EMPTY_DXF = ['0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1027', '9', '$INSUNITS', '70', '4', '9', '$MEASUREMENT', '70', '1', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES', '0', 'ENDSEC', '0', 'EOF', ''].join('\n')

/** Longest side of a picture given to the view; a larger one is scaled down (its size on the sheet stays). */
const MAX_IMAGE_SIDE = 8192
/** Most pixels of a picture decoded (an A0 scan at 300 dpi is 140 million): a larger one is refused before it is. */
export const MAX_IMAGE_PIXELS = 150e6

/**
 * Put a picture (PNG, JPEG) into model space as one raster image: lower left corner at the origin, its size in
 * millimetres by the resolution the file states (96 dpi if none). A picture larger than the view can take is
 * scaled down for display only. Returns the resolution used.
 */
export async function addPicture(db: AcDbDatabase, name: string, data: ArrayBuffer): Promise<{ dpi: number; stated: boolean; width: number; height: number }> {
  const bytes = new Uint8Array(data)
  const head = imageHeader(bytes)
  if (!head) throw new CadError('pictureInvalid')
  // the size it claims, before anything is decoded: a small file may claim billions of pixels
  const claimed = shownImageSize(head)
  const pixels = claimed.width * claimed.height
  if (pixels > MAX_IMAGE_PIXELS) throw new CadError('pictureTooLarge', { megapixels: Math.round(pixels / 1e6), max: MAX_IMAGE_PIXELS / 1e6 })
  const stated = imageDpi(bytes)
  const dpi = stated ?? DEFAULT_IMAGE_DPI
  const type = bytes[0] === 0x89 ? 'image/png' : 'image/jpeg'
  let blob = new Blob([data], { type })
  let bmp: ImageBitmap
  try {
    // applies the EXIF orientation (the default)
    bmp = await createImageBitmap(blob)
  } catch (e) {
    throw new CadError('pictureInvalid', {}, { cause: e })
  }
  const width = bmp.width
  const height = bmp.height
  let px = { w: width, h: height }
  try {
    const k = Math.min(1, MAX_IMAGE_SIDE / Math.max(bmp.width, bmp.height))
    // redraw a turned photo upright (the view may ignore EXIF) and scale down a large picture
    if (k < 1 || head.orientation !== 1) {
      const c = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k)))
      c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height)
      blob = await c.convertToBlob(type === 'image/jpeg' ? { type, quality: 0.92 } : { type })
      px = { w: c.width, h: c.height }
    }
  } finally {
    bmp.close()
  }
  const mm = 25.4 / dpi
  const fileName = name.replace(/[^\w.\- ]/g, '_').slice(0, 120) || 'picture'
  const def = new AcDbRasterImageDef()
  def.sourceFileName = fileName
  def.imageSize = new AcGePoint2d(px.w, px.h)
  def.isLoaded = true
  db.objects.imageDefinition.setAt(fileName, def)
  const img = new AcDbRasterImage()
  img.position = new AcGePoint3d(0, 0, 0)
  img.width = width * mm
  img.height = height * mm
  img.imageSize = new AcGePoint2d(px.w, px.h)
  img.image = blob
  img.imageDefId = def.objectId
  db.tables.blockTable.modelSpace.appendEntity(img)
  return { dpi, stated: stated !== undefined, width: width * mm, height: height * mm }
}
