/**
 * ==========================================================================
 *  PICTURES AT THE SIZE THEY ARE SHOWN
 * ==========================================================================
 *
 * A product picture is stored as the seller uploaded it: measured on the live
 * Home screen, a single card's picture was a 1.3 MB PNG, drawn into a box
 * about 180 points wide. Every card downloaded and decoded the whole file.
 *
 * Cloudinary resizes on delivery when the URL asks it to. `sizedImageUrl`
 * adds that request — at most N pixels wide (`c_limit`: never enlarged, never
 * cropped), in the best format the phone accepts (`f_auto`), at Cloudinary's
 * automatic quality (`q_auto`). The same picture, measured: 1.3 MB became
 * 9.5 KB at 480 pixels.
 *
 * WHAT IS LEFT ALONE. Anything that is not a plain Cloudinary image-upload URL
 * is returned exactly as it came: another host, a URL that already carries a
 * transformation or a signature, a query string. Leaving a URL alone is
 * always safe; it is only bigger.
 *
 * WHY BUCKETS. Widths are rounded UP to a few fixed sizes, so a picture shown
 * in two slightly different boxes is one download and one cache entry, and
 * Cloudinary creates few derived copies.
 */

const CLOUDINARY_UPLOAD = /^https:\/\/res\.cloudinary\.com\/([A-Za-z0-9_-]+)\/image\/upload\/(.+)$/;

/**
 * The first path segment after `/upload/` when it is a transformation or a
 * signature (`c_limit,w_480`, `f_auto`, `s--abc--`) — not a version (`v123`)
 * or a folder of the picture's own name. A folder that happens to look like a
 * transformation is simply not resized: the safe direction.
 */
const TRANSFORMATION_SEGMENT = /^(s--[^/]*--|[a-z]{1,3}_[^/]*)$/;

/** Pixel widths a picture is requested at. */
export const IMAGE_WIDTH_BUCKETS = [128, 256, 384, 512, 640, 768, 1024, 1280, 1600] as const;

/** The smallest bucket at least `pixels` wide; the largest when nothing is. */
export function bucketWidth(pixels: number): number {
  const wanted = Number.isFinite(pixels) && pixels > 0 ? Math.ceil(pixels) : IMAGE_WIDTH_BUCKETS[0];
  return IMAGE_WIDTH_BUCKETS.find((bucket) => bucket >= wanted) ?? IMAGE_WIDTH_BUCKETS[IMAGE_WIDTH_BUCKETS.length - 1];
}

/**
 * The picture at `pixelWidth` pixels wide, or the URL unchanged when it is not
 * one this can resize. `null` and `undefined` pass through.
 */
export function sizedImageUrl<T extends string | null | undefined>(url: T, pixelWidth: number): T | string {
  if (typeof url !== 'string' || url.length === 0) return url;
  if (url.includes('?') || url.includes('#')) return url;

  const match = CLOUDINARY_UPLOAD.exec(url);
  if (!match) return url;

  const [, cloud, rest] = match;
  const firstSegment = rest.split('/')[0];
  if (TRANSFORMATION_SEGMENT.test(firstSegment)) return url;

  return `https://res.cloudinary.com/${cloud}/image/upload/c_limit,w_${bucketWidth(pixelWidth)},f_auto,q_auto/${rest}`;
}
