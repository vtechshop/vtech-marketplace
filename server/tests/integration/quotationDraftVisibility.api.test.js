import { describe, it, expect } from 'vitest';
import { authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2bConfig, addressInput } from '../helpers/factories.js';
import Inventory from '../../src/models/Inventory.js';
import inventoryService from '../../src/services/inventory.service.js';
import { ROLES } from '../../src/constants/roles.js';
import { CHANNELS, PRODUCT_STATUS, QUOTE_STATUS } from '../../src/constants/status.js';
import { toMinor } from '../../src/utils/money.js';

/**
 * ==========================================================================
 *  AN UNSENT QUOTATION IS THE SUPPLIER'S ALONE
 * ==========================================================================
 *
 * A supplier drafts a quotation before sending it: prices they are still
 * deciding, against a buyer's own RFQ. `getForBuyer` already 404s a draft and
 * the comparison endpoint already excludes them — but the buyer's LIST took a
 * `status` filter straight from the query string, and the one status a buyer
 * must never ask for is the one it would happily answer.
 *
 * What this file holds:
 *   - the buyer cannot reach a draft, by any filter, in list or detail
 *   - the supplier still works on their own drafts exactly as before
 *   - everything a buyer is supposed to see is untouched
 *   - a different buyer sees nothing of either
 */

const BUYER = '/api/v1/customer/b2b';
const VENDOR = '/api/v1/vendor/b2b';
const ADDRESSES = '/api/v1/customer/addresses';

async function approvedSellerAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

async function wholesaleProduct(seller) {
  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2B],
    b2b: b2bConfig({ wholesalePrice: toMinor('100.00'), moq: 10, tierPrices: [] }),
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

/** A buyer's RFQ with a supplier's UNSENT draft quotation sitting on it. */
async function draftedQuotation() {
  const supplier = await approvedSellerAccount();
  const buyer = await b2bBuyer();
  const product = await wholesaleProduct(supplier.seller);

  const rfq = await authed(buyer.token)
    .post(`${BUYER}/rfqs`)
    .send({
      lines: [{ productId: product.id, quantity: 100, targetUnitPrice: toMinor('90.00') }],
      requirements: 'ISI marked, delivered to Chennai',
      delivery: { city: 'Chennai', state: 'Tamil Nadu', pincode: '600001' },
    });
  expect(rfq.status, JSON.stringify(rfq.body)).toBe(201);
  const rfqId = rfq.body.data.rfq.id;

  // `submit` left out: the supplier is still working on it.
  const drafted = await authed(supplier.token)
    .post(`${VENDOR}/rfqs/${rfqId}/quotations`)
    .send({
      lines: [{ productId: product.id, quantity: 100, unitPrice: toMinor('95.00') }],
      terms: { deliveryDays: 10, paymentTerms: 'A price I have not sent yet' },
    });
  expect(drafted.status, JSON.stringify(drafted.body)).toBe(201);
  expect(drafted.body.data.quotation.status).toBe(QUOTE_STATUS.DRAFT);

  return { supplier, buyer, product, rfqId, draftId: drafted.body.data.quotation.id };
}

describe('a buyer cannot reach a supplier’s unsent draft', () => {
  it('refuses a draft-filtered list rather than answering it', async () => {
    const { buyer, draftId } = await draftedQuotation();

    const asked = await authed(buyer.token).get(`${BUYER}/quotations?status=${QUOTE_STATUS.DRAFT}`);

    // Refused by validation, not quietly emptied: a buyer's list has no such
    // state to filter by.
    expect(asked.status).toBeGreaterThanOrEqual(400);
    expect(asked.status).toBeLessThan(500);
    expect(JSON.stringify(asked.body)).not.toContain(draftId);
    expect(JSON.stringify(asked.body)).not.toContain('A price I have not sent yet');
  });

  it('never includes a draft in the buyer’s ordinary list', async () => {
    const { buyer, draftId } = await draftedQuotation();

    const list = await authed(buyer.token).get(`${BUYER}/quotations`);
    expect(list.status).toBe(200);
    expect(list.body.data.map((quotation) => quotation.id)).not.toContain(draftId);
  });

  it('never includes a draft when the buyer filters by their own RFQ', async () => {
    const { buyer, rfqId, draftId } = await draftedQuotation();

    const list = await authed(buyer.token).get(`${BUYER}/quotations?rfqId=${rfqId}`);
    expect(list.status).toBe(200);
    expect(list.body.data.map((quotation) => quotation.id)).not.toContain(draftId);
  });

  it('still refuses the draft by direct id', async () => {
    const { buyer, draftId } = await draftedQuotation();

    const read = await authed(buyer.token).get(`${BUYER}/quotations/${draftId}`);
    expect(read.status).toBe(404);
  });

  it('keeps it out of the comparison for the buyer’s own RFQ', async () => {
    const { buyer, rfqId, draftId } = await draftedQuotation();

    const compared = await authed(buyer.token).get(`${BUYER}/quotations/compare/${rfqId}`);
    expect(compared.status).toBe(200);
    expect(JSON.stringify(compared.body)).not.toContain(draftId);
  });
});

describe('the supplier’s own working state is untouched', () => {
  it('lists their own drafts, filtered by DRAFT, exactly as before', async () => {
    const { supplier, draftId } = await draftedQuotation();

    const list = await authed(supplier.token).get(`${VENDOR}/quotations?status=${QUOTE_STATUS.DRAFT}`);
    expect(list.status).toBe(200);
    expect(list.body.data.map((quotation) => quotation.id)).toContain(draftId);
  });

  it('reads their own draft by id', async () => {
    const { supplier, draftId } = await draftedQuotation();

    const read = await authed(supplier.token).get(`${VENDOR}/quotations/${draftId}`);
    expect(read.status).toBe(200);
    expect(read.body.data.quotation.status).toBe(QUOTE_STATUS.DRAFT);
  });
});

describe('what a buyer is meant to see still works', () => {
  it('shows a quotation once the supplier submits it, by list, filter and id', async () => {
    const { supplier, buyer, rfqId, draftId } = await draftedQuotation();

    const submitted = await authed(supplier.token).post(`${VENDOR}/quotations/${draftId}/submit`);
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);

    const list = await authed(buyer.token).get(`${BUYER}/quotations`);
    expect(list.status).toBe(200);
    expect(list.body.data.map((quotation) => quotation.id)).toContain(draftId);

    const filtered = await authed(buyer.token).get(
      `${BUYER}/quotations?status=${QUOTE_STATUS.SUBMITTED}`,
    );
    expect(filtered.status).toBe(200);
    expect(filtered.body.data.map((quotation) => quotation.id)).toContain(draftId);

    const byRfq = await authed(buyer.token).get(`${BUYER}/quotations?rfqId=${rfqId}`);
    expect(byRfq.status).toBe(200);
    expect(byRfq.body.data.map((quotation) => quotation.id)).toContain(draftId);

    const read = await authed(buyer.token).get(`${BUYER}/quotations/${draftId}`);
    expect(read.status).toBe(200);
    // SUBMITTED until the buyer opens it, VIEWED once they have — both are the
    // buyer's to see, and neither is DRAFT.
    expect([QUOTE_STATUS.SUBMITTED, QUOTE_STATUS.VIEWED]).toContain(read.body.data.quotation.status);
  });

  it('still rejects an unknown status the same way it always did', async () => {
    const { buyer } = await draftedQuotation();

    const nonsense = await authed(buyer.token).get(`${BUYER}/quotations?status=NOT_A_STATUS`);
    expect(nonsense.status).toBeGreaterThanOrEqual(400);
    expect(nonsense.status).toBeLessThan(500);
  });
});

describe('everyone else', () => {
  it('shows another buyer nothing of either the draft or the RFQ', async () => {
    const { draftId, rfqId } = await draftedQuotation();
    const stranger = await b2bBuyer();

    const list = await authed(stranger.token).get(`${BUYER}/quotations`);
    expect(list.status).toBe(200);
    expect(list.body.data.map((quotation) => quotation.id)).not.toContain(draftId);

    expect((await authed(stranger.token).get(`${BUYER}/quotations/${draftId}`)).status).toBe(404);
    expect((await authed(stranger.token).get(`${BUYER}/quotations/compare/${rfqId}`)).status).toBe(404);
  });

  it('refuses another supplier the draft', async () => {
    const { draftId } = await draftedQuotation();
    const other = await approvedSellerAccount();

    expect((await authed(other.token).get(`${VENDOR}/quotations/${draftId}`)).status).toBe(404);
  });

  it('refuses a signed-out caller', async () => {
    const { draftId } = await draftedQuotation();

    const { api } = await import('../helpers/api.js');
    expect((await api().get(`${BUYER}/quotations/${draftId}`)).status).toBe(401);
  });
});
