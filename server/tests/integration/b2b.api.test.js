import { describe, it, expect } from 'vitest';
import { authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2bConfig, addressInput, rfqDelivery } from '../helpers/factories.js';
import {
  CHANNELS,
  PRODUCT_STATUS,
  ORDER_STATUS,
  PAYMENT_STATUS,
  RFQ_STATUS,
  QUOTE_STATUS,
} from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import RFQ from '../../src/models/RFQ.js';
import Quotation from '../../src/models/Quotation.js';
import QuotationVersion from '../../src/models/QuotationVersion.js';
import Conversation from '../../src/models/Conversation.js';
import Message from '../../src/models/Message.js';
import Order from '../../src/models/Order.js';
import Inventory from '../../src/models/Inventory.js';
import inventoryService from '../../src/services/inventory.service.js';

/**
 * PHASE F — B2B procurement.
 *
 * The questions, ordered by what they cost when the answer is wrong:
 *
 *   1. Can one quotation become two orders?              (F3, F6 — no)
 *   2. Can a buyer see another buyer's RFQ?              (F12 — no)
 *   3. Can a supplier see a competitor's RFQ?            (F12 — no)
 *   4. Can an accepted quotation be changed afterwards?  (F2 — no)
 *   5. Can negotiation history be rewritten?             (F4 — no)
 *   6. Can a non-participant read a conversation?        (F5 — no)
 *   7. Does conversion actually hold stock?              (F7 — yes)
 *   8. Does the agreed price survive to the order?       (F6 — yes)
 *
 * Assertions read the DATABASE after the fact rather than trusting a response
 * body: a handler that reports success while writing nothing is exactly the
 * failure being tested for.
 */

const BUYER = '/api/v1/customer/b2b';
const VENDOR = '/api/v1/vendor/b2b';
const ADDRESSES = '/api/v1/customer/addresses';
const PAYMENTS = '/api/v1/customer/payments';

/* ========================================================================== *
 * Fixtures
 * ========================================================================== */

/**
 * An APPROVED seller whose owner is signed in, ready to trade.
 *
 * `makeSeller` takes a user DOCUMENT, not an id, so the registered account's id
 * is wrapped. The profile is attached to the SAME account that holds the token,
 * which is what makes `requireSellerContext` resolve `req.sellerId` from it.
 */
async function approvedSellerAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

/** A published wholesale listing with stock. */
async function wholesaleProduct(seller, { stock = 5000, b2b = {} } = {}) {
  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2B],
    b2b: b2bConfig({
      wholesalePrice: toMinor('100.00'),
      moq: 10,
      taxRateBasisPoints: 1800,
      tierPrices: [],
      ...b2b,
    }),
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

/** A signed-in B2B buyer with one saved address. */
async function b2bBuyer() {
  const account = await registerAndLogin({ role: ROLES.B2B_BUYER });
  const address = await authed(account.token).post(ADDRESSES).send(addressInput());
  return { ...account, addressId: address.body.data.address.id };
}

/** Buyer + approved supplier + published product + a submitted RFQ. */
async function submittedRfq({ quantity = 100, stock = 5000 } = {}) {
  const supplier = await approvedSellerAccount();
  const buyer = await b2bBuyer();
  const product = await wholesaleProduct(supplier.seller, { stock });

  const created = await authed(buyer.token)
    .post(`${BUYER}/rfqs`)
    .send({
      lines: [{ productId: product.id, quantity, targetUnitPrice: toMinor('90.00') }],
      requirements: 'ISI marked, delivered to Chennai',
      delivery: { city: 'Chennai', state: 'Tamil Nadu', pincode: '600001' },
    });

  if (created.status !== 201) {
    throw new Error(`rfq fixture failed: ${created.status} ${JSON.stringify(created.body)}`);
  }

  return { supplier, buyer, product, rfq: created.body.data.rfq, rfqId: created.body.data.rfq.id };
}

/** ...and a submitted quotation on it. */
async function submittedQuotation({ quantity = 100, unitPrice = toMinor('92.00'), stock = 5000 } = {}) {
  const context = await submittedRfq({ quantity, stock });

  const created = await authed(context.supplier.token)
    .post(`${VENDOR}/rfqs/${context.rfqId}/quotations`)
    .send({
      lines: [{ productId: context.product.id, quantity, unitPrice }],
      terms: { deliveryDays: 14, paymentTerms: '30 days net', deliveryTerms: 'FOB Chennai' },
      submit: true,
    });

  if (created.status !== 201) {
    throw new Error(`quotation fixture failed: ${created.status} ${JSON.stringify(created.body)}`);
  }

  const quotationId = created.body.data.quotation.id;
  return { ...context, quotationId, quotation: created.body.data.quotation };
}

const availableOf = async (productId) =>
  (await Inventory.findOne({ product: productId })).buckets.ALL.available;
const reservedOf = async (productId) =>
  (await Inventory.findOne({ product: productId })).buckets.ALL.reserved;

/* ========================================================================== *
 * F1 — RFQ
 * ========================================================================== */

describe('RFQ creation', () => {
  it('creates and submits a request, deriving the supplier from the products', async () => {
    const { rfq, supplier, product } = await submittedRfq();

    expect(rfq.status).toBe(RFQ_STATUS.NEW);
    expect(rfq.rfqNumber).toMatch(/^RFQ-/);
    expect(rfq.lines).toHaveLength(1);
    expect(rfq.lines[0].productId).toBe(product.id);
    // The seller was NEVER sent in the request.
    expect(rfq.sellerId).toBe(supplier.seller._id.toString());
  });

  it('snapshots the line for display without copying the product', async () => {
    const { rfqId, product } = await submittedRfq();
    const stored = await RFQ.findById(rfqId);

    expect(stored.lines[0].name).toBe(product.name);
    expect(stored.lines[0].sku).toBe(product.sku);
    expect(stored.lines[0].moqAtRequest).toBe(10);
    // A reference, not an embedded catalogue entry.
    expect(stored.lines[0].product.toString()).toBe(product.id);
    expect(stored.lines[0]).not.toHaveProperty('description');
  });

  it('IGNORES a seller a client tries to name', async () => {
    const supplier = await approvedSellerAccount();
    const impostor = await approvedSellerAccount();
    const buyer = await b2bBuyer();
    const product = await wholesaleProduct(supplier.seller);

    const res = await authed(buyer.token)
      .post(`${BUYER}/rfqs`)
      .send({
        delivery: rfqDelivery(),
        lines: [{ productId: product.id, quantity: 50 }],
        seller: impostor.seller._id.toString(),
        sellerId: impostor.seller._id.toString(),
        buyer: impostor.user.id,
        status: 'WON',
      });

    expect(res.status).toBe(201);
    const stored = await RFQ.findById(res.body.data.rfq.id);
    expect(stored.seller.toString()).toBe(supplier.seller._id.toString());
    expect(stored.buyer.toString()).toBe(buyer.user.id);
    expect(stored.status).toBe(RFQ_STATUS.NEW);
  });

  it('refuses to mix two suppliers in one request', async () => {
    const a = await approvedSellerAccount();
    const b = await approvedSellerAccount();
    const buyer = await b2bBuyer();
    const productA = await wholesaleProduct(a.seller);
    const productB = await wholesaleProduct(b.seller);

    const res = await authed(buyer.token)
      .post(`${BUYER}/rfqs`)
      .send({
        delivery: rfqDelivery(),
        lines: [
          { productId: productA.id, quantity: 50 },
          { productId: productB.id, quantity: 50 },
        ],
      });

    // 422 with the other supplier's item named, so the form shows it there.
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/one supplier/i);
    expect(res.body.errors).toEqual([
      expect.objectContaining({ field: 'body.lines.1.productId', message: expect.stringMatching(/different supplier/) }),
    ]);
    expect(await RFQ.countDocuments({})).toBe(0);
  });

  it('refuses a listing that is not open to RFQs', async () => {
    const supplier = await approvedSellerAccount();
    const buyer = await b2bBuyer();
    const product = await wholesaleProduct(supplier.seller, { b2b: { rfqEnabled: false } });

    const res = await authed(buyer.token)
      .post(`${BUYER}/rfqs`)
      .send({ delivery: rfqDelivery(), lines: [{ productId: product.id, quantity: 50 }] });

    expect(res.status).toBe(422);
    expect(res.body.errors[0]).toMatchObject({ field: 'body.lines.0.productId' });
    expect(res.body.errors[0].message).toMatch(/not accepting/i);
  });

  /**
   * REVERSED DELIBERATELY. A request below the listing's minimum order used to
   * be accepted ("an opening position"); it is now refused at the request, the
   * same rule order conversion holds, so a buyer is never led into a
   * negotiation that cannot become an order.
   */
  it('REFUSES a quantity below MOQ, under that item (422)', async () => {
    const supplier = await approvedSellerAccount();
    const buyer = await b2bBuyer();
    const product = await wholesaleProduct(supplier.seller, { b2b: { moq: 500 } });

    const res = await authed(buyer.token)
      .post(`${BUYER}/rfqs`)
      .send({ delivery: rfqDelivery(), lines: [{ productId: product.id, quantity: 10 }] });

    expect(res.status).toBe(422);
    expect(res.body.errors).toEqual([
      expect.objectContaining({ field: 'body.lines.0.quantity', message: 'Minimum order is 500 pieces' }),
    ]);
    expect(await RFQ.countDocuments({})).toBe(0);
  });

  it('can be saved as a draft the supplier never sees', async () => {
    const supplier = await approvedSellerAccount();
    const buyer = await b2bBuyer();
    const product = await wholesaleProduct(supplier.seller);

    const created = await authed(buyer.token)
      .post(`${BUYER}/rfqs`)
      .send({ delivery: rfqDelivery(), lines: [{ productId: product.id, quantity: 50 }], submit: false });

    expect(created.body.data.rfq.status).toBe(RFQ_STATUS.DRAFT);

    const inbox = await authed(supplier.token).get(`${VENDOR}/rfqs`);
    expect(inbox.body.data).toHaveLength(0);
  });

  it('requires a B2B buyer capability', async () => {
    const supplier = await approvedSellerAccount();
    const shopper = await registerAndLogin({ role: ROLES.CUSTOMER });
    const product = await wholesaleProduct(supplier.seller);

    const res = await authed(shopper.token)
      .post(`${BUYER}/rfqs`)
      .send({ delivery: rfqDelivery(), lines: [{ productId: product.id, quantity: 50 }] });

    expect(res.status).toBe(403);
  });
});

describe('RFQ lifecycle', () => {
  it('a supplier opening it marks it VIEWED', async () => {
    const { supplier, rfqId } = await submittedRfq();

    const res = await authed(supplier.token).get(`${VENDOR}/rfqs/${rfqId}`);

    expect(res.status).toBe(200);
    expect(res.body.data.rfq.status).toBe(RFQ_STATUS.VIEWED);
    expect((await RFQ.findById(rfqId)).viewedAt).toBeTruthy();
  });

  it('never tells the BUYER whether the supplier has opened it', async () => {
    const { supplier, buyer, rfqId } = await submittedRfq();
    await authed(supplier.token).get(`${VENDOR}/rfqs/${rfqId}`);

    const res = await authed(buyer.token).get(`${BUYER}/rfqs/${rfqId}`);

    expect(res.body.data.rfq).not.toHaveProperty('viewedAt');
  });

  it('runs a clarification round trip', async () => {
    const { supplier, buyer, rfqId } = await submittedRfq();

    const asked = await authed(supplier.token)
      .post(`${VENDOR}/rfqs/${rfqId}/clarifications`)
      .send({ question: 'Do you need ISI certification on every carton?' });

    expect(asked.status).toBe(200);
    expect(asked.body.data.rfq.status).toBe(RFQ_STATUS.CLARIFICATION_REQUESTED);

    const clarificationId = asked.body.data.rfq.clarifications[0].id;

    const answered = await authed(buyer.token)
      .post(`${BUYER}/rfqs/${rfqId}/clarifications/answer`)
      .send({ clarificationId, answer: 'Yes, on every carton.' });

    expect(answered.status).toBe(200);
    expect(answered.body.data.rfq.clarifications[0].answer).toBe('Yes, on every carton.');
    expect(answered.body.data.rfq.status).toBe(RFQ_STATUS.VIEWED);
  });

  it('will not answer the same question twice', async () => {
    const { supplier, buyer, rfqId } = await submittedRfq();
    const asked = await authed(supplier.token)
      .post(`${VENDOR}/rfqs/${rfqId}/clarifications`)
      .send({ question: 'Certification?' });
    const clarificationId = asked.body.data.rfq.clarifications[0].id;

    await authed(buyer.token)
      .post(`${BUYER}/rfqs/${rfqId}/clarifications/answer`)
      .send({ clarificationId, answer: 'Yes' });

    const again = await authed(buyer.token)
      .post(`${BUYER}/rfqs/${rfqId}/clarifications/answer`)
      .send({ clarificationId, answer: 'Actually no' });

    expect(again.status).toBe(409);
    expect((await RFQ.findById(rfqId)).clarifications[0].answer).toBe('Yes');
  });

  it('lets the buyer withdraw, and the withdrawal is terminal', async () => {
    const { buyer, supplier, rfqId } = await submittedRfq();

    const res = await authed(buyer.token)
      .post(`${BUYER}/rfqs/${rfqId}/withdraw`)
      .send({ reason: 'Sourced elsewhere' });

    expect(res.body.data.rfq.status).toBe(RFQ_STATUS.WITHDRAWN);

    // The supplier can no longer act on it.
    const quote = await authed(supplier.token)
      .post(`${VENDOR}/rfqs/${rfqId}/quotations`)
      .send({ lines: [{ productId: (await RFQ.findById(rfqId)).lines[0].product.toString(), quantity: 100, unitPrice: 9000 }] });

    expect(quote.status).toBe(409);
  });

  it('withdrawing twice is idempotent, not an error', async () => {
    const { buyer, rfqId } = await submittedRfq();

    await authed(buyer.token).post(`${BUYER}/rfqs/${rfqId}/withdraw`).send({});
    const second = await authed(buyer.token).post(`${BUYER}/rfqs/${rfqId}/withdraw`).send({});

    expect(second.status).toBe(200);
    expect(second.body.data.rfq.status).toBe(RFQ_STATUS.WITHDRAWN);
  });

  it('lets the supplier decline, terminally', async () => {
    const { supplier, rfqId } = await submittedRfq();

    const res = await authed(supplier.token)
      .post(`${VENDOR}/rfqs/${rfqId}/reject`)
      .send({ reason: 'Cannot meet the delivery date' });

    expect(res.body.data.rfq.status).toBe(RFQ_STATUS.REJECTED);
    expect((await RFQ.findById(rfqId)).closedAt).toBeTruthy();
  });
});

/* ========================================================================== *
 * F12 — isolation
 * ========================================================================== */

describe('SECURITY: cross-buyer and cross-seller isolation', () => {
  it('one buyer cannot read another buyer’s RFQ', async () => {
    const { rfqId } = await submittedRfq();
    const intruder = await b2bBuyer();

    const res = await authed(intruder.token).get(`${BUYER}/rfqs/${rfqId}`);

    expect(res.status).toBe(404);
  });

  it('one buyer cannot withdraw another buyer’s RFQ', async () => {
    const { rfqId } = await submittedRfq();
    const intruder = await b2bBuyer();

    const res = await authed(intruder.token).post(`${BUYER}/rfqs/${rfqId}/withdraw`).send({});

    expect(res.status).toBe(404);
    expect((await RFQ.findById(rfqId)).status).toBe(RFQ_STATUS.NEW);
  });

  it('one supplier cannot read a competitor’s RFQ — 404, not 403', async () => {
    const { rfqId } = await submittedRfq();
    const competitor = await approvedSellerAccount();

    const res = await authed(competitor.token).get(`${VENDOR}/rfqs/${rfqId}`);

    expect(res.status).toBe(404);
  });

  it('one supplier cannot quote a competitor’s RFQ', async () => {
    const { rfqId, product } = await submittedRfq();
    const competitor = await approvedSellerAccount();

    const res = await authed(competitor.token)
      .post(`${VENDOR}/rfqs/${rfqId}/quotations`)
      .send({ lines: [{ productId: product.id, quantity: 100, unitPrice: 9000 }] });

    expect(res.status).toBe(404);
    expect(await Quotation.countDocuments({})).toBe(0);
  });

  it('a supplier cannot quote products that are not theirs', async () => {
    const { supplier, rfqId } = await submittedRfq();
    const other = await approvedSellerAccount();
    const foreignProduct = await wholesaleProduct(other.seller);

    const res = await authed(supplier.token)
      .post(`${VENDOR}/rfqs/${rfqId}/quotations`)
      .send({ lines: [{ productId: foreignProduct.id, quantity: 100, unitPrice: 9000 }] });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/only contain this supplier/i);
  });

  it('a forged RFQ id is not found rather than refused', async () => {
    const buyer = await b2bBuyer();
    const res = await authed(buyer.token).get(`${BUYER}/rfqs/64b7f9e2c1a2b3d4e5f60718`);
    expect(res.status).toBe(404);
  });

  it('an unapproved supplier cannot reach the procurement desk at all', async () => {
    const account = await registerAndLogin({ role: ROLES.VENDOR });
    await makeSeller({ user: { _id: account.user.id }, status: 'PENDING' });

    const res = await authed(account.token).get(`${VENDOR}/rfqs`);

    expect(res.status).toBe(403);
  });
});

/* ========================================================================== *
 * F2 — quotation
 * ========================================================================== */

describe('quotation', () => {
  it('is drafted invisibly, then submitted', async () => {
    const { supplier, buyer, rfqId, product } = await submittedRfq();

    const created = await authed(supplier.token)
      .post(`${VENDOR}/rfqs/${rfqId}/quotations`)
      .send({
        lines: [{ productId: product.id, quantity: 100, unitPrice: toMinor('95.00') }],
        terms: { deliveryDays: 10 },
      });

    expect(created.status).toBe(201);
    expect(created.body.data.quotation.status).toBe(QUOTE_STATUS.DRAFT);

    // A draft is invisible to the buyer.
    const hidden = await authed(buyer.token).get(`${BUYER}/quotations/${created.body.data.quotation.id}`);
    expect(hidden.status).toBe(404);

    const sent = await authed(supplier.token)
      .post(`${VENDOR}/quotations/${created.body.data.quotation.id}/submit`)
      .send({});
    expect(sent.body.data.quotation.status).toBe(QUOTE_STATUS.SUBMITTED);

    const visible = await authed(buyer.token).get(`${BUYER}/quotations/${created.body.data.quotation.id}`);
    expect(visible.status).toBe(200);
  });

  it('computes every total server-side, in integer paise', async () => {
    const { quotationId } = await submittedQuotation({ quantity: 100, unitPrice: toMinor('92.00') });

    const version = await QuotationVersion.findOne({ quotation: quotationId });

    // 100 × ₹92 = ₹9,200 subtotal; 18% = ₹1,656; total ₹10,856.
    expect(version.totals.subtotal).toBe(toMinor('9200.00'));
    expect(version.totals.taxTotal).toBe(toMinor('1656.00'));
    expect(version.totals.grandTotal).toBe(toMinor('10856.00'));
    for (const value of Object.values(version.totals.toObject())) {
      expect(Number.isInteger(value)).toBe(true);
    }
  });

  it('IGNORES totals a client tries to send', async () => {
    const { supplier, rfqId, product } = await submittedRfq();

    const created = await authed(supplier.token)
      .post(`${VENDOR}/rfqs/${rfqId}/quotations`)
      .send({
        lines: [{ productId: product.id, quantity: 100, unitPrice: toMinor('92.00') }],
        totals: { grandTotal: 1, subtotal: 1, taxTotal: 0 },
        grandTotal: 1,
      });

    const version = await QuotationVersion.findOne({ quotation: created.body.data.quotation.id });
    expect(version.totals.grandTotal).toBe(toMinor('10856.00'));
  });

  it('takes the tax rate from the catalogue, not the request', async () => {
    const { supplier, rfqId, product } = await submittedRfq();

    const created = await authed(supplier.token)
      .post(`${VENDOR}/rfqs/${rfqId}/quotations`)
      .send({
        lines: [
          { productId: product.id, quantity: 100, unitPrice: toMinor('92.00'), taxRateBasisPoints: 0 },
        ],
      });

    const version = await QuotationVersion.findOne({ quotation: created.body.data.quotation.id });
    expect(version.lines[0].taxRateBasisPoints).toBe(1800);
  });

  it('moves the RFQ to QUOTED on submission and counts it', async () => {
    const { rfqId } = await submittedQuotation();

    const rfq = await RFQ.findById(rfqId);
    expect(rfq.status).toBe(RFQ_STATUS.QUOTED);
    expect(rfq.quotationCount).toBe(1);
  });

  it('lets the supplier withdraw it, terminally', async () => {
    const { supplier, buyer, quotationId } = await submittedQuotation();

    const res = await authed(supplier.token)
      .post(`${VENDOR}/quotations/${quotationId}/withdraw`)
      .send({ reason: 'Price changed' });

    expect(res.body.data.quotation.status).toBe(QUOTE_STATUS.WITHDRAWN);

    const accept = await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: buyer.addressId });
    expect(accept.status).toBe(409);
  });
});

/* ========================================================================== *
 * F4 — negotiation, as the version chain
 * ========================================================================== */

describe('negotiation', () => {
  it('preserves every offer as an immutable version', async () => {
    const { supplier, buyer, quotationId, product } = await submittedQuotation();

    await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/counter`)
      .send({
        lines: [{ productId: product.id, quantity: 100, unitPrice: toMinor('85.00') }],
        message: 'Can you do ₹85?',
      });

    await authed(supplier.token)
      .post(`${VENDOR}/quotations/${quotationId}/revise`)
      .send({
        lines: [{ productId: product.id, quantity: 100, unitPrice: toMinor('88.00') }],
        message: 'Meet in the middle at ₹88.',
      });

    const versions = await QuotationVersion.find({ quotation: quotationId }).sort({ version: 1 });

    expect(versions).toHaveLength(3);
    expect(versions.map((v) => v.authorType)).toEqual(['SELLER', 'BUYER', 'SELLER']);
    expect(versions.map((v) => v.lines[0].unitPrice)).toEqual([
      toMinor('92.00'),
      toMinor('85.00'),
      toMinor('88.00'),
    ]);
    // Each links to what it answers.
    expect(versions[1].previousVersion.toString()).toBe(versions[0]._id.toString());
    expect(versions[2].previousVersion.toString()).toBe(versions[1]._id.toString());
  });

  it('REFUSES to rewrite a version — history is append-only', async () => {
    const { quotationId } = await submittedQuotation();
    const version = await QuotationVersion.findOne({ quotation: quotationId });

    await expect(
      QuotationVersion.updateOne({ _id: version._id }, { $set: { 'totals.grandTotal': 1 } }),
    ).rejects.toThrow(/append-only/i);

    await expect(QuotationVersion.deleteOne({ _id: version._id })).rejects.toThrow(/append-only/i);

    const unchanged = await QuotationVersion.findById(version._id);
    expect(unchanged.totals.grandTotal).toBe(toMinor('10856.00'));
  });

  it('a FINAL offer closes the door on further counters', async () => {
    const { supplier, buyer, quotationId, product } = await submittedQuotation();

    await authed(supplier.token)
      .post(`${VENDOR}/quotations/${quotationId}/revise`)
      .send({
        lines: [{ productId: product.id, quantity: 100, unitPrice: toMinor('90.00') }],
        final: true,
      });

    const buyerCounter = await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/counter`)
      .send({ lines: [{ productId: product.id, quantity: 100, unitPrice: toMinor('80.00') }] });

    expect(buyerCounter.status).toBe(409);
    expect(buyerCounter.body.message).toMatch(/final offer/i);

    const sellerRevise = await authed(supplier.token)
      .post(`${VENDOR}/quotations/${quotationId}/revise`)
      .send({ lines: [{ productId: product.id, quantity: 100, unitPrice: toMinor('85.00') }] });

    expect(sellerRevise.status).toBe(409);
    expect(await QuotationVersion.countDocuments({ quotation: quotationId })).toBe(2);
  });

  it('a buyer cannot accept while their OWN counter is the latest word', async () => {
    const { buyer, quotationId, product } = await submittedQuotation();

    await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/counter`)
      .send({ lines: [{ productId: product.id, quantity: 100, unitPrice: toMinor('50.00') }] });

    const res = await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: buyer.addressId });

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/wait for the supplier/i);
    expect(await Order.countDocuments({})).toBe(0);
  });

  it('a non-participant cannot counter', async () => {
    const { quotationId, product } = await submittedQuotation();
    const intruder = await b2bBuyer();

    const res = await authed(intruder.token)
      .post(`${BUYER}/quotations/${quotationId}/counter`)
      .send({ lines: [{ productId: product.id, quantity: 100, unitPrice: 1 }] });

    expect(res.status).toBe(404);
  });

  it('CONCURRENT counters cannot both take the same version number', async () => {
    const { supplier, buyer, quotationId, product } = await submittedQuotation();

    const attempts = [
      authed(buyer.token)
        .post(`${BUYER}/quotations/${quotationId}/counter`)
        .send({ lines: [{ productId: product.id, quantity: 100, unitPrice: toMinor('80.00') }] }),
      authed(supplier.token)
        .post(`${VENDOR}/quotations/${quotationId}/revise`)
        .send({ lines: [{ productId: product.id, quantity: 100, unitPrice: toMinor('91.00') }] }),
    ];
    await Promise.allSettled(attempts);

    const versions = await QuotationVersion.find({ quotation: quotationId }).sort({ version: 1 });
    const numbers = versions.map((v) => v.version);
    // No duplicate version numbers, whatever the interleaving produced.
    expect(new Set(numbers).size).toBe(numbers.length);
  });
});

/* ========================================================================== *
 * F3 and F6 — acceptance and conversion
 * ========================================================================== */

describe('acceptance and order conversion', () => {
  it('creates ONE B2B order carrying the agreed price', async () => {
    const { buyer, quotationId, product, supplier } = await submittedQuotation({
      quantity: 100,
      unitPrice: toMinor('92.00'),
    });

    const res = await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: buyer.addressId });

    expect(res.status).toBe(200);
    expect(res.body.data.orderId).toBeTruthy();

    const order = await Order.findById(res.body.data.orderId);
    expect(order.channel).toBe(CHANNELS.B2B);
    expect(order.status).toBe(ORDER_STATUS.PAYMENT_PENDING);
    expect(order.paymentStatus).toBe(PAYMENT_STATUS.PENDING);

    // The NEGOTIATED price, not the ₹100 catalogue wholesale price.
    expect(order.items[0].unitPrice).toBe(toMinor('92.00'));
    expect(order.totals.grandTotal).toBe(toMinor('10856.00'));
    expect(order.items[0].seller.toString()).toBe(supplier.seller._id.toString());
    expect(order.items[0].product.toString()).toBe(product.id);
  });

  it('snapshots the commercial terms onto the order', async () => {
    const { buyer, quotationId } = await submittedQuotation();

    const res = await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: buyer.addressId });

    const order = await Order.findById(res.body.data.orderId);
    expect(order.b2b.quotation.toString()).toBe(quotationId);
    expect(order.b2b.quotationNumber).toMatch(/^QTN-/);
    expect(order.b2b.paymentTerms).toBe('30 days net');
    expect(order.b2b.deliveryTerms).toBe('FOB Chennai');
    expect(order.b2b.deliveryDays).toBe(14);
    expect(order.b2b.acceptedAt).toBeTruthy();
  });

  it('the snapshot does NOT change when the product changes afterwards', async () => {
    const { buyer, quotationId, product } = await submittedQuotation();
    const res = await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: buyer.addressId });

    const before = await Order.findById(res.body.data.orderId);

    // The supplier doubles the catalogue price and renames the listing.
    const Product = (await import('../../src/models/Product.js')).default;
    await Product.updateOne(
      { _id: product.id },
      { $set: { name: 'Renamed', 'b2b.wholesalePrice': toMinor('999.00') } },
    );

    const after = await Order.findById(res.body.data.orderId);
    expect(after.items[0].unitPrice).toBe(before.items[0].unitPrice);
    expect(after.items[0].name).toBe(before.items[0].name);
    expect(after.totals.grandTotal).toBe(before.totals.grandTotal);
  });

  it('makes the quotation immutable and closes the RFQ as WON', async () => {
    const { supplier, buyer, quotationId, rfqId, product } = await submittedQuotation();

    await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: buyer.addressId });

    const quotation = await Quotation.findById(quotationId);
    expect(quotation.status).toBe(QUOTE_STATUS.ACCEPTED);
    expect(quotation.acceptedVersion).toBeTruthy();
    expect((await RFQ.findById(rfqId)).status).toBe(RFQ_STATUS.WON);

    // Neither side can move it afterwards.
    const revise = await authed(supplier.token)
      .post(`${VENDOR}/quotations/${quotationId}/revise`)
      .send({ lines: [{ productId: product.id, quantity: 100, unitPrice: 1 }] });
    expect(revise.status).toBe(409);

    const counter = await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/counter`)
      .send({ lines: [{ productId: product.id, quantity: 100, unitPrice: 1 }] });
    expect(counter.status).toBe(409);

    const reject = await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/reject`)
      .send({});
    expect(reject.status).toBe(409);
  });

  it('IDEMPOTENT: accepting twice yields one order', async () => {
    const { buyer, quotationId } = await submittedQuotation();

    const first = await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: buyer.addressId });
    const second = await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: buyer.addressId });

    expect(second.status).toBe(200);
    expect(second.body.data.alreadyAccepted).toBe(true);
    expect(second.body.data.orderId).toBe(first.body.data.orderId);
    expect(await Order.countDocuments({ 'b2b.quotation': quotationId })).toBe(1);
  });

  it('CONCURRENT acceptance produces exactly one order', async () => {
    const { buyer, quotationId } = await submittedQuotation();

    const attempts = [
      authed(buyer.token)
        .post(`${BUYER}/quotations/${quotationId}/accept`)
        .send({ shippingAddressId: buyer.addressId }),
      authed(buyer.token)
        .post(`${BUYER}/quotations/${quotationId}/accept`)
        .send({ shippingAddressId: buyer.addressId }),
      authed(buyer.token)
        .post(`${BUYER}/quotations/${quotationId}/accept`)
        .send({ shippingAddressId: buyer.addressId }),
    ];
    await Promise.allSettled(attempts);

    expect(await Order.countDocuments({ 'b2b.quotation': quotationId })).toBe(1);
    expect((await Quotation.findById(quotationId)).status).toBe(QUOTE_STATUS.ACCEPTED);
  });

  it('only the BUYER on the quotation can accept it', async () => {
    const { quotationId } = await submittedQuotation();
    const intruder = await b2bBuyer();

    const res = await authed(intruder.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: intruder.addressId });

    expect(res.status).toBe(404);
    expect(await Order.countDocuments({})).toBe(0);
  });

  it('refuses an address that is not the buyer’s', async () => {
    const { buyer, quotationId } = await submittedQuotation();
    const other = await b2bBuyer();

    const res = await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: other.addressId });

    expect(res.status).toBe(400);
    expect(await Order.countDocuments({})).toBe(0);
    // And the acceptance rolled back with it.
    expect((await Quotation.findById(quotationId)).status).not.toBe(QUOTE_STATUS.ACCEPTED);
  });

  it('rejecting closes the RFQ as LOST', async () => {
    const { buyer, quotationId, rfqId } = await submittedQuotation();

    const res = await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/reject`)
      .send({ reason: 'Too expensive' });

    expect(res.body.data.quotation.status).toBe(QUOTE_STATUS.REJECTED);
    expect((await RFQ.findById(rfqId)).status).toBe(RFQ_STATUS.LOST);
    expect(await Order.countDocuments({})).toBe(0);
  });
});

/* ========================================================================== *
 * F7 — inventory
 * ========================================================================== */

describe('inventory integration', () => {
  it('conversion HOLDS stock through the Phase D boundary', async () => {
    const { buyer, quotationId, product } = await submittedQuotation({ quantity: 100, stock: 5000 });

    expect(await reservedOf(product.id)).toBe(0);

    await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: buyer.addressId });

    expect(await reservedOf(product.id)).toBe(100);
    expect(await availableOf(product.id)).toBe(4900);

    const order = await Order.findOne({ 'b2b.quotation': quotationId });
    expect(order.stockReserved).toBe(true);
    expect(order.reservationId).toBeTruthy();
  });

  it('refuses an acceptance the supplier cannot stock, and rolls everything back', async () => {
    const { buyer, quotationId, product, rfqId } = await submittedQuotation({
      quantity: 100,
      stock: 5000,
    });

    await Inventory.updateOne(
      { product: product.id },
      { $set: { 'buckets.ALL.onHand': 50, 'buckets.ALL.available': 50 } },
    );

    const res = await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: buyer.addressId });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/enough stock/i);

    // Nothing survived: no order, no acceptance, no hold.
    expect(await Order.countDocuments({})).toBe(0);
    expect((await Quotation.findById(quotationId)).status).not.toBe(QUOTE_STATUS.ACCEPTED);
    expect((await Quotation.findById(quotationId)).acceptedVersion).toBeNull();
    expect((await RFQ.findById(rfqId)).status).not.toBe(RFQ_STATUS.WON);
    expect(await reservedOf(product.id)).toBe(0);
  });

  it('B2B LAST-STOCK RACE: two buyers, one lot, exactly one order', async () => {
    const supplier = await approvedSellerAccount();
    const product = await wholesaleProduct(supplier.seller, { stock: 100 });

    // Two independent buyers, each with their own RFQ and quotation for the
    // whole lot. Only one can be filled.
    const contexts = [];
    for (const _ of [0, 1]) {
      // eslint-disable-next-line no-await-in-loop
      const buyer = await b2bBuyer();
      // eslint-disable-next-line no-await-in-loop
      const rfq = await authed(buyer.token)
        .post(`${BUYER}/rfqs`)
        .send({ delivery: rfqDelivery(), lines: [{ productId: product.id, quantity: 100 }] });
      // eslint-disable-next-line no-await-in-loop
      const quotation = await authed(supplier.token)
        .post(`${VENDOR}/rfqs/${rfq.body.data.rfq.id}/quotations`)
        .send({
          lines: [{ productId: product.id, quantity: 100, unitPrice: toMinor('90.00') }],
          submit: true,
        });
      contexts.push({ buyer, quotationId: quotation.body.data.quotation.id });
    }

    // Every promise is created with no awaits in between, so none can reject
    // before allSettled attaches a handler.
    const results = await Promise.allSettled(
      contexts.map((context) =>
        authed(context.buyer.token)
          .post(`${BUYER}/quotations/${context.quotationId}/accept`)
          .send({ shippingAddressId: context.buyer.addressId }),
      ),
    );

    const succeeded = results.filter(
      (result) => result.status === 'fulfilled' && result.value.status === 200,
    );

    expect(succeeded).toHaveLength(1);
    expect(await Order.countDocuments({})).toBe(1);

    const inventory = await Inventory.findOne({ product: product.id });
    expect(inventory.buckets.ALL.available).toBe(0);
    expect(inventory.buckets.ALL.reserved).toBe(100);
    expect(inventory.buckets.ALL.onHand).toBe(
      inventory.buckets.ALL.available + inventory.buckets.ALL.reserved,
    );
  });

  it('enforces MOQ at conversion even when the quotation quotes less', async () => {
    const supplier = await approvedSellerAccount();
    const buyer = await b2bBuyer();
    const product = await wholesaleProduct(supplier.seller, { b2b: { moq: 500 } });

    // The request meets the minimum; the supplier's quotation does not.
    const rfq = await authed(buyer.token)
      .post(`${BUYER}/rfqs`)
      .send({ delivery: rfqDelivery(), lines: [{ productId: product.id, quantity: 500 }] });

    const quotation = await authed(supplier.token)
      .post(`${VENDOR}/rfqs/${rfq.body.data.rfq.id}/quotations`)
      .send({
        lines: [{ productId: product.id, quantity: 10, unitPrice: toMinor('120.00') }],
        submit: true,
      });

    const res = await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotation.body.data.quotation.id}/accept`)
      .send({ shippingAddressId: buyer.addressId });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/minimum order quantity/i);
    expect(await Order.countDocuments({})).toBe(0);
  });
});

/* ========================================================================== *
 * F8 — payment
 * ========================================================================== */

describe('payment integration', () => {
  it('a converted B2B order pays through the SAME Phase E flow', async () => {
    const { buyer, quotationId } = await submittedQuotation();

    const accepted = await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: buyer.addressId });

    const orderId = accepted.body.data.orderId;

    const payment = await authed(buyer.token)
      .post(PAYMENTS)
      .send({ orderId, method: 'UPI' });

    expect(payment.status).toBe(200);

    const Payment = (await import('../../src/models/Payment.js')).default;
    const stored = await Payment.findById(payment.body.data.payment.paymentId);

    // The amount came from the ORDER, which came from the accepted version.
    expect(stored.amount).toBe(toMinor('10856.00'));
    expect(stored.customer.toString()).toBe(buyer.user.id);
  });

  it('the payment amount cannot be influenced by the request', async () => {
    const { buyer, quotationId } = await submittedQuotation();
    const accepted = await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: buyer.addressId });

    const payment = await authed(buyer.token)
      .post(PAYMENTS)
      .send({ orderId: accepted.body.data.orderId, method: 'UPI', amount: 1, currency: 'USD' });

    const Payment = (await import('../../src/models/Payment.js')).default;
    const stored = await Payment.findById(payment.body.data.payment.paymentId);
    expect(stored.amount).toBe(toMinor('10856.00'));
    expect(stored.currency).toBe('INR');
  });

  it('duplicate payment initiation after conversion reuses one attempt', async () => {
    const { buyer, quotationId } = await submittedQuotation();
    const accepted = await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: buyer.addressId });
    const orderId = accepted.body.data.orderId;

    const first = await authed(buyer.token).post(PAYMENTS).send({ orderId, method: 'UPI' });
    const second = await authed(buyer.token).post(PAYMENTS).send({ orderId, method: 'UPI' });

    expect(second.body.data.payment.paymentId).toBe(first.body.data.payment.paymentId);

    const Payment = (await import('../../src/models/Payment.js')).default;
    expect(await Payment.countDocuments({ order: orderId })).toBe(1);
  });
});

/* ========================================================================== *
 * F5 — conversation
 * ========================================================================== */

describe('conversation', () => {
  it('opens with the RFQ and holds exactly the two parties', async () => {
    const { buyer, supplier, rfqId } = await submittedRfq();

    const conversation = await Conversation.findOne({ rfq: rfqId });
    expect(conversation).toBeTruthy();
    expect(conversation.participants).toHaveLength(2);
    expect(conversation.includesUser(buyer.user.id)).toBe(true);
    expect(conversation.includesUser(supplier.user.id)).toBe(true);
  });

  it('carries messages both ways', async () => {
    const { buyer, supplier, rfqId } = await submittedRfq();
    const conversationId = (await Conversation.findOne({ rfq: rfqId }))._id.toString();

    const sent = await authed(buyer.token)
      .post(`${BUYER}/conversations/${conversationId}/messages`)
      .send({ body: 'Can you deliver by the 20th?' });
    expect(sent.status).toBe(201);

    const replied = await authed(supplier.token)
      .post(`${VENDOR}/conversations/${conversationId}/messages`)
      .send({ body: 'Yes, the 20th works.' });
    expect(replied.status).toBe(201);

    const thread = await authed(buyer.token).get(`${BUYER}/conversations/${conversationId}/messages`);
    expect(thread.body.data).toHaveLength(2);
    expect(thread.body.data[0].senderType).toBe('BUYER');
    expect(thread.body.data[1].senderType).toBe('SELLER');
    expect(thread.body.data[0].mine).toBe(true);
    expect(thread.body.data[1].mine).toBe(false);
  });

  it('takes the sender ROLE from membership, not the request', async () => {
    const { buyer, rfqId } = await submittedRfq();
    const conversationId = (await Conversation.findOne({ rfq: rfqId }))._id.toString();

    await authed(buyer.token)
      .post(`${BUYER}/conversations/${conversationId}/messages`)
      .send({ body: 'Hello', senderType: 'SELLER', sender: 'someone-else' });

    const message = await Message.findOne({ conversation: conversationId });
    expect(message.senderType).toBe('BUYER');
    expect(message.sender.toString()).toBe(buyer.user.id);
  });

  it('a NON-PARTICIPANT cannot read the thread — 404, not 403', async () => {
    const { rfqId } = await submittedRfq();
    const conversationId = (await Conversation.findOne({ rfq: rfqId }))._id.toString();
    const intruder = await b2bBuyer();

    expect((await authed(intruder.token).get(`${BUYER}/conversations/${conversationId}`)).status).toBe(404);
    expect(
      (await authed(intruder.token).get(`${BUYER}/conversations/${conversationId}/messages`)).status,
    ).toBe(404);
  });

  it('a non-participant cannot POST into the thread', async () => {
    const { rfqId } = await submittedRfq();
    const conversationId = (await Conversation.findOne({ rfq: rfqId }))._id.toString();
    const intruder = await b2bBuyer();

    const res = await authed(intruder.token)
      .post(`${BUYER}/conversations/${conversationId}/messages`)
      .send({ body: 'Let me in' });

    expect(res.status).toBe(404);
    expect(await Message.countDocuments({ conversation: conversationId })).toBe(0);
  });

  it('a COMPETING SUPPLIER cannot read the thread', async () => {
    const { rfqId } = await submittedRfq();
    const conversationId = (await Conversation.findOne({ rfq: rfqId }))._id.toString();
    const competitor = await approvedSellerAccount();

    const res = await authed(competitor.token).get(`${VENDOR}/conversations/${conversationId}`);
    expect(res.status).toBe(404);
  });

  it('an inbox shows only your own threads', async () => {
    await submittedRfq();
    const outsider = await b2bBuyer();

    const res = await authed(outsider.token).get(`${BUYER}/conversations`);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(0);
  });

  it('unread counts belong to the viewer, and reading clears only theirs', async () => {
    const { buyer, supplier, rfqId } = await submittedRfq();
    const conversationId = (await Conversation.findOne({ rfq: rfqId }))._id.toString();

    await authed(buyer.token)
      .post(`${BUYER}/conversations/${conversationId}/messages`)
      .send({ body: 'Question one' });

    const sellerInbox = await authed(supplier.token).get(`${VENDOR}/conversations`);
    expect(sellerInbox.body.data[0].unreadCount).toBe(1);

    const buyerInbox = await authed(buyer.token).get(`${BUYER}/conversations`);
    expect(buyerInbox.body.data[0].unreadCount).toBe(0);

    await authed(supplier.token).post(`${VENDOR}/conversations/${conversationId}/read`).send({});

    const afterRead = await authed(supplier.token).get(`${VENDOR}/conversations`);
    expect(afterRead.body.data[0].unreadCount).toBe(0);
  });

  it('never exposes an attachment publicId to a client', async () => {
    const { buyer, rfqId } = await submittedRfq();
    const conversationId = (await Conversation.findOne({ rfq: rfqId }))._id.toString();

    // Written directly: a reference is no longer accepted from a client (see
    // privateAssetReferences.api.test.js), so this is the only way one exists.
    await Message.create({
      conversation: conversationId,
      sender: buyer.user.id,
      senderType: 'BUYER',
      type: 'ATTACHMENT',
      body: 'Spec sheet attached',
      attachments: [{ publicId: 'b2b/chat/secret-doc', filename: 'spec.pdf', resourceType: 'raw' }],
    });

    const thread = await authed(buyer.token).get(`${BUYER}/conversations/${conversationId}/messages`);
    const attachment = thread.body.data.find((message) => message.attachments.length > 0).attachments[0];

    expect(attachment.filename).toBe('spec.pdf');
    expect(attachment).not.toHaveProperty('publicId');
    expect(attachment).not.toHaveProperty('url');
    // And it is genuinely stored privately: a publicId, never a URL.
    const stored = await Message.findOne({ conversation: conversationId, type: 'ATTACHMENT' });
    expect(stored.attachments[0].publicId).toBe('b2b/chat/secret-doc');
    expect(stored.attachments[0].toObject()).not.toHaveProperty('url');
  });

  it('opening the same RFQ thread twice yields one conversation', async () => {
    const { buyer, rfqId } = await submittedRfq();

    await authed(buyer.token).post(`${BUYER}/conversations`).send({ rfqId });
    await authed(buyer.token).post(`${BUYER}/conversations`).send({ rfqId });

    expect(await Conversation.countDocuments({ rfq: rfqId })).toBe(1);
  });

  it('refuses an empty message', async () => {
    const { buyer, rfqId } = await submittedRfq();
    const conversationId = (await Conversation.findOne({ rfq: rfqId }))._id.toString();

    const res = await authed(buyer.token)
      .post(`${BUYER}/conversations/${conversationId}/messages`)
      .send({ body: '   ' });

    expect(res.status).toBe(422);
  });
});

/* ========================================================================== *
 * Compare, and money discipline
 * ========================================================================== */

describe('quotation comparison', () => {
  it('puts every quotation for one RFQ side by side with its current terms', async () => {
    const { buyer, rfqId, quotationId } = await submittedQuotation();

    const res = await authed(buyer.token).get(`${BUYER}/quotations/compare/${rfqId}`);

    expect(res.status).toBe(200);
    expect(res.body.data.entries).toHaveLength(1);
    expect(res.body.data.entries[0].quotation.id).toBe(quotationId);
    expect(res.body.data.entries[0].currentVersion.totals.grandTotal).toBe(toMinor('10856.00'));
  });

  it('will not compare another buyer’s RFQ', async () => {
    const { rfqId } = await submittedQuotation();
    const intruder = await b2bBuyer();

    expect((await authed(intruder.token).get(`${BUYER}/quotations/compare/${rfqId}`)).status).toBe(404);
  });
});

describe('money discipline', () => {
  it('every stored B2B amount is an exact integer of paise', async () => {
    const { buyer, quotationId } = await submittedQuotation({
      quantity: 37,
      unitPrice: 9999,
    });

    const accepted = await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: buyer.addressId });

    const order = await Order.findById(accepted.body.data.orderId);
    const version = await QuotationVersion.findOne({ quotation: quotationId });

    // 37 × 9999 = 369,963 paise; 18% = 66,593.34 -> 66,593 half-up.
    expect(version.totals.subtotal).toBe(369_963);
    expect(version.totals.taxTotal).toBe(66_593);
    expect(order.totals.grandTotal).toBe(436_556);

    for (const value of Object.values(order.totals.toObject())) {
      expect(Number.isInteger(value)).toBe(true);
    }
    for (const item of order.items) {
      expect(Number.isInteger(item.unitPrice)).toBe(true);
      expect(Number.isInteger(item.lineTotal)).toBe(true);
    }
  });

  it('rejects a decimal price at the boundary', async () => {
    const { supplier, rfqId, product } = await submittedRfq();

    const res = await authed(supplier.token)
      .post(`${VENDOR}/rfqs/${rfqId}/quotations`)
      .send({ lines: [{ productId: product.id, quantity: 100, unitPrice: 92.5 }] });

    expect(res.status).toBe(422);
  });
});

/* ========================================================================== *
 * Architecture guarantees
 * ========================================================================== */

describe('ARCHITECTURE: one product identity, one order domain', () => {
  it('a B2B order lives in the SAME collection as a B2C order', async () => {
    const { buyer, quotationId } = await submittedQuotation();
    await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: buyer.addressId });

    const collections = await Order.db.db.listCollections().toArray();
    const names = collections.map((collection) => collection.name);

    expect(names).toContain('orders');
    expect(names).not.toContain('b2borders');
    expect(names).not.toContain('b2bproducts');
    expect(await Order.countDocuments({ channel: CHANNELS.B2B })).toBe(1);
  });

  it('the B2B order references the same Product a B2C listing would', async () => {
    const { buyer, quotationId, product } = await submittedQuotation();
    const accepted = await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: buyer.addressId });

    const Product = (await import('../../src/models/Product.js')).default;
    const order = await Order.findById(accepted.body.data.orderId);
    const referenced = await Product.findById(order.items[0].product);

    expect(referenced._id.toString()).toBe(product.id);
    expect(referenced.channels).toContain(CHANNELS.B2B);
  });

  it('the buyer sees the B2B snapshot on their order', async () => {
    const { buyer, quotationId } = await submittedQuotation();
    const accepted = await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: buyer.addressId });

    const res = await authed(buyer.token).get(
      `/api/v1/customer/orders/${accepted.body.data.orderId}`,
    );

    expect(res.status).toBe(200);
    expect(res.body.data.order.channel).toBe(CHANNELS.B2B);
    expect(res.body.data.order.b2b.quotationId).toBe(quotationId);
    expect(res.body.data.order.b2b.paymentTerms).toBe('30 days net');
  });
});
