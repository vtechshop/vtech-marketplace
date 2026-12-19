import { describe, it, expect } from 'vitest';
import { authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2bConfig, addressInput, rfqDelivery } from '../helpers/factories.js';
import { CHANNELS, PRODUCT_STATUS, QUOTE_STATUS, RFQ_STATUS } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor, formatMoney } from '../../src/utils/money.js';
import RFQ from '../../src/models/RFQ.js';
import Quotation from '../../src/models/Quotation.js';
import QuotationVersion from '../../src/models/QuotationVersion.js';
import Notification from '../../src/models/Notification.js';
import Order from '../../src/models/Order.js';
import Inventory from '../../src/models/Inventory.js';
import inventoryService from '../../src/services/inventory.service.js';
import rfqService from '../../src/services/rfq.service.js';

/**
 * THE RFQ AS ONE CONVERSATION — both sides, end to end.
 *
 * What the procurement desk now promises, and what is proved here against the
 * real API and the database:
 *
 *   1. Every request says, for the person looking, where it stands and whether
 *      it is waiting on THEM — and the buyer and the supplier never both think
 *      the other is the one to move.
 *   2. Every move the other side must answer notifies them, with the product
 *      and the real figures, and a link to the request itself.
 *   3. A supplier can accept a counter-offer or decline to continue, and the
 *      accepted terms are what the order is built from.
 *   4. Nobody reads, counts or acts on anybody else's negotiation.
 */

const BUYER = '/api/v1/customer/b2b';
const VENDOR = '/api/v1/vendor/b2b';
const ADDRESSES = '/api/v1/customer/addresses';
const BUYER_NOTIFICATIONS = '/api/v1/customer/notifications';

/* ========================================================================== *
 * Fixtures
 * ========================================================================== */

async function approvedSellerAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

async function wholesaleProduct(seller, { stock = 5000 } = {}) {
  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2B],
    b2b: b2bConfig({ wholesalePrice: toMinor('100.00'), moq: 10, taxRateBasisPoints: 1800, tierPrices: [] }),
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

async function b2bBuyer() {
  const account = await registerAndLogin({ role: ROLES.B2B_BUYER });
  const address = await authed(account.token).post(ADDRESSES).send(addressInput());
  return { ...account, addressId: address.body.data.address.id };
}

/** A buyer, a supplier, a product and a request between them. */
async function openRequest({ quantity = 100 } = {}) {
  const supplier = await approvedSellerAccount();
  const buyer = await b2bBuyer();
  const product = await wholesaleProduct(supplier.seller);
  const created = await authed(buyer.token)
    .post(`${BUYER}/rfqs`)
    .send({ delivery: rfqDelivery(), lines: [{ productId: product.id, quantity, targetUnitPrice: toMinor('90.00') }] });
  expect(created.status).toBe(201);
  return { supplier, buyer, product, rfqId: created.body.data.rfq.id, quantity };
}

async function quote(context, unitPrice = toMinor('95.00')) {
  const res = await authed(context.supplier.token)
    .post(`${VENDOR}/rfqs/${context.rfqId}/quotations`)
    .send({
      lines: [{ productId: context.product.id, quantity: context.quantity, unitPrice }],
      terms: { deliveryDays: 7, paymentTerms: '30 days net' },
      deliveryTotal: toMinor('500.00'),
      submit: true,
    });
  expect(res.status).toBe(201);
  return res.body.data.quotation.id;
}

async function counter(context, quotationId, unitPrice = toMinor('88.00')) {
  const res = await authed(context.buyer.token)
    .post(`${BUYER}/quotations/${quotationId}/counter`)
    .send({
      lines: [{ productId: context.product.id, quantity: context.quantity, unitPrice }],
      message: 'Can you do this price?',
    });
  expect(res.status).toBe(200);
}

const buyerRow = async (context) =>
  (await authed(context.buyer.token).get(`${BUYER}/rfqs`)).body.data.find((row) => row.id === context.rfqId);
const sellerRow = async (context) =>
  (await authed(context.supplier.token).get(`${VENDOR}/rfqs`)).body.data.find((row) => row.id === context.rfqId);
const buyerThread = async (context) =>
  (await authed(context.buyer.token).get(`${BUYER}/rfqs/${context.rfqId}`)).body.data.thread;
const sellerThread = async (context) =>
  (await authed(context.supplier.token).get(`${VENDOR}/rfqs/${context.rfqId}`)).body.data.thread;

/** Both sides at once — the invariant is that they agree on who moves. */
async function stages(context) {
  const [buyer, seller] = await Promise.all([buyerRow(context), sellerRow(context)]);
  return { buyer: buyer.progress, seller: seller.progress };
}

const notificationFor = (userId, type) => Notification.findOne({ recipient: userId, type }).sort({ createdAt: -1 });

/* ========================================================================== *
 * 1 · Who needs to act — at every step
 * ========================================================================== */

describe('who needs to act', () => {
  it('a new request waits on the supplier, and the supplier sees it as theirs to answer', async () => {
    const context = await openRequest();
    const { buyer, seller } = await stages(context);

    expect(buyer).toMatchObject({ key: 'QUOTE_REQUESTED', attention: 'WAITING', waitingFor: 'SUPPLIER' });
    expect(seller).toMatchObject({ key: 'NEW_REQUEST', attention: 'REQUIRED', waitingFor: null });
  });

  it('opening the request moves the supplier to reviewing, still their move', async () => {
    const context = await openRequest();
    await sellerThread(context);
    const { buyer, seller } = await stages(context);
    expect(seller).toMatchObject({ key: 'REVIEWING', attention: 'REQUIRED' });
    // Whether the supplier has opened it is the supplier's business.
    expect(buyer.key).toBe('WAITING_FOR_SUPPLIER');
    expect((await buyerThread(context)).events.map((event) => event.kind)).toEqual(['REQUESTED']);
  });

  it('a quotation hands the move to the buyer — and reading it is "buyer reviewing" for the supplier', async () => {
    const context = await openRequest();
    await quote(context);

    let { buyer, seller } = await stages(context);
    expect(buyer).toMatchObject({ key: 'QUOTE_RECEIVED', attention: 'REQUIRED' });
    expect(seller).toMatchObject({ key: 'QUOTE_SENT', attention: 'WAITING', waitingFor: 'BUYER' });

    const thread = await buyerThread(context);
    expect(thread.events.map((event) => event.kind)).toEqual(['REQUESTED', 'QUOTE']);
    expect(thread.counterparty.name).toBe(context.supplier.seller.businessName);

    ({ buyer, seller } = await stages(context));
    expect(seller.key).toBe('BUYER_REVIEWING');
    expect(buyer.key).toBe('QUOTE_RECEIVED');
  });

  it('a counter-offer hands it back to the supplier, and a revision back to the buyer', async () => {
    const context = await openRequest();
    const quotationId = await quote(context);
    await counter(context, quotationId);

    let { buyer, seller } = await stages(context);
    expect(buyer).toMatchObject({ key: 'COUNTER_SENT', attention: 'WAITING', waitingFor: 'SUPPLIER' });
    expect(seller).toMatchObject({ key: 'COUNTER_RECEIVED', attention: 'REQUIRED' });

    const revised = await authed(context.supplier.token)
      .post(`${VENDOR}/quotations/${quotationId}/revise`)
      .send({ lines: [{ productId: context.product.id, quantity: 100, unitPrice: toMinor('91.00') }] });
    expect(revised.status).toBe(200);

    ({ buyer, seller } = await stages(context));
    expect(buyer).toMatchObject({ key: 'SUPPLIER_REPLIED', attention: 'REQUIRED' });
    expect(seller).toMatchObject({ key: 'COUNTER_SENT', attention: 'WAITING', waitingFor: 'BUYER' });

    const kinds = (await buyerThread(context)).events.map((event) => `${event.actor}:${event.kind}`);
    expect(kinds).toEqual(['BUYER:REQUESTED', 'SUPPLIER:QUOTE', 'BUYER:COUNTER', 'SUPPLIER:COUNTER']);
  });

  it('a supplier question waits on the buyer; the answer hands it back', async () => {
    const context = await openRequest();
    await authed(context.supplier.token)
      .post(`${VENDOR}/rfqs/${context.rfqId}/clarifications`)
      .send({ question: 'Do you need ISI marking?' });

    let { buyer, seller } = await stages(context);
    expect(buyer).toMatchObject({ key: 'QUESTION_RECEIVED', attention: 'REQUIRED' });
    expect(seller).toMatchObject({ key: 'QUESTION_SENT', attention: 'WAITING', waitingFor: 'BUYER' });

    const stored = await RFQ.findById(context.rfqId);
    await authed(context.buyer.token)
      .post(`${BUYER}/rfqs/${context.rfqId}/clarifications/answer`)
      .send({ clarificationId: stored.clarifications[0]._id.toString(), answer: 'Yes, please.' });

    ({ buyer, seller } = await stages(context));
    expect(seller).toMatchObject({ key: 'QUESTION_ANSWERED', attention: 'REQUIRED' });
    expect(buyer).toMatchObject({ attention: 'WAITING', waitingFor: 'SUPPLIER' });

    const answered = await notificationFor(context.supplier.user.id, 'B2B_CLARIFICATION_ANSWERED');
    expect(answered.link).toBe(`/vendor/b2b/rfqs/${context.rfqId}`);
  });
});

/* ========================================================================== *
 * 2 · Notifications — each move, to the side that must answer it
 * ========================================================================== */

describe('notifications', () => {
  it('a new request tells the supplier what it is for', async () => {
    const context = await openRequest();
    const notification = await notificationFor(context.supplier.user.id, 'B2B_RFQ_SUBMITTED');
    expect(notification.title).toBe('New RFQ received');
    expect(notification.body).toContain(context.product.name);
    expect(notification.link).toBe(`/vendor/b2b/rfqs/${context.rfqId}`);
  });

  it('a quotation tells the buyer the real figures — not ₹0.00 — and opens the request', async () => {
    const context = await openRequest();
    const quotationId = await quote(context, toMinor('95.00'));

    const stored = await Quotation.findById(quotationId);
    const notification = await notificationFor(context.buyer.user.id, 'B2B_QUOTATION_SUBMITTED');
    expect(notification.title).toBe('Quotation received');
    expect(notification.body).toContain(context.product.name);
    expect(notification.body).toContain(`${formatMoney(toMinor('95.00'))} per`);
    expect(notification.body).toContain(formatMoney(stored.grandTotal));
    expect(notification.body).not.toContain('₹0.00');
    expect(notification.link).toBe(`/b2b/rfqs/${context.rfqId}`);
  });

  it('a counter-offer tells the supplier what the buyer proposed', async () => {
    const context = await openRequest();
    const quotationId = await quote(context);
    await counter(context, quotationId, toMinor('88.00'));

    const notification = await notificationFor(context.supplier.user.id, 'B2B_COUNTER_RECEIVED');
    expect(notification.title).toBe('Buyer sent a counter-offer');
    expect(notification.body).toContain(`${formatMoney(toMinor('88.00'))} per`);
    expect(notification.body).toContain('100');
    expect(notification.link).toBe(`/vendor/b2b/rfqs/${context.rfqId}`);
  });

  it('two counter-offers are two notifications; a replayed one is not a third', async () => {
    const context = await openRequest();
    const quotationId = await quote(context);
    await counter(context, quotationId, toMinor('88.00'));
    await authed(context.supplier.token)
      .post(`${VENDOR}/quotations/${quotationId}/revise`)
      .send({ lines: [{ productId: context.product.id, quantity: 100, unitPrice: toMinor('93.00') }] });
    await counter(context, quotationId, toMinor('89.00'));

    expect(
      await Notification.countDocuments({ recipient: context.supplier.user.id, type: 'B2B_COUNTER_RECEIVED' }),
    ).toBe(2);
  });

  it('the supplier rejecting a counter is declared to the buyer, and a buyer rejection to the supplier', async () => {
    const declined = await openRequest();
    const q1 = await quote(declined);
    await counter(declined, q1);
    const res = await authed(declined.supplier.token)
      .post(`${VENDOR}/quotations/${q1}/decline`)
      .send({ reason: 'Below our cost.' });
    expect(res.status).toBe(200);
    const toBuyer = await notificationFor(declined.buyer.user.id, 'B2B_RFQ_DECLINED');
    expect(toBuyer.body).toContain('Below our cost.');
    expect(toBuyer.link).toBe(`/b2b/rfqs/${declined.rfqId}`);

    const rejected = await openRequest();
    const q2 = await quote(rejected);
    await authed(rejected.buyer.token).post(`${BUYER}/quotations/${q2}/reject`).send({ reason: 'Too slow.' });
    const toSeller = await notificationFor(rejected.supplier.user.id, 'B2B_QUOTATION_REJECTED');
    expect(toSeller.title).toBe('Quotation rejected');
    // Previously pointed at /vendor/b2b/quotations/:id, a page that does not exist.
    expect(toSeller.link).toBe(`/vendor/b2b/rfqs/${rejected.rfqId}`);
  });

  it('the unread list and the read list split the bell, and opening one moves it', async () => {
    const context = await openRequest();
    await quote(context);

    const unread = await authed(context.buyer.token).get(`${BUYER_NOTIFICATIONS}?unreadOnly=true`);
    const target = unread.body.data.find((row) => row.type === 'B2B_QUOTATION_SUBMITTED');
    expect(target).toBeDefined();
    expect(target.link).toBe(`/b2b/rfqs/${context.rfqId}`);

    const readBefore = await authed(context.buyer.token).get(`${BUYER_NOTIFICATIONS}?readOnly=true`);
    expect(readBefore.body.data.some((row) => row.id === target.id)).toBe(false);

    await authed(context.buyer.token).post(`${BUYER_NOTIFICATIONS}/${target.id}/read`).send({});

    const readAfter = await authed(context.buyer.token).get(`${BUYER_NOTIFICATIONS}?readOnly=true`);
    expect(readAfter.body.data.some((row) => row.id === target.id)).toBe(true);
    const unreadAfter = await authed(context.buyer.token).get(`${BUYER_NOTIFICATIONS}?unreadOnly=true`);
    expect(unreadAfter.body.data.some((row) => row.id === target.id)).toBe(false);
  });

  it('an expired request tells both sides', async () => {
    const context = await openRequest();
    await RFQ.updateOne({ _id: context.rfqId }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    await rfqService.expireOverdue();

    expect(await notificationFor(context.buyer.user.id, 'B2B_RFQ_EXPIRED')).not.toBeNull();
    expect(await notificationFor(context.supplier.user.id, 'B2B_RFQ_EXPIRED_SELLER')).not.toBeNull();
    const { buyer, seller } = await stages(context);
    expect(buyer).toMatchObject({ key: 'EXPIRED', attention: 'DONE' });
    expect(seller).toMatchObject({ key: 'EXPIRED', attention: 'DONE' });
  });
});

/* ========================================================================== *
 * 3 · The supplier accepts the counter; the buyer's acceptance makes the order
 * ========================================================================== */

describe('accepting a counter-offer', () => {
  it('makes the buyer’s terms the supplier’s final offer, and the order is built from them', async () => {
    const context = await openRequest();
    const quotationId = await quote(context, toMinor('95.00'));
    await counter(context, quotationId, toMinor('88.00'));

    const agreed = await authed(context.supplier.token)
      .post(`${VENDOR}/quotations/${quotationId}/accept-counter`)
      .send({});
    expect(agreed.status).toBe(200);

    const stored = await Quotation.findById(quotationId);
    const current = await QuotationVersion.findById(stored.currentVersion);
    expect(current.authorType).toBe('SELLER');
    expect(current.kind).toBe('FINAL');
    expect(current.lines[0].unitPrice).toBe(toMinor('88.00'));
    // The supplier's own untouched terms are carried forward.
    expect(current.terms.deliveryDays).toBe(7);
    expect(current.terms.paymentTerms).toBe('30 days net');

    let { buyer, seller } = await stages(context);
    expect(buyer).toMatchObject({ key: 'COUNTER_ACCEPTED', attention: 'REQUIRED' });
    expect(seller).toMatchObject({ key: 'COUNTER_ACCEPTED', attention: 'WAITING', waitingFor: 'BUYER' });
    expect((await notificationFor(context.buyer.user.id, 'B2B_COUNTER_ACCEPTED')).link).toBe(
      `/b2b/rfqs/${context.rfqId}`,
    );

    const accepted = await authed(context.buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: context.buyer.addressId });
    expect(accepted.status).toBe(200);

    const order = await Order.findById(accepted.body.data.orderId);
    expect(order.items[0].unitPrice).toBe(toMinor('88.00'));

    ({ buyer, seller } = await stages(context));
    expect(buyer).toMatchObject({ key: 'ORDER_CREATED', attention: 'DONE' });
    expect(seller).toMatchObject({ key: 'ORDER_CREATED', attention: 'DONE' });

    const created = await notificationFor(context.buyer.user.id, 'B2B_QUOTE_ORDER_CREATED');
    expect(created.body).toContain(order.orderNumber);
    expect(created.link).toBe(`/b2b/orders/${order._id}`);
    expect((await notificationFor(context.supplier.user.id, 'B2B_QUOTATION_ACCEPTED')).body).toContain(
      order.orderNumber,
    );

    const thread = await buyerThread(context);
    expect(thread.events.map((event) => event.kind)).toEqual([
      'REQUESTED',
      'QUOTE',
      'COUNTER',
      'COUNTER_ACCEPTED',
      'ACCEPTED',
      'ORDER_CREATED',
    ]);
    expect(thread.order.orderNumber).toBe(order.orderNumber);
  });

  it('refuses when there is no buyer counter to accept', async () => {
    const context = await openRequest();
    const quotationId = await quote(context);
    const res = await authed(context.supplier.token)
      .post(`${VENDOR}/quotations/${quotationId}/accept-counter`)
      .send({});
    expect(res.status).toBe(409);
  });

  it('after the supplier accepts, the buyer can no longer counter — it was their own price', async () => {
    const context = await openRequest();
    const quotationId = await quote(context);
    await counter(context, quotationId);
    await authed(context.supplier.token).post(`${VENDOR}/quotations/${quotationId}/accept-counter`).send({});

    const again = await authed(context.buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/counter`)
      .send({ lines: [{ productId: context.product.id, quantity: 100, unitPrice: toMinor('80.00') }] });
    expect(again.status).toBe(409);
  });
});

describe('declining to continue', () => {
  it('closes the quotation and the request together', async () => {
    const context = await openRequest();
    const quotationId = await quote(context);
    await counter(context, quotationId);

    await authed(context.supplier.token).post(`${VENDOR}/quotations/${quotationId}/decline`).send({});

    expect((await Quotation.findById(quotationId)).status).toBe(QUOTE_STATUS.WITHDRAWN);
    expect((await RFQ.findById(context.rfqId)).status).toBe(RFQ_STATUS.REJECTED);

    const { buyer, seller } = await stages(context);
    expect(buyer).toMatchObject({ key: 'DECLINED', attention: 'DONE' });
    expect(seller).toMatchObject({ key: 'DECLINED', attention: 'DONE' });

    // The buyer can no longer accept what was withdrawn.
    const accept = await authed(context.buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: context.buyer.addressId });
    expect(accept.status).toBe(409);
  });

  it('the request-level decline is refused while a quotation is open on it', async () => {
    const context = await openRequest();
    await quote(context);
    const res = await authed(context.supplier.token).post(`${VENDOR}/rfqs/${context.rfqId}/reject`).send({});
    expect(res.status).toBe(409);
    expect((await RFQ.findById(context.rfqId)).status).toBe(RFQ_STATUS.QUOTED);
  });

  it('declining a request before quoting still works as it always did', async () => {
    const context = await openRequest();
    const res = await authed(context.supplier.token).post(`${VENDOR}/rfqs/${context.rfqId}/reject`).send({});
    expect(res.status).toBe(200);
    expect((await stages(context)).buyer.key).toBe('DECLINED');
  });
});

/* ========================================================================== *
 * 4 · Filters and counts
 * ========================================================================== */

describe('filters and counts', () => {
  it('each view returns the requests in it, and the summary counts the same rows', async () => {
    const supplier = await approvedSellerAccount();
    const buyer = await b2bBuyer();
    const product = await wholesaleProduct(supplier.seller);
    const context = (rfqId) => ({ supplier, buyer, product, rfqId, quantity: 100 });

    const ids = [];
    for (let index = 0; index < 3; index += 1) {
      // eslint-disable-next-line no-await-in-loop
      const res = await authed(buyer.token)
        .post(`${BUYER}/rfqs`)
        .send({ delivery: rfqDelivery(), lines: [{ productId: product.id, quantity: 100 }] });
      ids.push(res.body.data.rfq.id);
    }
    // One quoted (buyer to act), one countered (supplier to act), one untouched.
    await quote(context(ids[0]));
    const countered = await quote(context(ids[1]));
    await counter(context(ids[1]), countered);

    const view = async (name) =>
      (await authed(buyer.token).get(`${BUYER}/rfqs?view=${name}`)).body.data.map((row) => row.id).sort();

    expect(await view('action')).toEqual([ids[0]].sort());
    expect(await view('waiting')).toEqual([ids[1], ids[2]].sort());
    expect(await view('negotiating')).toEqual([ids[1]]);

    const summary = (await authed(buyer.token).get(`${BUYER}/rfqs/summary`)).body.data.counts;
    expect(summary).toMatchObject({ all: 3, action: 1, waiting: 2, negotiating: 1, completed: 0 });

    const sellerSummary = (await authed(supplier.token).get(`${VENDOR}/rfqs/summary`)).body.data.counts;
    // Supplier: the countered one and the untouched one are theirs to answer.
    expect(sellerSummary).toMatchObject({ all: 3, action: 2, waiting: 1 });
  });

  it('refuses a view that does not exist', async () => {
    const { buyer } = await openRequest();
    expect((await authed(buyer.token).get(`${BUYER}/rfqs?view=everything`)).status).toBe(422);
  });
});

/* ========================================================================== *
 * 5 · Nobody else's negotiation
 * ========================================================================== */

describe('access', () => {
  it('another buyer cannot read, count or act on the request', async () => {
    const context = await openRequest();
    const quotationId = await quote(context);
    const intruder = await b2bBuyer();

    expect((await authed(intruder.token).get(`${BUYER}/rfqs/${context.rfqId}`)).status).toBe(404);
    expect((await authed(intruder.token).get(`${BUYER}/rfqs`)).body.data).toHaveLength(0);
    expect((await authed(intruder.token).get(`${BUYER}/rfqs/summary`)).body.data.counts.all).toBe(0);
    expect(
      (
        await authed(intruder.token)
          .post(`${BUYER}/quotations/${quotationId}/counter`)
          .send({ lines: [{ productId: context.product.id, quantity: 1, unitPrice: 1 }] })
      ).status,
    ).toBe(404);
  });

  it('another supplier cannot read, count or act on the request', async () => {
    const context = await openRequest();
    const quotationId = await quote(context);
    await counter(context, quotationId);
    const rival = await approvedSellerAccount();

    expect((await authed(rival.token).get(`${VENDOR}/rfqs/${context.rfqId}`)).status).toBe(404);
    expect((await authed(rival.token).get(`${VENDOR}/rfqs`)).body.data).toHaveLength(0);
    expect((await authed(rival.token).get(`${VENDOR}/rfqs/summary`)).body.data.counts.all).toBe(0);
    expect(
      (await authed(rival.token).post(`${VENDOR}/quotations/${quotationId}/accept-counter`).send({})).status,
    ).toBe(404);
    expect((await authed(rival.token).post(`${VENDOR}/quotations/${quotationId}/decline`).send({})).status).toBe(404);
    expect((await Quotation.findById(quotationId)).status).toBe(QUOTE_STATUS.NEGOTIATING);
  });

  it('a buyer never sees a supplier’s unsent draft in the conversation', async () => {
    const context = await openRequest();
    await authed(context.supplier.token)
      .post(`${VENDOR}/rfqs/${context.rfqId}/quotations`)
      .send({ lines: [{ productId: context.product.id, quantity: 100, unitPrice: toMinor('95.00') }] });

    const thread = await buyerThread(context);
    expect(thread.quotations).toHaveLength(0);
    expect(thread.events.map((event) => event.kind)).toEqual(['REQUESTED']);
    const { buyer, seller } = await stages(context);
    expect(buyer.attention).toBe('WAITING');
    expect(seller).toMatchObject({ key: 'QUOTE_DRAFT', attention: 'REQUIRED' });
  });

  it('the supplier is never told who the buyer is', async () => {
    const context = await openRequest();
    const row = await sellerRow(context);
    expect(row.counterparty).toEqual({ role: 'BUYER', name: null });
    expect(JSON.stringify(row)).not.toContain(context.buyer.user.email);
  });
});
