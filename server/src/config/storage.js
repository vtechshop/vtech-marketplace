import cloudinary, { isCloudinaryConfigured } from './cloudinary.js';
import env from './env.js';
import logger from './logger.js';
import ApiError from '../utils/ApiError.js';
import { ERROR_CODES } from '../constants/httpStatus.js';

/**
 * Public vs PRIVATE asset storage (§34, §50, decision 7).
 *
 * The problem this solves
 * ----------------------
 * The existing `uploadToCloudinary` helper uploads with Cloudinary's default
 * delivery type, which produces a permanent, guessable, world-readable CDN URL.
 * That is correct for a product photo and catastrophic for the files §34 and
 * §50 describe: GST certificates, bank details, signed contracts, purchase
 * orders, and B2B chat attachments between two businesses. Anyone who obtains
 * or guesses the URL reads another seller's documents — a direct violation of
 * §33 and §58.
 *
 * The rule
 * --------
 *   PUBLIC   product images and video, public store media
 *            -> normal upload, CDN URL stored, served directly
 *
 *   PRIVATE  everything else
 *            -> type: 'authenticated', NO public URL is ever stored, access
 *               only through a short-lived signed URL minted per request AFTER
 *               an ownership check
 *
 * A private asset's `publicId` is stored; its URL is not, because there is no
 * URL that is safe to persist. `signPrivateUrl()` mints one that expires.
 *
 * Callers MUST NOT call `signPrivateUrl` before checking ownership. The signed
 * URL is the last step of an authorised request, never a convenience for
 * building a list response.
 */

export const VISIBILITY = Object.freeze({
  PUBLIC: 'PUBLIC',
  PRIVATE: 'PRIVATE',
});

/** How long a minted private URL stays valid. Short by design. */
const PRIVATE_URL_TTL_SECONDS = 300;
/** No caller may ask for longer than this (Security Fix 5). */
const MAX_PRIVATE_URL_TTL_SECONDS = 900;

/**
 * The Cloudinary DELIVERY TYPE every private asset is stored under.
 *
 * Uploading, signing and deleting all have to name the same one: an asset is
 * found by the triple (resource_type, delivery type, public_id), so a signed
 * request that omits the type asks for the default `upload` and is answered
 * "Resource not found" for an asset that is sitting there under
 * `authenticated`. It lives here as one constant precisely so those three call
 * sites cannot drift apart again.
 */
const PRIVATE_DELIVERY_TYPE = 'authenticated';

/** Folder layout keeps private material in its own tree, never mixed in. */
export const FOLDERS = Object.freeze({
  PRODUCT_MEDIA: 'products',
  SELLER_PUBLIC: 'sellers/public',
  SELLER_DOCUMENTS: 'sellers/documents',
  VERIFICATION: 'sellers/verification',
  CONTRACTS: 'b2b/contracts',
  QUOTES: 'b2b/quotes',
  PURCHASE_ORDERS: 'b2b/purchase-orders',
  CHAT_ATTACHMENTS: 'b2b/chat',
  /** Phase G. Damaged-goods photos and commercial documents. Always private. */
  DISPUTE_EVIDENCE: 'b2b/disputes',
  /** Home banner artwork an administrator uploads. Public: it is shown to every shopper. */
  STOREFRONT_BANNERS: 'storefront/banners',
  /** A seller's invoice signature. Private: it is read only to draw an invoice. */
  SELLER_SIGNATURES: 'sellers/signatures',
  /** Phase 3. A business buyer's PAN, GST certificate and other proofs. Always private. */
  BUYER_VERIFICATION: 'buyers/verification',
  /**
   * Retail replacement request photos. Always private. Each customer uploads
   * into their own sub-folder, `orders/replacements/<userId>`, so a request can
   * only ever cite photos its own author uploaded (see replacement.service.js).
   */
  REPLACEMENT_EVIDENCE: 'orders/replacements',
  /** SaaS S3. A store's logo and banner. Public: shown on the store's page. */
  STORE_MEDIA: 'stores',
});

/** Folders whose contents are private, regardless of what a caller passes. */
const ALWAYS_PRIVATE = new Set([
  FOLDERS.SELLER_DOCUMENTS,
  FOLDERS.SELLER_SIGNATURES,
  FOLDERS.VERIFICATION,
  FOLDERS.BUYER_VERIFICATION,
  FOLDERS.CONTRACTS,
  FOLDERS.QUOTES,
  FOLDERS.PURCHASE_ORDERS,
  FOLDERS.CHAT_ATTACHMENTS,
  FOLDERS.DISPUTE_EVIDENCE,
  FOLDERS.REPLACEMENT_EVIDENCE,
]);

/**
 * A folder is private when it IS an always-private folder or sits anywhere
 * beneath one (`orders/replacements/<userId>`). A per-user sub-folder must not
 * fall back to public delivery just because its exact path is not in the set.
 */
function isAlwaysPrivate(folder) {
  if (ALWAYS_PRIVATE.has(folder)) return true;
  if (typeof folder !== 'string') return false;
  for (const root of ALWAYS_PRIVATE) {
    if (folder.startsWith(`${root}/`)) return true;
  }
  return false;
}

/** Whether media storage is configured on this deployment (Cloudinary credentials set). */
export function isStorageConfigured() {
  return isCloudinaryConfigured();
}

function assertConfigured() {
  if (!isCloudinaryConfigured()) {
    throw ApiError.serviceUnavailable(
      'Media storage is not configured. Set the CLOUDINARY_* environment variables.',
      { code: ERROR_CODES.UPLOAD_FAILED },
    );
  }
}

/** A folder's visibility is decided here, not by the caller. */
export function resolveVisibility(folder, requested) {
  if (isAlwaysPrivate(folder)) return VISIBILITY.PRIVATE;
  return requested === VISIBILITY.PRIVATE ? VISIBILITY.PRIVATE : VISIBILITY.PUBLIC;
}

/**
 * Is this public id an asset inside ONE of our folders?
 *
 * A check on where a stored reference points, made before signing it. It is
 * NOT an authorisation: being in the right folder says nothing about whose the
 * asset is, and the caller must already have established that from a record the
 * server wrote. What it stops is a reference in one place (a chat message)
 * being used to reach an asset that lives in another (a seller's documents).
 *
 * Exactly `<root>/<folder>/<name>`: no deeper path, no traversal, no URL.
 */
export function isAssetInFolder(publicId, folder) {
  if (typeof publicId !== 'string' || !folder) return false;
  const prefix = `${env.CLOUDINARY_FOLDER}/${folder}/`;
  if (!publicId.startsWith(prefix)) return false;
  const name = publicId.slice(prefix.length);
  return /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(name) && !name.includes('..');
}

/**
 * Upload a buffer.
 *
 * For PRIVATE assets the returned object deliberately has NO `url` — there is
 * nothing safe to persist. Store `publicId` and mint a URL per request.
 *
 * @param {Buffer} buffer
 * @param {object} options
 * @param {string} options.folder          One of FOLDERS
 * @param {string} [options.visibility]    Ignored for always-private folders
 * @param {string} [options.publicId]
 * @param {'image'|'video'|'raw'|'auto'} [options.resourceType]
 */
export function uploadAsset(
  buffer,
  { folder, visibility, publicId, resourceType = 'auto', filename } = {},
) {
  assertConfigured();
  if (!folder) throw new TypeError('uploadAsset requires a folder');

  const effectiveVisibility = resolveVisibility(folder, visibility);
  const isPrivate = effectiveVisibility === VISIBILITY.PRIVATE;

  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: `${env.CLOUDINARY_FOLDER}/${folder}`,
        public_id: publicId,
        resource_type: resourceType,
        // 'authenticated' means the asset is NOT reachable without a signature.
        type: isPrivate ? PRIVATE_DELIVERY_TYPE : 'upload',
        overwrite: false,
        // Private business documents must not be indexed or transformed by
        // anonymous requests.
        access_mode: isPrivate ? 'authenticated' : 'public',
      },
      (error, result) => {
        if (error) {
          logger.error('Asset upload failed', { folder, message: error.message });
          reject(
            new ApiError(502, 'Failed to upload file', {
              code: ERROR_CODES.UPLOAD_FAILED,
              cause: error,
            }),
          );
          return;
        }

        resolve({
          publicId: result.public_id,
          visibility: effectiveVisibility,
          // A private asset intentionally carries no stored URL.
          url: isPrivate ? null : result.secure_url,
          resourceType: result.resource_type,
          deliveryType: result.type,
          format: result.format,
          bytes: result.bytes,
          width: result.width,
          height: result.height,
          originalFilename: filename ?? result.original_filename ?? null,
          uploadedAt: new Date(),
        });
      },
    );

    stream.end(buffer);
  });
}

/**
 * Mint a short-lived signed URL for a private asset.
 *
 * CALL THIS ONLY AFTER AN OWNERSHIP CHECK. It is the final step of an
 * authorised request — never used to decorate a list response, because that
 * would hand out access to every row the caller can see the id of.
 */
export function signPrivateUrl(publicId, { resourceType = 'image', format = null, ttlSeconds } = {}) {
  assertConfigured();
  if (!publicId) throw new TypeError('signPrivateUrl requires a publicId');

  const ttl = ttlSeconds ?? PRIVATE_URL_TTL_SECONDS;
  if (!Number.isInteger(ttl) || ttl <= 0 || ttl > MAX_PRIVATE_URL_TTL_SECONDS) {
    throw new TypeError(`signPrivateUrl ttlSeconds must be 1-${MAX_PRIVATE_URL_TTL_SECONDS}`);
  }
  const expiresAt = Math.floor(Date.now() / 1000) + ttl;

  /**
   * SECURITY FIX 5 — NO FALLBACK.
   *
   * There used to be a second branch: when the SDK had no
   * `private_download_url`, it built `cloudinary.url(..., { sign_url: true,
   * expires_at })`. `expires_at` is not a delivery-URL option, so that URL was
   * signed but NEVER EXPIRED — a permanent link to a KYC document. The
   * installed SDK never took it, but a version change would have, silently.
   * Refusing is the only safe answer: the caller's download fails with 503 and
   * nothing permanent is ever handed out.
   */
  if (typeof cloudinary.utils?.private_download_url !== 'function') {
    throw ApiError.serviceUnavailable('Private files cannot be opened right now.', {
      code: ERROR_CODES.UPLOAD_FAILED,
    });
  }

  const url = cloudinary.utils.private_download_url(publicId, format ?? undefined, {
    resource_type: resourceType,
    type: PRIVATE_DELIVERY_TYPE,
    expires_at: expiresAt,
  });

  // Belt and braces: a URL that does not carry its own expiry is never returned.
  if (typeof url !== 'string' || !/[?&]expires_at=\d+/.test(url)) {
    throw ApiError.serviceUnavailable('Private files cannot be opened right now.', {
      code: ERROR_CODES.UPLOAD_FAILED,
    });
  }
  return url;
}

export async function deleteAsset(publicId, { resourceType = 'image', visibility } = {}) {
  assertConfigured();
  try {
    return await cloudinary.uploader.destroy(publicId, {
      resource_type: resourceType,
      type: visibility === VISIBILITY.PRIVATE ? PRIVATE_DELIVERY_TYPE : 'upload',
    });
  } catch (error) {
    logger.error('Asset delete failed', { publicId, message: error.message });
    throw new ApiError(502, 'Failed to delete file', {
      code: ERROR_CODES.UPLOAD_FAILED,
      cause: error,
    });
  }
}

export default { uploadAsset, signPrivateUrl, deleteAsset, VISIBILITY, FOLDERS, resolveVisibility, isAssetInFolder };
