import DeliveryPartnerConfig, { DELIVERY_PARTNER_STATUS } from '../../models/DeliveryPartnerConfig.js';
import ApiError from '../../utils/ApiError.js';
import { seal, open } from './credentialVault.js';
import { getPartner, listPartners } from './providers.js';

/**
 * ==========================================================================
 *  DELIVERY PARTNER SERVICE — a seller's courier configuration. Person 2.
 * ==========================================================================
 *
 * Every function takes `sellerId` from the caller, and every caller takes it
 * from `req.sellerId` (set by `requireSellerContext` from the signed-in
 * account). No request body or URL ever names the seller, so one seller cannot
 * read or change another's configuration.
 *
 * Nothing returned from here contains a secret value. Decrypted credentials
 * exist only inside `resolveActivePartner`, which hands them straight to the
 * partner adapter.
 */

export const NO_PARTNER_MESSAGE = 'Please add a delivery partner before creating a shipment.';

function present(config) {
  if (!config) return null;
  return config.toSellerJSON(getPartner(config.provider)?.label);
}

export async function getForSeller(sellerId) {
  const config = await DeliveryPartnerConfig.findOne({ seller: sellerId });
  return { providers: listPartners(), config: present(config) };
}

/**
 * Save the seller's partner and credentials.
 *
 * A secret field left blank keeps the value already stored for the SAME
 * partner, so a seller can change a pickup location without retyping their
 * API key. Switching partner starts from nothing: another courier's secrets
 * are never carried over.
 *
 * Saving resets the status to NOT_CONNECTED: new credentials have not been
 * tested, whatever the old ones did.
 */
export async function save(sellerId, { provider, credentials = {} }, { actorId } = {}) {
  const partner = getPartner(provider);
  if (!partner) {
    throw ApiError.validation('Choose a delivery partner from the list', [
      { field: 'body.provider', message: 'Unknown delivery partner' },
    ]);
  }

  const existing = await DeliveryPartnerConfig.findOne({ seller: sellerId }).select('+sealed');
  const sameProvider = existing?.provider === provider;
  const previousSecrets = sameProvider && existing.sealed ? open(existing.sealed) ?? {} : {};

  const settings = {};
  const secrets = {};
  const errors = [];

  for (const field of partner.fields) {
    const typed = String(credentials[field.key] ?? '').trim();
    if (field.secret) {
      const value = typed || previousSecrets[field.key];
      if (value) secrets[field.key] = value;
      else errors.push({ field: `body.credentials.${field.key}`, message: `${field.label} is required` });
    } else if (typed) {
      settings[field.key] = typed;
    } else {
      errors.push({ field: `body.credentials.${field.key}`, message: `${field.label} is required` });
    }
  }

  // The partner's own shape checks (email format, documented size minimums).
  if (errors.length === 0 && typeof partner.validateSettings === 'function') {
    for (const problem of partner.validateSettings(settings)) {
      errors.push({ field: `body.credentials.${problem.key}`, message: problem.message });
    }
  }

  if (errors.length > 0) {
    const missingOnly = errors.every((error) => / is required$/.test(error.message));
    if (!missingOnly) {
      throw ApiError.validation(
        errors
          .map((error) => {
            const field = partner.fields.find((item) => `body.credentials.${item.key}` === error.field);
            return `${field?.label ?? 'A field'}: ${error.message}`;
          })
          .join('; '),
        errors,
      );
    }
    throw ApiError.validation(
      `Fill in: ${errors.map((error) => error.message.replace(/ is required$/, '')).join(', ')}`,
      errors,
    );
  }

  const sealed = seal(secrets);

  const config = await DeliveryPartnerConfig.findOneAndUpdate(
    { seller: sellerId },
    {
      $set: {
        provider,
        settings,
        sealed,
        secretKeys: Object.keys(secrets),
        status: DELIVERY_PARTNER_STATUS.NOT_CONNECTED,
        lastTestedAt: null,
        lastTestMessage: null,
        availablePickupLocations: [],
        updatedBy: actorId ?? null,
      },
      $setOnInsert: { seller: sellerId },
    },
    { upsert: true, new: true },
  );

  return present(config);
}

/** Load the seller's partner with its credentials opened, or explain why not. */
async function loadOpened(sellerId) {
  const config = await DeliveryPartnerConfig.findOne({ seller: sellerId }).select('+sealed');
  if (!config) return { config: null };

  const partner = getPartner(config.provider);
  const secrets = config.sealed ? open(config.sealed) : null;
  const credentials = secrets ? { ...Object.fromEntries(config.settings ?? []), ...secrets } : null;
  return { config, partner, credentials };
}

const REENTER_MESSAGE =
  'Your saved delivery partner credentials can no longer be read. Please enter them again.';

/** Ask the partner whether the stored credentials work, and record the answer. */
export async function testConnection(sellerId) {
  const { config, partner, credentials } = await loadOpened(sellerId);
  if (!config) throw ApiError.conflict(NO_PARTNER_MESSAGE, { code: 'DELIVERY_PARTNER_REQUIRED' });

  let result;
  if (!partner) result = { ok: false, message: 'This delivery partner is no longer offered.' };
  else if (!credentials) result = { ok: false, message: REENTER_MESSAGE };
  else {
    try {
      result = await partner.testConnection(credentials);
    } catch {
      // The adapter's own error text could echo a request; say only that it failed.
      result = { ok: false, message: `Could not reach ${partner.label}. Try again shortly.` };
    }
  }

  config.status = result.ok ? DELIVERY_PARTNER_STATUS.CONNECTED : DELIVERY_PARTNER_STATUS.FAILED;
  config.lastTestedAt = new Date();
  config.lastTestMessage = result.ok ? null : String(result.message ?? 'Connection failed').slice(0, 500);
  // Location NAMES from the partner, so the seller can pick the exact one. Not secret.
  if (Array.isArray(result.pickupLocations)) {
    config.availablePickupLocations = result.pickupLocations.map(String).slice(0, 50);
  }
  await config.save();

  return { connected: result.ok, config: present(config) };
}

/**
 * The partner a shipment will be booked with, ready to use — or a refusal the
 * seller can act on. Only a CONNECTED partner is used: credentials that were
 * never tested, or failed their last test, are not sent a real consignment.
 */
export async function resolveActivePartner(sellerId) {
  const { config, partner, credentials } = await loadOpened(sellerId);

  if (!config) {
    throw ApiError.conflict(NO_PARTNER_MESSAGE, { code: 'DELIVERY_PARTNER_REQUIRED' });
  }
  if (!partner || !partner.available) {
    const label = partner?.label ?? config.provider;
    throw ApiError.serviceUnavailable(
      `${label} integration is not available yet, so shipments cannot be booked through it.`,
      { code: 'DELIVERY_PARTNER_UNAVAILABLE' },
    );
  }
  if (!credentials) {
    throw ApiError.conflict(REENTER_MESSAGE, { code: 'DELIVERY_PARTNER_NOT_CONNECTED' });
  }
  if (config.status !== DELIVERY_PARTNER_STATUS.CONNECTED) {
    throw ApiError.conflict(
      `Test the connection to ${partner.label} before creating a shipment.`,
      { code: 'DELIVERY_PARTNER_NOT_CONNECTED' },
    );
  }

  return { code: config.provider, partner, credentials };
}

export const deliveryPartnerService = Object.freeze({
  getForSeller,
  save,
  testConnection,
  resolveActivePartner,
});

export default deliveryPartnerService;
