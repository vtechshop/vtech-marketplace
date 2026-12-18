import { describe, it, expect } from 'vitest';
import {
  createShiprocketAdapter,
  buildAdhocOrder,
  ShiprocketError,
} from '../../src/services/shipping/shiprocket.adapter.js';
import { createFakeShiprocket, SR_BASE } from '../helpers/fakeShiprocket.js';

/**
 * The Shiprocket adapter against the documented contract. No network: a fake
 * that answers with the documented shapes records what was sent.
 */

const ORDER = {
  orderNumber: 'ORD-20261218-ABC123',
  placedAt: new Date('2026-12-18T06:30:00Z'),
  paymentMethod: 'COD',
  shippingAddress: {
    recipientName: 'Asha Rani Kumar',
    recipientPhone: '+91 98765 43210',
    line1: '12 MG Road',
    line2: 'Flat 4',
    landmark: 'Near the park',
    city: 'Bengaluru',
    state: 'Karnataka',
    country: 'India',
    pincode: '560001',
  },
};
const LINES = [
  // 2 units at ₹944.00 each inclusive of 18% GST (lineTotal in paise).
  { name: 'Steel bottle', sku: 'SKU-1', quantity: 2, orderedQuantity: 2, lineTotal: 188_800, taxRateBasisPoints: 1800 },
  { name: 'Lunch box', sku: 'SKU-2', quantity: 1, orderedQuantity: 3, lineTotal: 90_000, taxRateBasisPoints: 500 },
];
const PARCEL = { lengthCm: 20, breadthCm: 15, heightCm: 10, weightKg: 1.2 };

function setup(options) {
  const fake = createFakeShiprocket(options);
  const adapter = createShiprocketAdapter({ fetchImpl: fake.fetchImpl, baseUrl: SR_BASE });
  const credentials = { ...fake.credentials, pickupLocation: 'Warehouse A', ...PARCEL };
  return { fake, adapter, credentials };
}

describe('the create-adhoc body', () => {
  it('maps the order, this consignment’s lines, payment method and parcel to the documented fields', () => {
    const body = buildAdhocOrder({
      reference: 'ORD-20261218-ABC123-1',
      order: ORDER,
      lines: LINES,
      pickupLocation: 'Warehouse A',
      contactEmail: 'seller@business.test',
      parcel: PARCEL,
    });

    expect(body).toMatchObject({
      order_id: 'ORD-20261218-ABC123-1',
      order_date: '2026-12-18 12:00', // IST
      pickup_location: 'Warehouse A',
      billing_customer_name: 'Asha',
      billing_last_name: 'Rani Kumar',
      billing_address: '12 MG Road',
      billing_address_2: 'Flat 4, Near the park',
      billing_city: 'Bengaluru',
      billing_pincode: '560001',
      billing_state: 'Karnataka',
      billing_country: 'India',
      billing_email: 'seller@business.test',
      billing_phone: '9876543210',
      shipping_is_billing: true,
      payment_method: 'COD',
      length: 20,
      breadth: 15,
      height: 10,
      weight: 1.2,
    });
    expect(body.order_items).toEqual([
      { name: 'Steel bottle', sku: 'SKU-1', units: 2, selling_price: 944, tax: 18 },
      // Partial line: price per unit from the whole line (₹900 / 3), 1 unit shipped.
      { name: 'Lunch box', sku: 'SKU-2', units: 1, selling_price: 300, tax: 5 },
    ]);
    expect(body.sub_total).toBe(2188);
  });

  it('sends Prepaid for anything that is not cash on delivery', () => {
    const body = buildAdhocOrder({
      reference: 'R-1',
      order: { ...ORDER, paymentMethod: 'UPI' },
      lines: LINES,
      pickupLocation: 'X',
      contactEmail: 'a@b.co',
      parcel: PARCEL,
    });
    expect(body.payment_method).toBe('Prepaid');
  });
});

describe('testConnection — a real login and pickup-location check', () => {
  it('connects when the API user logs in and the pickup location exists', async () => {
    const { fake, adapter, credentials } = setup({ pickupLocations: ['Warehouse A', 'Store B'] });

    const result = await adapter.testConnection(credentials);

    expect(result).toEqual({ ok: true, pickupLocations: ['Warehouse A', 'Store B'] });
    const [login, pickup] = fake.state.calls;
    expect(login).toMatchObject({ method: 'POST', path: 'auth/login', authorization: null });
    expect(login.body).toEqual({ email: credentials.email, password: credentials.password });
    expect(pickup).toMatchObject({ method: 'GET', path: 'settings/company/pickup', authorization: 'Bearer jwt-token-1' });
  });

  it('fails with Shiprocket’s reason for a wrong password, never echoing it', async () => {
    const { adapter, credentials } = setup();

    const result = await adapter.testConnection({ ...credentials, password: 'wrong-password-9' });

    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/Invalid email and password/);
    expect(result.message).not.toContain('wrong-password-9');
  });

  it('fails, listing the real names, when the pickup location is not in the account', async () => {
    const { adapter, credentials } = setup({ pickupLocations: ['Warehouse A'] });

    const result = await adapter.testConnection({ ...credentials, pickupLocation: 'Godown' });

    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/"Godown" is not in your account/);
    expect(result.message).toMatch(/Warehouse A/);
  });

  it('reports an unreachable API plainly', async () => {
    const { fake, adapter, credentials } = setup();
    fake.state.fail.network = true;

    const result = await adapter.testConnection(credentials);

    expect(result).toEqual({ ok: false, message: 'Shiprocket could not be reached. Try again shortly.' });
  });
});

describe('createShipment', () => {
  const book = (adapter, credentials, reference = 'ORD-1-1') =>
    adapter.createShipment({
      credentials,
      reference,
      order: ORDER,
      lines: LINES,
      contactEmail: 'seller@business.test',
      parcel: PARCEL,
    });

  it('creates the order, assigns an AWB, requests pickup — in that order — and returns the ids', async () => {
    const { fake, adapter, credentials } = setup();

    const result = await book(adapter, credentials);

    expect(fake.state.calls.map((call) => `${call.method} ${call.path.split('?')[0]}`)).toEqual([
      'POST auth/login',
      'GET orders',
      'POST orders/create/adhoc',
      'POST courier/assign/awb',
      'POST courier/generate/pickup',
    ]);
    expect(result).toEqual({
      providerShipmentId: '800001',
      providerOrderId: '900001',
      awb: 'SRAWB800001',
      courierName: 'Xpressbees 1kg',
      pickupScheduledAt: '2026-12-19 12:00:00',
      trackingUrl: null,
    });
    const assign = fake.state.calls.find((call) => call.path === 'courier/assign/awb');
    expect(assign.body).toEqual({ shipment_id: 800001 });
  });

  it('reuses the token for the next booking', async () => {
    const { fake, adapter, credentials } = setup();
    await book(adapter, credentials, 'ORD-1-1');
    await book(adapter, credentials, 'ORD-2-1');
    expect(fake.state.calls.filter((call) => call.path === 'auth/login')).toHaveLength(1);
  });

  it('a refused AWB throws, with Shiprocket’s reason, and a retry reuses the order rather than creating another', async () => {
    const { fake, adapter, credentials } = setup();
    fake.state.fail.awb = {
      once: true,
      status: 400,
      body: { message: 'Insufficient balance in wallet', status_code: 400 },
    };

    await expect(book(adapter, credentials)).rejects.toThrow(ShiprocketError);
    await expect(book(adapter, credentials)).resolves.toMatchObject({ awb: 'SRAWB800001' });

    expect(fake.state.calls.filter((call) => call.path === 'orders/create/adhoc')).toHaveLength(1);
    expect(fake.state.orders.size).toBe(1);
  });

  it('an order creation refused by Shiprocket throws with its field errors', async () => {
    const { fake, adapter, credentials } = setup();
    fake.state.fail.create = {
      status: 422,
      body: { message: 'Oops! Invalid Data.', errors: { billing_pincode: ['The billing pincode is invalid.'] } },
    };

    await expect(book(adapter, credentials)).rejects.toThrow(/billing_pincode: The billing pincode is invalid/);
    expect(fake.state.calls.some((call) => call.path === 'courier/assign/awb')).toBe(false);
  });

  it('renews an expired token once and carries on', async () => {
    const { fake, adapter, credentials } = setup();
    await adapter.testConnection(credentials);
    // Shiprocket stops accepting the cached token.
    const original = fake.fetchImpl;
    let rejected = false;
    const flaky = createShiprocketAdapter({
      baseUrl: SR_BASE,
      fetchImpl: async (url, init) => {
        if (!rejected && init?.headers?.Authorization) {
          rejected = true;
          return new Response(JSON.stringify({ message: 'Token has expired' }), { status: 401 });
        }
        return original(url, init);
      },
    });

    await expect(flaky.testConnection(credentials)).resolves.toMatchObject({ ok: true });
  });
});

describe('field checks', () => {
  it('requires documented minimum sizes and a real email', () => {
    const { adapter } = setup();
    const errors = adapter.validateSettings({
      email: 'not-an-email',
      lengthCm: '0.4',
      breadthCm: '10',
      heightCm: 'abc',
      weightKg: '0',
    });
    expect(errors.map((error) => error.key).sort()).toEqual(['email', 'heightCm', 'lengthCm', 'weightKg']);
  });
});
