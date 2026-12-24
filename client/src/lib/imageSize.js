/**
 * ==========================================================================
 *  PICTURES AT THE SIZE THEY ARE SHOWN
 * ==========================================================================
 *
 * A product picture is stored as the seller uploaded it. Measured on the live
 * storefront, one card's picture was a 1.3 MB PNG drawn into a box a couple of
 * hundred pixels wide. Every card downloaded the whole file.
 *
 * Cloudinary resizes on delivery when the URL asks it to. `sizedImageUrl` adds
 * that request: at most N pixels wide (`c_limit`, so never enlarged and never
 * cropped), in the best format the browser accepts (`f_auto`), at Cloudinary's
 * automatic quality (`q_auto`). `imageSrcSet` lists a few such widths, and the
 * browser picks the one that fits the box (`sizes`) at the screen's pixel
 * density. The same picture measured at 640 pixels: 1.3 MB became about 20 KB.
 *
 * WHAT IS LEFT ALONE. Anything that is not a plain Cloudinary image-upload URL
 * comes back exactly as it was: another host, a relative path, a URL that
 * already carries a transformation or a signature, a query string. Leaving a
 * URL alone is always safe; the picture is only bigger.
 *
 * The same rules as the app (`mobile/src/lib/imageSize.ts`).
 */

const CLOUDINARY_UPLOAD = /^https:\/\/res\.cloudinary\.com\/([A-Za-z0-9_-]+)\/image\/upload\/(.+)$/;

/**
 * The first path segment after `/upload/` when it is a transformation or a
 * signature (`c_limit,w_480`, `f_auto`, `s--abc--`), and not a version (`v123`)
 * or a folder of the picture's own. A folder that happens to look like a
 * transformation is simply not resized: the safe direction.
 */
const TRANSFORMATION_SEGMENT = /^(s--[^/]*--|[a-z]{1,3}_[^/]*)$/;

/** Pixel widths a picture can be requested at. */
export const IMAGE_WIDTHS = Object.freeze([128, 256, 384, 512, 640, 768, 1024, 1280, 1600]);

/** Whether `url` is a picture this can resize. */
export function isResizable(url) {
  if (typeof url !== 'string' || url.length === 0) return false;
  if (url.includes('?') || url.includes('#')) return false;
  const match = CLOUDINARY_UPLOAD.exec(url);
  if (!match) return false;
  return !TRANSFORMATION_SEGMENT.test(match[2].split('/')[0]);
}

/** The picture at most `width` pixels wide, or the URL unchanged when it cannot be resized. */
export function sizedImageUrl(url, width) {
  if (!isResizable(url)) return url;
  const [, cloud, rest] = CLOUDINARY_UPLOAD.exec(url);
  return `https://res.cloudinary.com/${cloud}/image/upload/c_limit,w_${width},f_auto,q_auto/${rest}`;
}

/**
 * A `srcset` listing the picture at each width, or `undefined` when it cannot
 * be resized (the `<img>` then loads `src` exactly as before).
 */
export function imageSrcSet(url, widths = IMAGE_WIDTHS) {
  if (!isResizable(url)) return undefined;
  return widths.map((width) => `${sizedImageUrl(url, width)} ${width}w`).join(', ');
}

/**
 * What an `<img>` should carry for a picture: a resized `src` and `srcSet`
 * when it can be resized and has not failed, the original otherwise.
 * `fallbackWidth` is the `src` for the rare browser that ignores `srcset`.
 */
export function sizedImageProps(url, { sizes, failed = false, fallbackWidth = 640 } = {}) {
  if (failed || !isResizable(url)) return { src: url };
  return { src: sizedImageUrl(url, fallbackWidth), srcSet: imageSrcSet(url), sizes };
}
