import { describe, it, expect, beforeEach } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2bConfig, rfqDelivery } from '../helpers/factories.js';
import User from '../../src/models/User.js';
import Conversation from '../../src/models/Conversation.js';
import categoryService from '../../src/services/category.service.js';
import { ROLES } from '../../src/constants/roles.js';
import { PRODUCT_STATUS } from '../../src/constants/status.js';

/**
 * ==========================================================================
 *  THE SUPPLIER'S MESSAGE INBOX
 * ==========================================================================
 *
 * The header now carries a message icon beside the bell, and it lists the
 * supplier's threads through `GET /vendor/b2b/conversations` — an endpoint that
 * already existed. What was added to it is two labels an inbox cannot do
 * without: the counterparty's display NAME and the product's NAME and SKU.
 * Everything else — the access rule, the ordering, the paging, the unread
 * counter — is the code that was already there.
 *
 * WHAT THESE SPECS GUARD, IN ORDER OF WHAT A WRONG ANSWER COSTS
 * -------------------------------------------------------------
 *   1. Can one supplier see another's threads? The list filters on
 *      `participants.user`, so this is about proving that filter is the only
 *      thing deciding — a leak here would hand a competitor's enquiries over.
 *
 *   2. Does a product enquiry — the thread "More from this supplier →" opens —
 *      actually appear, labelled with the listing it is about?
 *
 *   3. Can the supplier open it and reply?
 *
 *   4. Do RFQ threads still appear, with no product context, alongside them?
 *
 * ON THE BUYER'S IDENTITY. The inbox used to show suppliers the buyer's
 * display name. Since Security Fix 3 it shows "Business buyer" and no account
 * id — see the note on `listRowsForUser`. These specs pin that boundary.
 */

const BUYER = '/api/v1/customer/b2b';
const VENDOR = '/api/v1/vendor/b2b';
const INBOX = `${VENDOR}/conversations`;

let category;

beforeEach(async () => {
  category = await categoryService.createCategory({
    name: `Inbox ${Math.round(performance.now() * 1000)}`,
  });
});

async function b2bBuyer(firstName = 'Anita', lastName = 'Desai') {
  const account = await registerAndLogin({ role: ROLES.B2B_BUYER });
  await User.updateOne({ _id: account.user.id }, { $set: { firstName, lastName } });
  return account;
}

/** An approved supplier, signed in, with a published wholesale listing. */
async function supplier() {
  const { seller, user } = await makeSeller();
  await User.updateOne({ _id: user._id }, { $addToSet: { roles: ROLES.VENDOR } });

  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: user.email, password: 'TestPassword123' });
  expect(login.status, `supplier sign-in failed: ${JSON.stringify(login.body)}`).toBe(200);

  const product = await makeProduct({
    seller,
    category: category._id,
    channels: ['B2B'],
    b2b: b2bConfig(),
    status: PRODUCT_STATUS.PUBLISHED,
    publishedAt: new Date(),
  });

  return { seller, user, product, token: login.body.data.accessToken };
}

/** A buyer opens the product thread, exactly as the CTA does. */
async function enquire(buyerAccount, productId) {
  const opened = await authed(buyerAccount.token)
    .post(`${BUYER}/conversations`)
    .send({ productId: productId.toString() });
  expect(opened.status, JSON.stringify(opened.body)).toBe(200);
  return opened.body.data.conversation.id;
}

const inbox = (token) => authed(token).get(`${INBOX}?limit=50`);

/* ========================================================================== *
 * 1. One supplier never sees another's threads
 * ========================================================================== */

describe('SECURITY: the inbox is scoped to the supplier who asks', () => {
  it('does NOT expose another supplier’s conversations', async () => {
    const mine = await supplier();
    const theirs = await supplier();
    const buyer = await b2bBuyer();

    const myThread = await enquire(buyer, mine.product._id);
    const theirThread = await enquire(buyer, theirs.product._id);

    const list = await inbox(mine.token);

    expect(list.status).toBe(200);
    const ids = list.body.data.map((row) => row.id);
    expect(ids).toContain(myThread);
    expect(ids, 'a competitor’s enquiry was listed').not.toContain(theirThread);
  });

  it('refuses to open another supplier’s thread, as a 404', async () => {
    const mine = await supplier();
    const theirs = await supplier();
    const buyer = await b2bBuyer();

    const theirThread = await enquire(buyer, theirs.product._id);

    const read = await authed(mine.token).get(`${INBOX}/${theirThread}`);
    const messages = await authed(mine.token).get(`${INBOX}/${theirThread}/messages`);
    const reply = await authed(mine.token)
      .post(`${INBOX}/${theirThread}/messages`)
      .send({ body: 'Reading someone else’s post' });

    // 404 and not 403: a non-participant must not learn the thread exists.
    for (const [label, res] of [['read', read], ['messages', messages], ['reply', reply]]) {
      expect(res.status, `${label} was not refused`).toBe(404);
    }
  });

  it('refuses a signed-out caller', async () => {
    expect((await api().get(INBOX)).status).toBe(401);
  });

  /**
   * POLICY CHANGED (Security Fix 3). This used to pin the buyer's display name
   * as the one thing a supplier was shown. Suppliers must now never see a
   * buyer's personal name, email or phone while negotiating, so the row says
   * "Business buyer" and carries no account id. The boundary below — nothing
   * else about the buyer — is unchanged.
   */
  it('shows the buyer as “Business buyer” — no name, no id, and nothing else about them', async () => {
    const mine = await supplier();
    const buyer = await b2bBuyer('Anita', 'Desai');
    const threadId = await enquire(buyer, mine.product._id);

    const list = await inbox(mine.token);
    const row = list.body.data.find((entry) => entry.id === threadId);

    expect(row).toBeTruthy();
    expect(row.counterparty).toEqual({ id: null, role: 'BUYER', name: 'Business buyer' });
    expect(JSON.stringify(row)).not.toContain('Anita');
    expect(JSON.stringify(row)).not.toContain('Desai');
    expect(JSON.stringify(row)).not.toContain(buyer.user.id);

    /**
     * THE BOUNDARY OF THE DISCLOSURE.
     *
     * A display name is what an inbox needs. An address, a phone number or an
     * email is not, and would be a different decision taken by accident. The
     * whole row is searched, because a nested field is just as disclosed as a
     * top-level one.
     */
    const serialised = JSON.stringify(row);
    expect(serialised).not.toContain(buyer.email);
    for (const leak of ['password', 'phone', 'address', 'roles']) {
      expect(serialised.toLowerCase(), `the row carried ${leak}`).not.toContain(leak);
    }
  });
});

/* ========================================================================== *
 * 2. The product enquiry appears, labelled
 * ========================================================================== */

describe('a product enquiry appears in the inbox', () => {
  it('lists it with the product name and SKU', async () => {
    const mine = await supplier();
    const buyer = await b2bBuyer();
    const threadId = await enquire(buyer, mine.product._id);

    const list = await inbox(mine.token);
    const row = list.body.data.find((entry) => entry.id === threadId);

    expect(row, 'the enquiry never reached the supplier’s inbox').toBeTruthy();
    expect(row.productId).toBe(mine.product._id.toString());
    expect(row.product.id).toBe(mine.product._id.toString());
    expect(row.product.name).toBe(mine.product.name);
    expect(row.product.sku).toBe(mine.product.sku);
  });

  it('carries the preview, the time and the unread count the row renders', async () => {
    const mine = await supplier();
    const buyer = await b2bBuyer();
    const threadId = await enquire(buyer, mine.product._id);

    await authed(buyer.token)
      .post(`${BUYER}/conversations/${threadId}/messages`)
      .send({ body: 'Can you ship 500 units by the 30th?' });

    const list = await inbox(mine.token);
    const row = list.body.data.find((entry) => entry.id === threadId);

    expect(row.lastMessagePreview).toContain('500 units');
    expect(row.lastMessageAt).toBeTruthy();
    // The buyer wrote; the supplier has not read. The badge has something to show.
    expect(row.unreadCount).toBeGreaterThan(0);
  });

  it('clears the supplier’s unread count when they read it, and not the buyer’s', async () => {
    const mine = await supplier();
    const buyer = await b2bBuyer();
    const threadId = await enquire(buyer, mine.product._id);

    await authed(buyer.token)
      .post(`${BUYER}/conversations/${threadId}/messages`)
      .send({ body: 'Lead time?' });

    await authed(mine.token).post(`${INBOX}/${threadId}/read`);

    const list = await inbox(mine.token);
    expect(list.body.data.find((entry) => entry.id === threadId).unreadCount).toBe(0);

    /**
     * Reading your own inbox must not clear the other party's badge — and must
     * not tell them you looked. The buyer's own count is untouched.
     */
    const stored = await Conversation.findById(threadId);
    const buyerSide = stored.participants.find((p) => p.role === 'BUYER');
    expect(buyerSide.lastReadAt).toBeNull();
  });

  it('sorts the most recent thread first, which is what the inbox shows', async () => {
    const mine = await supplier();
    const buyer = await b2bBuyer();

    const second = await makeProduct({
      seller: mine.seller,
      category: category._id,
      channels: ['B2B'],
      b2b: b2bConfig(),
      status: PRODUCT_STATUS.PUBLISHED,
      publishedAt: new Date(),
    });

    const older = await enquire(buyer, mine.product._id);
    await authed(buyer.token)
      .post(`${BUYER}/conversations/${older}/messages`)
      .send({ body: 'First enquiry' });

    const newer = await enquire(buyer, second._id);
    await authed(buyer.token)
      .post(`${BUYER}/conversations/${newer}/messages`)
      .send({ body: 'Second enquiry' });

    const list = await inbox(mine.token);
    const ids = list.body.data.map((row) => row.id);

    expect(ids.indexOf(newer)).toBeLessThan(ids.indexOf(older));
  });
});

/* ========================================================================== *
 * 3. The supplier can open it and reply
 * ========================================================================== */

describe('the supplier opens a thread and replies', () => {
  it('reads the buyer’s message and sends one back', async () => {
    const mine = await supplier();
    const buyer = await b2bBuyer();
    const threadId = await enquire(buyer, mine.product._id);

    await authed(buyer.token)
      .post(`${BUYER}/conversations/${threadId}/messages`)
      .send({ body: 'Is 1,000 units possible?' });

    // Opened from the inbox row — the same id the list gave out.
    const read = await authed(mine.token).get(`${INBOX}/${threadId}/messages`);
    expect(read.status).toBe(200);
    expect(read.body.data.map((message) => message.body)).toContain('Is 1,000 units possible?');

    const reply = await authed(mine.token)
      .post(`${INBOX}/${threadId}/messages`)
      .send({ body: 'Yes — 1,000 at ₹180, three weeks.' });
    expect(reply.status, JSON.stringify(reply.body)).toBe(201);

    // And the buyer sees it, through their own prefix. One thread, two doors.
    const buyerView = await authed(buyer.token).get(`${BUYER}/conversations/${threadId}/messages`);
    expect(buyerView.body.data.map((message) => message.body)).toContain(
      'Yes — 1,000 at ₹180, three weeks.',
    );
  });

  it('keeps the product context on the thread the supplier opens', async () => {
    const mine = await supplier();
    const buyer = await b2bBuyer();
    const threadId = await enquire(buyer, mine.product._id);

    const read = await authed(mine.token).get(`${INBOX}/${threadId}`);

    // The thread page draws its product card from this field, for either side.
    expect(read.status).toBe(200);
    expect(read.body.data.conversation.productId).toBe(mine.product._id.toString());
  });
});

/* ========================================================================== *
 * 4. RFQ threads still appear, with no product context
 * ========================================================================== */

describe('RFQ threads are in the same inbox', () => {
  it('lists an RFQ thread beside a product enquiry, each labelled its own way', async () => {
    const mine = await supplier();
    const buyer = await b2bBuyer();

    // (a) a product enquiry
    const enquiry = await enquire(buyer, mine.product._id);

    // (b) a real RFQ, and its thread
    const rfq = await authed(buyer.token)
      .post(`${BUYER}/rfqs`)
      .send({ delivery: rfqDelivery(), lines: [{ productId: mine.product._id.toString(), quantity: 100 }] });
    expect(rfq.status, JSON.stringify(rfq.body)).toBe(201);

    const rfqThread = await authed(buyer.token)
      .post(`${BUYER}/conversations`)
      .send({ rfqId: rfq.body.data.rfq.id });
    expect(rfqThread.status, JSON.stringify(rfqThread.body)).toBe(200);

    const list = await inbox(mine.token);
    const rows = new Map(list.body.data.map((row) => [row.id, row]));

    const enquiryRow = rows.get(enquiry);
    const rfqRow = rows.get(rfqThread.body.data.conversation.id);

    expect(enquiryRow, 'the product enquiry is missing').toBeTruthy();
    expect(rfqRow, 'the RFQ thread is missing').toBeTruthy();

    /**
     * Both in one inbox, distinguishable without a special case in the client:
     * the enquiry has a product to name, the RFQ has a subject (its number).
     * The RFQ thread's `product` is null even though the RFQ was raised FROM a
     * product — an RFQ is its own conversation.
     */
    expect(enquiryRow.product.name).toBe(mine.product.name);
    expect(rfqRow.product).toBeNull();
    expect(rfqRow.rfqId).toBe(rfq.body.data.rfq.id);
    expect(rfqRow.subject, 'an RFQ row has no label to render').toBeTruthy();
  });

  it('lets the supplier reply on the RFQ thread exactly as before', async () => {
    const mine = await supplier();
    const buyer = await b2bBuyer();

    const rfq = await authed(buyer.token)
      .post(`${BUYER}/rfqs`)
      .send({ delivery: rfqDelivery(), lines: [{ productId: mine.product._id.toString(), quantity: 100 }] });
    const opened = await authed(buyer.token)
      .post(`${BUYER}/conversations`)
      .send({ rfqId: rfq.body.data.rfq.id });

    const reply = await authed(mine.token)
      .post(`${INBOX}/${opened.body.data.conversation.id}/messages`)
      .send({ body: 'Quoting this today.' });

    expect(reply.status).toBe(201);
  });

  it('shows an empty inbox as empty, not as an error', async () => {
    const mine = await supplier();

    const list = await inbox(mine.token);

    expect(list.status).toBe(200);
    expect(list.body.data).toEqual([]);
    expect(list.body.meta.pagination.total).toBe(0);
  });
});

/* ========================================================================== *
 * 5. The buyer's own list is unchanged
 * ========================================================================== */

describe('the buyer side is untouched', () => {
  it('still answers the plain thread shape, with no counterparty name added', async () => {
    const mine = await supplier();
    const buyer = await b2bBuyer();
    await enquire(buyer, mine.product._id);

    const list = await authed(buyer.token).get(`${BUYER}/conversations?limit=50`);

    expect(list.status).toBe(200);
    expect(list.body.data.length).toBeGreaterThan(0);

    /**
     * Only the VENDOR list was widened. Nothing on the buyer side renders an
     * inbox yet, and widening a response nobody reads would be a disclosure of
     * the supplier's name with no feature behind it.
     */
    const row = list.body.data[0];
    expect(row.id).toBeTruthy();
    expect(row.counterparty, 'the buyer list was widened too').toBeUndefined();
    expect(row.product, 'the buyer list was widened too').toBeUndefined();
    expect(row.productId, 'the buyer list lost a field it had').toBeTruthy();
  });
});
