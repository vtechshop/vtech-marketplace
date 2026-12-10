import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2bConfig } from '../helpers/factories.js';
import User from '../../src/models/User.js';
import Conversation from '../../src/models/Conversation.js';
import Notification from '../../src/models/Notification.js';
import Product from '../../src/models/Product.js';
import NotificationDelivery from '../../src/models/NotificationDelivery.js';
import NotificationPreference from '../../src/models/NotificationPreference.js';
import categoryService from '../../src/services/category.service.js';
import { emit } from '../../src/domain/events.js';
import { DOMAIN_EVENTS } from '../../src/domain/events.js';
import { ROLES } from '../../src/constants/roles.js';
import { PRODUCT_STATUS } from '../../src/constants/status.js';
import { NOTIFICATION_CHANNEL, NOTIFICATION_TYPES } from '../../src/constants/notifications.js';

/**
 * ==========================================================================
 *  NEW WHOLESALE ENQUIRY — the supplier is told, once
 * ==========================================================================
 *
 * A buyer clicking "More from this supplier →" opens a thread about a listing.
 * The supplier now hears about it on the two channels this platform has:
 * IN_APP and EMAIL. There is no WhatsApp channel and nothing here pretends
 * otherwise — see `docs/NOTIFICATIONS.md` §15.
 *
 * WHAT THESE SPECS GUARD, IN ORDER OF WHAT A WRONG ANSWER COSTS
 * -------------------------------------------------------------
 *   1. Does the RIGHT supplier get it? A notification about an enquiry
 *      delivered to a competitor is worse than none at all.
 *
 *   2. Does re-opening the same thread notify again? The buyer will revisit;
 *      the supplier must not be told twice for one enquiry. Guarded in two
 *      independent places, and both are tested: the emit only fires on
 *      creation, and the notification key is unique even if the event replays.
 *
 *   3. Does a notification failure break the buyer's click? The conversation
 *      is the feature; the notification is a courtesy on top of it.
 *
 *   4. Is the content right, and does it carry nothing about the buyer?
 */

const BUYER = '/api/v1/customer/b2b';
const CONVERSATIONS = `${BUYER}/conversations`;
const TYPE = 'B2B_PRODUCT_ENQUIRY';

let category;

beforeEach(async () => {
  category = await categoryService.createCategory({
    name: `Enquiry ${Math.round(performance.now() * 1000)}`,
  });
});

afterEach(() => vi.restoreAllMocks());

async function b2bBuyer() {
  return registerAndLogin({ role: ROLES.B2B_BUYER });
}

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

/** Exactly what the CTA does. */
const enquire = (token, productId) =>
  authed(token).post(CONVERSATIONS).send({ productId: productId.toString() });

const enquiriesFor = (userId) =>
  Notification.find({ recipient: userId, type: TYPE }).sort({ createdAt: 1 });

/* ========================================================================== *
 * 1. The right supplier, on both channels
 * ========================================================================== */

describe('a new enquiry notifies the listing’s own supplier', () => {
  it('creates an IN_APP notification for that supplier', async () => {
    const buyer = await b2bBuyer();
    const { sellerUser, product } = await supplierWithListing();

    const opened = await enquire(buyer.token, product._id);
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);

    const notes = await enquiriesFor(sellerUser._id);

    expect(notes).toHaveLength(1);
    expect(notes[0].recipientType).toBe('VENDOR');
    expect(notes[0].title).toBe('New wholesale enquiry');
    expect(notes[0].body).toContain('A customer has requested wholesale details');
  });

  it('creates an EMAIL delivery row through the existing outbox', async () => {
    const buyer = await b2bBuyer();
    const { sellerUser, product } = await supplierWithListing();

    await enquire(buyer.token, product._id);
    const [note] = await enquiriesFor(sellerUser._id);

    const deliveries = await NotificationDelivery.find({ notification: note._id });
    const channels = deliveries.map((row) => row.channel).sort();

    /**
     * The delivery row is the outbox entry, committed BEFORE any provider is
     * contacted — so this asserts the notification was handed to the existing
     * dispatch machinery, not that an email left the building. Which provider
     * runs, and whether it is the mock, is `notificationDelivery.service.js`'s
     * business and is tested there.
     */
    /**
     * EMAIL gets a delivery row; IN_APP does not. The channel's own comment
     * says why — "persisted and read in the app, never fails, never retries" —
     * so the notification row IS the in-app copy and there is nothing to
     * dispatch. I asserted an IN_APP row first and the suite corrected me.
     */
    expect(channels).toContain(NOTIFICATION_CHANNEL.EMAIL);
    expect(channels).not.toContain(NOTIFICATION_CHANNEL.IN_APP);

    /**
     * The type DECLARES `[IN_APP, EMAIL]`. It ends up with PUSH as well, and
     * that is a platform rule rather than anything this type asked for: every
     * B2B-category type declaring EMAIL gains PUSH (see the `PUSH_CATEGORIES`
     * block at the foot of `constants/notifications.js`). `B2B_RFQ_SUBMITTED`
     * carries exactly the same three, so this type is consistent with every
     * other B2B notification rather than special.
     *
     * Asserted as a SUPERSET so the spec tracks the rule instead of fighting
     * it, while still failing if IN_APP or EMAIL were ever dropped.
     */
    expect(NOTIFICATION_TYPES[TYPE].channels).toContain(NOTIFICATION_CHANNEL.IN_APP);
    expect(NOTIFICATION_TYPES[TYPE].channels).toContain(NOTIFICATION_CHANNEL.EMAIL);
    expect(NOTIFICATION_TYPES[TYPE].channels).toEqual(
      NOTIFICATION_TYPES.B2B_RFQ_SUBMITTED.channels,
    );
  });

  it('does NOT notify a different supplier', async () => {
    const buyer = await b2bBuyer();
    const mine = await supplierWithListing();
    const other = await supplierWithListing();

    await enquire(buyer.token, mine.product._id);

    expect(await enquiriesFor(mine.sellerUser._id)).toHaveLength(1);
    expect(
      await enquiriesFor(other.sellerUser._id),
      'a competitor was told about an enquiry that was not theirs',
    ).toHaveLength(0);
  });

  it('does NOT notify the buyer', async () => {
    const buyer = await b2bBuyer();
    const { product } = await supplierWithListing();

    await enquire(buyer.token, product._id);

    expect(await enquiriesFor(buyer.user.id)).toHaveLength(0);
  });

  it('notifies each supplier separately when a buyer enquires with two of them', async () => {
    const buyer = await b2bBuyer();
    const first = await supplierWithListing();
    const second = await supplierWithListing();

    await enquire(buyer.token, first.product._id);
    await enquire(buyer.token, second.product._id);

    expect(await enquiriesFor(first.sellerUser._id)).toHaveLength(1);
    expect(await enquiriesFor(second.sellerUser._id)).toHaveLength(1);
  });
});

/* ========================================================================== *
 * 2. Once per enquiry, never twice
 * ========================================================================== */

describe('re-opening the same conversation does not notify again', () => {
  it('stays at one notification however many times the buyer clicks', async () => {
    const buyer = await b2bBuyer();
    const { sellerUser, product } = await supplierWithListing();

    const first = await enquire(buyer.token, product._id);
    const second = await enquire(buyer.token, product._id);
    const third = await enquire(buyer.token, product._id);

    // Same thread each time — the CTA is idempotent by design.
    expect(second.body.data.conversation.id).toBe(first.body.data.conversation.id);
    expect(third.body.data.conversation.id).toBe(first.body.data.conversation.id);

    expect(
      await enquiriesFor(sellerUser._id),
      'the supplier was told twice about one enquiry',
    ).toHaveLength(1);
  });

  it('stays at one under three simultaneous clicks', async () => {
    const buyer = await b2bBuyer();
    const { sellerUser, product } = await supplierWithListing();
    await Conversation.init();

    await Promise.all([
      enquire(buyer.token, product._id),
      enquire(buyer.token, product._id),
      enquire(buyer.token, product._id),
    ]);

    /**
     * Two independent guards, and this exercises both: only the race winner
     * creates a thread and therefore emits, and the notification key would
     * collapse duplicates even if more than one did.
     */
    expect(await Conversation.countDocuments({ product: product._id })).toBe(1);
    expect(await enquiriesFor(sellerUser._id)).toHaveLength(1);
  });

  it('IS IDEMPOTENT against a replayed event, not merely against a second click', async () => {
    const buyer = await b2bBuyer();
    const { sellerUser, product } = await supplierWithListing();

    const opened = await enquire(buyer.token, product._id);
    const conversationId = opened.body.data.conversation.id;

    /**
     * THE SPEC THAT PROVES THE KEY, NOT THE CALLER.
     *
     * The emit only fires on creation, so the click path alone would look
     * idempotent even with no key at all. Replaying the event by hand is what
     * separates "we only ask once" from "asking twice is safe" — and a retried
     * handler, a redelivered queue message or a replayed log would all ask
     * twice.
     */
    await emit(DOMAIN_EVENTS.PRODUCT_ENQUIRY_OPENED, { conversationId });
    await emit(DOMAIN_EVENTS.PRODUCT_ENQUIRY_OPENED, { conversationId });

    expect(await enquiriesFor(sellerUser._id)).toHaveLength(1);
  });

  it('notifies again for a DIFFERENT listing from the same supplier', async () => {
    const buyer = await b2bBuyer();
    const { seller, sellerUser, product } = await supplierWithListing();

    const second = await makeProduct({
      seller,
      category: category._id,
      channels: ['B2B'],
      b2b: b2bConfig(),
      status: PRODUCT_STATUS.PUBLISHED,
      publishedAt: new Date(),
    });

    await enquire(buyer.token, product._id);
    await enquire(buyer.token, second._id);

    // Two enquiries about two items are two things to answer, not a duplicate.
    expect(await enquiriesFor(sellerUser._id)).toHaveLength(2);
  });

  it('notifies separately when two different buyers enquire about one listing', async () => {
    const one = await b2bBuyer();
    const two = await b2bBuyer();
    const { sellerUser, product } = await supplierWithListing();

    await enquire(one.token, product._id);
    await enquire(two.token, product._id);

    expect(await enquiriesFor(sellerUser._id)).toHaveLength(2);
  });
});

/* ========================================================================== *
 * 3. The content, and what it withholds
 * ========================================================================== */

describe('what the notification says', () => {
  it('names the product and its SKU, and links to the thread', async () => {
    const buyer = await b2bBuyer();
    const { sellerUser, product } = await supplierWithListing();

    const opened = await enquire(buyer.token, product._id);
    const [note] = await enquiriesFor(sellerUser._id);

    expect(note.data.productName).toBe(product.name);
    expect(note.data.sku).toBe(product.sku);
    expect(note.data.productLabel).toBe(`${product.name} (${product.sku})`);
    expect(note.body).toContain(product.name);
    expect(note.body).toContain(product.sku);

    // A safe internal deep link to the supplier's own copy of the thread.
    expect(note.link).toBe(`/vendor/messages/${opened.body.data.conversation.id}`);
  });

  it('leaves no empty brackets when there is no SKU to name', async () => {
    const buyer = await b2bBuyer();
    const { sellerUser, product } = await supplierWithListing();

    /**
     * `Product.sku` is REQUIRED, so a listing never lacks one — I tried to
     * build a product with `sku: null` and the model refused, which is the
     * right answer. The no-SKU branch is reachable only when the product ROW
     * is gone by the time the subscriber reads it: the thread survives a
     * deleted listing, so the notification still goes out, named from the
     * subject the thread recorded.
     *
     * A missing variable renders as the empty string, so a template reading
     * `{{productName}} ({{sku}})` would print "Kneader ()". The label is
     * composed in the subscriber, where the facts are, so it cannot.
     */
    /**
     * Built directly and the listing then removed, so the subscriber meets a
     * thread whose product is gone. Two earlier attempts were wrong and both
     * were caught: stubbing `Product.findById` also broke `getForBuyer` in the
     * request path, and deleting the notification to observe a fresh one is
     * refused by the model — "notifications are not deleted, they are the
     * record of what somebody was told". Creating the thread without going
     * through the service means no notification exists yet, so the one this
     * emit produces is unambiguous.
     */
    const thread = await Conversation.create({
      product: product._id,
      buyer: buyer.user.id,
      seller: product.seller,
      subject: product.name,
      participants: [
        { user: buyer.user.id, role: 'BUYER' },
        { user: sellerUser._id, role: 'SELLER', seller: product.seller },
      ],
    });

    await Product.deleteOne({ _id: product._id });
    await emit(DOMAIN_EVENTS.PRODUCT_ENQUIRY_OPENED, {
      conversationId: thread._id.toString(),
    });

    const [note] = await enquiriesFor(sellerUser._id);

    /**
     * ABSENT, not null. `filterVariables` skips a declared variable whose value
     * is null or undefined, so an unknown SKU leaves no key behind at all — and
     * the renderer prints the empty string for a missing one either way.
     */
    expect(note.data.sku).toBeUndefined();
    expect(note.data.productLabel).toBe(product.name); // the thread's subject
    expect(note.body).not.toContain('()');
    expect(note.body).toContain(product.name);
  });

  it('carries NOTHING identifying the buyer', async () => {
    const buyer = await b2bBuyer();
    const { sellerUser, product } = await supplierWithListing();

    await enquire(buyer.token, product._id);
    const [note] = await enquiriesFor(sellerUser._id);

    /**
     * The supplier learns that somebody wants wholesale details and which
     * listing they were reading. Who they are is in the thread, behind the
     * link, where the supplier is a participant — not in a notification row and
     * not in an email that may be forwarded.
     */
    const serialised = JSON.stringify(note.toObject());
    expect(serialised).not.toContain(buyer.email);
    expect(serialised).not.toContain(buyer.user.id);
    for (const field of ['phone', 'address', 'firstName', 'buyerName']) {
      expect(serialised.toLowerCase(), `the notification carried ${field}`).not.toContain(
        field.toLowerCase(),
      );
    }
  });

  it('stores only the declared variables', async () => {
    const buyer = await b2bBuyer();
    const { sellerUser, product } = await supplierWithListing();

    await enquire(buyer.token, product._id);
    const [note] = await enquiriesFor(sellerUser._id);

    /**
     * `conversationId` is passed in `data` to BUILD the link and is not a
     * declared variable, so the allowlist drops it before storage — the same
     * arrangement `B2B_RFQ_SUBMITTED` uses for `rfqId`. The link is already
     * built by then, which is why it survives.
     */
    expect(Object.keys(note.data ?? {}).sort()).toEqual(['productLabel', 'productName', 'sku']);
    expect(note.link).toBeTruthy();
  });
});

/* ========================================================================== *
 * 4. The notification never breaks the conversation
 * ========================================================================== */

describe('a notification failure does not break the buyer’s click', () => {
  it('still opens the conversation when notification creation throws', async () => {
    const buyer = await b2bBuyer();
    const { sellerUser, product } = await supplierWithListing();

    /**
     * Spying on the MODEL rather than the service: `notificationService` is
     * `Object.freeze`d, so `vi.spyOn` cannot replace its methods. This is the
     * convention `hardening.api.test.js` uses for the same reason.
     */
    const spy = vi
      .spyOn(Notification, 'create')
      .mockRejectedValue(new Error('notification store unavailable'));

    const opened = await enquire(buyer.token, product._id);

    // THE ASSERTION THAT MATTERS: the feature worked.
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    expect(opened.body.data.conversation.id).toBeTruthy();
    expect(await Conversation.countDocuments({ product: product._id })).toBe(1);

    expect(spy).toHaveBeenCalled();
    spy.mockRestore();

    // And nothing was recorded, so a later retry has nothing to collide with.
    expect(await enquiriesFor(sellerUser._id)).toHaveLength(0);
  });

  it('still opens the conversation when the whole subscriber throws', async () => {
    const buyer = await b2bBuyer();
    const { product } = await supplierWithListing();

    // A failure further up: the handler cannot even read the conversation.
    const spy = vi
      .spyOn(Conversation, 'findById')
      .mockImplementationOnce(() => {
        throw new Error('read failed inside the subscriber');
      });

    const opened = await enquire(buyer.token, product._id);

    /**
     * "A subscriber never breaks the emitter" — the bus catches and logs it.
     * The buyer's click still produced a thread, which is the whole point of
     * emitting after the write rather than before it.
     */
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    spy.mockRestore();
  });

  it('opens the conversation even when the supplier has no user account to notify', async () => {
    const buyer = await b2bBuyer();
    const { seller, sellerUser, product } = await supplierWithListing();

    // The supplier's account is gone; the listing and the profile remain.
    await User.deleteOne({ _id: sellerUser._id });

    const opened = await enquire(buyer.token, product._id);

    expect(opened.status).toBe(200);
    expect(await Conversation.countDocuments({ product: product._id })).toBe(1);
    expect(await Notification.countDocuments({ type: TYPE, recipient: sellerUser._id })).toBe(0);
    expect(seller._id).toBeTruthy();
  });
});

/* ========================================================================== *
 * 5. The existing preference mechanism still decides
 * ========================================================================== */

describe('the supplier’s own preferences are respected', () => {
  it('skips the EMAIL channel when the supplier has turned that category off', async () => {
    const buyer = await b2bBuyer();
    const { sellerUser, product } = await supplierWithListing();

    /**
     * The real shape: `categories` is a Map of category -> { email, inApp,
     * push }. My first attempt invented `channels.email[category]` and the
     * preference was simply ignored — the email went out and the spec caught
     * it, which is what it is for.
     */
    const target = NOTIFICATION_TYPES[TYPE].category;
    await NotificationPreference.create({
      user: sellerUser._id,
      categories: new Map([[target, { email: false, inApp: true }]]),
    });

    await enquire(buyer.token, product._id);
    const [note] = await enquiriesFor(sellerUser._id);

    /**
     * Nothing new decides this. `channelsFor` already reads the preference for
     * every type, and this one is no exception — which is the point of adding a
     * type to the existing table rather than a bespoke send.
     *
     * The IN_APP copy still exists: a notification whose email was suppressed is
     * still in the recipient's list.
     */
    expect(note).toBeTruthy();
    const deliveries = await NotificationDelivery.find({ notification: note._id });
    expect(deliveries.map((row) => row.channel)).not.toContain(NOTIFICATION_CHANNEL.EMAIL);
  });
});
