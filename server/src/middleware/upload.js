import multer from 'multer';
import env from '../config/env.js';
import ApiError from '../utils/ApiError.js';
import { ERROR_CODES } from '../constants/httpStatus.js';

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

/** First bytes that identify each format we accept. */
const SIGNATURES = [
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

/**
 * The format a buffer actually is, or `null` when it is nothing we accept.
 *
 * Exported for testing: the interesting cases are a valid PNG, an SVG wearing a
 * PNG label, and a buffer too short to hold any signature at all.
 */
export function detectImageType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return null;
  return SIGNATURES.find((rule) => matches(buffer, rule))?.mime ?? null;
}

function imageFileFilter(_req, file, cb) {
  if (!ALLOWED_IMAGE_TYPES.has(file.mimetype)) {
    cb(
      ApiError.badRequest(`Unsupported file type: ${file.mimetype}`, {
        code: ERROR_CODES.VALIDATION_ERROR,
      }),
    );
    return;
  }
  cb(null, true);
}

export const uploadImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.MAX_UPLOAD_SIZE_MB * 1024 * 1024, files: 10 },
  fileFilter: imageFileFilter,
});

/**
 * Verify the BYTES, after multer has produced them.
 *
 * This cannot live in `fileFilter`: multer calls the filter when the part's
 * headers arrive, before a single byte of content has been buffered. The
 * content check therefore has to be its own middleware, mounted immediately
 * after `uploadImage.single(...)` / `.array(...)`.
 *
 * Absence of a file is NOT an error here. Some routes accept an optional
 * upload, and deciding whether one was required belongs to the route's own
 * validation, not to a content check.
 */
export function verifyImageContent(req, _res, next) {
  const files = req.files ?? (req.file ? [req.file] : []);

  for (const file of files) {
    const actual = detectImageType(file.buffer);

    if (!actual) {
      return next(
        ApiError.badRequest(
          'That file is not a supported image. Upload a JPEG, PNG, WebP, AVIF or GIF.',
          { code: ERROR_CODES.VALIDATION_ERROR },
        ),
      );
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
      return next(
        ApiError.badRequest('That file’s contents do not match its declared image type.', {
          code: ERROR_CODES.VALIDATION_ERROR,
        }),
      );
    }
  }

  return next();
}

export default uploadImage;
