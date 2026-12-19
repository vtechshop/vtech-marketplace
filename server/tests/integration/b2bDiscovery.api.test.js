import { describe, it, expect } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, rfqDelivery } from '../helpers/factories.js';
import { CHANNELS, PRODUCT_STATUS } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { PRODUCT_DTO_FIELDS } from '../../src/services/product.service.js';
import Product from '../../src/models/Product.js';
import RFQ from '../../src/models/RFQ.js';

/**
 * The wholesale catalogue — B2B buyer product discovery.
 *
 * docs/PRODUCT_SERVICE_CONTRACT.md §9 lists "the RFQ product picker" among the
 * buyer-facing reads that must apply the visibility filter, and §3 says a
 * wholesale buyer receives `b2c: null`. Before this surface existed a B2B-only
 * listing could not be found by any buyer, and the RFQ form wanted a pasted id.
 *
 * What is proven here, against the database rather than a response alone:
 *   - a B2B buyer finds B2B-only and BOTH listings, projected with `b2c: null`
 *   - a B2C-only listing, a draft and a suspended supplier's listing are absent
 *   - the retail storefront still never shows a B2B-only listing
 *   - any authenticated account may browse; a signed-out one is 401
 *   - a product found here goes into an RFQ by its own id — one product identity
 */

const WHOLESALE = '/api/v1/customer/b2b/products';
const RFQS = '/api/v1/customer/b2b/rfqs';
const STOREFRONT = '/api/v1/catalog/products';

async function published(seller, overrides) {
  return makeProduct({
    seller,
    status: PRODUCT_STATUS.PUBLISHED,
    publishedAt: new Date(),
    ...overrides,
  });
}

/** One approved supplier with a listing in every state that matters. */
async function catalogue() {
  const { seller } = await makeSeller();

  const b2bOnly = await published(seller, { channels: [CHANNELS.B2B], name: 'Wholesale Only Bearing' });
  const both = await published(seller, { channels: [CHANNELS.B2C, CHANNELS.B2B], name: 'Dual Channel Valve' });
  const b2cOnly = await published(seller, { channels: [CHANNELS.B2C], name: 'Retail Only Kettle' });
  const draft = await makeProduct({
    seller,
    channels: [CHANNELS.B2B],
    status: PRODUCT_STATUS.DRAFT,
    name: 'Unreleased Wholesale Pump',
  });

  return { seller, b2bOnly, both, b2cOnly, draft };
}

const idsOf = (response) => response.body.data.map((product) => product.id);

describe('a B2B buyer discovers wholesale listings', () => {
  it('lists B2B-only and BOTH listings, and nothing retail-only or unpublished', async () => {
    const { b2bOnly, both, b2cOnly, draft } = await catalogue();
    const buyer = await registerAndLogin({ role: ROLES.B2B_BUYER });

    const res = await authed(buyer.token).get(WHOLESALE);

    expect(res.status).toBe(200);
    const ids = idsOf(res);
    expect(ids).toContain(b2bOnly._id.toString());
    expect(ids).toContain(both._id.toString());
    expect(ids).not.toContain(b2cOnly._id.toString());
    expect(ids).not.toContain(draft._id.toString());
    expect(res.body.meta.pagination.total).toBe(2);
  });

  it('withholds the retail configuration and exposes nothing beyond the contract shape', async () => {
    const { both } = await catalogue();
    const buyer = await registerAndLogin({ role: ROLES.B2B_BUYER });

    const res = await authed(buyer.token).get(WHOLESALE);
    const item = res.body.data.find((product) => product.id === both._id.toString());

    // Channel-scoped (§3): wholesale terms present, retail terms withheld,
    // `channels` still telling the truth.
    expect(item.b2c).toBeNull();
    expect(item.b2b).not.toBeNull();
    expect(item.b2b.moq).toBe(both.b2b.moq);
    expect(item.b2b.wholesalePrice).toBe(both.b2b.wholesalePrice);
    expect(item.channels).toEqual([CHANNELS.B2C, CHANNELS.B2B]);

    for (const key of Object.keys(item)) expect(PRODUCT_DTO_FIELDS).toContain(key);
    expect(item._id).toBeUndefined();
  });

  it('opens one wholesale listing, and 404s a retail-only or unpublished one', async () => {
    const { b2bOnly, b2cOnly, draft } = await catalogue();
    const buyer = await registerAndLogin({ role: ROLES.B2B_BUYER });

    const found = await authed(buyer.token).get(`${WHOLESALE}/${b2bOnly._id}`);
    expect(found.status).toBe(200);
    expect(found.body.data.product.id).toBe(b2bOnly._id.toString());
    expect(found.body.data.product.b2c).toBeNull();

    // 404, not 403: the other marketplace's catalogue cannot be probed.
    expect((await authed(buyer.token).get(`${WHOLESALE}/${b2cOnly._id}`)).status).toBe(404);
    expect((await authed(buyer.token).get(`${WHOLESALE}/${draft._id}`)).status).toBe(404);
  });

  it('narrows by search term and by supplier, within what is visible', async () => {
    const { b2bOnly, seller } = await catalogue();
    const other = await makeSeller();
    const rival = await published(other.seller, { channels: [CHANNELS.B2B], name: 'Rival Wholesale Bearing' });
    const buyer = await registerAndLogin({ role: ROLES.B2B_BUYER });

    const bySearch = await authed(buyer.token).get(WHOLESALE).query({ q: 'Wholesale Only' });
    expect(idsOf(bySearch)).toEqual([b2bOnly._id.toString()]);

    const bySupplier = await authed(buyer.token).get(WHOLESALE).query({ seller: seller._id.toString() });
    expect(idsOf(bySupplier)).not.toContain(rival._id.toString());
    expect(idsOf(bySupplier)).toContain(b2bOnly._id.toString());
  });

  it("drops a suspended supplier's listings, even when asked for that supplier", async () => {
    const { seller, b2bOnly } = await catalogue();
    const buyer = await registerAndLogin({ role: ROLES.B2B_BUYER });

    const sellerVisibility = await import('../../src/services/sellerVisibility.service.js');
    seller.status = 'SUSPENDED';
    await seller.save();
    sellerVisibility.invalidate();

    const all = await authed(buyer.token).get(WHOLESALE);
    expect(idsOf(all)).toEqual([]);

    // The supplier narrowing must not reopen what visibility closed.
    const asked = await authed(buyer.token).get(WHOLESALE).query({ seller: seller._id.toString() });
    expect(idsOf(asked)).toEqual([]);

    expect((await authed(buyer.token).get(`${WHOLESALE}/${b2bOnly._id}`)).status).toBe(404);
  });
});

describe('who may use the wholesale catalogue', () => {
  /**
   * THIS ASSERTION WAS REVERSED, DELIBERATELY.
   *
   * It used to require 403 here, on the reasoning that an account with no
   * quote to request has no business reading wholesale terms. That conflated
   * looking with transacting and left the wholesale marketplace invisible to
   * everyone who was not already a B2B buyer.
   *
   * The catalogue now answers to `b2b:catalog:read`, which every authenticated
   * account holds. What a retail customer still cannot do is act — the RFQ,
   * quotation, negotiation and order routes are untouched, and
   * `b2bBrowseAccess.api.test.js` holds the full matrix proving it.
   */
  it('admits a retail customer to browse, without granting a quote', async () => {
    const { b2bOnly } = await catalogue();
    const customer = await registerAndLogin();

    expect((await authed(customer.token).get(WHOLESALE)).status).toBe(200);
    expect((await authed(customer.token).get(`${WHOLESALE}/${b2bOnly._id}`)).status).toBe(200);

    // The half that must not have moved.
    expect((await authed(customer.token).get(RFQS)).status).toBe(403);
  });

  it('requires authentication', async () => {
    const { b2bOnly } = await catalogue();
    expect((await api().get(WHOLESALE)).status).toBe(401);
    expect((await api().get(`${WHOLESALE}/${b2bOnly._id}`)).status).toBe(401);
  });

  it('refuses a malformed id and an unknown query parameter cannot widen visibility', async () => {
    const { draft } = await catalogue();
    const buyer = await registerAndLogin({ role: ROLES.B2B_BUYER });

    expect((await authed(buyer.token).get(`${WHOLESALE}/not-an-id`)).status).toBe(422);

    const res = await authed(buyer.token)
      .get(WHOLESALE)
      .query({ includeUnpublished: 'true', status: 'DRAFT', channel: 'B2C' });
    expect(res.status).toBe(200);
    expect(idsOf(res)).not.toContain(draft._id.toString());
  });
});

describe('the retail storefront is unchanged', () => {
  it('still never shows a B2B-only listing, and still withholds wholesale terms', async () => {
    const { b2bOnly, both } = await catalogue();

    const res = await api().get(STOREFRONT);
    expect(res.status).toBe(200);
    const ids = idsOf(res);
    expect(ids).not.toContain(b2bOnly._id.toString());

    const retailView = res.body.data.find((product) => product.id === both._id.toString());
    expect(retailView.b2b).toBeNull();
    expect(retailView.b2c).not.toBeNull();
  });
});

describe('a discovered product goes into an RFQ by its own identity', () => {
  it('creates the RFQ against the same product row the catalogue returned', async () => {
    const { both } = await catalogue();
    const buyer = await registerAndLogin({ role: ROLES.B2B_BUYER });

    const listed = await authed(buyer.token).get(WHOLESALE).query({ q: 'Dual Channel' });
    const chosen = listed.body.data[0];
    expect(chosen.id).toBe(both._id.toString());

    const created = await authed(buyer.token)
      .post(RFQS)
      .send({ delivery: rfqDelivery(), lines: [{ productId: chosen.id, quantity: chosen.b2b.moq }], submit: true });
    expect(created.status).toBe(201);

    const rfq = await RFQ.findById(created.body.data.rfq.id).lean();
    expect(rfq.lines).toHaveLength(1);
    expect(rfq.lines[0].product.toString()).toBe(both._id.toString());
    expect(rfq.seller.toString()).toBe(both.seller.toString());

    // One identity: the storefront, the wholesale catalogue and the RFQ all name
    // the same row, and discovery created nothing.
    const storefront = await api().get(`${STOREFRONT}/${both._id}`);
    expect(storefront.body.data.product.id).toBe(chosen.id);
    expect(await Product.countDocuments({ sku: both.sku })).toBe(1);
  });
});
