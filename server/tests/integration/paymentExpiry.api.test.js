import { describe, it, expect, beforeEach } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, addressInput } from '../helpers/factories.js';
import {
  CHANNELS,
  ORDER_STATUS,
  PAYMENT_STATUS,
  PAYMENT_TXN_STATUS,
  PRODUCT_STATUS,
} from '../../src/constants/status.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import Inventory from '../../src/models/Inventory.js';
import inventoryService from '../../src/services/inventory.service.js';
import { signWebhookBody } from '../../src/services/payment/providers/mock.provider.js';
import { __testing as maintenance } from '../../src/maintenance/index.js';

/**
 * ==========================================================================
 *  WHAT THE SCHEDULED SWEEP DOES TO REAL PAYMENTS
 * ==========================================================================
 *
 * `maintenanceScheduler.test.js` proves the sweep is CALLED. This proves the
 * thing being called is the real one, does the right thing to a real payment
 * and a real order, and can be run again without doing it twice.
 *
 * Everything here runs the job exactly as the scheduler runs it — through the
 * registered entry in the jobs table, not by calling the service directly — so
 * a table that pointed somewhere harmless would fail these tests.
 */

const ORDERS = '/api/v1/customer/orders';
const PAYMENTS = '/api/v1/customer/payments';
const CART = '/api/v1/customer/cart';
const ADDRESSES = '/api/v1/customer/addresses';
const WEBHOOK = '/api/v1/payments/webhook/mock';

/** The job the scheduler actually runs. */
const paymentSweep = maintenance.JOBS.find((job) => job.name === 'payment.expireStaleAttempts');

let seller;

beforeEach(async () => {
  ({ seller } = await makeSeller());
});

async function publishedProduct(stock = 500) {
  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2C],
    b2c: b2cConfig(),
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();

  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { 'buckets.ALL.onHand': stock, 'buckets.ALL.available': stock } },
  );

  return product;
}

/** A real order, placed through the real endpoints, awaiting payment. */
async function placedOrder({ quantity = 2, stock = 500 } = {}) {
  const session = await registerAndLogin();
  const product = await publishedProduct(stock);

  const address = await authed(session.token).post(ADDRESSES).send(addressInput());
  await authed(session.token).post(`${CART}/items`).send({ productId: product.id, quantity });

  const placed = await authed(session.token)
    .post(ORDERS)
    .send({ shippingAddressId: address.body.data.address.id });

  if (placed.status !== 201) {
    throw new Error(`order fixture failed: ${placed.status} ${JSON.stringify(placed.body)}`);
  }

  return { ...session, product, orderId: placed.body.data.order.id };
}

const initiate = (token, orderId) =>
  authed(token).post(PAYMENTS).send({ orderId, method: 'UPI' });

/** Move an attempt's expiry into the past, the way fifteen real minutes would. */
const backdate = (paymentId) =>
  Payment.updateOne({ _id: paymentId }, { $set: { expiresAt: new Date(Date.now() - 1_000) } });

const availableOf = async (productId) =>
  (await Inventory.findOne({ product: productId })).buckets.ALL.available;

/** The condition the payment page polls on — see `usePayment` in the client. */
const stillPolling = (status) => status === 'INITIATED' || status === 'PENDING';

describe('the scheduled sweep, against real payments', () => {
  it('leaves an attempt that has not expired alone', async () => {
    const { token, orderId } = await placedOrder();
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;

    const result = await paymentSweep.run();

    expect(result.expired).toBe(0);
    expect((await Payment.findById(paymentId)).status).toBe(PAYMENT_TXN_STATUS.PENDING);
  });

  it('fails an expired attempt, releases the stock, and leaves the order retryable', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 3 });
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;

    expect(await availableOf(product._id)).toBe(497);
    await backdate(paymentId);

    const result = await paymentSweep.run();
    expect(result.expired).toBe(1);

    const payment = await Payment.findById(paymentId);
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.FAILED);
    expect(payment.failure.code).toBe('EXPIRED');
    expect(payment.failure.message).toMatch(/expired/i);
    // Nothing was charged and nothing was invented: no PAID, no reference.
    expect(payment.paidAt ?? null).toBeNull();

    const order = await Order.findById(orderId);
    expect(order.paymentStatus).toBe(PAYMENT_STATUS.FAILED);
    // The ORDER stays payable — expiry frees the attempt, it does not kill the
    // order the customer may still want to pay for.
    expect(order.status).toBe(ORDER_STATUS.PAYMENT_PENDING);
    expect(order.stockReserved).toBe(false);

    expect(await availableOf(product._id), 'the stock was not given back').toBe(500);
  });

  it('leaves the payment in a state the page stops polling on', async () => {
    const { token, orderId } = await placedOrder();
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;

    expect(stillPolling((await Payment.findById(paymentId)).status)).toBe(true);

    await backdate(paymentId);
    await paymentSweep.run();

    const seen = await authed(token).get(`${PAYMENTS}/${paymentId}`);
    expect(seen.status).toBe(200);
    expect(
      stillPolling(seen.body.data.payment.status),
      'the payment page would poll this status for ever',
    ).toBe(false);
    // And the reason is on the record the page reads, so the panel can say why.
    expect(seen.body.data.payment.failure.code).toBe('EXPIRED');
  });

  it('does not expire the same attempt twice', async () => {
    const { token, orderId } = await placedOrder();
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;
    await backdate(paymentId);

    expect((await paymentSweep.run()).expired).toBe(1);
    const firstPass = await Payment.findById(paymentId);

    expect((await paymentSweep.run()).expired).toBe(0);
    const secondPass = await Payment.findById(paymentId);

    expect(secondPass.status).toBe(firstPass.status);
    expect(secondPass.failure.at.toISOString()).toBe(firstPass.failure.at.toISOString());
    expect(secondPass.statusHistory).toHaveLength(firstPass.statusHistory.length);
  });

  it('sweeps several expired attempts in one run', async () => {
    const ids = [];
    for (const _ of [1, 2, 3]) {
      // eslint-disable-next-line no-await-in-loop
      const { token, orderId } = await placedOrder();
      // eslint-disable-next-line no-await-in-loop
      const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;
      // eslint-disable-next-line no-await-in-loop
      await backdate(paymentId);
      ids.push(paymentId);
    }

    const result = await paymentSweep.run();

    expect(result.expired).toBe(3);
    for (const id of ids) {
      // eslint-disable-next-line no-await-in-loop
      expect((await Payment.findById(id)).status).toBe(PAYMENT_TXN_STATUS.FAILED);
    }
  });

  it('never touches a payment the provider already settled', async () => {
    const { token, orderId } = await placedOrder();
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;
    const payment = await Payment.findById(paymentId);

    // The gateway confirms, signed, exactly as it would in production.
    const event = {
      id: 'evt_sweep_leaves_paid_alone',
      type: 'payment.captured',
      paymentId: payment.providerPaymentId,
      status: 'PAID',
      reference: 'bank_ref_sweep_1',
      amount: payment.amount,
      currency: 'INR',
    };
    const raw = JSON.stringify(event);
    const delivered = await api()
      .post(WEBHOOK)
      .set('Content-Type', 'application/json')
      .set('X-Mock-Signature', signWebhookBody(raw))
      .send(raw);
    expect(delivered.status).toBeLessThan(400);
    expect((await Payment.findById(paymentId)).status).toBe(PAYMENT_TXN_STATUS.PAID);

    // Even with an expiry in the past, a settled payment is not for sweeping.
    await backdate(paymentId);
    const result = await paymentSweep.run();

    expect(result.expired).toBe(0);
    const after = await Payment.findById(paymentId);
    expect(after.status, 'the sweep un-paid a paid payment').toBe(PAYMENT_TXN_STATUS.PAID);
    expect((await Order.findById(orderId)).paymentStatus).toBe(PAYMENT_STATUS.VERIFIED);
  });

  it('lets the customer open a fresh attempt after one expired', async () => {
    const { token, orderId, product } = await placedOrder();
    const first = (await initiate(token, orderId)).body.data.payment.paymentId;
    await backdate(first);
    await paymentSweep.run();

    const retry = await initiate(token, orderId);

    expect(retry.status).toBeLessThan(400);
    const second = retry.body.data.payment.paymentId;
    expect(second).not.toBe(first);
    expect(retry.body.data.payment.status).toBe(PAYMENT_TXN_STATUS.PENDING);

    // The retry re-reserves the stock the expiry released.
    expect(await availableOf(product._id)).toBe(498);
    expect((await Payment.findById(first)).status).toBe(PAYMENT_TXN_STATUS.FAILED);
  });

  it('still refuses an unsigned claim of payment on the fresh attempt', async () => {
    const { token, orderId } = await placedOrder();
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;

    // What the browser can send: a claim, with no signature to back it.
    const claimed = await authed(token)
      .post(`${PAYMENTS}/${paymentId}/verify`)
      .send({ providerPayload: { outcome: 'PAID' } });

    const after = await Payment.findById(paymentId);
    expect(after.status, 'an unsigned browser claim settled a payment').not.toBe(
      PAYMENT_TXN_STATUS.PAID,
    );
    expect(claimed.body?.data?.payment?.status ?? after.status).not.toBe(PAYMENT_TXN_STATUS.PAID);
    expect((await Order.findById(orderId)).paymentStatus).not.toBe(PAYMENT_STATUS.VERIFIED);
  });
});
