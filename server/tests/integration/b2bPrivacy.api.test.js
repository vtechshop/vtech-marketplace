import { describe, it, expect } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, b2bConfig, addressInput } from '../helpers/factories.js';
import { asLegacySharedOrder } from '../helpers/legacySharedOrder.js';
import User from '../../src/models/User.js';
import Order from '../../src/models/Order.js';
import RFQ from '../../src/models/RFQ.js';
import Quotation from '../../src/models/Quotation.js';
import Dispute from '../../src/models/Dispute.js';
import Conversation from '../../src/models/Conversation.js';
import Notification from '../../src/models/Notification.js';
import Inventory from '../../src/models/Inventory.js';
import inventoryService from '../../src/services/inventory.service.js';
import rfqService from '../../src/services/rfq.service.js';
import { CHANNELS, ORDER_STATUS, PRODUCT_STATUS, RFQ_STATUS } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';

/**
 * ==========================================================================
 *  SECURITY FIX 3 — B2B BUYER/SUPPLIER PRIVACY AND DISPUTE ISOLATION
 * ==========================================================================
 *
 * Two business buyers and two suppliers, through the real endpoints.
 *
 *   - a draft RFQ belongs to its buyer alone: no supplier can list, count,
 *     open, question, quote, decline or message about it, by id or otherwise;
 *   - sending it makes it visible to its own supplier and nobody else;
 *   - while negotiating, a supplier is never told the buyer's name, email,
 *     phone, or account id — only the request and the delivery city, state
 *     and pincode;
 *   - once an order exists, its seller (and only its seller) sees the delivery
 *     details needed to fulfil it;
 *   - a dispute can be opened only on a single-seller B2B order converted from
 *     a quotation between that buyer and that seller.
 */

const BUYER_B2B = '/api/v1/customer/b2b';
const VENDOR_B2B = '/api/v1/vendor/b2b';
const ADDRESSES = '/api/v1/customer/addresses';
const CART = '/api/v1/customer/cart';
const RETAIL_ORDERS = '/api/v1/customer/orders';

let seq = 0;
const tag = () => `${Date.now().toString(36)}${(seq += 1)}`;

/* -------------------------------------------------------------------------- */

/** A business buyer with a distinctive name and phone, and a delivery address. */
async function businessBuyer(firstName) {
  const account = await registerAndLogin({ role: ROLES.B2B_BUYER });
  // Letters only: a name with digits is refused by the name rule (fieldRules.js).
  const lastName = `Private${tag().replace(/[0-9]/g, (digit) => 'QRSTUVWXYZ'[digit])}`;
  const phone = `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
  await User.updateOne({ _id: account.user.id }, { $set: { firstName, lastName, phone } });
  const address = await authed(account.token)
    .post(ADDRESSES)
    .send(
      addressInput({
        recipientName: `${firstName} ${lastName}`,
        recipientPhone: phone,
        city: 'Pune',
        state: 'Maharashtra',
        pincode: '411001',
      }),
    );
  expect(address.status, JSON.stringify(address.body)).toBe(201);
  return {
    ...account,
    firstName,
    lastName,
    phone,
    addressId: address.body.data.address.id,
    secrets: [firstName, lastName, phone, account.email, account.user.id],
  };
}

async function stocked(product, units = 5000) {
  const inv = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inv._id },
    { $set: { 'buckets.ALL.onHand': units, 'buckets.ALL.available': units } },
  );
}

async function publish(product) {
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  await stocked(product);
  return product;
}

/** An approved supplier, signed in, with one wholesale and one retail listing. */
async function supplier() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  const wholesale = await publish(
    await makeProduct({
      seller,
      channels: [CHANNELS.B2B],
      b2b: b2bConfig({ wholesalePrice: toMinor('100.00'), moq: 10, tierPrices: [] }),
    }),
  );
  const retail = await publish(
    await makeProduct({
      seller,
      channels: [CHANNELS.B2C],
      b2c: b2cConfig({ mrp: toMinor('1000.00'), retailPrice: toMinor('800.00') }),
    }),
  );
  return { ...account, seller, wholesale, retail };
}

async function rfqFrom(buyer, supplierAccount, { submit = true, quantity = 100, target = toMinor('90.00') } = {}) {
  const res = await authed(buyer.token)
    .post(`${BUYER_B2B}/rfqs`)
    .send({
      lines: [{ productId: supplierAccount.wholesale.id, quantity, targetUnitPrice: target }],
      requirements: `Requirements ${tag()}`,
      delivery: { city: 'Pune', state: 'Maharashtra', pincode: '411001' },
      submit,
    });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.rfq;
}

const quote = (supplierAccount, rfqId, { submit = true } = {}) =>
  authed(supplierAccount.token)
    .post(`${VENDOR_B2B}/rfqs/${rfqId}/quotations`)
    .send({
      lines: [{ productId: supplierAccount.wholesale.id, quantity: 100, unitPrice: toMinor('92.00') }],
      terms: { deliveryDays: 14, paymentTerms: '30 days net' },
      submit,
    });

/** Everything a supplier can read about requests, gathered in one place. */
async function supplierView(supplierAccount) {
  const responses = await Promise.all([
    authed(supplierAccount.token).get(`${VENDOR_B2B}/rfqs?limit=50`),
    authed(supplierAccount.token).get(`${VENDOR_B2B}/rfqs?status=DRAFT&limit=50`),
    authed(supplierAccount.token).get(`${VENDOR_B2B}/rfqs/summary`),
    authed(supplierAccount.token).get(`${VENDOR_B2B}/conversations?limit=50`),
    authed(supplierAccount.token).get(`${VENDOR_B2B}/quotations?limit=50`),
    authed(supplierAccount.token).get('/api/v1/vendor/notifications?limit=50'),
  ]);
  return responses;
}

/** A converted, accepted order between this buyer and this supplier. */
async function acceptedOrder(buyer, supplierAccount) {
  const rfq = await rfqFrom(buyer, supplierAccount);
  const quoted = await quote(supplierAccount, rfq.id);
  expect(quoted.status, JSON.stringify(quoted.body)).toBe(201);
  const accepted = await authed(buyer.token)
    .post(`${BUYER_B2B}/quotations/${quoted.body.data.quotation.id}/accept`)
    .send({ shippingAddressId: buyer.addressId });
  expect(accepted.status, JSON.stringify(accepted.body)).toBeLessThan(300);
  return { rfqId: rfq.id, quotationId: quoted.body.data.quotation.id, orderId: accepted.body.data.orderId };
}

/** Put an order where a dispute may be raised on it, as delivery would. */
const markDelivered = (orderId) =>
  Order.updateOne({ _id: orderId }, { $set: { status: ORDER_STATUS.DELIVERED } });

const openDispute = (buyer, orderId) =>
  authed(buyer.token)
    .post(`${BUYER_B2B}/disputes`)
    .send({ orderId, reason: 'DAMAGED', description: 'Two cartons arrived crushed and unusable.' });

/* ========================================================================== *
 * 1. Drafts
 * ========================================================================== */

describe('a draft RFQ is its buyer’s alone', () => {
  it('is invisible to both suppliers — lists, DRAFT filter, counts, inbox, notifications', async () => {
    const buyerA = await businessBuyer('Asha');
    const supplier1 = await supplier();
    const supplier2 = await supplier();

    const draft = await rfqFrom(buyerA, supplier1, { submit: false });
    expect(draft.status).toBe(RFQ_STATUS.DRAFT);

    for (const account of [supplier1, supplier2]) {
      const responses = await supplierView(account);
      for (const res of responses) expect(res.status).toBe(200);
      const wire = JSON.stringify(responses.map((res) => res.body));
      expect(wire).not.toContain(draft.id);
      expect(wire).not.toContain(draft.rfqNumber);
      for (const secret of buyerA.secrets) expect(wire, secret).not.toContain(secret);
      // Every count is zero: nothing is waiting on them.
      const counts = responses[2].body.data.counts;
      expect(Object.values(counts).every((n) => n === 0), JSON.stringify(counts)).toBe(true);
    }
  });

  it('creating a draft opens no thread and tells no supplier', async () => {
    const buyerA = await businessBuyer('Asha');
    const supplier1 = await supplier();
    const draft = await rfqFrom(buyerA, supplier1, { submit: false });

    expect(await Conversation.countDocuments({ rfq: draft.id })).toBe(0);
    expect(await Notification.countDocuments({ recipient: supplier1.user.id })).toBe(0);

    // Opening one on purpose is refused, too.
    const open = await authed(buyerA.token).post(`${BUYER_B2B}/conversations`).send({ rfqId: draft.id });
    expect(open.status).toBe(409);
    expect(await Conversation.countDocuments({ rfq: draft.id })).toBe(0);
  });

  it('cannot be read, questioned, declined or quoted by its own supplier — or the other one — by id', async () => {
    const buyerA = await businessBuyer('Asha');
    const supplier1 = await supplier();
    const supplier2 = await supplier();
    const draft = await rfqFrom(buyerA, supplier1, { submit: false });

    for (const account of [supplier1, supplier2]) {
      const attempts = [
        await authed(account.token).get(`${VENDOR_B2B}/rfqs/${draft.id}`),
        await authed(account.token).post(`${VENDOR_B2B}/rfqs/${draft.id}/clarifications`).send({ question: 'Colour?' }),
        await authed(account.token).post(`${VENDOR_B2B}/rfqs/${draft.id}/reject`).send({ reason: 'No stock' }),
        await quote(account, draft.id),
        await quote(account, draft.id, { submit: false }),
      ];
      for (const res of attempts) {
        expect(res.status, `${res.req.method} ${res.req.path}`).toBe(404);
        const wire = JSON.stringify(res.body);
        for (const secret of buyerA.secrets) expect(wire).not.toContain(secret);
      }
    }

    // Nothing was written: no quotation, no view stamp, still a draft.
    expect(await Quotation.countDocuments({ rfq: draft.id })).toBe(0);
    const row = await RFQ.findById(draft.id);
    expect(row.status).toBe(RFQ_STATUS.DRAFT);
    expect(row.viewedAt).toBeNull();
    expect(row.clarifications).toHaveLength(0);
  });

  it('the supplier-side service read itself refuses a draft, whoever calls it', async () => {
    const buyerA = await businessBuyer('Asha');
    const supplier1 = await supplier();
    const draft = await rfqFrom(buyerA, supplier1, { submit: false });
    await expect(rfqService.getForSeller(draft.id, supplier1.seller._id)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('a thread opened on a draft before this fix stays out of the supplier’s inbox until it is sent', async () => {
    const buyerA = await businessBuyer('Asha');
    const supplier1 = await supplier();
    const draft = await rfqFrom(buyerA, supplier1, { submit: false });

    // As the old code did on "save draft".
    const legacy = await Conversation.create({
      rfq: draft.id,
      buyer: buyerA.user.id,
      seller: supplier1.seller._id,
      subject: `RFQ ${draft.rfqNumber}`,
      participants: [
        { user: buyerA.user.id, role: 'BUYER' },
        { user: supplier1.user.id, role: 'SELLER', seller: supplier1.seller._id },
      ],
    });

    const inbox = await authed(supplier1.token).get(`${VENDOR_B2B}/conversations?limit=50`);
    expect(JSON.stringify(inbox.body)).not.toContain(String(legacy._id));
    expect((await authed(supplier1.token).get(`${VENDOR_B2B}/conversations/${legacy._id}`)).status).toBe(404);
    expect((await authed(supplier1.token).get(`${VENDOR_B2B}/conversations/${legacy._id}/messages`)).status).toBe(404);

    await authed(buyerA.token).post(`${BUYER_B2B}/rfqs/${draft.id}/submit`).send({});
    const after = await authed(supplier1.token).get(`${VENDOR_B2B}/conversations?limit=50`);
    expect(JSON.stringify(after.body)).toContain(String(legacy._id));
  });

  it('each buyer sees, and can send, only their own drafts', async () => {
    const buyerA = await businessBuyer('Asha');
    const buyerB = await businessBuyer('Bela');
    const supplier1 = await supplier();
    const draftA = await rfqFrom(buyerA, supplier1, { submit: false });
    const draftB = await rfqFrom(buyerB, supplier1, { submit: false });

    const listA = await authed(buyerA.token).get(`${BUYER_B2B}/rfqs?limit=50`);
    const ids = listA.body.data.map((row) => row.id);
    expect(ids).toContain(draftA.id);
    expect(ids).not.toContain(draftB.id);

    expect((await authed(buyerA.token).get(`${BUYER_B2B}/rfqs/${draftA.id}`)).status).toBe(200);
    expect((await authed(buyerA.token).get(`${BUYER_B2B}/rfqs/${draftB.id}`)).status).toBe(404);
    expect((await authed(buyerA.token).post(`${BUYER_B2B}/rfqs/${draftB.id}/submit`).send({})).status).toBe(404);
    expect((await RFQ.findById(draftB.id)).status).toBe(RFQ_STATUS.DRAFT);
  });
});

describe('sending a draft', () => {
  it('makes it visible to its own supplier only, with a thread and a notification', async () => {
    const buyerA = await businessBuyer('Asha');
    const supplier1 = await supplier();
    const supplier2 = await supplier();
    const draft = await rfqFrom(buyerA, supplier1, { submit: false });

    const sent = await authed(buyerA.token).post(`${BUYER_B2B}/rfqs/${draft.id}/submit`).send({});
    expect(sent.status).toBe(200);
    expect(sent.body.data.rfq.status).toBe(RFQ_STATUS.NEW);

    expect((await authed(supplier1.token).get(`${VENDOR_B2B}/rfqs/${draft.id}`)).status).toBe(200);
    expect((await authed(supplier2.token).get(`${VENDOR_B2B}/rfqs/${draft.id}`)).status).toBe(404);
    expect(await Conversation.countDocuments({ rfq: draft.id })).toBe(1);
    expect(await Notification.countDocuments({ recipient: supplier1.user.id, type: 'B2B_RFQ_SUBMITTED' })).toBe(1);
    expect(await Notification.countDocuments({ recipient: supplier2.user.id })).toBe(0);
  });

  it('two sends at once: one transition, one notification, both answered', async () => {
    const buyerA = await businessBuyer('Asha');
    const supplier1 = await supplier();
    const draft = await rfqFrom(buyerA, supplier1, { submit: false });

    const results = await Promise.all(
      [1, 2, 3].map(() => authed(buyerA.token).post(`${BUYER_B2B}/rfqs/${draft.id}/submit`).send({})),
    );
    for (const res of results) expect(res.status).toBe(200);

    const row = await RFQ.findById(draft.id);
    expect(row.status).toBe(RFQ_STATUS.NEW);
    expect(row.statusHistory.filter((entry) => entry.status === RFQ_STATUS.NEW)).toHaveLength(1);
    expect(await Notification.countDocuments({ recipient: supplier1.user.id, type: 'B2B_RFQ_SUBMITTED' })).toBe(1);
  });

  it('a supplier racing the send sees either nothing or the sent request — never a draft', async () => {
    const buyerA = await businessBuyer('Asha');
    const supplier1 = await supplier();
    const draft = await rfqFrom(buyerA, supplier1, { submit: false });

    const [, ...reads] = await Promise.all([
      authed(buyerA.token).post(`${BUYER_B2B}/rfqs/${draft.id}/submit`).send({}),
      ...[1, 2, 3, 4].map(() => authed(supplier1.token).get(`${VENDOR_B2B}/rfqs/${draft.id}`)),
    ]);
    for (const res of reads) {
      expect([200, 404]).toContain(res.status);
      if (res.status === 200) expect(res.body.data.rfq.status).not.toBe(RFQ_STATUS.DRAFT);
    }
  });

  it('a send racing a withdrawal: exactly one wins', async () => {
    const buyerA = await businessBuyer('Asha');
    const supplier1 = await supplier();
    const draft = await rfqFrom(buyerA, supplier1, { submit: false });

    await Promise.all([
      authed(buyerA.token).post(`${BUYER_B2B}/rfqs/${draft.id}/submit`).send({}),
      authed(buyerA.token).post(`${BUYER_B2B}/rfqs/${draft.id}/withdraw`).send({ reason: 'Changed my mind' }),
    ]);
    const row = await RFQ.findById(draft.id);
    expect([RFQ_STATUS.NEW, RFQ_STATUS.WITHDRAWN]).toContain(row.status);
    const notified = await Notification.countDocuments({ recipient: supplier1.user.id, type: 'B2B_RFQ_SUBMITTED' });
    // Told only if it really was sent.
    if (row.status === RFQ_STATUS.WITHDRAWN && !row.submittedAt) expect(notified).toBe(0);
  });
});

/* ========================================================================== *
 * 2. Buyer identity
 * ========================================================================== */

describe('a supplier negotiating never learns who the buyer is', () => {
  it('RFQ list, detail, thread, quotations, inbox, messages and notifications carry no name, email, phone or account id', async () => {
    const buyerA = await businessBuyer('Asha');
    const supplier1 = await supplier();
    const rfq = await rfqFrom(buyerA, supplier1);
    const quoted = await quote(supplier1, rfq.id);
    expect(quoted.status).toBe(201);

    // A product enquiry too — the other way a buyer reaches a supplier.
    await authed(buyerA.token).post(`${BUYER_B2B}/conversations`).send({ productId: supplier1.wholesale.id });

    const detail = await authed(supplier1.token).get(`${VENDOR_B2B}/rfqs/${rfq.id}`);
    expect(detail.status).toBe(200);
    const conversationId = detail.body.data.conversationId;
    expect(conversationId).toBeTruthy();
    await authed(buyerA.token)
      .post(`${BUYER_B2B}/conversations/${conversationId}/messages`)
      .send({ body: 'Can you deliver in two weeks?' });

    const responses = [
      ...(await supplierView(supplier1)),
      detail,
      await authed(supplier1.token).get(`${VENDOR_B2B}/quotations/${quoted.body.data.quotation.id}`),
      await authed(supplier1.token).get(`${VENDOR_B2B}/conversations/${conversationId}`),
      await authed(supplier1.token).get(`${VENDOR_B2B}/conversations/${conversationId}/messages`),
    ];
    for (const res of responses) expect(res.status, res.req.path).toBe(200);

    const wire = JSON.stringify(responses.map((res) => res.body));
    for (const secret of buyerA.secrets) expect(wire, `leaked ${secret}`).not.toContain(secret);
    expect(wire).not.toContain('buyerId');

    // What a supplier IS given: the request, and where it is to be delivered.
    const seen = detail.body.data.rfq;
    expect(seen.delivery).toMatchObject({ city: 'Pune', state: 'Maharashtra', pincode: '411001' });
    expect(seen.lines[0].quantity).toBe(100);
    expect(seen.requirements).toMatch(/^Requirements /);

    // The inbox labels every buyer the same way.
    const inbox = responses[3].body.data;
    expect(inbox.length).toBeGreaterThanOrEqual(2);
    for (const row of inbox) expect(row.counterparty).toEqual({ id: null, role: 'BUYER', name: 'Business buyer' });
  });

  it('the buyer still sees the supplier’s business name', async () => {
    const buyerA = await businessBuyer('Asha');
    const supplier1 = await supplier();
    const rfq = await rfqFrom(buyerA, supplier1);
    const mine = await authed(buyerA.token).get(`${BUYER_B2B}/rfqs/${rfq.id}`);
    expect(mine.body.data.thread.counterparty.name).toBe(supplier1.seller.businessName);
  });
});

/* ========================================================================== *
 * 3. After the order exists
 * ========================================================================== */

describe('after a quotation is accepted', () => {
  it('the order’s own seller sees the delivery details; the other supplier and buyer see nothing', async () => {
    const buyerA = await businessBuyer('Asha');
    const buyerB = await businessBuyer('Bela');
    const supplier1 = await supplier();
    const supplier2 = await supplier();
    const { orderId } = await acceptedOrder(buyerA, supplier1);

    const own = await authed(supplier1.token).get(`${VENDOR_B2B}/orders/${orderId}`);
    expect(own.status).toBe(200);
    const address = own.body.data.order.shippingAddress;
    expect(address.city).toBe('Pune');
    expect(address.pincode).toBe('411001');
    expect(address.recipientName).toBe(`${buyerA.firstName} ${buyerA.lastName}`);
    expect(address.recipientPhone).toBe(buyerA.phone);
    // Fulfilment needs a recipient and a phone; it does not need the account.
    const ownWire = JSON.stringify(own.body);
    expect(ownWire).not.toContain(buyerA.email);
    expect(ownWire).not.toContain(buyerA.user.id);

    for (const res of [
      await authed(supplier2.token).get(`${VENDOR_B2B}/orders/${orderId}`),
      await authed(buyerB.token).get(`${BUYER_B2B}/orders/${orderId}`),
    ]) {
      expect(res.status).toBe(404);
      for (const secret of buyerA.secrets) expect(JSON.stringify(res.body)).not.toContain(secret);
    }
    const otherList = await authed(supplier2.token).get(`${VENDOR_B2B}/orders?limit=50`);
    expect(JSON.stringify(otherList.body)).not.toContain(orderId);
  });
});

/* ========================================================================== *
 * 4. Disputes
 * ========================================================================== */

describe('a B2B dispute is for a single-seller B2B order only', () => {
  it('a valid single-seller B2B dispute opens, and its seller can answer it', async () => {
    const buyerA = await businessBuyer('Asha');
    const supplier1 = await supplier();
    const { orderId } = await acceptedOrder(buyerA, supplier1);
    await markDelivered(orderId);

    // The screen is offered the action, by the same rule.
    const offered = await authed(buyerA.token).get(`${BUYER_B2B}/orders/${orderId}`);
    expect(offered.body.data.canDispute).toBe(true);

    const opened = await openDispute(buyerA, orderId);
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const disputeId = opened.body.data.dispute.id;
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.DISPUTED);

    const seen = await authed(supplier1.token).get(`${VENDOR_B2B}/disputes/${disputeId}`);
    expect(seen.status).toBe(200);
    expect(JSON.stringify(seen.body)).not.toContain('buyerId');

    const answered = await authed(supplier1.token)
      .post(`${VENDOR_B2B}/disputes/${disputeId}/responses`)
      .send({ body: 'We will replace the damaged cartons.' });
    expect(answered.status, JSON.stringify(answered.body)).toBe(201);

    const reply = await authed(buyerA.token)
      .post(`${BUYER_B2B}/disputes/${disputeId}/responses`)
      .send({ body: 'Thank you, please send photos of the replacement.' });
    expect(reply.status, JSON.stringify(reply.body)).toBeLessThan(300);
  });

  it('a B2B buyer’s RETAIL order is refused, whatever its state — and nothing is frozen', async () => {
    const buyerA = await businessBuyer('Asha');
    const supplier1 = await supplier();
    await authed(buyerA.token).post(`${CART}/items`).send({ productId: supplier1.retail.id, quantity: 1 });
    const placed = await authed(buyerA.token).post(RETAIL_ORDERS).send({ shippingAddressId: buyerA.addressId });
    expect(placed.status, JSON.stringify(placed.body)).toBe(201);
    const orderId = placed.body.data.order.id;
    await markDelivered(orderId);

    const res = await openDispute(buyerA, orderId);
    expect(res.status).toBe(409);
    expect(await Dispute.countDocuments({ order: orderId })).toBe(0);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.DELIVERED);
  });

  it('a MULTI-seller retail order is refused, and neither seller’s order is frozen', async () => {
    const buyerA = await businessBuyer('Asha');
    const supplier1 = await supplier();
    const supplier2 = await supplier();
    // Checkout no longer makes these; older ones exist. Built as the old
    // checkout wrote them (helpers/legacySharedOrder.js).
    await authed(buyerA.token).post(`${CART}/items`).send({ productId: supplier1.retail.id, quantity: 1 });
    const placed = await authed(buyerA.token).post(RETAIL_ORDERS).send({ shippingAddressId: buyerA.addressId });
    expect(placed.status, JSON.stringify(placed.body)).toBe(201);
    const orderId = placed.body.data.order.id;
    await asLegacySharedOrder(orderId, [{ product: supplier2.retail, quantity: 1 }]);
    const order = await Order.findById(orderId);
    expect(order.sellers).toHaveLength(2);
    await markDelivered(orderId);

    const res = await openDispute(buyerA, orderId);
    expect(res.status).toBe(409);
    expect(await Dispute.countDocuments({ order: orderId })).toBe(0);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.DELIVERED);
  });

  it('a B2B order that does not tie to one quotation between this buyer and this seller is refused', async () => {
    const buyerA = await businessBuyer('Asha');
    const supplier1 = await supplier();
    const supplier2 = await supplier();

    // A second seller on a B2B order.
    const two = await acceptedOrder(buyerA, supplier1);
    await markDelivered(two.orderId);
    await Order.updateOne({ _id: two.orderId }, { $push: { sellers: supplier2.seller._id } });
    expect((await openDispute(buyerA, two.orderId)).status).toBe(409);

    // A B2B order with no quotation behind it.
    const none = await acceptedOrder(buyerA, supplier1);
    await markDelivered(none.orderId);
    await Order.updateOne({ _id: none.orderId }, { $set: { 'b2b.quotation': null } });
    expect((await openDispute(buyerA, none.orderId)).status).toBe(409);

    // A quotation that names another seller.
    const other = await acceptedOrder(buyerA, supplier1);
    await markDelivered(other.orderId);
    await Quotation.updateOne({ _id: other.quotationId }, { $set: { seller: supplier2.seller._id } });
    expect((await openDispute(buyerA, other.orderId)).status).toBe(409);

    // None of them is offered the action either.
    for (const id of [two.orderId, none.orderId, other.orderId]) {
      const read = await authed(buyerA.token).get(`${BUYER_B2B}/orders/${id}`);
      if (read.status === 200) expect(read.body.data.canDispute, id).toBe(false);
    }

    expect(await Dispute.countDocuments({ order: { $in: [two.orderId, none.orderId, other.orderId] } })).toBe(0);
  });

  it('another buyer cannot open, read, answer or withdraw it — and the other supplier cannot see it', async () => {
    const buyerA = await businessBuyer('Asha');
    const buyerB = await businessBuyer('Bela');
    const supplier1 = await supplier();
    const supplier2 = await supplier();
    const { orderId } = await acceptedOrder(buyerA, supplier1);
    await markDelivered(orderId);

    // B cannot open one on A's order: not found, and no case is made.
    const foreign = await openDispute(buyerB, orderId);
    expect(foreign.status).toBe(404);
    expect(await Dispute.countDocuments({ order: orderId })).toBe(0);

    const opened = await openDispute(buyerA, orderId);
    const disputeId = opened.body.data.dispute.id;

    const attempts = [
      await authed(buyerB.token).get(`${BUYER_B2B}/disputes/${disputeId}`),
      await authed(buyerB.token).post(`${BUYER_B2B}/disputes/${disputeId}/responses`).send({ body: 'Hello there, about this case' }),
      await authed(buyerB.token).post(`${BUYER_B2B}/disputes/${disputeId}/withdraw`).send({ reason: 'x' }),
      await authed(supplier2.token).get(`${VENDOR_B2B}/disputes/${disputeId}`),
      await authed(supplier2.token).post(`${VENDOR_B2B}/disputes/${disputeId}/responses`).send({ body: 'Hello there, about this case' }),
    ];
    for (const res of attempts) {
      expect(res.status, res.req.path).toBe(404);
      expect(JSON.stringify(res.body)).not.toContain('Two cartons arrived');
    }
    const lists = [
      await authed(buyerB.token).get(`${BUYER_B2B}/disputes?limit=50`),
      await authed(supplier2.token).get(`${VENDOR_B2B}/disputes?limit=50`),
    ];
    for (const res of lists) expect(JSON.stringify(res.body)).not.toContain(disputeId);

    const dispute = await Dispute.findById(disputeId);
    expect(dispute.status).toBe('OPEN');
    expect(dispute.responses).toHaveLength(0);
  });
});
