import crypto from 'node:crypto';
import logger from '../../config/logger.js';
import { normaliseIndianMobile } from '../../utils/phone.js';

/**
 * ==========================================================================
 *  SHIPROCKET ADAPTER — the only code that talks to Shiprocket.
 * ==========================================================================
 *
 * Built against Shiprocket's official API collection (apidocs.shiprocket.in,
 * Postman collection 8407119/SzYW1zB2), base https://apiv2.shiprocket.in/v1/external:
 *
 *   POST auth/login                {email, password} of an API USER
 *                                  -> {token}; a JWT valid for 10 days, sent as
 *                                  `Authorization: Bearer <token>`
 *   GET  settings/company/pickup   -> data.shipping_address[].pickup_location
 *                                  (the pickup location NAME orders must use)
 *   POST orders/create/adhoc       -> {order_id, shipment_id, status, awb_code?}
 *   POST courier/assign/awb        {shipment_id} -> {awb_assign_status,
 *                                  response.data.{awb_code, courier_name}}
 *   POST courier/generate/pickup   {shipment_id: [id]} -> {pickup_status,
 *                                  response.pickup_scheduled_date}
 *   GET  orders?search=<id>        finds an order by the order_id WE sent
 *                                  (Shiprocket's `channel_order_id`)
 *
 * The API user is created by the seller in Shiprocket: Settings -> API -> Add
 * New API User, with an email different from their main login. Shiprocket has
 * no separate sandbox: "any requests made using the valid API credentials will
 * affect the real-time data in your Shiprocket account".
 *
 * SECRETS
 * -------
 * The password goes only into the login body. The token lives only in this
 * process's memory, keyed by a hash of the credentials, and is never stored,
 * returned or logged. Error messages are built from Shiprocket's own `message`
 * and field errors, never from our request, so nothing we sent is echoed.
 *
 * RETRIES WITHOUT DUPLICATES
 * --------------------------
 * The order_id sent to Shiprocket is deterministic for a consignment
 * (`reference`). Before creating, the adapter searches for it; if an earlier
 * attempt created the Shiprocket order but failed later (no AWB yet, or our own
 * database write failed), the retry finds that order and carries on from it
 * instead of creating a second one. Shiprocket itself refuses a repeated
 * order_id ("order_id field cannot be equal to an already existing id").
 */

export const SHIPROCKET_DEFAULT_BASE_URL = 'https://apiv2.shiprocket.in/v1/external';
const TIMEOUT_MS = 20_000;
/** The token is valid for 10 days; renew a day early. */
const TOKEN_TTL_MS = 9 * 24 * 60 * 60 * 1000;

export class ShiprocketError extends Error {
  constructor(message, { status = null, retryable = false } = {}) {
    super(message);
    this.name = 'ShiprocketError';
    this.status = status;
    this.retryable = retryable;
  }
}

const rupees = (minor) => Math.round(Number(minor ?? 0)) / 100;

/** Shiprocket's own words for a refusal, made safe to show the seller. */
function describeFailure(body, fallback) {
  const parts = [];
  if (body && typeof body === 'object') {
    if (typeof body.message === 'string' && body.message.trim()) parts.push(body.message.trim());
    if (body.errors && typeof body.errors === 'object') {
      for (const [field, messages] of Object.entries(body.errors)) {
        const text = Array.isArray(messages) ? messages.join(' ') : String(messages);
        parts.push(`${field}: ${text}`);
      }
    }
    const awbError = body.response?.data?.awb_assign_error;
    if (typeof awbError === 'string' && awbError.trim()) parts.push(awbError.trim());
  }
  const text = parts.join(' — ') || fallback;
  return `Shiprocket: ${text}`.slice(0, 400);
}

/** IST "yyyy-mm-dd HH:MM", the documented order_date format. */
function istDate(date) {
  const ist = new Date(new Date(date ?? Date.now()).getTime() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().slice(0, 16).replace('T', ' ');
}

function splitName(full) {
  const words = String(full ?? '').trim().split(/\s+/).filter(Boolean);
  return { first: words[0] ?? 'Customer', last: words.slice(1).join(' ') };
}

/**
 * The documented create-adhoc body, from the marketplace's own order.
 *
 * Only THIS seller's lines in this consignment are sent, at the price the buyer
 * paid: selling_price is per unit in rupees inclusive of GST (the line total
 * divided by its quantity), and sub_total is the sum of those lines.
 */
export function buildAdhocOrder({ reference, order, lines, pickupLocation, contactEmail, parcel }) {
  const address = order.shippingAddress ?? {};
  const { first, last } = splitName(address.recipientName);
  const phone = normaliseIndianMobile(address.recipientPhone);

  const orderItems = lines.map((line) => {
    const unitInclusive = Number(line.lineTotal) / Number(line.orderedQuantity || line.quantity);
    return {
      name: String(line.name).slice(0, 200),
      sku: String(line.sku).slice(0, 100),
      units: line.quantity,
      selling_price: Math.round(unitInclusive) / 100,
      tax: Number(line.taxRateBasisPoints ?? 0) / 100,
    };
  });
  const subTotal =
    Math.round(orderItems.reduce((sum, item) => sum + item.selling_price * item.units, 0) * 100) / 100;

  return {
    order_id: reference,
    order_date: istDate(order.placedAt ?? order.createdAt),
    pickup_location: pickupLocation,
    billing_customer_name: first,
    billing_last_name: last,
    billing_address: String(address.line1 ?? '').slice(0, 190),
    billing_address_2: [address.line2, address.landmark].filter(Boolean).join(', ').slice(0, 190),
    billing_city: String(address.city ?? '').slice(0, 30),
    billing_pincode: String(address.pincode ?? '').trim(),
    billing_state: String(address.state ?? ''),
    billing_country: address.country || 'India',
    billing_email: contactEmail,
    billing_phone: phone,
    shipping_is_billing: true,
    order_items: orderItems,
    payment_method: order.paymentMethod === 'COD' ? 'COD' : 'Prepaid',
    sub_total: subTotal,
    length: parcel.lengthCm,
    breadth: parcel.breadthCm,
    height: parcel.heightCm,
    weight: parcel.weightKg,
  };
}

export function createShiprocketAdapter({
  fetchImpl = (...args) => globalThis.fetch(...args),
  baseUrl = SHIPROCKET_DEFAULT_BASE_URL,
  now = () => Date.now(),
} = {}) {
  const tokens = new Map();

  const cacheKey = (credentials) =>
    crypto
      .createHash('sha256')
      .update(`${credentials.email}\u0000${credentials.password}`)
      .digest('hex');

  async function call(path, { method = 'GET', body, token } = {}) {
    let response;
    try {
      response = await fetchImpl(`${baseUrl}/${path}`, {
        method,
        headers: {
          Accept: 'application/json',
          ...(body !== undefined && { 'Content-Type': 'application/json' }),
          ...(token && { Authorization: `Bearer ${token}` }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new ShiprocketError('Shiprocket could not be reached. Try again shortly.', { retryable: true });
    }

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    return { status: response.status, ok: response.ok, body: payload };
  }

  async function login(credentials, { fresh = false } = {}) {
    const key = cacheKey(credentials);
    const cached = tokens.get(key);
    if (!fresh && cached && cached.expiresAt > now()) return cached.token;

    const result = await call('auth/login', {
      method: 'POST',
      body: { email: credentials.email, password: credentials.password },
    });
    const token = result.body?.token;
    if (!result.ok || typeof token !== 'string' || !token) {
      tokens.delete(key);
      if (result.status === 401 || result.status === 400 || result.status === 403 || result.status === 422) {
        throw new ShiprocketError(
          describeFailure(result.body, 'the API user email or password was not accepted.'),
          { status: result.status },
        );
      }
      throw new ShiprocketError(describeFailure(result.body, `login failed (HTTP ${result.status}).`), {
        status: result.status,
        retryable: result.status >= 500 || result.status === 429,
      });
    }
    tokens.set(key, { token, expiresAt: now() + TOKEN_TTL_MS });
    return token;
  }

  /** An authenticated call; an expired token (401) is renewed once. */
  async function authed(credentials, path, options) {
    let token = await login(credentials);
    let result = await call(path, { ...options, token });
    if (result.status === 401) {
      token = await login(credentials, { fresh: true });
      result = await call(path, { ...options, token });
    }
    return result;
  }

  async function pickupLocations(credentials) {
    const result = await authed(credentials, 'settings/company/pickup');
    if (!result.ok) {
      throw new ShiprocketError(describeFailure(result.body, 'could not list pickup locations.'), {
        status: result.status,
      });
    }
    const rows = result.body?.data?.shipping_address;
    return Array.isArray(rows)
      ? rows.map((row) => row?.pickup_location).filter((name) => typeof name === 'string' && name)
      : [];
  }

  async function findOrder(credentials, reference) {
    const result = await authed(credentials, `orders?search=${encodeURIComponent(reference)}`);
    if (!result.ok || !Array.isArray(result.body?.data)) return null;
    const match = result.body.data.find((row) => String(row?.channel_order_id) === reference);
    if (!match) return null;
    const shipment = Array.isArray(match.shipments) ? match.shipments[0] : null;
    return {
      orderId: match.id ?? null,
      shipmentId: shipment?.id ?? null,
      awb: shipment?.awb || null,
      courierName: shipment?.courier || null,
      status: match.status ?? null,
    };
  }

  return {
    label: 'Shiprocket',
    available: true,
    fields: [
      { key: 'email', label: 'API user email', secret: false },
      { key: 'password', label: 'API user password', secret: true },
      { key: 'pickupLocation', label: 'Pickup location name (exactly as in Shiprocket)', secret: false },
      { key: 'lengthCm', label: 'Default package length (cm)', secret: false, numeric: true },
      { key: 'breadthCm', label: 'Default package breadth (cm)', secret: false, numeric: true },
      { key: 'heightCm', label: 'Default package height (cm)', secret: false, numeric: true },
      { key: 'weightKg', label: 'Default package weight (kg)', secret: false, numeric: true },
    ],

    /** Shape checks that need no network: the documented minimums. */
    validateSettings(settings) {
      const errors = [];
      if (settings.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(settings.email)) {
        errors.push({ key: 'email', message: 'API user email is not a valid email address' });
      }
      for (const key of ['lengthCm', 'breadthCm', 'heightCm']) {
        const value = Number(settings[key]);
        if (settings[key] !== undefined && !(Number.isFinite(value) && value > 0.5 && value <= 500)) {
          errors.push({ key, message: 'Must be a number of centimetres above 0.5' });
        }
      }
      if (settings.weightKg !== undefined) {
        const weight = Number(settings.weightKg);
        if (!(Number.isFinite(weight) && weight > 0 && weight <= 500)) {
          errors.push({ key: 'weightKg', message: 'Must be a number of kilograms above 0' });
        }
      }
      return errors;
    },

    /**
     * A REAL check: log in as the API user, list the account's pickup
     * locations, and confirm the configured one is among them — the exact
     * name an order must carry.
     */
    async testConnection(credentials) {
      try {
        const names = await pickupLocations(credentials);
        if (!names.includes(credentials.pickupLocation)) {
          return {
            ok: false,
            message:
              names.length > 0
                ? `Logged in to Shiprocket, but the pickup location "${credentials.pickupLocation}" is not in your account. Use one of: ${names.join(', ')}.`
                : 'Logged in to Shiprocket, but your account has no pickup locations. Add one in Shiprocket (Settings → Pickup Addresses) first.',
            pickupLocations: names,
          };
        }
        return { ok: true, pickupLocations: names };
      } catch (error) {
        if (error instanceof ShiprocketError) return { ok: false, message: error.message };
        throw error;
      }
    },

    /**
     * Book one consignment: find-or-create the Shiprocket order, assign an AWB,
     * request a pickup. Throws ShiprocketError when no AWB is obtained; nothing
     * here reports a booking that Shiprocket did not confirm.
     */
    async createShipment({ credentials, reference, order, lines, contactEmail, parcel }) {
      let existing = await findOrder(credentials, reference);

      if (!existing) {
        const body = buildAdhocOrder({
          reference,
          order,
          lines,
          pickupLocation: credentials.pickupLocation,
          contactEmail,
          parcel,
        });
        const created = await authed(credentials, 'orders/create/adhoc', { method: 'POST', body });
        if (!created.ok || !created.body?.shipment_id) {
          // A refused duplicate order_id means an earlier attempt got there first.
          existing = await findOrder(credentials, reference);
          if (!existing) {
            throw new ShiprocketError(describeFailure(created.body, 'the order was not created.'), {
              status: created.status,
              retryable: created.status >= 500 || created.status === 429,
            });
          }
        } else {
          existing = {
            orderId: created.body.order_id ?? null,
            shipmentId: created.body.shipment_id,
            awb: created.body.awb_code || null,
            courierName: created.body.courier_name || null,
          };
        }
      }

      if (!existing.shipmentId) {
        throw new ShiprocketError('Shiprocket: the order exists but has no shipment to assign a courier to.');
      }

      let { awb, courierName } = existing;
      if (!awb) {
        const assigned = await authed(credentials, 'courier/assign/awb', {
          method: 'POST',
          body: { shipment_id: existing.shipmentId },
        });
        const data = assigned.body?.response?.data;
        awb = typeof data?.awb_code === 'string' || typeof data?.awb_code === 'number' ? String(data.awb_code) : '';
        if (!assigned.ok || Number(assigned.body?.awb_assign_status) !== 1 || !awb) {
          throw new ShiprocketError(
            describeFailure(
              assigned.body,
              'no courier could be assigned (check the pincode is serviceable and your Shiprocket wallet balance).',
            ),
            { status: assigned.status, retryable: assigned.status >= 500 || assigned.status === 429 },
          );
        }
        courierName = data?.courier_name || courierName;
      }

      // Best effort: the AWB is the booking; a pickup can also be requested in Shiprocket.
      let pickupScheduledAt = null;
      try {
        const pickup = await authed(credentials, 'courier/generate/pickup', {
          method: 'POST',
          body: { shipment_id: [existing.shipmentId] },
        });
        pickupScheduledAt = pickup.body?.response?.pickup_scheduled_date ?? null;
        if (!pickup.ok) {
          logger.warn('Shiprocket pickup request was not accepted', {
            shipmentId: String(existing.shipmentId),
            status: pickup.status,
          });
        }
      } catch {
        logger.warn('Shiprocket pickup request failed', { shipmentId: String(existing.shipmentId) });
      }

      return {
        providerShipmentId: String(existing.shipmentId),
        providerOrderId: existing.orderId != null ? String(existing.orderId) : null,
        awb: String(awb),
        courierName: courierName || null,
        pickupScheduledAt,
        trackingUrl: null,
      };
    },

    /** For tests: forget cached tokens. */
    clearTokens() {
      tokens.clear();
    },
  };
}

export default createShiprocketAdapter;
