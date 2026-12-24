import sharp from 'sharp';

/**
 * The size a thumbnail is kept under (KI-931): the platform refuses a custom thumbnail over 2 MB, and a 1280×720 PNG of
 * a painted scene can weigh more. The margin leaves room for how the platform counts the request.
 */
export const THUMBNAIL_MAX_BYTES = 1_900_000;

/** A thumbnail as it is stored and sent: its bytes, their type, and the file extension that goes with it. */
export interface ThumbnailFile {
  bytes: Uint8Array;
  mimeType: string;
  ext: string;
}

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

/**
 * A thumbnail the platform takes (KI-931). One within the limit goes as it is, byte for byte. A heavier one is encoded
 * again as a JPEG at quality 90, and at 80 when that is still too heavy (a 1280×720 JPEG at 80 is far under the limit).
 * `maxBytes` is for tests.
 */
export async function fitThumbnail(image: Uint8Array, mimeType: string = 'image/png', maxBytes: number = THUMBNAIL_MAX_BYTES): Promise<ThumbnailFile> {
  if (image.byteLength <= maxBytes) return { bytes: image, mimeType, ext: EXT[mimeType] ?? 'png' };
  let jpeg = await sharp(image).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
  if (jpeg.byteLength > maxBytes) jpeg = await sharp(image).jpeg({ quality: 80, mozjpeg: true }).toBuffer();
  return { bytes: new Uint8Array(jpeg), mimeType: 'image/jpeg', ext: 'jpg' };
}
