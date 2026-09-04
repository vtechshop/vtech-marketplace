import { v2 as cloudinary } from 'cloudinary';
import env from './env.js';
import logger from './logger.js';

/**
 * Cloudinary SDK initialisation.
 *
 * Configured once at boot. If credentials are absent the SDK is left
 * unconfigured and `isCloudinaryConfigured()` returns false — upload helpers
 * throw a clear operational error instead of a cryptic SDK failure, and the
 * rest of the API still boots. That keeps a new developer unblocked before
 * they have been given the account credentials.
 */

if (env.cloudinaryEnabled) {
  cloudinary.config({
    cloud_name: env.CLOUDINARY_CLOUD_NAME,
    api_key: env.CLOUDINARY_API_KEY,
    api_secret: env.CLOUDINARY_API_SECRET,
    secure: true,
  });
  logger.info('Cloudinary configured', { cloudName: env.CLOUDINARY_CLOUD_NAME });
} else {
  logger.warn('Cloudinary credentials missing — media uploads are disabled');
}

export function isCloudinaryConfigured() {
  return env.cloudinaryEnabled;
}

export default cloudinary;
