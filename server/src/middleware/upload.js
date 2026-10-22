import multer from 'multer';
import env from '../config/env.js';
import ApiError from '../utils/ApiError.js';
import { ERROR_CODES } from '../constants/httpStatus.js';
import { inspectEmbeddableImage } from '../utils/embeddableImage.js';

/**
 * Multer configured for MEMORY storage.
 *
 * Render's filesystem is ephemeral and read-only in places, so nothing is
 * written to disk. Files arrive as buffers and are streamed straight to
 * Cloudinary by `utils/uploadToCloudinary.js`.
 *
 * Nothing here ever touches a path. That is worth stating explicitly, because
 * it is why path traversal is not on the list of things this file defends
 * against: `file.originalname` is never used to build a filename, a folder or a
 * public id. The upload target is chosen by the SERVER from a fixed folder
 * table (`config/storage.js`), so a `../../` in a client-supplied name has
 * nowhere to go.
 */

const ALLOWED_IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/gif',
]);

/**
 * What a seller verification document may be: a photo or scan in one of the
 * image formats above, or a PDF.
 *
 * GST certificates, PAN cards, bank letters and business registrations usually
 * arrive as PDFs, and the upload form has always offered them. The document
 * route was nonetheless mounted on the product-photo filter, which refused
 * every PDF with "Unsupported file type: application/pdf" before the file
 * reached the controller — whose storage call (`resourceType: 'auto'`) and
 * signed-link endpoints already handle one. Nothing broader is accepted: no
 * office documents, no archives, no SVG.
 */
const ALLOWED_DOCUMENT_TYPES = new Set([...ALLOWED_IMAGE_TYPES, 'application/pdf']);

/**
 * ==========================================================================
 *  WHY THE DECLARED TYPE IS NOT ENOUGH  (Phase N11)
 * ==========================================================================
 *
 * `file.mimetype` is not detected. Multer reads it from the `Content-Type`
 * header of the multipart part, which the client writes. It is a CLAIM, and
 * the check below it was the only check:
 *
 *   Content-Disposition: form-data; name="file"; filename="x.png"
 *   Content-Type: image/png
 *
 *   <svg xmlns="http://www.w3.org/2000/svg" onload="..."></svg>
 *
 * That passed. The declared type says PNG, the extension says PNG, and the
 * bytes are a scriptable document.
 *
 * The exposure was bounded — Cloudinary is asked for `resource_type: 'image'`
 * and re-encodes what it accepts, so most mismatches die there. But "the
 * downstream vendor probably rejects it" is not an access-control decision we
 * get to make, and it is not the same statement for every folder: seller
 * documents and dispute evidence go to PRIVATE authenticated delivery, where
 * the file is handed back to a human reviewer later.
 *
 * So the bytes are checked against the claim. A file whose content does not
 * match its declared type is refused here, before it reaches storage.
 */

/** First bytes that identify each image format we accept. */
const IMAGE_SIGNATURES = [
  { mime: 'image/jpeg', offset: 0, bytes: [0xff, 0xd8, 0xff] },
  { mime: 'image/png', offset: 0, bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { mime: 'image/gif', offset: 0, ascii: 'GIF87a' },
  { mime: 'image/gif', offset: 0, ascii: 'GIF89a' },
  // RIFF containers name their format at byte 8. 'RIFF....WEBP'.
  { mime: 'image/webp', offset: 0, ascii: 'RIFF', also: { offset: 8, ascii: 'WEBP' } },
  // ISO-BMFF: a length prefix, then 'ftyp', then the brand.
  { mime: 'image/avif', offset: 4, ascii: 'ftypavif' },
  { mime: 'image/avif', offset: 4, ascii: 'ftypavis' },
  { mime: 'image/avif', offset: 4, ascii: 'ftypmif1' },
];

/**
 * A document may be any accepted image, or a PDF.
 *
 * A PDF names itself in its first five bytes. The specification tolerates the
 * header anywhere in the first 1,024 bytes, but writers put it at 0 — and bytes
 * placed in front of it are exactly the polyglot this check exists to refuse,
 * so the header is required at the start.
 */
const DOCUMENT_SIGNATURES = [
  ...IMAGE_SIGNATURES,
  { mime: 'application/pdf', offset: 0, ascii: '%PDF-' },
];

function matches(buffer, rule) {
  const { offset } = rule;

  if (rule.ascii) {
    if (buffer.length < offset + rule.ascii.length) return false;
    if (buffer.toString('latin1', offset, offset + rule.ascii.length) !== rule.ascii) return false;
  } else {
    if (buffer.length < offset + rule.bytes.length) return false;
    for (let index = 0; index < rule.bytes.length; index += 1) {
      if (buffer[offset + index] !== rule.bytes[index]) return false;
    }
  }

  return rule.also ? matches(buffer, rule.also) : true;
}

function detect(buffer, signatures) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return null;
  return signatures.find((rule) => matches(buffer, rule))?.mime ?? null;
}

/**
 * The format a buffer actually is, or `null` when it is nothing we accept.
 *
 * Exported for testing: the interesting cases are a valid PNG, an SVG wearing a
 * PNG label, and a buffer too short to hold any signature at all.
 */
export function detectImageType(buffer) {
  return detect(buffer, IMAGE_SIGNATURES);
}

/** The same question for a seller document: an accepted image, a PDF, or `null`. */
export function detectDocumentType(buffer) {
  return detect(buffer, DOCUMENT_SIGNATURES);
}

function fileFilterFor(allowed) {
  return function fileFilter(_req, file, cb) {
    if (!allowed.has(file.mimetype)) {
      cb(
        ApiError.badRequest(`Unsupported file type: ${file.mimetype}`, {
          code: ERROR_CODES.VALIDATION_ERROR,
        }),
      );
      return;
    }
    cb(null, true);
  };
}

const fileSize = env.MAX_UPLOAD_SIZE_MB * 1024 * 1024;

export const uploadImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize, files: 10 },
  fileFilter: fileFilterFor(ALLOWED_IMAGE_TYPES),
});

/** Seller verification documents: one file per request, an image or a PDF. */
export const uploadDocument = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize, files: 1 },
  fileFilter: fileFilterFor(ALLOWED_DOCUMENT_TYPES),
});

/**
 * Verify the BYTES, after multer has produced them.
 *
 * This cannot live in `fileFilter`: multer calls the filter when the part's
 * headers arrive, before a single byte of content has been buffered. The
 * content check therefore has to be its own middleware, mounted immediately
 * after `uploadImage.single(...)` / `.array(...)` (or `uploadDocument`).
 *
 * Absence of a file is NOT an error here. Some routes accept an optional
 * upload, and deciding whether one was required belongs to the route's own
 * validation, not to a content check.
 */
const EMPTY_FILE =
  'That file is empty (0 bytes), so there is nothing to upload. It may not have finished downloading or saving — get a fresh copy and choose it again.';

function verifyContent(detectType, { unsupported, mismatch }) {
  return function verify(req, _res, next) {
    const files = req.files ?? (req.file ? [req.file] : []);

    for (const file of files) {
      /**
       * An empty file is refused first, and said plainly.
       *
       * Zero bytes match no signature, so it used to earn `unsupported` — "not a
       * supported document. Upload a PDF…" — for a file that was named .pdf and
       * sent as application/pdf. That sent a seller hunting for a format problem
       * when the real one was that nothing had been written: a download or
       * export that never finished leaves exactly this behind. It is refused
       * all the same; only the reason is truthful.
       */
      if (Buffer.isBuffer(file.buffer) && file.buffer.length === 0) {
        return next(ApiError.badRequest(EMPTY_FILE, { code: ERROR_CODES.VALIDATION_ERROR }));
      }

      const actual = detectType(file.buffer);

      if (!actual) {
        return next(ApiError.badRequest(unsupported, { code: ERROR_CODES.VALIDATION_ERROR }));
      }

      /**
       * The declared type must agree with the content.
       *
       * The message deliberately does not say which of the two we distrusted, or
       * echo the filename back. A mismatch is either a mislabelled file — where
       * "this is not the format you said it was" is the whole useful answer — or
       * a probe, and a probe learns nothing from it.
       */
      if (actual !== file.mimetype) {
        return next(ApiError.badRequest(mismatch, { code: ERROR_CODES.VALIDATION_ERROR }));
      }
    }

    return next();
  };
}

export const verifyImageContent = verifyContent(detectImageType, {
  unsupported: 'That file is not a supported image. Upload a JPEG, PNG, WebP, AVIF or GIF.',
  mismatch: 'That file’s contents do not match its declared image type.',
});

/**
 * Invoice artwork — a seller's billing logo and signature.
 *
 * PNG and JPEG only, because those are the two formats the invoice PDF can
 * embed; anything else would be accepted here and then silently missing from
 * every invoice. Each kind has its own size limit, said in the refusal, rather
 * than the general upload limit's message.
 */
const BILLING_IMAGE_TYPES = new Set(['image/jpeg', 'image/png']);

export function billingImageUpload(field, { maxBytes, label }) {
  const handler = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxBytes, files: 1 },
    fileFilter(_req, file, cb) {
      if (!BILLING_IMAGE_TYPES.has(file.mimetype)) {
        cb(ApiError.badRequest(`${label} must be a PNG or JPEG image.`, { code: ERROR_CODES.VALIDATION_ERROR }));
        return;
      }
      cb(null, true);
    },
  }).single(field);

  return function upload(req, res, next) {
    handler(req, res, (error) => {
      if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
        const megabytes = maxBytes / (1024 * 1024);
        next(ApiError.badRequest(`${label} must be ${megabytes} MB or smaller.`, { code: ERROR_CODES.VALIDATION_ERROR }));
        return;
      }
      next(error);
    });
  };
}

/**
 * The bytes must be a WHOLE, well-formed PNG or JPEG of sensible size — not
 * only start like one. See `utils/embeddableImage.js` for why: the invoice PDF
 * trusts the structure it is handed.
 */
export const verifyBillingImageContent = verifyContent(
  (buffer) => inspectEmbeddableImage(buffer)?.type ?? null,
  {
    unsupported: 'That file is not a complete PNG or JPEG image (at most 4000 pixels on a side).',
    mismatch: 'That file’s contents do not match its declared image type.',
  },
);

export const verifyDocumentContent = verifyContent(detectDocumentType, {
  unsupported:
    'That file is not a supported document. Upload a PDF, or a JPEG, PNG, WebP, AVIF or GIF image.',
  mismatch: 'That file’s contents do not match its declared type.',
});

export default uploadImage;
