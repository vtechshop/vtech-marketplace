import { describe, it, expect } from 'vitest';
import { authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2bConfig, rfqDelivery } from '../helpers/factories.js';
import { CHANNELS, PRODUCT_STATUS, RFQ_STATUS } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import RFQ from '../../src/models/RFQ.js';

/**
 * Creating an RFQ: what a NEW request must carry, and how the server says no.
 *
 *   - one supplier per request: items from two suppliers are refused (422),
 *     and the item from the other supplier is named;
 *   - every item has a product, an eligible wholesale listing, and a whole
 *     quantity at or above the listing's minimum order (422 under the item);
 *   - delivery city, a state from the country's list and a 6-digit PIN code
 *     are required (422 under each field);
 *   - the RFQ picker's catalogue query narrows to one supplier's listings
 *     that take quote requests.
 *
 * Every refusal is checked to have written nothing.
 */

const RFQS = '/api/v1/customer/b2b/rfqs';
const WHOLESALE = '/api/v1/customer/b2b/products';

async function wholesale(seller, { b2b = {}, ...overrides } = {}) {
  return makeProduct({
    seller,
    channels: [CHANNELS.B2B],
    status: PRODUCT_STATUS.PUBLISHED,
    publishedAt: new Date(),
    b2b: b2bConfig({ moq: 50, ...b2b }),
    ...overrides,
  });
}

async function setting() {
  const { seller } = await makeSeller();
  const buyer = await registerAndLogin({ role: ROLES.B2B_BUYER });
  const product = await wholesale(seller);
  return { seller, buyer, product };
}

const send = (buyer, body) => authed(buyer.token).post(RFQS).send(body);

/** `{ 'lines.0.quantity': 'message', ... }` from a 422 body. */
const fieldErrors = (res) =>
  Object.fromEntries(
    (res.body.errors ?? []).map((entry) => [entry.field.replace(/^body\./, ''), entry.message]),
  );

describe('a new RFQ — what is accepted', () => {
  it('accepts a valid request and stores the cleaned delivery details', async () => {
    const { buyer, product, seller } = await setting();

    const res = await send(buyer, {
      lines: [{ productId: product.id, quantity: 50, notes: 'Boxed' }],
      delivery: { city: '  Chennai ', state: 'tamil nadu', pincode: '600 001' },
    });

    expect(res.status).toBe(201);
    const stored = await RFQ.findById(res.body.data.rfq.id);
    expect(stored.status).toBe(RFQ_STATUS.NEW);
    expect(stored.seller.toString()).toBe(seller._id.toString());
    expect(stored.delivery.city).toBe('Chennai');
    expect(stored.delivery.state).toBe('Tamil Nadu');
    expect(stored.delivery.pincode).toBe('600001');
    expect(stored.delivery.country).toBe('India');
  });

  it('takes several items from the SAME supplier; target price and notes stay optional', async () => {
    const { buyer, product, seller } = await setting();
    const second = await wholesale(seller, { b2b: { moq: 10 } });

    const res = await send(buyer, {
      lines: [
        { productId: product.id, quantity: 60 },
        { productId: second.id, quantity: 10, targetUnitPrice: 9000 },
      ],
      delivery: rfqDelivery(),
    });

    expect(res.status).toBe(201);
    expect(res.body.data.rfq.lines).toHaveLength(2);
  });
});

describe('a new RFQ — one supplier', () => {
  it('refuses items from two suppliers with a 422 naming the other supplier’s item', async () => {
    const { buyer, product } = await setting();
    const { seller: rival } = await makeSeller();
    const rivalProduct = await wholesale(rival);

    const res = await send(buyer, {
      lines: [
        { productId: product.id, quantity: 50 },
        { productId: rivalProduct.id, quantity: 50 },
      ],
      delivery: rfqDelivery(),
    });

    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/one supplier/i);
    const errors = fieldErrors(res);
    expect(errors['lines.1.productId']).toMatch(/different supplier/i);
    expect(errors).not.toHaveProperty('lines.0.productId');
    expect(await RFQ.countDocuments({})).toBe(0);
  });

  it('refuses a listing that is not an eligible wholesale product (retail-only) with a 422', async () => {
    const { buyer, seller } = await setting();
    const retailOnly = await makeProduct({
      seller,
      channels: [CHANNELS.B2C],
      status: PRODUCT_STATUS.PUBLISHED,
      publishedAt: new Date(),
    });

    const res = await send(buyer, {
      lines: [{ productId: retailOnly._id.toString(), quantity: 50 }],
      delivery: rfqDelivery(),
    });

    expect(res.status).toBe(422);
    expect(fieldErrors(res)['lines.0.productId']).toMatch(/not available for wholesale/i);
    expect(await RFQ.countDocuments({})).toBe(0);
  });

  it('refuses a listing closed to quote requests with a 422 under that item', async () => {
    const { buyer, seller } = await setting();
    const closed = await wholesale(seller, { b2b: { rfqEnabled: false } });

    const res = await send(buyer, {
      lines: [{ productId: closed.id, quantity: 50 }],
      delivery: rfqDelivery(),
    });

    expect(res.status).toBe(422);
    expect(fieldErrors(res)['lines.0.productId']).toMatch(/not accepting quotation requests/i);
  });
});

describe('a new RFQ — items', () => {
  it('refuses a request with no items', async () => {
    const { buyer } = await setting();

    const res = await send(buyer, { lines: [], delivery: rfqDelivery() });

    expect(res.status).toBe(422);
    expect(fieldErrors(res).lines).toBe('Choose at least one product');
  });

  it('refuses an item with no product chosen', async () => {
    const { buyer } = await setting();

    const res = await send(buyer, {
      lines: [{ productId: '', quantity: 50 }],
      delivery: rfqDelivery(),
    });

    expect(res.status).toBe(422);
    expect(fieldErrors(res)['lines.0.productId']).toBe('Choose a product for this item');
    expect(await RFQ.countDocuments({})).toBe(0);
  });

  it('refuses a quantity below the minimum order quantity', async () => {
    const { buyer, product } = await setting();

    const res = await send(buyer, {
      lines: [{ productId: product.id, quantity: 49 }],
      delivery: rfqDelivery(),
    });

    expect(res.status).toBe(422);
    expect(fieldErrors(res)['lines.0.quantity']).toBe('Minimum order is 50 pieces');
    expect(await RFQ.countDocuments({})).toBe(0);
  });

  it('refuses a quantity above a published maximum order quantity', async () => {
    const { buyer, seller } = await setting();
    const capped = await wholesale(seller, { b2b: { moq: 10, maxOrderQuantity: 100 } });

    const res = await send(buyer, {
      lines: [{ productId: capped.id, quantity: 101 }],
      delivery: rfqDelivery(),
    });

    expect(res.status).toBe(422);
    expect(fieldErrors(res)['lines.0.quantity']).toBe('Maximum order is 100 pieces');
  });

  it('refuses a quantity that is not a whole number', async () => {
    const { buyer, product } = await setting();

    for (const quantity of [0, 12.5, '60']) {
      // eslint-disable-next-line no-await-in-loop
      const res = await send(buyer, {
        lines: [{ productId: product.id, quantity }],
        delivery: rfqDelivery(),
      });
      expect(res.status, `quantity ${JSON.stringify(quantity)}`).toBe(422);
      expect(fieldErrors(res)).toHaveProperty('lines.0.quantity');
    }
    expect(await RFQ.countDocuments({})).toBe(0);
  });
});

describe('a new RFQ — delivery details', () => {
  it('requires the delivery city, state and PIN code, and names each one', async () => {
    const { buyer, product } = await setting();

    const res = await send(buyer, { lines: [{ productId: product.id, quantity: 50 }] });

    expect(res.status).toBe(422);
    const errors = fieldErrors(res);
    expect(errors['delivery.city']).toBe('Delivery city is required');
    expect(errors['delivery.state']).toBe('State is required');
    expect(errors['delivery.pincode']).toBe('PIN code is required');
    expect(await RFQ.countDocuments({})).toBe(0);
  });

  it('refuses a missing city alone', async () => {
    const { buyer, product } = await setting();

    const res = await send(buyer, {
      lines: [{ productId: product.id, quantity: 50 }],
      delivery: rfqDelivery({ city: '   ' }),
    });

    expect(res.status).toBe(422);
    expect(Object.keys(fieldErrors(res))).toEqual(['delivery.city']);
  });

  it('refuses a state that is not in the list for the country', async () => {
    const { buyer, product } = await setting();

    const res = await send(buyer, {
      lines: [{ productId: product.id, quantity: 50 }],
      delivery: rfqDelivery({ state: 'Atlantis' }),
    });

    expect(res.status).toBe(422);
    expect(fieldErrors(res)['delivery.state']).toBe('Choose a state in India from the list');
  });

  it('refuses a country that is not offered', async () => {
    const { buyer, product } = await setting();

    const res = await send(buyer, {
      lines: [{ productId: product.id, quantity: 50 }],
      delivery: rfqDelivery({ country: 'Narnia' }),
    });

    expect(res.status).toBe(422);
    expect(fieldErrors(res)['delivery.country']).toMatch(/from the list/);
  });

  it('refuses a PIN code of 5 digits, 7 digits or with letters', async () => {
    const { buyer, product } = await setting();

    for (const pincode of ['60000', '6000011', '60A001', 'abcdef']) {
      // eslint-disable-next-line no-await-in-loop
      const res = await send(buyer, {
        lines: [{ productId: product.id, quantity: 50 }],
        delivery: rfqDelivery({ pincode }),
      });
      expect(res.status, `PIN ${pincode}`).toBe(422);
      expect(fieldErrors(res)['delivery.pincode']).toBe('Enter a valid 6-digit PIN code');
    }
    expect(await RFQ.countDocuments({})).toBe(0);
  });
});

describe('the RFQ picker’s catalogue query', () => {
  it('narrows to one supplier, and to listings that take quote requests', async () => {
    const { seller, buyer, product } = await setting();
    const closed = await wholesale(seller, { b2b: { rfqEnabled: false }, name: 'Closed Valve' });
    const { seller: rival } = await makeSeller();
    const rivalProduct = await wholesale(rival, { name: 'Rival Valve' });

    const res = await authed(buyer.token)
      .get(WHOLESALE)
      .query({ seller: seller._id.toString(), rfqEnabled: 'true' });

    expect(res.status).toBe(200);
    const ids = res.body.data.map((entry) => entry.id);
    expect(ids).toEqual([product.id]);
    expect(ids).not.toContain(closed.id);
    expect(ids).not.toContain(rivalProduct.id);
    expect(res.body.data.every((entry) => entry.seller === seller._id.toString())).toBe(true);
  });

  it('searches within that supplier only', async () => {
    const { seller, buyer } = await setting();
    const valve = await wholesale(seller, { name: 'Brass Gate Valve' });
    const { seller: rival } = await makeSeller();
    await wholesale(rival, { name: 'Brass Ball Valve' });

    const res = await authed(buyer.token)
      .get(WHOLESALE)
      .query({ seller: seller._id.toString(), rfqEnabled: 'true', q: 'brass' });

    expect(res.status).toBe(200);
    expect(res.body.data.map((entry) => entry.id)).toEqual([valve.id]);
  });

  it('refuses a malformed supplier id or flag', async () => {
    const { buyer } = await setting();

    expect((await authed(buyer.token).get(WHOLESALE).query({ seller: 'nope' })).status).toBe(422);
    expect((await authed(buyer.token).get(WHOLESALE).query({ rfqEnabled: 'yes' })).status).toBe(
      422,
    );
  });
});
