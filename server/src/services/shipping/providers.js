import env from '../../config/env.js';
import { createShiprocketAdapter, ShiprocketError, SHIPROCKET_DEFAULT_BASE_URL } from './shiprocket.adapter.js';

/**
 * ==========================================================================
 *  DELIVERY PARTNER ADAPTERS
 * ==========================================================================
 *
 * One entry per courier a seller can choose. Each says which credentials it
 * needs (and which of them are secret), and carries an ADAPTER — the only code
 * that talks to that courier's API.
 *
 * WHICH PARTNERS ARE LIVE
 * -----------------------
 * SHIPROCKET is a real integration (`shiprocket.adapter.js`), built against
 * Shiprocket's official API collection. Every other partner is still
 * `available: false`: its adapter calls nothing, `testConnection` reports that
 * the integration is not built, and `createShipment` refuses. Nothing here
 * invents an endpoint or reports a booking that did not happen.
 *
 * THE ADAPTER CONTRACT
 * --------------------
 *   testConnection(credentials)
 *     -> { ok: true } | { ok: false, message }
 *   createShipment({ credentials, reference, order, lines, contactEmail, parcel })
 *     -> { providerShipmentId, providerOrderId?, awb, courierName?, trackingUrl? }
 *     throws DeliveryPartnerError (or ShiprocketError) when the courier refuses.
 *   validateSettings(settings)?  -> [{ key, message }]  shape checks, no network
 *
 * `credentials` is the decrypted object of every field below. An adapter must
 * never log it, put it in an error message, or return it.
 *
 * `MOCK` exists only when NODE_ENV is 'test', so the booking flow can be proven
 * end to end without a courier. It is not offered, and cannot be selected, in
 * development or production.
 */

export class DeliveryPartnerError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DeliveryPartnerError';
  }
}

function notBuilt(label) {
  const message = `${label} integration is not available yet. Your details are saved, but shipments cannot be booked through ${label} until the integration is completed.`;
  return {
    available: false,
    async testConnection() {
      return { ok: false, message };
    },
    async createShipment() {
      throw new DeliveryPartnerError(message);
    },
  };
}

const PARTNERS = {
  // SHIPROCKET is the live adapter, assigned below.
  SHIPROCKET: null,
  DELHIVERY: {
    label: 'Delhivery',
    fields: [
      { key: 'apiToken', label: 'API token', secret: true },
      { key: 'pickupLocation', label: 'Registered pickup location name', secret: false },
    ],
  },
  BLUEDART: {
    label: 'Blue Dart',
    fields: [
      { key: 'loginId', label: 'Login ID', secret: false },
      { key: 'licenseKey', label: 'Licence key', secret: true },
      { key: 'customerCode', label: 'Customer code', secret: false },
    ],
  },
  DHL: {
    label: 'DHL',
    fields: [
      { key: 'apiKey', label: 'API key', secret: true },
      { key: 'apiSecret', label: 'API secret', secret: true },
      { key: 'accountNumber', label: 'Account number', secret: false },
    ],
  },
  OTHER: {
    label: 'Other',
    fields: [
      { key: 'partnerName', label: 'Delivery partner name', secret: false },
      { key: 'apiKey', label: 'API key', secret: true },
    ],
  },
};

for (const [code, partner] of Object.entries(PARTNERS)) {
  if (code !== 'SHIPROCKET') Object.assign(partner, notBuilt(partner.label));
}

/**
 * The live Shiprocket adapter: its fields, checks and API calls replace the
 * placeholder entry. One instance per process, so a seller's token is reused
 * across bookings until it expires.
 */
PARTNERS.SHIPROCKET = createShiprocketAdapter({
  baseUrl: env.SHIPROCKET_API_BASE_URL || SHIPROCKET_DEFAULT_BASE_URL,
});

/** Whether an error from an adapter is a courier refusal safe to show the seller. */
export function isPartnerRefusal(error) {
  return error instanceof DeliveryPartnerError || error instanceof ShiprocketError;
}

/* --- Test-only adapter ---------------------------------------------------- */

/**
 * Behaves like a courier so the flow can be tested: the key `valid-key`
 * connects, `fail-booking` connects but every booking is refused, and anything
 * else fails to connect.
 */
const MOCK = {
  label: 'Test courier',
  fields: [{ key: 'apiKey', label: 'API key', secret: true }],
  available: true,
  async testConnection(credentials) {
    if (['valid-key', 'fail-booking'].includes(credentials.apiKey)) return { ok: true };
    return { ok: false, message: 'The test courier rejected these credentials.' };
  },
  async createShipment({ credentials, reference }) {
    if (credentials.apiKey !== 'valid-key') {
      throw new DeliveryPartnerError('The test courier could not book this shipment.');
    }
    return {
      providerShipmentId: `MOCK-${reference}`,
      awb: `AWB${reference.replace(/[^A-Za-z0-9]/g, '').slice(-10).toUpperCase()}`,
      trackingUrl: null,
    };
  },
};

function registry() {
  return env.isTest ? { ...PARTNERS, MOCK } : PARTNERS;
}

/** The partner for a code, or null if it is not one this deployment offers. */
export function getPartner(code) {
  return registry()[code] ?? null;
}

/** What the seller's configuration form needs. No adapter internals. */
export function listPartners() {
  return Object.entries(registry()).map(([code, partner]) => ({
    code,
    label: partner.label,
    available: partner.available,
    fields: partner.fields.map(({ key, label, secret, numeric }) => ({
      key,
      label,
      secret,
      ...(numeric && { numeric: true }),
    })),
  }));
}
