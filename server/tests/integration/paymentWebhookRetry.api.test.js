import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, addressInput } from '../helpers/factories.js';
import { CHANNELS, PRODUCT_STATUS, ORDER_STATUS, PAYMENT_TXN_STATUS } from '../../src/constants/status.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import PaymentEvent from '../../src/models/PaymentEvent.js';
import Inventory from '../../src/models/Inventory.js';
import inventoryService from '../../src/services/inventory.service.js';
import paymentService from '../../src/services/payment.service.js';
import { signWebhookBody } from '../../src/services/payment/providers/mock.provider.js';

/**
 * ==========================================================================
 *  A WEBHOOK THAT FAILED TO APPLY CAN BE RETRIED
 * ==========================================================================
 *
 * The gateway's callback is recorded (one row per event id) and then applied.
 * If applying it failed — a database blip, a transaction that could not commit
 * — the row stayed, and the gateway's retry of the very same event was answered
 * "duplicate" without ever taking effect. A payment the customer had made was
 * never confirmed, and the expiry sweep then failed it and released its stock.
 *
 * What is proved here, against the real endpoint and the database:
 *
 *   1. a failed apply leaves the event retryable, and the retry confirms it;
 *   2. an applied event is still a duplicate, however often it is resent;
 *   3. nothing is ever applied twice — stock is committed exactly once;
 *   4. the checks in front of all this are where they were: a bad signature is
 *      refused and a wrong amount fails the payment.
 *
 * The failure is produced by making ONE database read inside the apply throw.
 * Everything else is the real code.
 */

const ORDERS = '/api/v1/customer/orders';
const PAYMENTS = '/api/v1/customer/payments';
const CART = '/api/v1/customer/cart';
const ADDRESSES = '/api/v1/customer/addresses';
const WEBHOOK = '/api/v1/payments/webhook/mock';

let seller;

beforeEach(async () => {
  ({ seller } = await makeSeller());
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function publishedProduct(stock = 500) {
  const product = await makeProduct({ seller, channels: [CHANNELS.B2C], b2c: b2cConfig() });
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

/** An order with one open payment attempt, made through the real endpoints. */
async function openAttempt({ quantity = 2 } = {}) {
  const session = await registerAndLogin();
  const product = await publishedProduct();
  const address = await authed(session.token).post(ADDRESSES).send(addressInput());
  await authed(session.token).post(`${CART}/items`).send({ productId: product.id, quantity });
  const placed = await authed(session.token)
    .post(ORDERS)
    .send({ shippingAddressId: address.body.data.address.id });
  if (placed.status !== 201) throw new Error(`order fixture failed: ${placed.status}`);

  const orderId = placed.body.data.order.id;
  const started = await authed(session.token).post(PAYMENTS).send({ orderId, method: 'UPI' });
  if (started.status >= 400) throw new Error(`payment fixture failed: ${started.status}`);

  const payment = await Payment.findById(started.body.data.payment.paymentId);
  return { ...session, product, orderId, payment, quantity };
}

/** A signed callback, exactly as the gateway sends one. The same body is the same event. */
function send(event, { signature } = {}) {
  const raw = JSON.stringify(event);
  return api()
    .post(WEBHOOK)
    .set('Content-Type', 'application/json')
    .set('X-Mock-Signature', signature ?? signWebhookBody(raw))
    .send(raw);
}

const paidEvent = (payment, id) => ({
  id,
  type: 'payment.captured',
  paymentId: payment.providerPaymentId,
  status: 'PAID',
  reference: 'bank_ref_retry',
  amount: payment.amount,
  currency: 'INR',
});

/** Make the next read of the order — the first thing the apply does with it — fail. */
function failNextApply(times = 1) {
  const spy = vi.spyOn(Order, 'findById');
  for (let i = 0; i < times; i += 1) {
    spy.mockImplementationOnce(() => {
      throw new Error('database went away');
    });
  }
  return spy;
}

const onHandOf = async (productId) => (await Inventory.findOne({ product: productId })).buckets.ALL.onHand;
const reservedOf = async (productId) => (await Inventory.findOne({ product: productId })).buckets.ALL.reserved;
const eventsFor = (eventId) => PaymentEvent.find({ provider: 'mock', eventId });

describe('a webhook is applied once, and recorded as applied', () => {
  it('confirms the payment, commits the stock and stamps the event', async () => {
    const { payment, orderId, product, quantity } = await openAttempt();

    const res = await send(paidEvent(payment, 'evt_retry_ok_1'));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ processed: true, changed: true, status: PAYMENT_TXN_STATUS.PAID });

    expect((await Payment.findById(payment._id)).status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
    expect(await onHandOf(product._id)).toBe(500 - quantity);

    const [event, ...rest] = await eventsFor('evt_retry_ok_1');
    expect(rest).toEqual([]);
    expect(event.processedAt).toBeInstanceOf(Date);
    expect(event.outcome).toBe(PAYMENT_TXN_STATUS.PAID);
  });

  it('answers the same event again as a duplicate, and changes nothing', async () => {
    const { payment, orderId, product, quantity } = await openAttempt();
    const event = paidEvent(payment, 'evt_retry_dup_1');

    await send(event);
    const stamped = (await eventsFor('evt_retry_dup_1'))[0].processedAt.getTime();
    const history = (await Payment.findById(payment._id)).statusHistory.length;

    for (let i = 0; i < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const again = await send(event);
      expect(again.status).toBe(200);
      expect(again.body.data).toMatchObject({ processed: false, reason: 'DUPLICATE_EVENT' });
    }

    expect(await eventsFor('evt_retry_dup_1')).toHaveLength(1);
    expect((await eventsFor('evt_retry_dup_1'))[0].processedAt.getTime()).toBe(stamped);
    expect((await Payment.findById(payment._id)).statusHistory).toHaveLength(history);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
    expect(await onHandOf(product._id)).toBe(500 - quantity);
  });
});

describe('a webhook whose apply failed is not lost', () => {
  it('fails loudly, leaves the event unstamped and the payment untouched', async () => {
    const { payment, orderId, product, quantity } = await openAttempt();
    failNextApply();

    const res = await send(paidEvent(payment, 'evt_retry_fail_1'));
    // Not a 2xx: the gateway must be told to send it again.
    expect(res.status).toBeGreaterThanOrEqual(500);

    const [event, ...rest] = await eventsFor('evt_retry_fail_1');
    expect(rest).toEqual([]);
    expect(event.processedAt).toBeNull();
    expect(event.outcome).toBeNull();

    // Nothing half-applied.
    expect((await Payment.findById(payment._id)).status).toBe(PAYMENT_TXN_STATUS.PENDING);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.PAYMENT_PENDING);
    expect(await onHandOf(product._id)).toBe(500);
    expect(await reservedOf(product._id)).toBe(quantity);
  });

  it('the identical retry confirms the payment — it is not answered as a duplicate', async () => {
    const { payment, orderId, product, quantity } = await openAttempt();
    const event = paidEvent(payment, 'evt_retry_recover_1');

    failNextApply();
    expect((await send(event)).status).toBeGreaterThanOrEqual(500);

    // The gateway retries: the same bytes, the same event id.
    const retry = await send(event);
    expect(retry.status).toBe(200);
    expect(retry.body.data).toMatchObject({ processed: true, changed: true, status: PAYMENT_TXN_STATUS.PAID });

    const paid = await Payment.findById(payment._id);
    expect(paid.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(paid.verification.verifiedVia).toBe('WEBHOOK');
    expect(paid.verification.reference).toBe('bank_ref_retry');
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
    expect(await onHandOf(product._id)).toBe(500 - quantity);
    expect(await reservedOf(product._id)).toBe(0);

    // Still one row for the event, now stamped.
    const [stored, ...rest] = await eventsFor('evt_retry_recover_1');
    expect(rest).toEqual([]);
    expect(stored.processedAt).toBeInstanceOf(Date);
    expect(stored.outcome).toBe(PAYMENT_TXN_STATUS.PAID);
  });

  it('survives several failures in a row, then applies exactly once however often it is resent', async () => {
    const { payment, orderId, product, quantity } = await openAttempt();
    const event = paidEvent(payment, 'evt_retry_many_1');

    failNextApply(2);
    expect((await send(event)).status).toBeGreaterThanOrEqual(500);
    expect((await send(event)).status).toBeGreaterThanOrEqual(500);
    expect((await Payment.findById(payment._id)).status).toBe(PAYMENT_TXN_STATUS.PENDING);
    expect((await eventsFor('evt_retry_many_1'))[0].processedAt).toBeNull();

    expect((await send(event)).body.data).toMatchObject({ processed: true, changed: true });
    const history = (await Payment.findById(payment._id)).statusHistory.length;

    // Resent after it took effect: duplicates, and nothing moves.
    for (let i = 0; i < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      expect((await send(event)).body.data).toMatchObject({ processed: false, reason: 'DUPLICATE_EVENT' });
    }

    expect(await eventsFor('evt_retry_many_1')).toHaveLength(1);
    expect((await Payment.findById(payment._id)).statusHistory).toHaveLength(history);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
    // Committed once: not twice, and not zero times.
    expect(await onHandOf(product._id)).toBe(500 - quantity);
    expect(await reservedOf(product._id)).toBe(0);
  });

  it('copies of one event arriving together settle the payment once', async () => {
    const { payment, orderId, product, quantity } = await openAttempt();
    const event = paidEvent(payment, 'evt_retry_race_1');

    const answers = await Promise.all([send(event), send(event), send(event), send(event)]);
    for (const answer of answers) expect(answer.status).toBe(200);

    const paid = await Payment.findById(payment._id);
    expect(paid.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(paid.statusHistory.filter((entry) => entry.status === PAYMENT_TXN_STATUS.PAID)).toHaveLength(1);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
    expect(await onHandOf(product._id)).toBe(500 - quantity);
    expect(await eventsFor('evt_retry_race_1')).toHaveLength(1);
  });

  it('a retry after the payment was settled some other way changes nothing', async () => {
    const { payment, orderId, product, quantity } = await openAttempt();
    const event = paidEvent(payment, 'evt_retry_late_1');

    failNextApply();
    expect((await send(event)).status).toBeGreaterThanOrEqual(500);

    // A different event for the same payment gets through first.
    expect((await send(paidEvent(payment, 'evt_retry_late_other'))).body.data).toMatchObject({ changed: true });
    const history = (await Payment.findById(payment._id)).statusHistory.length;

    // The stalled one is retried: accepted, stamped, and a no-op.
    const retry = await send(event);
    expect(retry.status).toBe(200);
    expect(retry.body.data).toMatchObject({ processed: true, changed: false, status: PAYMENT_TXN_STATUS.PAID });
    expect((await eventsFor('evt_retry_late_1'))[0].processedAt).toBeInstanceOf(Date);

    expect((await Payment.findById(payment._id)).statusHistory).toHaveLength(history);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
    expect(await onHandOf(product._id)).toBe(500 - quantity);
  });
});

describe('the checks in front of the retry are unchanged', () => {
  it('still refuses a bad signature — and records nothing, so there is nothing to retry into', async () => {
    const { payment } = await openAttempt();
    const event = paidEvent(payment, 'evt_retry_forged_1');

    const forged = await send(event, { signature: `sha256=${'a'.repeat(64)}` });
    expect(forged.status).toBe(401);
    const unsigned = await api().post(WEBHOOK).set('Content-Type', 'application/json').send(JSON.stringify(event));
    expect(unsigned.status).toBe(401);

    expect(await eventsFor('evt_retry_forged_1')).toHaveLength(0);
    expect((await Payment.findById(payment._id)).status).toBe(PAYMENT_TXN_STATUS.PENDING);
  });

  it('still fails a payment whose reported amount is wrong, and a retry does not turn it into a success', async () => {
    const { payment, orderId, product } = await openAttempt();
    const wrong = { ...paidEvent(payment, 'evt_retry_amount_1'), amount: payment.amount - 100 };

    const res = await send(wrong);
    expect(res.status).toBe(200);
    const failed = await Payment.findById(payment._id);
    expect(failed.status).toBe(PAYMENT_TXN_STATUS.FAILED);
    expect(failed.failure.code).toBe('AMOUNT_MISMATCH');
    expect((await eventsFor('evt_retry_amount_1'))[0].outcome).toBe('AMOUNT_MISMATCH');

    expect((await send(wrong)).body.data).toMatchObject({ processed: false, reason: 'DUPLICATE_EVENT' });
    expect((await Payment.findById(payment._id)).status).toBe(PAYMENT_TXN_STATUS.FAILED);
    expect((await Order.findById(orderId)).status).not.toBe(ORDER_STATUS.CONFIRMED);
    expect(await onHandOf(product._id)).toBe(500);
  });

  it('a wrong amount whose apply failed is retried into a FAILED payment, never a paid one', async () => {
    const { payment, orderId } = await openAttempt();
    const wrong = { ...paidEvent(payment, 'evt_retry_amount_2'), amount: payment.amount + 500 };

    failNextApply();
    expect((await send(wrong)).status).toBeGreaterThanOrEqual(500);
    expect((await Payment.findById(payment._id)).status).toBe(PAYMENT_TXN_STATUS.PENDING);

    expect((await send(wrong)).status).toBe(200);
    const after = await Payment.findById(payment._id);
    expect(after.status).toBe(PAYMENT_TXN_STATUS.FAILED);
    expect(after.failure.code).toBe('AMOUNT_MISMATCH');
    expect((await Order.findById(orderId)).status).not.toBe(ORDER_STATUS.CONFIRMED);
  });
});

describe('the expiry sweep and a recovered webhook agree', () => {
  const lapse = (paymentId) =>
    Payment.updateOne({ _id: paymentId }, { $set: { expiresAt: new Date(Date.now() - 60_000) } });

  it('an attempt nobody paid for still expires and gives its stock back', async () => {
    const { payment, product } = await openAttempt();
    await lapse(payment._id);

    const swept = await paymentService.expireStaleAttempts({ limit: 50 });
    expect(swept.expired).toBe(1);

    const after = await Payment.findById(payment._id);
    expect(after.status).toBe(PAYMENT_TXN_STATUS.FAILED);
    expect(after.failure.code).toBe('EXPIRED');
    expect(await reservedOf(product._id)).toBe(0);
    expect(await onHandOf(product._id)).toBe(500);
  });

  it('a payment confirmed by a retried webhook is not expired afterwards', async () => {
    const { payment, orderId, product, quantity } = await openAttempt();
    const event = paidEvent(payment, 'evt_retry_sweep_1');

    failNextApply();
    expect((await send(event)).status).toBeGreaterThanOrEqual(500);
    expect((await send(event)).body.data).toMatchObject({ processed: true, changed: true });

    await lapse(payment._id);
    const swept = await paymentService.expireStaleAttempts({ limit: 50 });
    expect(swept.expired).toBe(0);

    expect((await Payment.findById(payment._id)).status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
    expect(await onHandOf(product._id)).toBe(500 - quantity);
  });
});
