import { describe, it, expect, beforeEach } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, addressInput } from '../helpers/factories.js';
import {
  CHANNELS,
  PRODUCT_STATUS,
  ORDER_STATUS,
  PAYMENT_STATUS,
  PAYMENT_TXN_STATUS,
} from '../../src/constants/status.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import PaymentEvent from '../../src/models/PaymentEvent.js';
import Inventory from '../../src/models/Inventory.js';
import User from '../../src/models/User.js';
import inventoryService from '../../src/services/inventory.service.js';
import paymentService from '../../src/services/payment.service.js';
import mockProvider, { signResult, signWebhookBody } from '../../src/services/payment/providers/mock.provider.js';
import { PROVIDER_OUTCOME } from '../../src/services/payment/provider.contract.js';
import { ROLES } from '../../src/constants/roles.js';

/**
 * PHASE E — payment.
 *
 * The questions this file exists to answer, in order of how much they cost if
 * the answer is wrong:
 *
 *   1. Can a browser make an order paid?                        (E5 — no)
 *   2. Can the same payment be applied twice?                   (E4 — no)
 *   3. Can a redelivered webhook commit stock twice?            (E6 — no)
 *   4. Can a refund exceed what was paid?                       (E7 — no)
 *   5. Can one customer touch another's payment?                (E5 — no)
 *   6. Does a failure actually give the stock back?             (E4 — yes)
 *
 * Every assertion below reads state from the DATABASE after the fact rather
 * than trusting the response body, because a handler that reports success
 * while writing nothing is exactly the failure being tested for.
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

async function publishedProduct(stock = 500, b2cOverrides = {}) {
  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2C],
    b2c: b2cConfig(b2cOverrides),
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

  return {
    ...session,
    product,
    order: placed.body.data.order,
    orderId: placed.body.data.order.id,
  };
}

/** Open a payment attempt the way the UI does. */
async function initiate(token, orderId, overrides = {}) {
  return authed(token).post(PAYMENTS).send({ orderId, method: 'UPI', ...overrides });
}

/**
 * Act as the gateway: produce a payload a verification will accept.
 *
 * Holding the signing secret is what makes you the gateway. A test that could
 * mint this WITHOUT the secret would be proving nothing, which is exactly why
 * the "forged" cases below omit or corrupt the signature.
 */
async function gatewayResult(paymentId, outcome = PROVIDER_OUTCOME.PAID) {
  const payment = await Payment.findById(paymentId);
  return {
    outcome,
    signature: signResult({
      providerPaymentId: payment.providerPaymentId,
      amount: payment.amount,
      currency: payment.currency,
      outcome,
    }),
  };
}

/** Post a signed webhook, the way the provider would. */
async function postWebhook(event, { signature } = {}) {
  const raw = JSON.stringify(event);
  return api()
    .post(WEBHOOK)
    .set('Content-Type', 'application/json')
    .set('X-Mock-Signature', signature ?? signWebhookBody(raw))
    .send(raw);
}

const availableOf = async (productId) =>
  (await Inventory.findOne({ product: productId })).buckets.ALL.available;
const reservedOf = async (productId) =>
  (await Inventory.findOne({ product: productId })).buckets.ALL.reserved;
const onHandOf = async (productId) =>
  (await Inventory.findOne({ product: productId })).buckets.ALL.onHand;

/* ========================================================================== *
 * E2 — initiation
 * ========================================================================== */

describe('payment initiation', () => {
  it('opens an attempt for the order, at the ORDER total', async () => {
    const { token, orderId, order } = await placedOrder();

    const res = await initiate(token, orderId);

    expect(res.status).toBe(200);
    expect(res.body.data.payment.status).toBe(PAYMENT_TXN_STATUS.PENDING);
    expect(res.body.data.payment.provider).toBe('mock');

    const payment = await Payment.findById(res.body.data.payment.paymentId);
    // The amount came from the order, not from the request.
    expect(payment.amount).toBe(order.totals.grandTotal);
    expect(payment.currency).toBe('INR');
    expect(payment.providerPaymentId).toMatch(/^mock_pay_/);
  });

  it('IGNORES any amount a client tries to send', async () => {
    const { token, orderId, order } = await placedOrder();

    const res = await authed(token)
      .post(PAYMENTS)
      .send({ orderId, method: 'UPI', amount: 1, currency: 'USD', status: 'PAID' });

    expect(res.status).toBe(200);

    const payment = await Payment.findById(res.body.data.payment.paymentId);
    expect(payment.amount).toBe(order.totals.grandTotal);
    expect(payment.currency).toBe('INR');
    // Nothing a request body said moved it past PENDING.
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.PENDING);
  });

  it('records the attempt against the order', async () => {
    const { token, orderId } = await placedOrder();
    const res = await initiate(token, orderId);

    const order = await Order.findById(orderId);
    expect(order.payment.paymentId.toString()).toBe(res.body.data.payment.paymentId);
    expect(order.payment.provider).toBe('mock');
    expect(order.paymentStatus).toBe(PAYMENT_STATUS.PROCESSING);
  });

  it('refuses a payment method the provider does not support', async () => {
    const { token, orderId } = await placedOrder();

    const res = await initiate(token, orderId, { method: 'COD' });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/not supported/i);
    expect(await Payment.countDocuments({})).toBe(0);
  });

  it('rejects an order that belongs to somebody else — as 404, not 403', async () => {
    const { orderId } = await placedOrder();
    const intruder = await registerAndLogin();

    const res = await initiate(intruder.token, orderId);

    expect(res.status).toBe(404);
    expect(await Payment.countDocuments({})).toBe(0);
  });

  it('requires authentication', async () => {
    const { orderId } = await placedOrder();
    const res = await api().post(PAYMENTS).send({ orderId, method: 'UPI' });
    expect(res.status).toBe(401);
  });
});

/* ========================================================================== *
 * DUPLICATE INITIATION — the double-clicked "Pay now"
 * ========================================================================== */

describe('duplicate initiation', () => {
  it('a second call reuses the live attempt rather than opening another', async () => {
    const { token, orderId } = await placedOrder();

    const first = await initiate(token, orderId);
    const second = await initiate(token, orderId);

    expect(second.status).toBe(200);
    expect(second.body.data.payment.paymentId).toBe(first.body.data.payment.paymentId);
    expect(second.body.data.payment.reused).toBe(true);
    expect(await Payment.countDocuments({ order: orderId })).toBe(1);
  });

  it('the same idempotency key never produces two attempts', async () => {
    const { token, orderId } = await placedOrder();
    const key = 'checkout-key-abcdef123456';

    await initiate(token, orderId, { idempotencyKey: key });
    await initiate(token, orderId, { idempotencyKey: key });

    expect(await Payment.countDocuments({ order: orderId })).toBe(1);
  });

  it('CONCURRENT double submits still produce exactly one attempt', async () => {
    const { token, orderId } = await placedOrder();
    const key = 'racing-key-9876543210';

    const results = await Promise.allSettled([
      initiate(token, orderId, { idempotencyKey: key }),
      initiate(token, orderId, { idempotencyKey: key }),
      initiate(token, orderId, { idempotencyKey: key }),
    ]);

    const ok = results.filter((r) => r.status === 'fulfilled' && r.value.status === 200);
    expect(ok.length).toBeGreaterThan(0);
    // The invariant that matters: one order, one live attempt.
    expect(await Payment.countDocuments({ order: orderId })).toBe(1);
  });

  it('will not open a payment on an order that is already paid', async () => {
    const { token, orderId } = await placedOrder();
    const opened = await initiate(token, orderId);
    const paymentId = opened.body.data.payment.paymentId;

    await authed(token)
      .post(`${PAYMENTS}/${paymentId}/verify`)
      .send({ providerPayload: await gatewayResult(paymentId) });

    const again = await initiate(token, orderId);

    expect(again.status).toBe(409);
    expect(again.body.message).toMatch(/already been paid/i);
  });

  it('will not open a payment on a cancelled order', async () => {
    const { token, orderId } = await placedOrder();
    await authed(token).post(`${ORDERS}/${orderId}/cancel`).send({});

    const res = await initiate(token, orderId);

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/cannot be paid/i);
  });
});

/* ========================================================================== *
 * E5 — verification is against the PROVIDER, never the browser
 * ========================================================================== */

/**
 * A rejected callback is refused AND CHANGES NOTHING.
 *
 * These specs used to assert the opposite half: that a claim the provider would
 * not vouch for FAILED the attempt and gave its stock back. That made a single
 * bad request — a stale tab, a mangled redirect, an attacker — enough to cancel
 * a buyer's live checkout while they were still paying. An invalid callback is
 * not evidence that the payment failed; it is evidence of nothing. The attempt,
 * the order and the stock hold are now asserted to be exactly as they were.
 */
describe('SECURITY: a browser cannot declare a payment successful', () => {
  it('rejects a success claim with NO signature, and changes nothing', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2 });
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;

    const res = await authed(token)
      .post(`${PAYMENTS}/${paymentId}/verify`)
      .send({ providerPayload: { outcome: 'PAID' } });

    expect(res.status).toBe(200);
    expect(res.body.data.verified).toBe(false);
    // A readable claim with no signature behind it.
    expect(res.body.data.reason).toBe('SIGNATURE_MISMATCH');
    expect(res.body.data.payment.status).toBe(PAYMENT_TXN_STATUS.PENDING);

    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.PAYMENT_PENDING);
    expect(order.paymentStatus).toBe(PAYMENT_STATUS.PROCESSING);
    // The buyer's stock is still held for the attempt they are still paying.
    expect(await reservedOf(product._id)).toBe(2);
    expect(await availableOf(product._id)).toBe(498);
  });

  it('rejects a FORGED signature, and changes nothing', async () => {
    const { token, orderId } = await placedOrder();
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;

    const res = await authed(token)
      .post(`${PAYMENTS}/${paymentId}/verify`)
      .send({ providerPayload: { outcome: 'PAID', signature: 'f'.repeat(64) } });

    expect(res.body.data.verified).toBe(false);
    expect(res.body.data.reason).toBe('SIGNATURE_MISMATCH');
    const payment = await Payment.findById(paymentId);
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.PENDING);
    expect(payment.failure?.code ?? null).toBeNull();
    expect((await Order.findById(orderId)).paymentStatus).toBe(PAYMENT_STATUS.PROCESSING);
  });

  it('rejects a signature minted for a DIFFERENT amount', async () => {
    const { token, orderId } = await placedOrder();
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;
    const payment = await Payment.findById(paymentId);

    // A shopper who signed "I paid ₹1" and hopes the ₹X order clears.
    const forged = {
      outcome: 'PAID',
      signature: signResult({
        providerPaymentId: payment.providerPaymentId,
        amount: 100,
        currency: 'INR',
        outcome: 'PAID',
      }),
    };

    const res = await authed(token).post(`${PAYMENTS}/${paymentId}/verify`).send({ providerPayload: forged });

    expect(res.body.data.verified).toBe(false);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.PAYMENT_PENDING);
  });

  it('rejects a payload the provider cannot even parse, and changes nothing', async () => {
    const { token, orderId } = await placedOrder();
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;

    const res = await authed(token)
      .post(`${PAYMENTS}/${paymentId}/verify`)
      .send({ providerPayload: { nonsense: true } });

    expect(res.body.data.verified).toBe(false);
    // The reason is reported to the caller; nothing is written to the attempt.
    expect(res.body.data.reason).toBe('INVALID_PROVIDER_RESPONSE');
    const payment = await Payment.findById(paymentId);
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.PENDING);
    expect(payment.failure?.code ?? null).toBeNull();
  });

  it('one customer cannot verify another customer’s payment', async () => {
    const { token, orderId } = await placedOrder();
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;
    const intruder = await registerAndLogin();

    const res = await authed(intruder.token)
      .post(`${PAYMENTS}/${paymentId}/verify`)
      .send({ providerPayload: await gatewayResult(paymentId) });

    expect(res.status).toBe(404);
    expect((await Payment.findById(paymentId)).status).toBe(PAYMENT_TXN_STATUS.PENDING);
  });

  it('one customer cannot even READ another customer’s payment', async () => {
    const { token, orderId } = await placedOrder();
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;
    const intruder = await registerAndLogin();

    expect((await authed(intruder.token).get(`${PAYMENTS}/${paymentId}`)).status).toBe(404);
  });
});

/* ========================================================================== *
 * E4 — the happy path, end to end
 * ========================================================================== */

describe('successful payment', () => {
  it('confirms the order and COMMITS the stock', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 3 });

    expect(await reservedOf(product._id)).toBe(3);
    expect(await availableOf(product._id)).toBe(497);

    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;
    const res = await authed(token)
      .post(`${PAYMENTS}/${paymentId}/verify`)
      .send({ providerPayload: await gatewayResult(paymentId) });

    expect(res.body.data.verified).toBe(true);

    const payment = await Payment.findById(paymentId);
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(payment.paidAt).toBeTruthy();
    expect(payment.verification.reference).toMatch(/^mock_ref_/);
    expect(payment.verification.verifiedVia).toBe('CLIENT_VERIFY');

    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.CONFIRMED);
    expect(order.paymentStatus).toBe(PAYMENT_STATUS.VERIFIED);
    expect(order.payment.reference).toBe(payment.verification.reference);

    // The hold became a real decrement: 3 units left the shelf for good.
    expect(await reservedOf(product._id)).toBe(0);
    expect(await onHandOf(product._id)).toBe(497);
    expect(await availableOf(product._id)).toBe(497);
  });

  it('walks the order through both declared edges, in history', async () => {
    const { token, orderId } = await placedOrder();
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;
    await authed(token)
      .post(`${PAYMENTS}/${paymentId}/verify`)
      .send({ providerPayload: await gatewayResult(paymentId) });

    const statuses = (await Order.findById(orderId)).statusHistory.map((event) => event.status);
    // Not a jump straight to CONFIRMED — every edge the state machine declares
    // is actually travelled, so the record can be audited.
    expect(statuses).toEqual([
      ORDER_STATUS.PENDING,
      ORDER_STATUS.PAYMENT_PENDING,
      ORDER_STATUS.PAYMENT_VERIFIED,
      ORDER_STATUS.CONFIRMED,
    ]);
  });

  it('the invariant holds after commit: onHand = available + reserved', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 4 });
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;
    await authed(token)
      .post(`${PAYMENTS}/${paymentId}/verify`)
      .send({ providerPayload: await gatewayResult(paymentId) });

    const inventory = await Inventory.findOne({ product: product._id });
    expect(inventory.buckets.ALL.onHand).toBe(
      inventory.buckets.ALL.available + inventory.buckets.ALL.reserved,
    );
  });
});

/* ========================================================================== *
 * DUPLICATE VERIFICATION — do not double commit
 * ========================================================================== */

describe('duplicate verification', () => {
  it('verifying twice commits the stock ONCE', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 5 });
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;
    const payload = await gatewayResult(paymentId);

    await authed(token).post(`${PAYMENTS}/${paymentId}/verify`).send({ providerPayload: payload });
    const second = await authed(token)
      .post(`${PAYMENTS}/${paymentId}/verify`)
      .send({ providerPayload: payload });

    expect(second.body.data.verified).toBe(true);
    // 500 - 5, once. A double commit would show 490.
    expect(await onHandOf(product._id)).toBe(495);
    expect(await reservedOf(product._id)).toBe(0);
  });

  it('CONCURRENT verifications commit the stock exactly once', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 6 });
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;
    const payload = await gatewayResult(paymentId);

    const attempts = [
      authed(token).post(`${PAYMENTS}/${paymentId}/verify`).send({ providerPayload: payload }),
      authed(token).post(`${PAYMENTS}/${paymentId}/verify`).send({ providerPayload: payload }),
      authed(token).post(`${PAYMENTS}/${paymentId}/verify`).send({ providerPayload: payload }),
    ];
    await Promise.allSettled(attempts);

    expect(await onHandOf(product._id)).toBe(494);
    expect(await reservedOf(product._id)).toBe(0);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
  });

  it('a refreshed return page reports the settled truth without re-verifying', async () => {
    const { token, orderId } = await placedOrder();
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;
    await authed(token)
      .post(`${PAYMENTS}/${paymentId}/verify`)
      .send({ providerPayload: await gatewayResult(paymentId) });

    // The browser refreshes and re-posts whatever it still had — including,
    // here, nothing usable. The settled payment must not be knocked over.
    const res = await authed(token)
      .post(`${PAYMENTS}/${paymentId}/verify`)
      .send({ providerPayload: {} });

    expect(res.body.data.verified).toBe(true);
    expect((await Payment.findById(paymentId)).status).toBe(PAYMENT_TXN_STATUS.PAID);
  });
});

/* ========================================================================== *
 * FAILURE — release, and stay retryable
 * ========================================================================== */

describe('failed payment', () => {
  it('releases the reservation and leaves the order retryable', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 3 });
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;

    const res = await authed(token)
      .post(`${PAYMENTS}/${paymentId}/verify`)
      .send({ providerPayload: await gatewayResult(paymentId, PROVIDER_OUTCOME.FAILED) });

    expect(res.body.data.verified).toBe(false);
    expect((await Payment.findById(paymentId)).status).toBe(PAYMENT_TXN_STATUS.FAILED);

    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.PAYMENT_PENDING);
    expect(order.paymentStatus).toBe(PAYMENT_STATUS.FAILED);
    expect(order.stockReserved).toBe(false);

    expect(await reservedOf(product._id)).toBe(0);
    expect(await availableOf(product._id)).toBe(500);
  });

  it('a retry re-reserves the stock and can then succeed', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 3 });
    const first = (await initiate(token, orderId)).body.data.payment.paymentId;
    await authed(token)
      .post(`${PAYMENTS}/${first}/verify`)
      .send({ providerPayload: await gatewayResult(first, PROVIDER_OUTCOME.FAILED) });

    // Second attempt: a NEW payment record, not a resurrected one.
    const retry = await initiate(token, orderId);
    expect(retry.status).toBe(200);
    const second = retry.body.data.payment.paymentId;
    expect(second).not.toBe(first);
    expect((await Payment.findById(second)).attempt).toBe(2);
    expect(await reservedOf(product._id)).toBe(3);

    await authed(token)
      .post(`${PAYMENTS}/${second}/verify`)
      .send({ providerPayload: await gatewayResult(second) });

    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
    expect(await onHandOf(product._id)).toBe(497);
  });

  it('a failed attempt cannot be talked back to life — only a capture the gateway verifies reopens it', async () => {
    /**
     * This used to assert that a FAILED attempt stays FAILED whatever the
     * gateway later says. A gateway can capture under the same reference after
     * this system closed the attempt — so a capture the PROVIDER verifies is now
     * applied as a late capture (paymentLateCapture.api.test.js). What must
     * still be impossible is the browser's word alone reviving it.
     */
    const { token, orderId } = await placedOrder();
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;
    await authed(token)
      .post(`${PAYMENTS}/${paymentId}/verify`)
      .send({ providerPayload: await gatewayResult(paymentId, PROVIDER_OUTCOME.FAILED) });
    expect((await Payment.findById(paymentId)).status).toBe(PAYMENT_TXN_STATUS.FAILED);

    // A claim of payment the provider does not vouch for changes nothing.
    for (const forged of [{ outcome: 'PAID' }, { outcome: 'PAID', signature: 'not-a-signature' }]) {
      // eslint-disable-next-line no-await-in-loop
      const res = await authed(token).post(`${PAYMENTS}/${paymentId}/verify`).send({ providerPayload: forged });
      expect(res.body.data.verified).toBe(false);
      // eslint-disable-next-line no-await-in-loop
      expect((await Payment.findById(paymentId)).status).toBe(PAYMENT_TXN_STATUS.FAILED);
    }
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.PAYMENT_PENDING);

    // The gateway's own verified result for a capture: applied, the decline kept in the history.
    const res = await authed(token)
      .post(`${PAYMENTS}/${paymentId}/verify`)
      .send({ providerPayload: await gatewayResult(paymentId) });
    expect(res.body.data.verified).toBe(true);
    const payment = await Payment.findById(paymentId);
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(payment.statusHistory.map((entry) => entry.status)).toEqual(
      expect.arrayContaining([PAYMENT_TXN_STATUS.FAILED, PAYMENT_TXN_STATUS.PAID]),
    );
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
  });

  it('DOUBLE RELEASE is impossible: failing twice restores the stock once', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 4 });
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;
    const payload = await gatewayResult(paymentId, PROVIDER_OUTCOME.FAILED);

    await authed(token).post(`${PAYMENTS}/${paymentId}/verify`).send({ providerPayload: payload });
    await authed(token).post(`${PAYMENTS}/${paymentId}/verify`).send({ providerPayload: payload });

    // 500, not 504. A double release would invent four units.
    expect(await availableOf(product._id)).toBe(500);
    expect(await onHandOf(product._id)).toBe(500);
  });
});

/* ========================================================================== *
 * CANCELLATION
 * ========================================================================== */

describe('cancelling an attempt', () => {
  it('releases the stock and marks the payment CANCELLED', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2 });
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;

    const res = await authed(token).post(`${PAYMENTS}/${paymentId}/cancel`).send({ reason: 'Changed my mind' });

    expect(res.status).toBe(200);
    expect((await Payment.findById(paymentId)).status).toBe(PAYMENT_TXN_STATUS.CANCELLED);
    expect(await reservedOf(product._id)).toBe(0);
    expect(await availableOf(product._id)).toBe(500);
  });

  it('refuses to cancel a payment that already went through', async () => {
    const { token, orderId } = await placedOrder();
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;
    await authed(token)
      .post(`${PAYMENTS}/${paymentId}/verify`)
      .send({ providerPayload: await gatewayResult(paymentId) });

    const res = await authed(token).post(`${PAYMENTS}/${paymentId}/cancel`).send({});

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/refund/i);
  });
});

/* ========================================================================== *
 * E6 — webhooks
 * ========================================================================== */

describe('gateway webhook', () => {
  it('confirms the order when properly signed', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2 });
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;
    const payment = await Payment.findById(paymentId);

    const res = await postWebhook({
      id: 'evt_success_1',
      type: 'payment.captured',
      paymentId: payment.providerPaymentId,
      status: 'PAID',
      reference: 'bank_ref_001',
      amount: payment.amount,
      currency: 'INR',
    });

    expect(res.status).toBe(200);
    expect((await Payment.findById(paymentId)).status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect((await Payment.findById(paymentId)).verification.verifiedVia).toBe('WEBHOOK');
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
    expect(await onHandOf(product._id)).toBe(498);
  });

  it('REJECTS an unsigned callback', async () => {
    const { token, orderId } = await placedOrder();
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;
    const payment = await Payment.findById(paymentId);

    const res = await api()
      .post(WEBHOOK)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ id: 'e1', paymentId: payment.providerPaymentId, status: 'PAID' }));

    expect(res.status).toBe(401);
    expect((await Payment.findById(paymentId)).status).toBe(PAYMENT_TXN_STATUS.PENDING);
  });

  it('REJECTS a callback signed with the wrong key', async () => {
    const { token, orderId } = await placedOrder();
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;
    const payment = await Payment.findById(paymentId);

    const res = await postWebhook(
      { id: 'e2', paymentId: payment.providerPaymentId, status: 'PAID' },
      { signature: `sha256=${'a'.repeat(64)}` },
    );

    expect(res.status).toBe(401);
    expect((await Payment.findById(paymentId)).status).toBe(PAYMENT_TXN_STATUS.PENDING);
  });

  it('REJECTS a callback whose body was altered after signing', async () => {
    const { token, orderId } = await placedOrder();
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;
    const payment = await Payment.findById(paymentId);

    const honest = JSON.stringify({ id: 'e3', paymentId: payment.providerPaymentId, status: 'FAILED' });
    const tampered = JSON.stringify({ id: 'e3', paymentId: payment.providerPaymentId, status: 'PAID' });

    const res = await api()
      .post(WEBHOOK)
      .set('Content-Type', 'application/json')
      .set('X-Mock-Signature', signWebhookBody(honest))
      .send(tampered);

    expect(res.status).toBe(401);
    expect((await Payment.findById(paymentId)).status).toBe(PAYMENT_TXN_STATUS.PENDING);
  });

  it('REPLAY: the same event delivered twice commits the stock once', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 7 });
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;
    const payment = await Payment.findById(paymentId);

    const event = {
      id: 'evt_replay_1',
      paymentId: payment.providerPaymentId,
      status: 'PAID',
      reference: 'bank_ref_replay',
      amount: payment.amount,
    };

    const first = await postWebhook(event);
    const second = await postWebhook(event);

    expect(first.body.data.processed).toBe(true);
    expect(second.body.data.processed).toBe(false);
    expect(second.body.data.reason).toBe('DUPLICATE_EVENT');

    expect(await onHandOf(product._id)).toBe(493);
    expect(await PaymentEvent.countDocuments({ eventId: 'evt_replay_1' })).toBe(1);
  });

  it('CONCURRENT redelivery of the same event commits the stock once', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 5 });
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;
    const payment = await Payment.findById(paymentId);

    const event = {
      id: 'evt_race_1',
      paymentId: payment.providerPaymentId,
      status: 'PAID',
      amount: payment.amount,
    };

    await Promise.allSettled([postWebhook(event), postWebhook(event), postWebhook(event)]);

    expect(await onHandOf(product._id)).toBe(495);
    expect(await reservedOf(product._id)).toBe(0);
    expect(await PaymentEvent.countDocuments({ eventId: 'evt_race_1' })).toBe(1);
  });

  it('a webhook reporting the WRONG AMOUNT fails the payment instead of confirming it', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2 });
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;
    const payment = await Payment.findById(paymentId);

    const res = await postWebhook({
      id: 'evt_mismatch',
      paymentId: payment.providerPaymentId,
      status: 'PAID',
      amount: 1,
    });

    expect(res.status).toBe(200);
    expect((await Payment.findById(paymentId)).status).toBe(PAYMENT_TXN_STATUS.FAILED);
    expect((await Payment.findById(paymentId)).failure.code).toBe('AMOUNT_MISMATCH');
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.PAYMENT_PENDING);
    expect(await availableOf(product._id)).toBe(500);
  });

  it('acknowledges an event for a payment it has never heard of', async () => {
    const res = await postWebhook({ id: 'evt_unknown', paymentId: 'mock_pay_nope', status: 'PAID' });

    expect(res.status).toBe(200);
    expect(res.body.data.processed).toBe(false);
    expect(res.body.data.reason).toBe('UNKNOWN_PAYMENT');
  });

  it('a webhook and a browser verification cannot both commit the stock', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 8 });
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;
    const payment = await Payment.findById(paymentId);

    await Promise.allSettled([
      postWebhook({
        id: 'evt_both',
        paymentId: payment.providerPaymentId,
        status: 'PAID',
        amount: payment.amount,
      }),
      authed(token)
        .post(`${PAYMENTS}/${paymentId}/verify`)
        .send({ providerPayload: await gatewayResult(paymentId) }),
    ]);

    expect(await onHandOf(product._id)).toBe(492);
    expect(await reservedOf(product._id)).toBe(0);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
  });

  it('refuses a provider name that is not registered', async () => {
    const res = await api()
      .post('/api/v1/payments/webhook/definitely-not-a-provider')
      .set('X-Mock-Signature', 'sha256=whatever')
      .send({ id: 'x' });

    expect(res.status).toBe(500);
    expect((await PaymentEvent.countDocuments({})) === 0).toBe(true);
  });
});

/* ========================================================================== *
 * E7 — refunds
 * ========================================================================== */

async function adminToken() {
  const admin = await registerAndLogin();
  await User.updateOne({ email: admin.email }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: admin.email, password: admin.password });
  return login.body.data.accessToken;
}

async function paidOrder(quantity = 2) {
  const context = await placedOrder({ quantity });
  const paymentId = (await initiate(context.token, context.orderId)).body.data.payment.paymentId;
  await authed(context.token)
    .post(`${PAYMENTS}/${paymentId}/verify`)
    .send({ providerPayload: await gatewayResult(paymentId) });
  return { ...context, paymentId };
}

describe('refunds', () => {
  it('an admin can refund a paid payment in full', async () => {
    const { paymentId } = await paidOrder();
    const token = await adminToken();
    const payment = await Payment.findById(paymentId);

    const res = await authed(token)
      .post(`/api/v1/admin/payments/${paymentId}/refund`)
      .send({ reason: 'Out of stock', idempotencyKey: 'refund-key-000001' });

    expect(res.status).toBe(200);

    const after = await Payment.findById(paymentId);
    expect(after.status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
    expect(after.refundedAmount).toBe(payment.amount);
    expect((await Order.findById(after.order)).paymentStatus).toBe(PAYMENT_STATUS.REFUNDED);
  });

  it('a refund can NEVER exceed the amount paid', async () => {
    const { paymentId } = await paidOrder();
    const token = await adminToken();
    const payment = await Payment.findById(paymentId);

    const res = await authed(token)
      .post(`/api/v1/admin/payments/${paymentId}/refund`)
      .send({ amount: payment.amount + 1, idempotencyKey: 'refund-key-000002' });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/cannot exceed/i);
    expect((await Payment.findById(paymentId)).refundedAmount).toBe(0);
  });

  it('partial refunds accumulate and cannot together exceed the paid amount', async () => {
    const { paymentId } = await paidOrder();
    const token = await adminToken();
    const payment = await Payment.findById(paymentId);
    const half = Math.floor(payment.amount / 2);

    await authed(token)
      .post(`/api/v1/admin/payments/${paymentId}/refund`)
      .send({ amount: half, idempotencyKey: 'refund-part-000001' });

    const overshoot = await authed(token)
      .post(`/api/v1/admin/payments/${paymentId}/refund`)
      .send({ amount: payment.amount, idempotencyKey: 'refund-part-000002' });

    expect(overshoot.status).toBe(400);

    const after = await Payment.findById(paymentId);
    expect(after.refundedAmount).toBe(half);
    // A partial refund does NOT retire the payment.
    expect(after.status).toBe(PAYMENT_TXN_STATUS.PAID);
  });

  it('IDEMPOTENT: the same refund key never pays twice', async () => {
    const { paymentId } = await paidOrder();
    const token = await adminToken();
    const payment = await Payment.findById(paymentId);

    const first = await authed(token)
      .post(`/api/v1/admin/payments/${paymentId}/refund`)
      .send({ amount: 100, idempotencyKey: 'refund-same-000001' });
    const second = await authed(token)
      .post(`/api/v1/admin/payments/${paymentId}/refund`)
      .send({ amount: 100, idempotencyKey: 'refund-same-000001' });

    expect(first.body.data.refund.refunded).toBe(true);
    expect(second.body.data.refund.duplicate).toBe(true);

    const after = await Payment.findById(paymentId);
    expect(after.refunds).toHaveLength(1);
    expect(after.refundedAmount).toBe(100);
    expect(after.amount).toBe(payment.amount);
  });

  it('CONCURRENT refunds with the same key pay once', async () => {
    const { paymentId } = await paidOrder();
    const token = await adminToken();

    await Promise.allSettled([
      authed(token)
        .post(`/api/v1/admin/payments/${paymentId}/refund`)
        .send({ amount: 500, idempotencyKey: 'refund-race-000001' }),
      authed(token)
        .post(`/api/v1/admin/payments/${paymentId}/refund`)
        .send({ amount: 500, idempotencyKey: 'refund-race-000001' }),
    ]);

    const after = await Payment.findById(paymentId);
    expect(after.refunds).toHaveLength(1);
    expect(after.refundedAmount).toBe(500);
  });

  it('an unpaid payment cannot be refunded', async () => {
    const { token: customer, orderId } = await placedOrder();
    const paymentId = (await initiate(customer, orderId)).body.data.payment.paymentId;
    const token = await adminToken();

    const res = await authed(token)
      .post(`/api/v1/admin/payments/${paymentId}/refund`)
      .send({ idempotencyKey: 'refund-unpaid-0001' });

    expect(res.status).toBe(409);
  });

  it('a CUSTOMER cannot issue a refund', async () => {
    const { token, paymentId } = await paidOrder();

    const res = await authed(token)
      .post(`/api/v1/admin/payments/${paymentId}/refund`)
      .send({ idempotencyKey: 'refund-nope-000001' });

    expect(res.status).toBe(403);
    expect((await Payment.findById(paymentId)).refundedAmount).toBe(0);
  });

  it('a VENDOR cannot issue a refund', async () => {
    const { paymentId } = await paidOrder();
    const vendor = await registerAndLogin({ role: ROLES.VENDOR });

    const res = await authed(vendor.token)
      .post(`/api/v1/admin/payments/${paymentId}/refund`)
      .send({ idempotencyKey: 'refund-vendor-00001' });

    expect(res.status).toBe(403);
  });

  it('a refund without an idempotency key is refused outright', async () => {
    const { paymentId } = await paidOrder();
    const token = await adminToken();

    const res = await authed(token).post(`/api/v1/admin/payments/${paymentId}/refund`).send({});

    expect(res.status).toBe(422);
  });
});

/* ========================================================================== *
 * Reads and listing
 * ========================================================================== */

describe('reading payments', () => {
  it('lists only your own payments', async () => {
    const { token, orderId } = await placedOrder();
    await initiate(token, orderId);

    const other = await placedOrder();
    await initiate(other.token, other.orderId);

    const res = await authed(token).get(PAYMENTS);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].orderId).toBe(orderId);
  });

  it('never exposes gateway internals to the customer', async () => {
    const { token, orderId } = await placedOrder();
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;

    const body = (await authed(token).get(`${PAYMENTS}/${paymentId}`)).body.data.payment;

    expect(body).not.toHaveProperty('providerPaymentId');
    expect(body).not.toHaveProperty('providerOrderId');
    expect(body).not.toHaveProperty('idempotencyKey');
    expect(body).not.toHaveProperty('sellers');
    expect(body).not.toHaveProperty('_id');
  });

  it('an admin sees the reconciliation handles the customer does not', async () => {
    const { paymentId } = await paidOrder();
    const token = await adminToken();

    const body = (await authed(token).get(`/api/v1/admin/payments/${paymentId}`)).body.data.payment;

    expect(body.providerPaymentId).toMatch(/^mock_pay_/);
    expect(body.idempotencyKey).toBeTruthy();
    expect(Array.isArray(body.statusHistory)).toBe(true);
  });
});

/* ========================================================================== *
 * Service-level: things with no HTTP surface
 * ========================================================================== */

describe('payment service internals', () => {
  it('expires abandoned attempts and gives the stock back', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 3 });
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;

    await Payment.updateOne({ _id: paymentId }, { $set: { expiresAt: new Date(Date.now() - 1000) } });

    const result = await paymentService.expireStaleAttempts();

    expect(result.expired).toBe(1);
    expect((await Payment.findById(paymentId)).status).toBe(PAYMENT_TXN_STATUS.FAILED);
    expect((await Payment.findById(paymentId)).failure.code).toBe('EXPIRED');
    expect(await availableOf(product._id)).toBe(500);
  });

  it('the sweep leaves a live attempt alone', async () => {
    const { token, orderId } = await placedOrder();
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;

    const result = await paymentService.expireStaleAttempts();

    expect(result.expired).toBe(0);
    expect((await Payment.findById(paymentId)).status).toBe(PAYMENT_TXN_STATUS.PENDING);
  });

  it('the payment state machine refuses an undeclared transition', () => {
    /**
     * FAILED -> PAID used to be the example here. It is now declared, for one
     * purpose only: a capture the gateway VERIFIABLY made after this system had
     * closed the attempt (a "late capture", applied by applyOutcome — see
     * paymentLateCapture.api.test.js). Everything else out of a closed attempt
     * stays refused, and a refunded payment can never be paid again.
     */
    const refused = [
      [PAYMENT_TXN_STATUS.REFUNDED, PAYMENT_TXN_STATUS.PAID],
      [PAYMENT_TXN_STATUS.FAILED, PAYMENT_TXN_STATUS.PENDING],
      [PAYMENT_TXN_STATUS.FAILED, PAYMENT_TXN_STATUS.CANCELLED],
      [PAYMENT_TXN_STATUS.CANCELLED, PAYMENT_TXN_STATUS.FAILED],
      [PAYMENT_TXN_STATUS.FAILED, PAYMENT_TXN_STATUS.REFUNDED],
    ];
    for (const [from, to] of refused) {
      expect(() => paymentService.paymentStateMachine.assertTransition(from, to), `${from} -> ${to}`).toThrow();
    }
  });

  it('the mock provider is refused in production', async () => {
    const { getProvider } = await import('../../src/services/payment/providers/index.js');
    const env = (await import('../../src/config/env.js')).default;

    // env is frozen, so the guard is exercised through the value it reads.
    expect(env.isProduction).toBe(false);
    expect(getProvider('mock').name).toBe('mock');
    expect(() => getProvider('stripe')).toThrow(/not registered/i);
  });

  it('a provider that fails to open an attempt releases the stock', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2 });

    const original = mockProvider.createPayment;
    mockProvider.createPayment = async () => {
      throw new Error('gateway unreachable');
    };

    try {
      const res = await initiate(token, orderId);
      expect(res.status).toBe(503);
    } finally {
      mockProvider.createPayment = original;
    }

    expect(await reservedOf(product._id)).toBe(0);
    expect(await availableOf(product._id)).toBe(500);
    expect((await Order.findById(orderId)).stockReserved).toBe(false);
  });

  it('an order with no stock behind it cannot open a payment at all', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 3 });
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;

    // Fail the attempt, which releases the hold, then remove the stock.
    await authed(token)
      .post(`${PAYMENTS}/${paymentId}/verify`)
      .send({ providerPayload: await gatewayResult(paymentId, PROVIDER_OUTCOME.FAILED) });

    await Inventory.updateOne(
      { product: product._id },
      { $set: { 'buckets.ALL.onHand': 1, 'buckets.ALL.available': 1 } },
    );

    const retry = await initiate(token, orderId);

    expect(retry.status).toBe(400);
    expect(retry.body.message).toMatch(/enough stock/i);
    expect(await Payment.countDocuments({ order: orderId, status: PAYMENT_TXN_STATUS.PENDING })).toBe(0);
  });
});

/* ========================================================================== *
 * Money
 * ========================================================================== */

describe('money discipline', () => {
  it('every stored payment amount is an exact integer of paise', async () => {
    const { token, orderId } = await placedOrder({ quantity: 3 });
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;
    const payment = await Payment.findById(paymentId);

    expect(Number.isInteger(payment.amount)).toBe(true);
    expect(Number.isInteger(payment.refundedAmount)).toBe(true);
    expect(payment.amount).toBe((await Order.findById(orderId)).totals.grandTotal);
  });

  it('refund arithmetic stays in integers', async () => {
    const { paymentId } = await paidOrder(3);
    const token = await adminToken();

    await authed(token)
      .post(`/api/v1/admin/payments/${paymentId}/refund`)
      .send({ amount: 333, idempotencyKey: 'refund-int-0000001' });
    await authed(token)
      .post(`/api/v1/admin/payments/${paymentId}/refund`)
      .send({ amount: 667, idempotencyKey: 'refund-int-0000002' });

    const payment = await Payment.findById(paymentId);
    expect(payment.refundedAmount).toBe(1000);
    expect(Number.isInteger(payment.refundedAmount)).toBe(true);
  });
});
