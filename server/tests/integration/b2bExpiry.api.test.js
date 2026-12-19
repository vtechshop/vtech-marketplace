import { describe, it, expect, vi, afterEach } from 'vitest';
import { authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2bConfig, addressInput, rfqDelivery } from '../helpers/factories.js';
import { CHANNELS, PRODUCT_STATUS, QUOTE_STATUS, RFQ_STATUS } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import RFQ from '../../src/models/RFQ.js';
import Quotation from '../../src/models/Quotation.js';
import Notification from '../../src/models/Notification.js';
import Inventory from '../../src/models/Inventory.js';
import inventoryService from '../../src/services/inventory.service.js';
import rfqService from '../../src/services/rfq.service.js';
import quotationService from '../../src/services/quotation.service.js';
import { runB2BExpiry } from '../../src/maintenance/b2bExpiry.js';

/**
 * ==========================================================================
 *  RFQ AND QUOTATION EXPIRY — what happens when the date passes
 * ==========================================================================
 *
 * An RFQ carries a deadline and a quotation a validity date. Both services have
 * always known how to retire one that lapsed; nothing ever called them, so a
 * request past its deadline went on reading "waiting" and the notifications
 * saying it had expired were never sent.
 *
 * These tests are about the sweeps and the one entry point the scheduler calls
 * (`runB2BExpiry`). That the scheduler calls it on a timer is proved in
 * `tests/unit/maintenanceScheduler.test.js`.
 *
 * THE CLOCK IS A PARAMETER. Every test sets a real deadline in the future and
 * passes `now` — nothing here waits for time to pass.
 *
 * Ordered by what a wrong answer costs:
 *
 *   1. Does a sweep overwrite something a person did a moment earlier — expire
 *      a quotation the buyer has just accepted?
 *   2. Does it touch a record whose date has NOT passed, or one with no date?
 *   3. Does running it again tell everybody again?
 *   4. Does it expire what it should, and say so to both sides?
 */

const BUYER = '/api/v1/customer/b2b';
const VENDOR = '/api/v1/vendor/b2b';
const ADDRESSES = '/api/v1/customer/addresses';

const DAY = 24 * 60 * 60 * 1000;
const inDays = (days) => new Date(Date.now() + days * DAY);

afterEach(() => {
  vi.restoreAllMocks();
});

/* ========================================================================== *
 * Fixtures — the same real endpoints the procurement tests use
 * ========================================================================== */

async function approvedSellerAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

async function wholesaleProduct(seller) {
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
    { $set: { 'buckets.ALL.onHand': 5000, 'buckets.ALL.available': 5000 } },
  );
  return product;
}

async function b2bBuyer() {
  const account = await registerAndLogin({ role: ROLES.B2B_BUYER });
  const address = await authed(account.token).post(ADDRESSES).send(addressInput());
  return { ...account, addressId: address.body.data.address.id };
}

/** A buyer, a supplier, a product and a request between them. `deadline` is the RFQ's own. */
async function openRequest({ deadline = null } = {}) {
  const supplier = await approvedSellerAccount();
  const buyer = await b2bBuyer();
  const product = await wholesaleProduct(supplier.seller);
  const created = await authed(buyer.token)
    .post(`${BUYER}/rfqs`)
    .send({ delivery: rfqDelivery(), lines: [{ productId: product.id, quantity: 100, targetUnitPrice: toMinor('90.00') }] });
  expect(created.status).toBe(201);

  const rfqId = created.body.data.rfq.id;
  if (deadline) await RFQ.updateOne({ _id: rfqId }, { $set: { expiresAt: deadline } });
  return { supplier, buyer, product, rfqId };
}

/** The supplier quotes. `validUntil` is the quotation's own validity date. */
async function quote(context, { validUntil = null } = {}) {
  const res = await authed(context.supplier.token)
    .post(`${VENDOR}/rfqs/${context.rfqId}/quotations`)
    .send({
      lines: [{ productId: context.product.id, quantity: 100, unitPrice: toMinor('95.00') }],
      terms: { deliveryDays: 7, paymentTerms: '30 days net' },
      deliveryTotal: toMinor('500.00'),
      submit: true,
    });
  expect(res.status).toBe(201);

  const quotationId = res.body.data.quotation.id;
  if (validUntil) await Quotation.updateOne({ _id: quotationId }, { $set: { validUntil } });
  return quotationId;
}

const count = (account, type) => Notification.countDocuments({ recipient: account.user.id, type });
const entries = (doc, status) => doc.statusHistory.filter((entry) => entry.status === status).length;

const buyerRow = async (context) =>
  (await authed(context.buyer.token).get(`${BUYER}/rfqs`)).body.data.find((row) => row.id === context.rfqId);
const sellerRow = async (context) =>
  (await authed(context.supplier.token).get(`${VENDOR}/rfqs`)).body.data.find((row) => row.id === context.rfqId);

/** Make a sweep read exactly these documents, as it would have a moment ago. */
function sweepReads(Model, documents) {
  vi.spyOn(Model, 'find').mockReturnValueOnce({ limit: async () => documents });
}

/* ========================================================================== *
 * 1 · An RFQ past its deadline
 * ========================================================================== */

describe('an RFQ past its deadline expires', () => {
  it('moves to EXPIRED, stops reading as waiting, and tells both sides once', async () => {
    const context = await openRequest({ deadline: inDays(2) });
    const before = await RFQ.findById(context.rfqId);
    expect(RFQ.TERMINAL).not.toContain(before.status);

    const result = await rfqService.expireOverdue({ now: inDays(3) });
    expect(result.expired).toBe(1);

    const after = await RFQ.findById(context.rfqId);
    expect(after.status).toBe(RFQ_STATUS.EXPIRED);
    expect(after.closedAt).toBeInstanceOf(Date);
    expect(entries(after, RFQ_STATUS.EXPIRED)).toBe(1);

    // Neither side is still shown a request that is waiting on somebody.
    const [buyer, seller] = await Promise.all([buyerRow(context), sellerRow(context)]);
    expect(buyer.status).toBe(RFQ_STATUS.EXPIRED);
    expect(buyer.progress).toMatchObject({ key: 'EXPIRED', attention: 'DONE' });
    expect(seller.progress).toMatchObject({ key: 'EXPIRED', attention: 'DONE' });

    expect(await count(context.buyer, 'B2B_RFQ_EXPIRED')).toBe(1);
    expect(await count(context.supplier, 'B2B_RFQ_EXPIRED_SELLER')).toBe(1);
  });

  it('leaves a request alone until its deadline has actually passed', async () => {
    const context = await openRequest({ deadline: inDays(2) });
    const before = await RFQ.findById(context.rfqId);

    // A day before the deadline, and one millisecond before it.
    await rfqService.expireOverdue({ now: inDays(1) });
    const result = await rfqService.expireOverdue({ now: new Date(before.expiresAt.getTime() - 1) });
    expect(result.expired).toBe(0);

    const after = await RFQ.findById(context.rfqId);
    expect(after.status).toBe(before.status);
    expect(after.closedAt ?? null).toBeNull();
    expect(after.statusHistory).toHaveLength(before.statusHistory.length);
    expect(await count(context.buyer, 'B2B_RFQ_EXPIRED')).toBe(0);
    expect(await count(context.supplier, 'B2B_RFQ_EXPIRED_SELLER')).toBe(0);
  });

  it('never expires a request that has no deadline', async () => {
    const context = await openRequest();
    const before = await RFQ.findById(context.rfqId);
    expect(before.expiresAt ?? null).toBeNull();

    expect((await rfqService.expireOverdue({ now: inDays(3650) })).expired).toBe(0);
    expect((await RFQ.findById(context.rfqId)).status).toBe(before.status);
  });

  it('running the sweep again changes nothing and tells nobody again', async () => {
    const context = await openRequest({ deadline: inDays(2) });
    const now = inDays(3);

    expect((await rfqService.expireOverdue({ now })).expired).toBe(1);
    const first = await RFQ.findById(context.rfqId);

    expect((await rfqService.expireOverdue({ now })).expired).toBe(0);
    expect((await rfqService.expireOverdue({ now: inDays(30) })).expired).toBe(0);

    const again = await RFQ.findById(context.rfqId);
    expect(again.status).toBe(RFQ_STATUS.EXPIRED);
    expect(entries(again, RFQ_STATUS.EXPIRED)).toBe(1);
    expect(again.closedAt.getTime()).toBe(first.closedAt.getTime());
    expect(again.updatedAt.getTime()).toBe(first.updatedAt.getTime());

    expect(await count(context.buyer, 'B2B_RFQ_EXPIRED')).toBe(1);
    expect(await count(context.supplier, 'B2B_RFQ_EXPIRED_SELLER')).toBe(1);
  });

  it('two sweeps at the same instant expire it once', async () => {
    const context = await openRequest({ deadline: inDays(2) });
    const now = inDays(3);

    const results = await Promise.all([
      rfqService.expireOverdue({ now }),
      rfqService.expireOverdue({ now }),
      rfqService.expireOverdue({ now }),
    ]);
    expect(results.reduce((sum, result) => sum + result.expired, 0)).toBe(1);

    const after = await RFQ.findById(context.rfqId);
    expect(entries(after, RFQ_STATUS.EXPIRED)).toBe(1);
    expect(await count(context.buyer, 'B2B_RFQ_EXPIRED')).toBe(1);
    expect(await count(context.supplier, 'B2B_RFQ_EXPIRED_SELLER')).toBe(1);
  });

  it('does not overwrite a request the buyer withdrew between the read and the write', async () => {
    const context = await openRequest({ deadline: inDays(2) });

    // What the sweep read: an open request past its deadline.
    const read = await RFQ.findById(context.rfqId);

    // What happened before it wrote.
    const withdrawn = await authed(context.buyer.token).post(`${BUYER}/rfqs/${context.rfqId}/withdraw`).send({});
    expect(withdrawn.status).toBe(200);
    const settled = await RFQ.findById(context.rfqId);
    expect(RFQ.TERMINAL).toContain(settled.status);
    expect(settled.status).not.toBe(RFQ_STATUS.EXPIRED);

    sweepReads(RFQ, [read]);
    const result = await rfqService.expireOverdue({ now: inDays(3) });
    expect(result.expired).toBe(0);

    const after = await RFQ.findById(context.rfqId);
    expect(after.status).toBe(settled.status);
    expect(entries(after, RFQ_STATUS.EXPIRED)).toBe(0);
    expect(await count(context.buyer, 'B2B_RFQ_EXPIRED')).toBe(0);
  });

  it('does not turn a request that already ended some other way into an expired one', async () => {
    const context = await openRequest({ deadline: inDays(2) });
    await authed(context.buyer.token).post(`${BUYER}/rfqs/${context.rfqId}/withdraw`).send({});
    const settled = await RFQ.findById(context.rfqId);

    expect((await rfqService.expireOverdue({ now: inDays(3) })).expired).toBe(0);

    const after = await RFQ.findById(context.rfqId);
    expect(after.status).toBe(settled.status);
    expect(after.statusHistory).toHaveLength(settled.statusHistory.length);
  });
});

/* ========================================================================== *
 * 2 · A quotation past its validity
 * ========================================================================== */

describe('a quotation past its validity expires', () => {
  it('moves to EXPIRED, can no longer be accepted, and tells both sides once', async () => {
    const context = await openRequest();
    const quotationId = await quote(context, { validUntil: inDays(5) });
    expect(quotationService.LIVE).toContain((await Quotation.findById(quotationId)).status);

    const result = await quotationService.expireLapsed({ now: inDays(6) });
    expect(result.expired).toBe(1);

    const after = await Quotation.findById(quotationId);
    expect(after.status).toBe(QUOTE_STATUS.EXPIRED);
    expect(entries(after, QUOTE_STATUS.EXPIRED)).toBe(1);

    // It no longer behaves as an offer: the buyer cannot accept or counter it.
    const accepted = await authed(context.buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: context.buyer.addressId });
    // Refused for what it IS, not for how the request was written.
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(409);
    const countered = await authed(context.buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/counter`)
      .send({
        lines: [{ productId: context.product.id, quantity: 100, unitPrice: toMinor('88.00') }],
        message: 'Too late?',
      });
    expect(countered.status, JSON.stringify(countered.body)).toBe(409);
    expect((await Quotation.findById(quotationId)).status).toBe(QUOTE_STATUS.EXPIRED);

    expect(await count(context.buyer, 'B2B_QUOTATION_EXPIRED')).toBe(1);
    expect(await count(context.supplier, 'B2B_QUOTATION_EXPIRED_SELLER')).toBe(1);
  });

  it('leaves a quotation alone until its validity has actually passed, or if it has none', async () => {
    const context = await openRequest();
    const quotationId = await quote(context, { validUntil: inDays(5) });
    const before = await Quotation.findById(quotationId);

    await quotationService.expireLapsed({ now: inDays(4) });
    const result = await quotationService.expireLapsed({ now: new Date(before.validUntil.getTime() - 1) });
    expect(result.expired).toBe(0);

    const after = await Quotation.findById(quotationId);
    expect(after.status).toBe(before.status);
    expect(after.statusHistory).toHaveLength(before.statusHistory.length);
    expect(await count(context.buyer, 'B2B_QUOTATION_EXPIRED')).toBe(0);

    // And one with no validity date at all is never expired.
    const open = await openRequest();
    const undated = await quote(open);
    expect((await Quotation.findById(undated)).validUntil ?? null).toBeNull();
    expect((await quotationService.expireLapsed({ now: inDays(3650) })).expired).toBe(1); // the dated one, now due
    expect(quotationService.LIVE).toContain((await Quotation.findById(undated)).status);
  });

  it('running the sweep again, or twice at once, expires it once', async () => {
    const context = await openRequest();
    const quotationId = await quote(context, { validUntil: inDays(5) });
    const now = inDays(6);

    const results = await Promise.all([
      quotationService.expireLapsed({ now }),
      quotationService.expireLapsed({ now }),
      quotationService.expireLapsed({ now }),
    ]);
    expect(results.reduce((sum, result) => sum + result.expired, 0)).toBe(1);

    const first = await Quotation.findById(quotationId);
    expect((await quotationService.expireLapsed({ now })).expired).toBe(0);
    expect((await quotationService.expireLapsed({ now: inDays(60) })).expired).toBe(0);

    const again = await Quotation.findById(quotationId);
    expect(again.status).toBe(QUOTE_STATUS.EXPIRED);
    expect(entries(again, QUOTE_STATUS.EXPIRED)).toBe(1);
    expect(again.updatedAt.getTime()).toBe(first.updatedAt.getTime());

    expect(await count(context.buyer, 'B2B_QUOTATION_EXPIRED')).toBe(1);
    expect(await count(context.supplier, 'B2B_QUOTATION_EXPIRED_SELLER')).toBe(1);
  });

  it('does NOT expire a quotation the buyer accepted between the read and the write', async () => {
    const context = await openRequest();
    const quotationId = await quote(context, { validUntil: inDays(5) });

    // What the sweep read: a live quotation.
    const read = await Quotation.findById(quotationId);

    // What happened before it wrote: the buyer accepted, and an order exists.
    const accepted = await authed(context.buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: context.buyer.addressId });
    expect(accepted.status).toBe(200);
    const settled = await Quotation.findById(quotationId);
    expect(settled.status).toBe(QUOTE_STATUS.ACCEPTED);

    sweepReads(Quotation, [read]);
    const result = await quotationService.expireLapsed({ now: inDays(6) });
    expect(result.expired).toBe(0);

    const after = await Quotation.findById(quotationId);
    expect(after.status).toBe(QUOTE_STATUS.ACCEPTED);
    expect(entries(after, QUOTE_STATUS.EXPIRED)).toBe(0);
    expect(await count(context.buyer, 'B2B_QUOTATION_EXPIRED')).toBe(0);
    expect(await count(context.supplier, 'B2B_QUOTATION_EXPIRED_SELLER')).toBe(0);
  });

  it('does not turn an accepted quotation into an expired one when its date later passes', async () => {
    const context = await openRequest();
    const quotationId = await quote(context, { validUntil: inDays(5) });
    await authed(context.buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: context.buyer.addressId });
    const settled = await Quotation.findById(quotationId);
    expect(settled.status).toBe(QUOTE_STATUS.ACCEPTED);

    expect((await quotationService.expireLapsed({ now: inDays(6) })).expired).toBe(0);

    const after = await Quotation.findById(quotationId);
    expect(after.status).toBe(QUOTE_STATUS.ACCEPTED);
    expect(after.statusHistory).toHaveLength(settled.statusHistory.length);
  });
});

/* ========================================================================== *
 * 3 · The entry point the scheduler calls
 * ========================================================================== */

describe('the scheduled entry point runs both sweeps', () => {
  /** One request past its deadline, and one quotation past its validity on another request. */
  async function oneOfEach() {
    const lapsedRequest = await openRequest({ deadline: inDays(2) });
    const quoted = await openRequest();
    const quotationId = await quote(quoted, { validUntil: inDays(2) });
    return { lapsedRequest, quoted, quotationId };
  }

  it('expires the overdue request AND the lapsed quotation in one run', async () => {
    const { lapsedRequest, quoted, quotationId } = await oneOfEach();

    const result = await runB2BExpiry({ now: inDays(3) });
    expect(result.rfqs.expired).toBe(1);
    expect(result.quotations.expired).toBe(1);

    expect((await RFQ.findById(lapsedRequest.rfqId)).status).toBe(RFQ_STATUS.EXPIRED);
    expect((await Quotation.findById(quotationId)).status).toBe(QUOTE_STATUS.EXPIRED);
    // The quoted request had no deadline of its own, and is not swept up with its quotation.
    expect((await RFQ.findById(quoted.rfqId)).status).not.toBe(RFQ_STATUS.EXPIRED);

    expect(await count(lapsedRequest.buyer, 'B2B_RFQ_EXPIRED')).toBe(1);
    expect(await count(lapsedRequest.supplier, 'B2B_RFQ_EXPIRED_SELLER')).toBe(1);
    expect(await count(quoted.buyer, 'B2B_QUOTATION_EXPIRED')).toBe(1);
    expect(await count(quoted.supplier, 'B2B_QUOTATION_EXPIRED_SELLER')).toBe(1);
  });

  it('running it twice does nothing the second time', async () => {
    const { lapsedRequest, quoted, quotationId } = await oneOfEach();
    const now = inDays(3);

    await runB2BExpiry({ now });
    const second = await runB2BExpiry({ now });
    expect(second.rfqs).toMatchObject({ expired: 0, examined: 0 });
    expect(second.quotations).toMatchObject({ expired: 0, examined: 0 });

    expect(entries(await RFQ.findById(lapsedRequest.rfqId), RFQ_STATUS.EXPIRED)).toBe(1);
    expect(entries(await Quotation.findById(quotationId), QUOTE_STATUS.EXPIRED)).toBe(1);
    expect(await count(lapsedRequest.buyer, 'B2B_RFQ_EXPIRED')).toBe(1);
    expect(await count(quoted.buyer, 'B2B_QUOTATION_EXPIRED')).toBe(1);
    expect(await count(quoted.supplier, 'B2B_QUOTATION_EXPIRED_SELLER')).toBe(1);
  });

  it('does nothing when nothing is due', async () => {
    const { lapsedRequest, quotationId } = await oneOfEach();

    const result = await runB2BExpiry({ now: inDays(1) });
    expect(result.rfqs.expired).toBe(0);
    expect(result.quotations.expired).toBe(0);
    expect((await RFQ.findById(lapsedRequest.rfqId)).status).not.toBe(RFQ_STATUS.EXPIRED);
    expect(quotationService.LIVE).toContain((await Quotation.findById(quotationId)).status);
    expect(await Notification.countDocuments({ type: /EXPIRED/ })).toBe(0);
  });

  it('one sweep failing does not stop the other, and the failure is reported', async () => {
    const { lapsedRequest, quotationId } = await oneOfEach();

    vi.spyOn(RFQ, 'find').mockImplementationOnce(() => {
      throw new Error('rfq collection unavailable');
    });

    await expect(runB2BExpiry({ now: inDays(3) })).rejects.toThrow(/rfq\.expireOverdue.*rfq collection unavailable/);

    // The quotation sweep still ran.
    expect((await Quotation.findById(quotationId)).status).toBe(QUOTE_STATUS.EXPIRED);
    // And the request is picked up by the next run.
    expect((await RFQ.findById(lapsedRequest.rfqId)).status).not.toBe(RFQ_STATUS.EXPIRED);
    const next = await runB2BExpiry({ now: inDays(3) });
    expect(next.rfqs.expired).toBe(1);
    expect(next.quotations.expired).toBe(0);
  });
});
