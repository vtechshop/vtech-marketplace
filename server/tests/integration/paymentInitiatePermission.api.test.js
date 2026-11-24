import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * B8 — BOTH DOORS TO "OPEN A PAYMENT" ARE GUARDED BY THE SAME PERMISSION.
 *
 * `POST /customer/payments` required PAYMENT_INITIATE.
 * `POST /customer/orders/:orderId/payment/initiate` opens the SAME attempt
 * through the SAME service, but needed only the orders router's ORDER_READ_OWN.
 *
 * Every role that can read its own orders also holds PAYMENT_INITIATE today, so
 * no real account can tell the difference — which is exactly why this has to be
 * asserted rather than assumed: the first role that reads orders without paying
 * for them (a support viewer, a read-only team seat) would have walked through
 * the second door. So a role is given ORDER_READ_OWN WITHOUT PAYMENT_INITIATE
 * here, by withholding that one permission from what `authenticate` resolves.
 */

const gate = vi.hoisted(() => ({ withholdInitiate: false }));

vi.mock('../../src/constants/permissions.js', async () => {
  const actual = await vi.importActual('../../src/constants/permissions.js');
  return {
    ...actual,
    resolvePermissions: (roles) => {
      const granted = actual.resolvePermissions(roles);
      return gate.withholdInitiate
        ? granted.filter((permission) => permission !== actual.PERMISSIONS.PAYMENT_INITIATE)
        : granted;
    },
  };
});

/* eslint-disable import/first */
import { authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, addressInput } from '../helpers/factories.js';
import { CHANNELS, PRODUCT_STATUS } from '../../src/constants/status.js';
import Payment from '../../src/models/Payment.js';
import Inventory from '../../src/models/Inventory.js';
import inventoryService from '../../src/services/inventory.service.js';
/* eslint-enable import/first */

const ORDERS = '/api/v1/customer/orders';
const PAYMENTS = '/api/v1/customer/payments';

let seller;

beforeEach(async () => {
  gate.withholdInitiate = false;
  ({ seller } = await makeSeller());
});

afterEach(() => {
  gate.withholdInitiate = false;
});

async function placedOrder() {
  const session = await registerAndLogin();
  const product = await makeProduct({ seller, channels: [CHANNELS.B2C], b2c: b2cConfig() });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne({ _id: inventory._id }, { $set: { 'buckets.ALL.onHand': 10, 'buckets.ALL.available': 10 } });

  const address = await authed(session.token).post('/api/v1/customer/addresses').send(addressInput());
  await authed(session.token).post('/api/v1/customer/cart/items').send({ productId: product.id, quantity: 1 });
  const placed = await authed(session.token).post(ORDERS).send({ shippingAddressId: address.body.data.address.id });
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);
  return { ...session, orderId: placed.body.data.order.id };
}

describe('B8 — PAYMENT_INITIATE guards both initiate routes', () => {
  it('a buyer WITH the permission can open an attempt through either route', async () => {
    const a = await placedOrder();
    const b = await placedOrder();

    expect((await authed(a.token).post(PAYMENTS).send({ orderId: a.orderId, method: 'UPI' })).status).toBe(200);
    expect((await authed(b.token).post(`${ORDERS}/${b.orderId}/payment/initiate`).send({ method: 'UPI' })).status).toBe(200);
  });

  it('WITHOUT it, both routes refuse with 403 — and nothing is opened', async () => {
    const { token, orderId } = await placedOrder();
    gate.withholdInitiate = true;

    const direct = await authed(token).post(PAYMENTS).send({ orderId, method: 'UPI' });
    const viaOrder = await authed(token).post(`${ORDERS}/${orderId}/payment/initiate`).send({ method: 'UPI' });

    expect(direct.status).toBe(403);
    expect(viaOrder.status).toBe(403);
    expect(await Payment.countDocuments({ order: orderId })).toBe(0);
  });

  it('withholding it touches nothing else: the buyer still reads their own order', async () => {
    const { token, orderId } = await placedOrder();
    gate.withholdInitiate = true;

    expect((await authed(token).get(`${ORDERS}/${orderId}`)).status).toBe(200);
  });

  it('ownership still comes first for a permitted caller: another buyer\'s order is 404 on the second route', async () => {
    const { orderId } = await placedOrder();
    const intruder = await registerAndLogin();

    const res = await authed(intruder.token).post(`${ORDERS}/${orderId}/payment/initiate`).send({ method: 'UPI' });

    expect(res.status).toBe(404);
    expect(await Payment.countDocuments({ order: orderId })).toBe(0);
  });
});
