import crypto from 'node:crypto';
import ApiError from '../../utils/ApiError.js';
import logger from '../../config/logger.js';
import env from '../../config/env.js';

/**
 * ==========================================================================
 *  CREDENTIAL VAULT — delivery-partner API secrets, encrypted at rest.
 * ==========================================================================
 *
 * A DELIBERATE EXCEPTION TO THE PAYOUT RULE
 * -----------------------------------------
 * `models/PayoutProfile.js` refuses to store a bank account number at all,
 * because a payout provider hands back a token that can stand in for it. A
 * courier API gives no such token: the server has to present the seller's own
 * API key or password to Shiprocket, Delhivery and the rest every time it books
 * a shipment. So these secrets have to be stored in a form that can be read
 * back, and the decision (taken by the project owner) is AES-256-GCM under a key
 * that is used for nothing else.
 *
 * What that does and does not protect, stated plainly:
 *   - A copy of the database or a backup on its own yields no credentials.
 *   - Anyone who has BOTH the database and `SHIPPING_CREDENTIALS_KEY` has them.
 *     There is no KMS, rotation or envelope encryption here.
 *
 * Every value is sealed with a fresh random IV, and GCM's tag means a tampered
 * ciphertext fails to open rather than decrypting to garbage. Plaintext never
 * leaves this module except to the provider adapter that needs it; nothing here
 * logs a value.
 */

const ALGORITHM = 'aes-256-gcm';

/**
 * The 32-byte key, derived from the configured secret.
 *
 * Hashing the configured string means any sufficiently long random value
 * works, whatever encoding it was generated in, without a format to get wrong.
 */
function key() {
  if (env.SHIPPING_CREDENTIALS_KEY) {
    return crypto.createHash('sha256').update(env.SHIPPING_CREDENTIALS_KEY).digest();
  }

  if (env.isProduction) {
    throw ApiError.serviceUnavailable(
      'Delivery partner credentials cannot be stored: SHIPPING_CREDENTIALS_KEY is not configured on the server.',
    );
  }

  // Development and tests: a per-process key, never a default that could reach
  // production. Credentials saved under it are unreadable after a restart.
  if (!key.ephemeral) {
    key.ephemeral = crypto.randomBytes(32);
    if (!env.isTest) {
      logger.warn(
        'SHIPPING_CREDENTIALS_KEY is not set — using an ephemeral development key. ' +
          'Saved delivery partner credentials will not survive a restart.',
      );
    }
  }
  return key.ephemeral;
}

/** Seal an object of secret strings. Returns the stored form. */
export function seal(secrets) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, key(), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(secrets), 'utf8'), cipher.final()]);
  return {
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  };
}

/**
 * Open a sealed box. Returns null when it cannot be opened — a changed key or
 * an ephemeral development key from before a restart — so the caller can ask
 * the seller to enter the credentials again rather than failing obscurely.
 */
export function open(box) {
  if (!box?.iv || !box?.tag || !box?.data) return null;
  try {
    const decipher = crypto.createDecipheriv(ALGORITHM, key(), Buffer.from(box.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(box.tag, 'base64'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(box.data, 'base64')),
      decipher.final(),
    ]).toString('utf8');
    return JSON.parse(plain);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    return null;
  }
}

export default { seal, open };
