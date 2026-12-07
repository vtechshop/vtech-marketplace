import cloudinary, { isCloudinaryConfigured } from '../config/cloudinary.js';
import { FOLDERS, isAssetInFolder, signPrivateUrl } from '../config/storage.js';
import { inspectEmbeddableImage } from '../utils/embeddableImage.js';
import logger from '../config/logger.js';

/**
 * ==========================================================================
 *  THE IMAGES AN INVOICE PDF DRAWS — its seller's logo and signature
 * ==========================================================================
 *
 * An invoice keeps the storage handles of the logo and signature it was issued
 * with (`sellerSnapshot.logo` / `.signature`); this fetches those files so the
 * PDF can embed them. The PDF renderer itself reads nothing but what it is
 * handed, which keeps it a pure function of the invoice and these bytes.
 *
 * NOTHING HERE CAN STOP AN INVOICE. A file that cannot be reached in time, is
 * too large, or is not a PNG or JPEG is left out and the invoice is drawn
 * without it. Only a handle inside its own billing folder is ever fetched —
 * the logo from the public folder, the signature through a short-lived signed
 * link to the private one — never a URL taken from the record or a request.
 */

const MB = 1024 * 1024;
export const IMAGE_LIMITS = Object.freeze({ logo: 2 * MB, signature: 1 * MB });
export const FETCH_TIMEOUT_MS = 3000;

function logoUrl(image) {
  if (!image?.publicId || !isCloudinaryConfigured()) return null;
  if (!isAssetInFolder(image.publicId, FOLDERS.SELLER_PUBLIC)) return null;
  return cloudinary.url(image.publicId, {
    secure: true,
    resource_type: 'image',
    type: 'upload',
    ...(image.format ? { format: image.format } : {}),
  });
}

function signatureUrl(image) {
  if (!image?.publicId || !isCloudinaryConfigured()) return null;
  if (!isAssetInFolder(image.publicId, FOLDERS.SELLER_SIGNATURES)) return null;
  try {
    return signPrivateUrl(image.publicId, { format: image.format ?? null, ttlSeconds: 60 });
  } catch {
    return null;
  }
}

/**
 * One image's bytes, or null. Exported for its tests: the limits and the
 * graceful failures are the point of it.
 */
export async function fetchInvoiceImage(url, { kind, maxBytes, fetchImpl = globalThis.fetch, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  if (!url || typeof fetchImpl !== 'function') return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { signal: controller.signal, redirect: 'error' });
    if (!response?.ok) return null;

    const declared = Number(response.headers?.get?.('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) return null;

    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length === 0 || buffer.length > maxBytes) return null;
    // Whole and well-formed, or not at all: the PDF library trusts what it is given.
    if (!inspectEmbeddableImage(buffer)) return null;
    return buffer;
  } catch (error) {
    logger.warn('An invoice image could not be loaded; the invoice is drawn without it', {
      kind,
      message: error?.name === 'AbortError' ? 'timed out' : error?.message,
    });
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The logo and signature bytes for one stored invoice. Either may be null. */
export async function loadInvoiceImages(invoice, { fetchImpl } = {}) {
  const snapshot = invoice?.sellerSnapshot ?? {};
  const [logo, signature] = await Promise.all([
    fetchInvoiceImage(logoUrl(snapshot.logo), { kind: 'logo', maxBytes: IMAGE_LIMITS.logo, fetchImpl }),
    fetchInvoiceImage(signatureUrl(snapshot.signature), {
      kind: 'signature',
      maxBytes: IMAGE_LIMITS.signature,
      fetchImpl,
    }),
  ]);
  return { logo, signature };
}

export default loadInvoiceImages;
