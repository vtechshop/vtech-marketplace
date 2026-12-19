import { describe, it, expect, beforeEach } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2bConfig, rfqDelivery } from '../helpers/factories.js';
import User from '../../src/models/User.js';
import Conversation from '../../src/models/Conversation.js';
import Product from '../../src/models/Product.js';
import SellerProfile from '../../src/models/SellerProfile.js';
import categoryService from '../../src/services/category.service.js';
import { ROLES } from '../../src/constants/roles.js';
import { SELLER_STATUS, PRODUCT_STATUS } from '../../src/constants/status.js';

/**
 * ==========================================================================
 *  MESSAGING THE SUPPLIER OF A WHOLESALE LISTING
 * ==========================================================================
 *
 * The B2B product page offers ONE supplier action, reading "More from this
 * supplier", which opens the buyer ↔ supplier thread for that listing instead
 * of browsing to `/b2b/products?seller=…` as it once did. It goes through the
 * EXISTING conversation system — the same
 * `POST /customer/b2b/conversations` that already opened RFQ threads, now
 * accepting a `productId` as a third context.
 *
 * The label is the client's business and is asserted nowhere here: these specs
 * cover the endpoint the action calls, which is what decides who the thread is
 * with and whether a second click makes a second one.
 *
 * WHAT THESE SPECS GUARD, IN ORDER OF WHAT A WRONG ANSWER COSTS
 * -------------------------------------------------------------
 *   1. Is the supplier the one who actually owns the listing?  (the costly one)
 *      A thread opened against the wrong supplier is a buyer's enquiry
 *      delivered to a competitor. The endpoint takes NO seller id, so this is
 *      about proving the server reads it from the product and nowhere else.
 *
 *   2. Can a buyer open a thread about a listing they cannot see? An
 *      unpublished, B2C-only or suspended-supplier product must answer 404,
 *      exactly as the catalogue does — otherwise this endpoint becomes an
 *      oracle for listings the catalogue hides.
 *
 *   3. Does a second click make a second thread? One thread per
 *      buyer+seller+product, enforced by a partial unique index.
 *
 *   4. Is the RFQ path untouched? It shares the endpoint, so it is retested
 *      here rather than assumed.
 */

const B2B = '/api/v1/customer/b2b';
const CONVERSATIONS = `${B2B}/conversations`;

let category;

beforeEach(async () => {
  category = await categoryService.createCategory({
    name: `Product Chat ${Math.round(performance.now() * 1000)}`,
  });
});

/** A B2B buyer: holds chat:send and b2b:catalog:read. Self-assignable at signup. */
async function buyer() {
  return registerAndLogin({ role: ROLES.B2B_BUYER });
}

/** A plain retail customer: reads the B2B catalogue, holds no chat permission. */
async function retailCustomer() {
  return registerAndLogin();
}

/** `makeProduct` answers the document itself, not a wrapper. */
async function supplierWithListing(overrides = {}) {
  const { seller, user } = await makeSeller();
  const product = await makeProduct({
    seller,
    category: category._id,
    channels: ['B2B'],
    b2b: b2bConfig(),
    status: PRODUCT_STATUS.PUBLISHED,
    publishedAt: new Date(),
    ...overrides,
  });
  return { seller, sellerUser: user, product };
}

const openForProduct = (token, productId) =>
  authed(token).post(CONVERSATIONS).send({ productId });

/* ========================================================================== *
 * 1. The supplier is the listing's own
 * ========================================================================== */

describe('the thread is with the EXACT supplier of the product', () => {
  it('opens a thread whose participants are this buyer and this listing’s supplier', async () => {
    const shopper = await buyer();
    const { seller, sellerUser, product } = await supplierWithListing();

    const res = await openForProduct(shopper.token, product._id);

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.conversation.productId).toBe(product._id.toString());
    expect(res.body.data.conversation.myRole).toBe('BUYER');
    expect(res.body.data.conversation.counterpartyRole).toBe('SELLER');

    const stored = await Conversation.findById(res.body.data.conversation.id);
    expect(stored.buyer.toString()).toBe(shopper.user.id);
    expect(stored.seller.toString()).toBe(seller._id.toString());
    expect(stored.product.toString()).toBe(product._id.toString());

    // The SELLER participant is the user account behind that seller profile.
    const sellerSide = stored.participants.find((p) => p.role === 'SELLER');
    expect(sellerSide.user.toString()).toBe(sellerUser._id.toString());
    expect(sellerSide.seller.toString()).toBe(seller._id.toString());
  });

  it('IGNORES a seller id smuggled into the body', async () => {
    const shopper = await buyer();
    const real = await supplierWithListing();
    const impostor = await supplierWithListing();

    /**
     * THE ASSERTION THAT MATTERS MOST HERE.
     *
     * The schema declares `productId` and nothing else, so `validate()` strips
     * the extra keys before the service runs — the supplier can only come from
     * the listing. Were a seller id ever honoured, a buyer could open a thread
     * with one supplier while naming another's product, and that thread would
     * stand as a record of an exchange about an item they never listed.
     */
    const res = await authed(shopper.token).post(CONVERSATIONS).send({
      productId: real.product._id.toString(),
      sellerId: impostor.seller._id.toString(),
      seller: impostor.seller._id.toString(),
    });

    expect(res.status).toBe(200);

    const stored = await Conversation.findById(res.body.data.conversation.id);
    expect(stored.seller.toString(), 'a smuggled seller id was honoured').toBe(
      real.seller._id.toString(),
    );
    expect(await Conversation.countDocuments({ seller: impostor.seller._id })).toBe(0);
  });

  it('gives two different products from one supplier two separate threads', async () => {
    const shopper = await buyer();
    const { seller } = await makeSeller();
    const listing = () =>
      makeProduct({
        seller,
        category: category._id,
        channels: ['B2B'],
        b2b: b2bConfig(),
        status: PRODUCT_STATUS.PUBLISHED,
        publishedAt: new Date(),
      });
    const first = await listing();
    const second = await listing();

    const a = await openForProduct(shopper.token, first._id);
    const b = await openForProduct(shopper.token, second._id);

    // One context each: a question about one item is not a question about another.
    expect(a.body.data.conversation.id).not.toBe(b.body.data.conversation.id);
    expect(await Conversation.countDocuments({ buyer: shopper.user.id })).toBe(2);
  });

  it('gives two buyers their own thread about the same listing', async () => {
    const one = await buyer();
    const two = await buyer();
    const { product } = await supplierWithListing();

    const a = await openForProduct(one.token, product._id);
    const b = await openForProduct(two.token, product._id);

    /**
     * The unique index is on `{buyer, seller, product}`, not on `product`. Keyed
     * on the product alone, the first buyer's thread would stop every other
     * buyer from opening one — and this spec is what would have caught it.
     */
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.body.data.conversation.id).not.toBe(b.body.data.conversation.id);
  });
});

/* ========================================================================== *
 * 2. Only a listing the buyer can see
 * ========================================================================== */

describe('a buyer cannot open a thread about a listing they cannot see', () => {
  it('refuses an unpublished listing with 404', async () => {
    const shopper = await buyer();
    const { product } = await supplierWithListing({ status: PRODUCT_STATUS.DRAFT });

    const res = await openForProduct(shopper.token, product._id);

    expect(res.status).toBe(404);
    expect(await Conversation.countDocuments({ product: product._id })).toBe(0);
  });

  it('refuses a B2C-only listing with 404', async () => {
    const shopper = await buyer();
    const { seller } = await makeSeller();
    const product = await makeProduct({
      seller,
      category: category._id,
      channels: ['B2C'],
      status: PRODUCT_STATUS.PUBLISHED,
      publishedAt: new Date(),
    });

    const res = await openForProduct(shopper.token, product._id);

    expect(res.status).toBe(404);
  });

  it('refuses a listing whose supplier is suspended with 404', async () => {
    const shopper = await buyer();
    const { seller, product } = await supplierWithListing();
    await SellerProfile.updateOne(
      { _id: seller._id },
      { $set: { status: SELLER_STATUS.SUSPENDED } },
    );

    const res = await openForProduct(shopper.token, product._id);

    /**
     * 404 and not 403, matching `productService.getForBuyer` exactly — the
     * access rule is the catalogue's own, reused rather than restated, so this
     * endpoint cannot become an oracle for which suppliers are suspended.
     */
    expect(res.status).toBe(404);
    expect(await Conversation.countDocuments({ product: product._id })).toBe(0);
  });

  it('refuses a product id that does not exist', async () => {
    const shopper = await buyer();

    const res = await openForProduct(shopper.token, '0123456789abcdef01234567');

    expect(res.status).toBe(404);
  });

  it('refuses a malformed product id at the validation layer', async () => {
    const shopper = await buyer();

    const res = await openForProduct(shopper.token, 'not-an-id');

    expect(res.status).toBe(422);
  });

  it('refuses a signed-out caller', async () => {
    const { product } = await supplierWithListing();

    const res = await api().post(CONVERSATIONS).send({ productId: product._id.toString() });

    expect(res.status).toBe(401);
  });

  it('refuses a retail customer, who holds no chat permission', async () => {
    const shopper = await retailCustomer();
    const { product } = await supplierWithListing();

    const res = await openForProduct(shopper.token, product._id);

    /**
     * A plain CUSTOMER *can* read the wholesale catalogue, so they reach the
     * page this button is on — and `chat:send` is what stops them here. The
     * product page hides the button for exactly this reason; the endpoint
     * refusing them is why hiding it is a courtesy and not the rule.
     */
    expect(res.status).toBe(403);
    expect(await Conversation.countDocuments({ product: product._id })).toBe(0);
  });

  it('refuses a supplier opening a thread about their own listing', async () => {
    const { seller, sellerUser, product } = await supplierWithListing();
    await User.updateOne({ _id: sellerUser._id }, { $addToSet: { roles: ROLES.VENDOR } });
    const login = await api()
      .post('/api/v1/auth/login')
      .send({ email: sellerUser.email, password: 'TestPassword123' });

    // A VENDOR holds chat:send and can browse the wholesale catalogue, so this
    // is reachable rather than theoretical.
    expect(login.status, `supplier sign-in failed: ${JSON.stringify(login.body)}`).toBe(200);

    const res = await openForProduct(login.body.data.accessToken, product._id);

    expect(res.status).toBe(400);
    expect(await Conversation.countDocuments({ seller: seller._id })).toBe(0);
  });
});

/* ========================================================================== *
 * 3. One thread, however many clicks
 * ========================================================================== */

describe('opening the same thread twice', () => {
  it('returns the SAME conversation rather than a second one', async () => {
    const shopper = await buyer();
    const { product } = await supplierWithListing();

    const first = await openForProduct(shopper.token, product._id);
    const second = await openForProduct(shopper.token, product._id);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body.data.conversation.id).toBe(first.body.data.conversation.id);
    expect(await Conversation.countDocuments({ product: product._id })).toBe(1);
  });

  it('survives two simultaneous clicks', async () => {
    const shopper = await buyer();
    const { product } = await supplierWithListing();
    await Conversation.init(); // the unique index must exist to be relied upon

    const [a, b, c] = await Promise.all([
      openForProduct(shopper.token, product._id),
      openForProduct(shopper.token, product._id),
      openForProduct(shopper.token, product._id),
    ]);

    /**
     * The duplicate-key path returns the winner's thread, so every caller gets
     * a success and they all name the same conversation. Without the index this
     * is where three threads would appear and the exchange would split across
     * them.
     */
    for (const res of [a, b, c]) expect(res.status, JSON.stringify(res.body)).toBe(200);
    const ids = new Set([a, b, c].map((res) => res.body.data.conversation.id));
    expect(ids.size, 'a double click produced more than one thread').toBe(1);
    expect(await Conversation.countDocuments({ product: product._id })).toBe(1);
  });
});

/* ========================================================================== *
 * 4. The buyer can actually talk, and the supplier can read it
 * ========================================================================== */

describe('the thread works once it is open', () => {
  it('accepts a message from the buyer and reads it back', async () => {
    const shopper = await buyer();
    const { product } = await supplierWithListing();

    const opened = await openForProduct(shopper.token, product._id);
    const conversationId = opened.body.data.conversation.id;

    const sent = await authed(shopper.token)
      .post(`${CONVERSATIONS}/${conversationId}/messages`)
      .send({ body: 'What is the lead time on 500 units?' });

    expect(sent.status, JSON.stringify(sent.body)).toBe(201);

    const read = await authed(shopper.token).get(`${CONVERSATIONS}/${conversationId}/messages`);
    expect(read.status).toBe(200);
    expect(read.body.data.map((message) => message.body)).toContain(
      'What is the lead time on 500 units?',
    );
  });

  it('is readable by the supplier through their own prefix', async () => {
    const shopper = await buyer();
    const { sellerUser, product } = await supplierWithListing();
    await User.updateOne({ _id: sellerUser._id }, { $addToSet: { roles: ROLES.VENDOR } });

    const opened = await openForProduct(shopper.token, product._id);
    const conversationId = opened.body.data.conversation.id;
    await authed(shopper.token)
      .post(`${CONVERSATIONS}/${conversationId}/messages`)
      .send({ body: 'Do you ship to Chennai?' });

    const login = await api()
      .post('/api/v1/auth/login')
      .send({ email: sellerUser.email, password: 'TestPassword123' });
    expect(login.status, `supplier sign-in failed: ${JSON.stringify(login.body)}`).toBe(200);

    const sellerView = await authed(login.body.data.accessToken).get(
      `/api/v1/vendor/b2b/conversations/${conversationId}/messages`,
    );

    /**
     * Access is by MEMBERSHIP, so the same thread is reachable from both
     * prefixes without a product thread needing any new seller-side route —
     * the supplier's existing inbox serves it.
     */
    expect(sellerView.status, JSON.stringify(sellerView.body)).toBe(200);
    expect(sellerView.body.data.map((message) => message.body)).toContain(
      'Do you ship to Chennai?',
    );
  });

  it('is not readable by an unrelated buyer', async () => {
    const shopper = await buyer();
    const stranger = await buyer();
    const { product } = await supplierWithListing();

    const opened = await openForProduct(shopper.token, product._id);
    const conversationId = opened.body.data.conversation.id;

    const peek = await authed(stranger.token).get(`${CONVERSATIONS}/${conversationId}`);

    expect(peek.status).toBe(404);
  });
});

/* ========================================================================== *
 * 5. The RFQ path, which shares this endpoint, is unchanged
 * ========================================================================== */

describe('the existing RFQ conversation path still works', () => {
  it('refuses a body carrying both an rfqId and a productId', async () => {
    const shopper = await buyer();
    const { product } = await supplierWithListing();

    const res = await authed(shopper.token).post(CONVERSATIONS).send({
      rfqId: '0123456789abcdef01234567',
      productId: product._id.toString(),
    });

    // One context per thread; the schema decides, so the controller never has to.
    expect(res.status).toBe(422);
  });

  it('refuses a body carrying neither', async () => {
    const shopper = await buyer();

    const res = await authed(shopper.token).post(CONVERSATIONS).send({});

    expect(res.status).toBe(422);
    // This is the spec that stops a context-less thread being created at all.
  });

  it('opens a REAL RFQ thread, which carries an rfqId and no product context', async () => {
    const shopper = await buyer();
    const { seller } = await makeSeller();
    const product = await makeProduct({
      seller,
      category: category._id,
      channels: ['B2B'],
      b2b: b2bConfig(),
      status: PRODUCT_STATUS.PUBLISHED,
      publishedAt: new Date(),
    });

    const rfq = await authed(shopper.token)
      .post(`${B2B}/rfqs`)
      .send({ delivery: rfqDelivery(), lines: [{ productId: product._id.toString(), quantity: 100 }] });
    expect(rfq.status, JSON.stringify(rfq.body)).toBe(201);

    const opened = await authed(shopper.token)
      .post(CONVERSATIONS)
      .send({ rfqId: rfq.body.data.rfq.id });
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);

    const read = await authed(shopper.token).get(
      `${CONVERSATIONS}/${opened.body.data.conversation.id}`,
    );

    /**
     * REQUIREMENT: an RFQ thread keeps working with NO product context.
     *
     * `productId` is reported as null rather than omitted, so the page can ask
     * the question and get an answer — the product card is skipped and the RFQ
     * notice is shown instead. An RFQ raised FROM a product does not inherit
     * that product as its thread's context: the RFQ is its own conversation.
     */
    expect(read.status).toBe(200);
    expect(read.body.data.conversation.rfqId).toBe(rfq.body.data.rfq.id);
    expect(read.body.data.conversation.productId).toBeNull();

    // And it still carries messages, which is what "continues working" means.
    const sent = await authed(shopper.token)
      .post(`${CONVERSATIONS}/${opened.body.data.conversation.id}/messages`)
      .send({ body: 'Any flexibility on the lead time?' });
    expect(sent.status).toBe(201);
  });

  it('still answers 404 for an RFQ that is not the caller’s', async () => {
    const shopper = await buyer();

    const res = await authed(shopper.token)
      .post(CONVERSATIONS)
      .send({ rfqId: '0123456789abcdef01234567' });

    expect(res.status).toBe(404);
  });

  it('leaves product threads out of nothing — they appear in the buyer’s own list', async () => {
    const shopper = await buyer();
    const { product } = await supplierWithListing();

    const opened = await openForProduct(shopper.token, product._id);

    const list = await authed(shopper.token).get(`${CONVERSATIONS}?limit=50`);

    expect(list.status).toBe(200);
    const ids = list.body.data.map((row) => row.id);
    expect(ids).toContain(opened.body.data.conversation.id);
  });
});

/* ========================================================================== *
 * 5b. The data chain the conversation PAGE depends on
 * ========================================================================== */

describe('the product context the conversation page renders', () => {
  /**
   * WHY THESE SPECS EXIST.
   *
   * `/b2b/messages/:id` draws a product card above the thread, and it was blank.
   * The server was never at fault: `GET /conversations/:id` carried `productId`
   * all along, and the client hook returned the `{ conversation }` WRAPPER
   * instead of the conversation — so every field read off it was `undefined`,
   * which JavaScript treats as a value rather than a mistake. The card was
   * gated behind `undefined &&` and silently never drawn.
   *
   * A unit test of the hook would have caught it, and the client has no test
   * runner to host one. What CAN be pinned from here is the contract the page
   * consumes, end to end: the conversation names its product, and that product
   * id answers with the fields the card shows. If either half stops holding,
   * the card goes blank again — and these specs fail instead of nothing failing.
   */
  it('names the product on the conversation READ, not only on the open call', async () => {
    const shopper = await buyer();
    const { product } = await supplierWithListing();

    const opened = await openForProduct(shopper.token, product._id);
    const read = await authed(shopper.token).get(
      `${CONVERSATIONS}/${opened.body.data.conversation.id}`,
    );

    expect(read.status).toBe(200);

    /**
     * The page reads the thread through THIS endpoint, not through the POST
     * response — a reload has no POST. The id has to survive the round trip.
     */
    expect(read.body.data.conversation.productId).toBe(product._id.toString());
  });

  it('is nested under `data.conversation`, which is what the hook must unwrap', async () => {
    const shopper = await buyer();
    const { product } = await supplierWithListing();

    const opened = await openForProduct(shopper.token, product._id);
    const read = await authed(shopper.token).get(
      `${CONVERSATIONS}/${opened.body.data.conversation.id}`,
    );

    /**
     * Stated as a spec because it is the exact shape the client got wrong.
     * `api.get` strips the envelope to `data`, so a hook that returns `data`
     * holds `{ conversation }` and a hook that returns `data.conversation`
     * holds the thread. There is no `productId` on the wrapper, and asserting
     * its absence is what makes the distinction a tested fact.
     */
    expect(read.body.data).toHaveProperty('conversation');
    expect(read.body.data.productId, 'the wrapper must NOT look like the thread').toBeUndefined();
    expect(read.body.data.conversation.productId).toBeTruthy();
  });

  it('answers that product id with the name, SKU, image and MOQ price the card shows', async () => {
    const shopper = await buyer();
    const { product } = await supplierWithListing();

    const opened = await openForProduct(shopper.token, product._id);
    const read = await authed(shopper.token).get(
      `${CONVERSATIONS}/${opened.body.data.conversation.id}`,
    );
    const { productId } = read.body.data.conversation;

    // The SAME endpoint the product page uses — no second product read exists.
    const listing = await authed(shopper.token).get(`${B2B}/products/${productId}`);

    expect(listing.status, JSON.stringify(listing.body)).toBe(200);

    const card = listing.body.data.product;
    expect(card.id).toBe(product._id.toString());
    expect(card.name, 'the card has no name to show').toBeTruthy();
    expect(card.sku, 'the card has no SKU to show').toBeTruthy();
    expect(Array.isArray(card.media), 'the card has no image to show').toBe(true);

    /**
     * The price the card prints is the tier that covers the supplier's own MOQ,
     * which is the only quantity it can honestly name — the buyer has chosen
     * none. So the MOQ and a band covering it both have to be there.
     */
    expect(card.b2b.moq).toBeGreaterThan(0);
    const bandAtMoq = card.b2b.tierPrices.find(
      (band) =>
        card.b2b.moq >= band.minQuantity &&
        (band.maxQuantity == null || card.b2b.moq <= band.maxQuantity),
    );
    expect(bandAtMoq, 'no tier covers the MOQ, so the card can print no price').toBeTruthy();
    expect(bandAtMoq.unitPrice).toBeGreaterThan(0);
  });

  it('keeps the product read scoped — the thread does not widen it', async () => {
    const shopper = await buyer();
    const { seller, product } = await supplierWithListing();

    const opened = await openForProduct(shopper.token, product._id);
    await SellerProfile.updateOne(
      { _id: seller._id },
      { $set: { status: SELLER_STATUS.SUSPENDED } },
    );

    const read = await authed(shopper.token).get(
      `${CONVERSATIONS}/${opened.body.data.conversation.id}`,
    );
    const listing = await authed(shopper.token).get(
      `${B2B}/products/${read.body.data.conversation.productId}`,
    );

    /**
     * Holding a thread about a listing does not grant a read of it. The card
     * disappears and the THREAD stays readable, which is the right way round:
     * a conversation is a record of what was said, not evidence of a live
     * listing.
     */
    expect(listing.status).toBe(404);
    expect(read.status).toBe(200);
    expect(read.body.data.conversation.productId).toBeTruthy();
  });
});

/* ========================================================================== *
 * 6. Nothing was taken away from the model
 * ========================================================================== */

describe('existing conversations are unaffected', () => {
  it('reports productId as null on a thread that has no product', async () => {
    const shopper = await buyer();
    const { seller, sellerUser } = await supplierWithListing();

    // Built directly, in the shape an RFQ thread has.
    const legacy = await Conversation.create({
      buyer: shopper.user.id,
      seller: seller._id,
      subject: 'RFQ-0001',
      participants: [
        { user: shopper.user.id, role: 'BUYER' },
        { user: sellerUser._id, role: 'SELLER', seller: seller._id },
      ],
    });

    const res = await authed(shopper.token).get(`${CONVERSATIONS}/${legacy._id}`);

    expect(res.status).toBe(200);
    expect(res.body.data.conversation.productId).toBeNull();
  });

  it('lets many context-less threads coexist, which the partial index allows', async () => {
    const shopper = await buyer();
    const first = await supplierWithListing();
    const second = await supplierWithListing();
    await Conversation.init();

    /**
     * Both have `product: null`. A NON-partial unique index on
     * `{buyer, seller, product}` would reject the second of these, which is why
     * the index is partial — and this spec is what proves it.
     */
    for (const made of [first, second]) {
      // eslint-disable-next-line no-await-in-loop
      await Conversation.create({
        buyer: shopper.user.id,
        seller: made.seller._id,
        subject: 'No product context',
        participants: [
          { user: shopper.user.id, role: 'BUYER' },
          { user: made.sellerUser._id, role: 'SELLER', seller: made.seller._id },
        ],
      });
    }

    expect(
      await Conversation.countDocuments({ buyer: shopper.user.id, product: null }),
    ).toBe(2);
  });

  it('keeps the Product collection untouched by opening a thread', async () => {
    const shopper = await buyer();
    const { product } = await supplierWithListing();
    const before = await Product.findById(product._id);

    await openForProduct(shopper.token, product._id);

    const after = await Product.findById(product._id);
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
  });
});
