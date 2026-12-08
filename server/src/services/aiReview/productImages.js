import cloudinary from '../../config/cloudinary.js';
import env from '../../config/env.js';
import { FOLDERS, isAssetInFolder } from '../../config/storage.js';
import { detectImageType } from '../../middleware/upload.js';
import { AI_IMAGE_OUTCOMES, AI_REVIEW_IMAGE_CAP, AI_REVIEW_IMAGE_LIMITS } from '../../constants/aiReview.js';

/**
 * ==========================================================================
 *  PRODUCT IMAGES FOR AN AI REVIEW — fetched safely, sent as plain JPEG
 * ==========================================================================
 *
 * WHERE AN IMAGE COMES FROM. Never from `media.url`. The server builds a
 * Cloudinary DELIVERY URL from the asset's stored `publicId` — and only for an
 * id inside the product-media folder (`isAssetInFolder`), so a private folder
 * (seller documents, verification, contracts) can never be reached through
 * here. The URL that comes out is checked again before it is fetched: https,
 * exactly `res.cloudinary.com`, exactly this cloud's `/image/upload/` path,
 * ending in that id. Redirects are refused. Nothing a seller typed is a URL
 * this module will fetch.
 *
 * WHAT IS FETCHED. Cloudinary is asked for a JPEG of at most 1024px a side
 * (`c_limit`, `f_jpg`): whatever format was uploaded comes back as one
 * format, small, and with its metadata dropped by the transformation. The
 * bytes are then checked here anyway — status, type, the JPEG signature, the
 * structure and the dimensions — under a byte cap read from the stream (a
 * Content-Length is not trusted), and the EXIF/XMP, IPTC and comment segments
 * are removed a second time.
 *
 * WHAT IS KEPT. Nothing. The bytes live for one review request, in memory.
 * They, their URLs and their ids are never logged, stored or audited; a
 * failure is an outcome code against the image's position.
 */

/** JPEG markers carrying a frame header (SOFn): the image's dimensions. */
const SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
/** Segments removed before sending: APP1 (EXIF/XMP), APP13 (IPTC), COM (comments). */
const STRIPPED_MARKERS = new Set([0xe1, 0xed, 0xfe]);
const SOS = 0xda;
const EOI = 0xd9;

/** Delivery transformation: bounded size, one format, Cloudinary-side quality. */
const DELIVERY_TRANSFORMATION = Object.freeze([
  { width: AI_REVIEW_IMAGE_LIMITS.maxDimension, height: AI_REVIEW_IMAGE_LIMITS.maxDimension, crop: 'limit' },
  { fetch_format: 'jpg', quality: 'auto:good' },
]);

/** A product's IMAGE assets, in display order. Every one of them is "eligible" for review. */
export function eligibleImages(product) {
  const doc = typeof product?.toObject === 'function' ? product.toObject() : product;
  return (doc?.media ?? [])
    .map((asset, order) => ({ asset, order }))
    .filter(({ asset }) => asset?.kind === 'IMAGE')
    .sort((a, b) => (a.asset.position ?? 0) - (b.asset.position ?? 0) || a.order - b.order)
    .map(({ asset }, index) => ({ position: Number.isInteger(asset.position) ? asset.position : index, publicId: asset.publicId ?? null }));
}

/**
 * Whether delivery URLs can be built at all: the cloud name, and — when URLs
 * must be signed — the key and secret to sign them with. The SDK would
 * otherwise "sign" with an empty secret, producing a URL Cloudinary refuses;
 * fail closed instead (boot already refuses that configuration).
 */
export function deliveryConfigured() {
  if (!env.CLOUDINARY_CLOUD_NAME) return false;
  if (env.AI_REVIEW_IMAGE_SIGNED_URLS && !(env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET)) return false;
  return true;
}

/**
 * The delivery URL for a product image, or null when the id is not a product
 * image's. Signed only when the account requires it (Strict Transformations).
 */
export function deliveryUrlFor(publicId) {
  if (!deliveryConfigured() || !isAssetInFolder(publicId, FOLDERS.PRODUCT_MEDIA)) return null;
  const options = {
    cloud_name: env.CLOUDINARY_CLOUD_NAME,
    type: 'upload',
    resource_type: 'image',
    secure: true,
    urlAnalytics: false,
    transformation: DELIVERY_TRANSFORMATION.map((step) => ({ ...step })),
  };
  if (env.AI_REVIEW_IMAGE_SIGNED_URLS) {
    Object.assign(options, { sign_url: true, api_key: env.CLOUDINARY_API_KEY, api_secret: env.CLOUDINARY_API_SECRET });
  }
  const url = cloudinary.url(publicId, options);
  return isAllowedDeliveryUrl(url, publicId) ? url : null;
}

/**
 * The URL is exactly a delivery of THIS public id from THIS cloud — nothing
 * else passes. Optional parts allowed between the fixed prefix and the id: a
 * signature, transformation steps, a version.
 */
export function isAllowedDeliveryUrl(url, publicId) {
  if (typeof url !== 'string' || typeof publicId !== 'string' || !env.CLOUDINARY_CLOUD_NAME) return false;
  // Checked on the raw string too: URL parsing quietly resolves "..", "." and
  // "\" segments, so a URL must already be in its one canonical form.
  if (/\.\.|\\|\/\.\/|%2e|%2f|%5c/i.test(url)) return false;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.href !== url) return false;
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'res.cloudinary.com') return false;
  if (parsed.port || parsed.username || parsed.password || parsed.search || parsed.hash) return false;

  const prefix = `/${env.CLOUDINARY_CLOUD_NAME}/image/upload/`;
  const suffix = `/${publicId}`;
  const path = parsed.pathname;
  if (!path.startsWith(prefix) || !path.endsWith(suffix) || path.includes('..') || path.includes('//')) return false;

  const middle = path.slice(prefix.length - 1, path.length - suffix.length + 1);
  // e.g. "/s--AbC123xy--/c_limit,h_1024,w_1024/f_jpg,q_auto:good/v1/"
  return /^\/(s--[A-Za-z0-9_-]{8,32}--\/)?([a-z0-9_,:.]+\/)*(v\d+\/)?$/.test(middle);
}

/**
 * The end of a scan's entropy-coded data: the index of the next real marker
 * (an 0xFF not followed by 0x00 stuffing or a restart marker), or -1.
 */
function endOfScan(buffer, from) {
  for (let index = from; index < buffer.length - 1; index += 1) {
    if (buffer[index] !== 0xff) continue;
    const next = buffer[index + 1];
    if (next === 0x00 || (next >= 0xd0 && next <= 0xd7) || next === 0xff) continue;
    return index;
  }
  return -1;
}

/**
 * Read a JPEG's whole structure — every segment and every scan, to its end
 * marker — giving its dimensions and a copy without metadata. APP1
 * (EXIF/XMP), APP13 (IPTC) and comments are removed WHEREVER they appear,
 * including between the scans of a progressive JPEG; anything after the end
 * marker is dropped. A file with no end marker is truncated, and refused.
 * Returns `{ ok: false, outcome }` for anything that is not a well-formed
 * JPEG within the size bounds.
 */
export function inspectJpeg(buffer) {
  const unsupported = { ok: false, outcome: AI_IMAGE_OUTCOMES.UNSUPPORTED };
  if (!Buffer.isBuffer(buffer) || buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return unsupported;

  const parts = [buffer.subarray(0, 2)];
  let width = null;
  let height = null;
  let scans = 0;
  let ended = false;
  let index = 2;

  while (index < buffer.length) {
    if (buffer[index] !== 0xff) return unsupported;
    while (index < buffer.length && buffer[index] === 0xff) index += 1; // fill bytes
    if (index >= buffer.length) return unsupported;
    const marker = buffer[index];
    index += 1;

    if (marker === EOI) {
      if (scans === 0) return unsupported; // an image with no scan
      parts.push(Buffer.from([0xff, EOI]));
      ended = true;
      break; // anything after the end marker is not part of the image
    }
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      parts.push(Buffer.from([0xff, marker]));
      continue;
    }
    if (index + 2 > buffer.length) return unsupported;
    const length = buffer.readUInt16BE(index);
    if (length < 2 || index + length > buffer.length) return unsupported;

    if (SOF_MARKERS.has(marker)) {
      if (length < 8) return unsupported;
      height = buffer.readUInt16BE(index + 3);
      width = buffer.readUInt16BE(index + 5);
    }

    if (marker === SOS) {
      if (width === null || height === null) return unsupported; // a scan before any frame header
      const next = endOfScan(buffer, index + length);
      if (next === -1) return unsupported; // the scan never ends: truncated
      parts.push(Buffer.from([0xff, marker]), buffer.subarray(index, next));
      scans += 1;
      index = next;
      continue;
    }

    if (!STRIPPED_MARKERS.has(marker)) parts.push(Buffer.from([0xff, marker]), buffer.subarray(index, index + length));
    index += length;
  }

  if (!ended || width === null || height === null) return unsupported;
  const { minDimension, maxDimension } = AI_REVIEW_IMAGE_LIMITS;
  if (width < minDimension || height < minDimension) return unsupported;
  if (width > maxDimension || height > maxDimension) return { ok: false, outcome: AI_IMAGE_OUTCOMES.TOO_LARGE };

  return { ok: true, width, height, data: Buffer.concat(parts) };
}

class TooLarge extends Error {}

/**
 * Read a response body from the stream, stopping as soon as it passes
 * `maxBytes`. No body at all reads as empty — "not an image", not "too large".
 */
async function readCapped(response, maxBytes) {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader?.();
  if (!reader) return Buffer.alloc(0);
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new TooLarge('over the byte limit');
    }
    chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
  }
  return Buffer.concat(chunks);
}

/**
 * One signal that aborts when either does. `AbortSignal.any` where the runtime
 * has it (Node 20.3+); otherwise the same, by hand (`engines` allows 20.0).
 */
function combineSignals(first, second) {
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([first, second]);
  const controller = new AbortController();
  for (const signal of [first, second]) {
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true });
  }
  return controller.signal;
}

const TRANSIENT_STATUSES = new Set([408, 429]);
const failed = (outcome, transient = false) => ({ ok: false, outcome, transient });

/** Fetch and check one image. Never throws. */
async function fetchOne(publicId, signal) {
  const url = deliveryUrlFor(publicId);
  if (!url) return failed(AI_IMAGE_OUTCOMES.NOT_IN_PRODUCT_FOLDER);

  const perImage = AbortSignal.timeout(AI_REVIEW_IMAGE_LIMITS.fetchTimeoutPerImageMs);
  const combined = combineSignals(signal, perImage);

  let response;
  try {
    response = await globalThis.fetch(url, {
      method: 'GET',
      headers: { Accept: 'image/jpeg' },
      redirect: 'error',
      signal: combined,
    });
  } catch {
    // A timeout, a network failure or a refused redirect: it may pass.
    return failed(AI_IMAGE_OUTCOMES.FETCH_FAILED, true);
  }

  if (response.status !== 200) {
    await response.body?.cancel?.().catch(() => {});
    const transient = response.status >= 500 || TRANSIENT_STATUSES.has(response.status);
    return failed(AI_IMAGE_OUTCOMES.FETCH_FAILED, transient);
  }

  const type = String(response.headers?.get?.('content-type') ?? '').toLowerCase();
  if (!type.startsWith('image/jpeg')) {
    await response.body?.cancel?.().catch(() => {});
    return failed(AI_IMAGE_OUTCOMES.UNSUPPORTED);
  }

  // Announced as too large: refused before a byte is read. (A smaller or absent
  // Content-Length is not trusted — the stream is capped below either way.)
  const announced = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(announced) && announced > AI_REVIEW_IMAGE_LIMITS.maxBytesPerImage) {
    await response.body?.cancel?.().catch(() => {});
    return failed(AI_IMAGE_OUTCOMES.TOO_LARGE);
  }

  let bytes;
  try {
    bytes = await readCapped(response, AI_REVIEW_IMAGE_LIMITS.maxBytesPerImage);
  } catch (error) {
    if (error instanceof TooLarge) return failed(AI_IMAGE_OUTCOMES.TOO_LARGE);
    return failed(AI_IMAGE_OUTCOMES.FETCH_FAILED, true); // the body stopped arriving
  }

  if (detectImageType(bytes) !== 'image/jpeg') return failed(AI_IMAGE_OUTCOMES.UNSUPPORTED);
  const jpeg = inspectJpeg(bytes);
  if (!jpeg.ok) return failed(jpeg.outcome);
  return { ok: true, data: jpeg.data, received: bytes.length };
}

/**
 * The internal outcome of an image that was fetched and will be SENT — not
 * yet checked. Only the worker, once the provider has answered for it, turns
 * it into CHECKED; it is not a value the review model accepts, so it cannot
 * be stored by mistake.
 */
export const FETCHED = 'FETCHED';

/**
 * The images for one review.
 *
 * Up to `maxImages` (never more than 4) of the product's images, in display
 * order, are fetched in parallel under one overall time limit; the rest are
 * NOT_SENT. Returns, per image, its position and outcome; the usable ones as
 * base64 in the order they will be sent; and whether any failure may pass on
 * a later attempt.
 */
export async function collectReviewImages(product, { maxImages = AI_REVIEW_IMAGE_CAP } = {}) {
  const all = eligibleImages(product);
  const limit = Math.max(0, Math.min(maxImages, AI_REVIEW_IMAGE_CAP));
  const candidates = all.slice(0, limit);

  const overall = new AbortController();
  const timer = setTimeout(() => overall.abort(), AI_REVIEW_IMAGE_LIMITS.fetchTimeoutTotalMs);
  let results;
  try {
    results = await Promise.all(candidates.map((image) => fetchOne(image.publicId, overall.signal)));
  } finally {
    clearTimeout(timer);
  }

  // The total byte limit — on what was actually received — applied in display order.
  let total = 0;
  const entries = candidates.map((image, index) => {
    const result = results[index];
    if (result.ok) {
      total += result.received;
      if (total > AI_REVIEW_IMAGE_LIMITS.maxBytesTotal) {
        return { position: image.position, outcome: AI_IMAGE_OUTCOMES.TOO_LARGE, transient: false };
      }
      return { position: image.position, outcome: FETCHED, transient: false, data: result.data };
    }
    return { position: image.position, outcome: result.outcome, transient: result.transient };
  });

  for (const image of all.slice(limit)) {
    entries.push({ position: image.position, outcome: AI_IMAGE_OUTCOMES.NOT_SENT, transient: false });
  }

  const sendable = entries.filter((entry) => entry.data);
  return {
    eligible: all.length,
    entries: entries.map(({ data, ...entry }) => entry),
    images: sendable.map((entry) => ({ position: entry.position, mimeType: 'image/jpeg', data: entry.data.toString('base64') })),
    transientFailure: entries.some((entry) => entry.transient),
  };
}

export default { eligibleImages, deliveryConfigured, deliveryUrlFor, isAllowedDeliveryUrl, inspectJpeg, collectReviewImages };
