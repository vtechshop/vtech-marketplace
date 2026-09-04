import cloudinary, { isCloudinaryConfigured } from '../config/cloudinary.js';
import env from '../config/env.js';
import ApiError from './ApiError.js';
import { ERROR_CODES } from '../constants/httpStatus.js';
import logger from '../config/logger.js';

/**
 * Cloudinary upload/delete helpers.
 *
 * Feature modules call these — they never touch the SDK directly, so folder
 * conventions, transformation defaults and error mapping stay in one place.
 *
 * Files arrive as in-memory buffers from multer (see `middleware/upload.js`).
 * Nothing is ever written to the server's disk: Render's filesystem is
 * ephemeral, and buffers stream straight through to Cloudinary.
 */

function assertConfigured() {
  if (!isCloudinaryConfigured()) {
    throw ApiError.serviceUnavailable(
      'Media uploads are not configured. Set the CLOUDINARY_* environment variables.',
      { code: ERROR_CODES.UPLOAD_FAILED },
    );
  }
}

/**
 * @param {Buffer} buffer   File contents, from `req.file.buffer`.
 * @param {object} options
 * @param {string} options.folder    Sub-folder under CLOUDINARY_FOLDER, e.g. 'products'.
 * @param {string} [options.publicId]
 * @param {'image'|'video'|'raw'|'auto'} [options.resourceType]
 */
export function uploadBuffer(buffer, { folder, publicId, resourceType = 'image', transformation } = {}) {
  assertConfigured();

  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: folder ? `${env.CLOUDINARY_FOLDER}/${folder}` : env.CLOUDINARY_FOLDER,
        public_id: publicId,
        resource_type: resourceType,
        overwrite: true,
        transformation,
      },
      (error, result) => {
        if (error) {
          logger.error('Cloudinary upload failed', { message: error.message });
          reject(
            new ApiError(502, 'Failed to upload media', {
              code: ERROR_CODES.UPLOAD_FAILED,
              cause: error,
            }),
          );
          return;
        }

        resolve({
          url: result.secure_url,
          publicId: result.public_id,
          width: result.width,
          height: result.height,
          format: result.format,
          bytes: result.bytes,
          resourceType: result.resource_type,
        });
      },
    );

    stream.end(buffer);
  });
}

export async function deleteAsset(publicId, { resourceType = 'image' } = {}) {
  assertConfigured();

  try {
    return await cloudinary.uploader.destroy(publicId, { resource_type: resourceType });
  } catch (error) {
    logger.error('Cloudinary delete failed', { publicId, message: error.message });
    throw new ApiError(502, 'Failed to delete media', {
      code: ERROR_CODES.UPLOAD_FAILED,
      cause: error,
    });
  }
}
