import mongoose from 'mongoose';
import Conversation from '../models/Conversation.js';
import Message from '../models/Message.js';
import RFQ from '../models/RFQ.js';
import Quotation from '../models/Quotation.js';
import SellerProfile from '../models/SellerProfile.js';
import User from '../models/User.js';
import Product from '../models/Product.js';
import productService from './product.service.js';
import { assertApprovedBuyer } from './businessBuyerAccess.service.js';
import ApiError from '../utils/ApiError.js';
import { withTransaction } from '../utils/withTransaction.js';
import { signPrivateUrl, isAssetInFolder, FOLDERS } from '../config/storage.js';
import { CHANNELS, MESSAGE_STATUS, RFQ_STATUS } from '../constants/status.js';
import { DOMAIN_EVENTS, emit } from '../domain/events.js';
import { assertNoContactDetails, BUYER_NEGOTIATION_FIELDS } from '../modules/b2b/contactDetailsGuard.js';

/**
 * What a supplier is shown for the buyer in a thread (Security Fix 3).
 *
 * Suppliers never see a buyer's personal name, email or phone while they are
 * negotiating — an enquiry about a wholesale listing or an RFQ. The order, once
 * one exists, carries the delivery details the seller needs to fulfil it.
 */
export const ANONYMOUS_BUYER_LABEL = 'Business buyer';

/**
 * ==========================================================================
 *  CONVERSATION CORE SERVICE — shared contract
 * ==========================================================================
 *
 * The BUYER opens the thread, so Person 1 owns the model and this service;
 * Person 2's seller inbox calls the same functions (docs/MODULE_OWNERSHIP.md).
 *
 * ACCESS IS MEMBERSHIP, AND IT IS CHECKED IN THE QUERY
 * ----------------------------------------------------
 * Every function that touches a conversation calls `loadForParticipant`, which
 * filters on `participants.user`. There is no code path that loads a thread by
 * id alone and then decides. A non-participant gets 404 — not 403, which would
 * confirm the thread exists and let someone map who is negotiating with whom.
 *
 * That last part matters more here than anywhere else in the system: in a
 * marketplace, knowing that buyer X is in conversation with supplier Y is
 * commercially valuable to Y's competitors.
 *
 * ATTACHMENTS
 * -----------
 * Uploads go to `FOLDERS.CHAT_ATTACHMENTS`, which `config/storage.js` treats as
 * ALWAYS_PRIVATE — Cloudinary stores them authenticated and no public URL
 * exists. `signAttachment` mints a short-lived URL, and it does so ONLY after
 * membership has been established, because a signed URL is a bearer token: once
 * handed to the wrong person it cannot be recalled.
 *
 * NOT A CHAT PLATFORM
 * -------------------
 * Two parties, one procurement context, no discovery, no message to a stranger.
 * A thread can only be opened from an RFQ or a quotation the opener already has
 * access to, which is checked below by loading that object through its own
 * scoped read.
 */

/* ========================================================================== *
 * Opening a thread
 * ========================================================================== */

/**
 * Open (or return) the conversation for an RFQ.
 *
 * Idempotent by index: `one_conversation_per_rfq` is a partial unique index, so
 * two "Message supplier" clicks cannot produce two threads. The duplicate-key
 * path below returns the existing thread rather than an error — from the user's
 * point of view the button worked, once.
 */
export async function openForRfq(rfqId, userId, { asSeller = false, sellerId } = {}) {
  if (!mongoose.isValidObjectId(rfqId)) throw ApiError.notFound('RFQ not found');

  // Scoped read: the opener must already have access to the RFQ itself. A
  // supplier has none to a draft — it has not been sent to them.
  const rfq = await RFQ.findOne(
    asSeller
      ? { _id: rfqId, seller: sellerId, status: { $ne: RFQ_STATUS.DRAFT } }
      : { _id: rfqId, buyer: userId },
  );
  if (!rfq) throw ApiError.notFound('RFQ not found');

  /**
   * NO THREAD ON A DRAFT. A thread has the supplier as a participant, so it
   * would put an unsent request — and the buyer — into the supplier's inbox.
   * The thread is opened when the request is sent.
   */
  if (rfq.status === RFQ_STATUS.DRAFT) {
    throw ApiError.conflict('Send this request to the supplier before messaging them.');
  }

  const existing = await Conversation.findOne({ rfq: rfq._id });
  if (existing) return existing;

  // Phase 3: a buyer starting a new thread must be an approved business buyer.
  if (!asSeller) await assertApprovedBuyer(userId);

  const sellerUserId = await resolveSellerUser(rfq.seller);

  try {
    return await Conversation.create({
      rfq: rfq._id,
      buyer: rfq.buyer,
      seller: rfq.seller,
      subject: `RFQ ${rfq.rfqNumber}`,
      participants: [
        { user: rfq.buyer, role: 'BUYER' },
        { user: sellerUserId, role: 'SELLER', seller: rfq.seller },
      ],
    });
  } catch (error) {
    if (error?.code === 11000) {
      // Lost the race. The winner's thread is the right answer.
      return Conversation.findOne({ rfq: rfq._id });
    }
    throw error;
  }
}

/**
 * Open (or return) the conversation between this buyer and the supplier of a
 * wholesale listing.
 *
 * THE SUPPLIER COMES FROM THE LISTING, NOT FROM THE REQUEST
 * ---------------------------------------------------------
 * The caller passes a product id and nothing else. Accepting a seller id from
 * the client would let a buyer open a thread with any supplier while naming an
 * unrelated product, and the thread would then stand as evidence of a
 * conversation about something that supplier never listed.
 *
 * ACCESS IS THE CATALOGUE'S OWN RULE, REUSED
 * ------------------------------------------
 * `productService.getForBuyer(id, { channel: B2B })` is the same read the
 * wholesale detail page performs: it applies product visibility, the channel
 * projection and the seller-sellable check, and answers 404 — never 403 — for
 * anything the buyer cannot see. So "may I message about this?" is exactly "may
 * I see this?", and there is no second access rule to drift from the first.
 *
 * Idempotent by index, exactly as `openForRfq` is — see
 * `one_conversation_per_buyer_seller_product`.
 */
export async function openForProduct(productId, userId) {
  // 404 for a missing, unpublished, B2C-only or suspended-supplier listing.
  const product = await productService.getForBuyer(productId, { channel: CHANNELS.B2B });

  const existing = await Conversation.findOne({
    buyer: userId,
    seller: product.seller,
    product: product.id,
  });
  if (existing) return existing;

  await assertApprovedBuyer(userId);

  const sellerUserId = await resolveSellerUser(product.seller);

  /**
   * Nobody opens a thread with themselves.
   *
   * Reachable in practice: a VENDOR holds both CHAT_SEND and B2B_CATALOG_READ,
   * so a supplier browsing the wholesale catalogue can land on their own
   * listing. `participants` requires two parties for the membership rule to
   * mean anything, and a one-sided thread would satisfy neither.
   */
  if (sellerUserId.toString() === userId.toString()) {
    throw ApiError.badRequest('This is your own listing');
  }

  try {
    const created = await Conversation.create({
      product: product.id,
      buyer: userId,
      seller: product.seller,
      subject: product.name ?? 'Product enquiry',
      participants: [
        { user: userId, role: 'BUYER' },
        { user: sellerUserId, role: 'SELLER', seller: product.seller },
      ],
    });

    /**
     * TELL THE SUPPLIER — ONLY FOR A THREAD THAT WAS ACTUALLY CREATED.
     *
     * Emitted here rather than in the controller so every caller of this
     * function gets it, and placed after the write so nothing is announced that
     * did not happen. The early return above and the duplicate-key branch below
     * both skip it: re-opening an existing conversation is the same buyer
     * arriving at the same thread, not a new enquiry.
     *
     * `emit` cannot break this flow. The bus catches and logs a failing
     * handler — "a subscriber never breaks the emitter" — and the subscriber
     * wraps `notificationService.create` in its own catch on top of that. A
     * supplier who is not told still has the thread, and the buyer's click
     * still worked.
     *
     * No transaction is open here, so this is already "after commit".
     */
    await emit(DOMAIN_EVENTS.PRODUCT_ENQUIRY_OPENED, {
      conversationId: created._id.toString(),
    });

    return created;
  } catch (error) {
    if (error?.code === 11000) {
      // Lost the race. The winner's thread is the right answer.
      return Conversation.findOne({
        buyer: userId,
        seller: product.seller,
        product: product.id,
      });
    }
    throw error;
  }
}

/** Attach a quotation to an existing RFQ thread, so both are reachable from it. */
export async function linkQuotation(rfqId, quotationId) {
  await Conversation.updateOne({ rfq: rfqId, quotation: null }, { $set: { quotation: quotationId } });
}

/** The user account behind a seller profile. Needed to make them a participant. */
async function resolveSellerUser(sellerId) {
  const seller = await SellerProfile.findById(sellerId).select('user');
  if (!seller) throw ApiError.notFound('Supplier not found');
  return seller.user;
}

/* ========================================================================== *
 * Access
 * ========================================================================== */

/**
 * THE access check. Everything else in this file goes through it.
 *
 * Scopes the query by membership rather than loading and comparing, so a
 * non-participant's request cannot be distinguished from a request for a
 * conversation that does not exist.
 */
export async function loadForParticipant(conversationId, userId) {
  if (!mongoose.isValidObjectId(conversationId)) throw ApiError.notFound('Conversation not found');

  const conversation = await Conversation.findOne({
    _id: conversationId,
    'participants.user': userId,
  });

  if (!conversation) throw ApiError.notFound('Conversation not found');

  // A thread opened on a draft before drafts stopped getting threads: the
  // supplier is in it, but the request was never sent to them.
  if (conversation.rfq && conversation.participantFor(userId)?.role === 'SELLER') {
    const hidden = await draftRfqsAmong([conversation.rfq]);
    if (hidden.length > 0) throw ApiError.notFound('Conversation not found');
  }

  return conversation;
}

/** Which of these RFQs are still unsent drafts. */
async function draftRfqsAmong(rfqIds) {
  if (rfqIds.length === 0) return [];
  return RFQ.distinct('_id', { _id: { $in: rfqIds }, status: RFQ_STATUS.DRAFT });
}

/**
 * The query clause that keeps a supplier's inbox free of threads on drafts.
 *
 * New drafts get no thread at all (`openForRfq`). Rows written before that
 * rule existed are excluded here, by id, so lists, counts and badges agree.
 */
async function hiddenFromSeller(userId) {
  const sellerRfqs = await Conversation.distinct('rfq', {
    participants: { $elemMatch: { user: userId, role: 'SELLER' } },
    rfq: { $ne: null },
  });
  const drafts = await draftRfqsAmong(sellerRfqs);
  return drafts.length > 0 ? { rfq: { $nin: drafts } } : {};
}

/* ========================================================================== *
 * Messages
 * ========================================================================== */

/**
 * Send a message.
 *
 * Transactional because two documents move together: the message is written and
 * the counterparty's unread counter is incremented. A crash between them leaves
 * either a message nobody is told about or a badge with nothing behind it.
 *
 * The sender's ROLE is read from their participant entry, never from the
 * request. A buyer cannot post as the supplier by saying so.
 */
export async function sendMessage(conversationId, userId, { body, attachments = [] } = {}) {
  const conversation = await loadForParticipant(conversationId, userId);

  if (conversation.status === 'CLOSED' || conversation.status === 'RESTRICTED') {
    throw ApiError.conflict('This conversation is closed.');
  }

  const me = conversation.participantFor(userId);
  // Phase 3: the buyer side writes only while approved. The seller side is untouched.
  if (me?.role === 'BUYER') await assertApprovedBuyer(userId);
  const trimmed = typeof body === 'string' ? body.trim() : '';

  // An attachment is a private asset id, and one that arrives in a request is
  // one the server never stored. Refused here as well as at validation, so no
  // caller of this service can file somebody else's asset under a message.
  if (attachments.length > 0) {
    throw ApiError.badRequest('Attachments cannot be sent yet');
  }
  if (!trimmed) throw ApiError.badRequest('A message needs text');

  // Security Fix 5: before this pair has an order, a buyer's message may not
  // carry their email address or phone number to the supplier.
  if (me.role === 'BUYER' && !(await threadHasOrder(conversation))) {
    assertNoContactDetails({ body: trimmed }, BUYER_NEGOTIATION_FIELDS.message);
  }

  const message = await withTransaction(async (session) => {
    const [created] = await Message.create(
      [
        {
          conversation: conversation._id,
          sender: userId,
          senderType: me.role,
          type: 'TEXT',
          body: trimmed,
          attachments: [],
          status: MESSAGE_STATUS.SENT,
          readBy: [{ user: userId, at: new Date() }],
        },
      ],
      { session },
    );

    // Increment the OTHER party's unread count, by position, so the update is a
    // single atomic operator rather than a read-modify-write of the array.
    const otherIndex = conversation.participants.findIndex(
      (participant) => participant.user.toString() !== userId.toString(),
    );

    await Conversation.updateOne(
      { _id: conversation._id },
      {
        $set: {
          lastMessageAt: created.createdAt,
          lastMessagePreview: (trimmed || 'Attachment').slice(0, 200),
        },
        $inc: { messageCount: 1, [`participants.${otherIndex}.unreadCount`]: 1 },
      },
      { session },
    );

    return created;
  }, { label: 'conversation.sendMessage' });

  return message;
}

/**
 * Whether THIS buyer-supplier pair already has a confirmed order from the
 * thread's RFQ or quotation. Scoped to the thread's own supplier: another
 * supplier winning the same RFQ does not open this thread up. A product
 * thread never has one.
 */
async function threadHasOrder(conversation) {
  const context = [];
  if (conversation.quotation) context.push({ _id: conversation.quotation });
  if (conversation.rfq) context.push({ rfq: conversation.rfq });
  if (context.length === 0) return false;
  const converted = await Quotation.exists({
    $or: context,
    seller: conversation.seller,
    buyer: conversation.buyer,
    order: { $ne: null },
  });
  return Boolean(converted);
}

/**
 * A system note in the thread: "Quotation v2 submitted", "RFQ withdrawn".
 *
 * Best-effort by design — the callers wrap it in `.catch()`. A failure to write
 * a courtesy note must never roll back the commercial action it describes.
 */
export async function postSystemMessage(conversationId, body) {
  if (!conversationId) return null;

  const message = await Message.create({
    conversation: conversationId,
    sender: null,
    senderType: 'SYSTEM',
    type: 'SYSTEM',
    body,
    status: MESSAGE_STATUS.SENT,
  });

  await Conversation.updateOne(
    { _id: conversationId },
    {
      $set: { lastMessageAt: message.createdAt, lastMessagePreview: body.slice(0, 200) },
      $inc: { messageCount: 1 },
    },
  );

  return message;
}

export async function listMessages(conversationId, userId, { page = 1, limit = 50 } = {}) {
  await loadForParticipant(conversationId, userId);

  const filter = { conversation: conversationId };
  const [items, total] = await Promise.all([
    Message.find(filter)
      .sort({ createdAt: 1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Message.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

/**
 * Mark the thread read for this viewer.
 *
 * Clears only the CALLER'S counter. Reading your own inbox must not tell the
 * other party anything, and must not clear their badge.
 */
export async function markRead(conversationId, userId) {
  const conversation = await loadForParticipant(conversationId, userId);

  const index = conversation.participants.findIndex(
    (participant) => participant.user.toString() === userId.toString(),
  );

  await Conversation.updateOne(
    { _id: conversation._id },
    { $set: { [`participants.${index}.unreadCount`]: 0, [`participants.${index}.lastReadAt`]: new Date() } },
  );

  await Message.updateMany(
    { conversation: conversation._id, 'readBy.user': { $ne: userId } },
    { $push: { readBy: { user: userId, at: new Date() } } },
  );

  return Conversation.findById(conversation._id);
}

/* ========================================================================== *
 * Attachments
 * ========================================================================== */

/**
 * Mint a short-lived URL for one attachment.
 *
 * MEMBERSHIP IS ESTABLISHED FIRST. `loadForParticipant` runs before
 * `signPrivateUrl` is reached, and that order is the whole security property:
 * a signed URL is a bearer token, so signing before checking would hand a
 * competitor a working link to a contract even if the response were then
 * discarded.
 */
export async function signAttachment(conversationId, userId, { messageId, attachmentId } = {}) {
  await loadForParticipant(conversationId, userId);

  const message = await Message.findOne({ _id: messageId, conversation: conversationId });
  if (!message) throw ApiError.notFound('Attachment not found');

  const attachment = message.attachments.id(attachmentId);
  if (!attachment) throw ApiError.notFound('Attachment not found');

  // A stored reference is signed only if it points into the chat folder. Rows
  // written before references stopped being accepted from clients may name
  // anything; one that names an asset elsewhere is treated as not there.
  if (!isAssetInFolder(attachment.publicId, ATTACHMENT_FOLDER)) {
    throw ApiError.notFound('Attachment not found');
  }

  return {
    url: signPrivateUrl(attachment.publicId, {
      resourceType: attachment.resourceType,
      format: attachment.format ?? null,
    }),
    filename: attachment.filename,
    contentType: attachment.contentType,
  };
}

/** The folder every chat upload must land in. Exported so routes cannot guess. */
export const ATTACHMENT_FOLDER = FOLDERS.CHAT_ATTACHMENTS;

/* ========================================================================== *
 * Inbox
 * ========================================================================== */

/**
 * The caller's threads.
 *
 * Filtered on `participants.user`, which is both the access rule and the index.
 * A buyer sees only threads they are in; a seller only theirs. There is no
 * "list all conversations" anywhere in this service.
 */
export async function listForUser(userId, { page = 1, limit = 20, unreadOnly = false } = {}) {
  const filter = { 'participants.user': userId, ...(await hiddenFromSeller(userId)) };
  if (unreadOnly) {
    filter.participants = { $elemMatch: { user: userId, unreadCount: { $gt: 0 } } };
  }

  const [items, total] = await Promise.all([
    Conversation.find(filter)
      .sort({ lastMessageAt: -1, createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Conversation.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

/**
 * ==========================================================================
 *  INBOX ROWS — the same threads, with the two labels a list cannot do without
 * ==========================================================================
 *
 * `listForUser` answers conversations, and `toJSONFor` renders one for a
 * viewer. Neither carries a NAME: the thread knows a counterparty's user id and
 * a product id, which is all the thread itself needs. An inbox has to print
 * something a human recognises, so this adds exactly two things and nothing
 * else — who the thread is with, and which listing it is about.
 *
 * BATCHED, NOT PER ROW. Two queries for the whole page, by id set. Reading the
 * counterparty inside a `.map` would be one round trip per row — twenty for a
 * page of twenty, on the surface that opens every time the icon is clicked.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * SECURITY FIX 3 — A BUYER IS NEVER NAMED TO A SUPPLIER HERE.
 * ────────────────────────────────────────────────────────────────────────────
 * The decision recorded below was reversed: suppliers must never see a
 * buyer's personal name, email or phone while negotiating. A BUYER
 * counterparty is shown as "Business buyer", with no account id. Any other
 * counterparty is labelled as before. The note is kept for the history.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * (SUPERSEDED) THIS DISCLOSES THE COUNTERPARTY'S NAME, WHICH IS NEW.
 * ────────────────────────────────────────────────────────────────────────────
 * `RFQ.toSellerJSON` states the rule it departs from: a supplier gets the
 * buyer's id and "NOT the buyer's identity beyond the id". That rule is about
 * an RFQ LISTING, where a supplier should learn nothing about who else is in
 * the market. A message thread is different in kind — it has exactly two
 * parties, both of whom chose to be in it, and an inbox that labelled its rows
 * with an ObjectId would be unusable.
 *
 * So the disclosure is deliberate and is kept as narrow as it can be:
 *
 *   - only the OTHER participant of a thread the caller is already in, found
 *     through `participants.user` and never by a query the caller controls;
 *   - only a display name. No email, no phone, no address, no account id
 *     beyond the id the thread already carried;
 *   - nothing about the counterparty's other threads, orders or requests.
 *
 * It is worth stating plainly because it cannot be undone once shipped: a
 * supplier who has seen a name has seen it.
 */
export async function listRowsForUser(userId, params = {}) {
  const { items, total, page, limit } = await listForUser(userId, params);

  const otherOf = (conversation) =>
    conversation.participants.find(
      (participant) => participant.user.toString() !== userId.toString(),
    ) ?? null;

  // Only suppliers are looked up by name. A buyer is never named to a supplier.
  const counterpartyIds = [
    ...new Set(
      items
        .map((c) => otherOf(c))
        .filter((other) => other && other.role !== 'BUYER')
        .map((other) => other.user.toString()),
    ),
  ];
  const productIds = [...new Set(items.map((c) => c.product?.toString()).filter(Boolean))];

  const [people, products] = await Promise.all([
    counterpartyIds.length
      ? User.find({ _id: { $in: counterpartyIds } }).select('firstName lastName')
      : [],
    productIds.length
      ? Product.find({ _id: { $in: productIds } }).select('name sku')
      : [],
  ]);

  const nameById = new Map(people.map((user) => [user._id.toString(), user.fullName]));
  const productById = new Map(
    products.map((product) => [
      product._id.toString(),
      { id: product._id.toString(), name: product.name, sku: product.sku ?? null },
    ]),
  );

  const rows = items.map((conversation) => {
    const other = otherOf(conversation);
    const isBuyer = other?.role === 'BUYER';
    const otherId = other?.user?.toString() ?? null;

    if (isBuyer) {
      return {
        ...conversation.toJSONFor(userId),
        // No id, no name: "Business buyer" is the whole of what a supplier is told.
        counterparty: { id: null, role: 'BUYER', name: ANONYMOUS_BUYER_LABEL },
        product: conversation.product ? (productById.get(conversation.product.toString()) ?? null) : null,
      };
    }

    return {
      ...conversation.toJSONFor(userId),
      counterparty: {
        id: otherId,
        role: other?.role ?? null,
        /**
         * Null rather than a placeholder when the account is gone. The client
         * decides what to print for an unknown party; inventing "Unknown" here
         * would put a label in the API that no record supports.
         */
        name: otherId ? (nameById.get(otherId) ?? null) : null,
      },
      // Null for an RFQ or quotation thread, and for a product since deleted.
      product: conversation.product ? (productById.get(conversation.product.toString()) ?? null) : null,
    };
  });

  return { items: rows, total, page, limit };
}

/** Total unread across every thread, for a header badge. */
export async function unreadCount(userId) {
  const conversations = await Conversation.find({
    'participants.user': userId,
    ...(await hiddenFromSeller(userId)),
  }).select('participants');
  return conversations.reduce((sum, conversation) => {
    const me = conversation.participantFor(userId);
    return sum + (me?.unreadCount ?? 0);
  }, 0);
}

/** Find the thread attached to an RFQ, if the caller is in it. */
export async function findForRfq(rfqId, userId) {
  if (!mongoose.isValidObjectId(rfqId)) return null;
  const conversation = await Conversation.findOne({ rfq: rfqId, 'participants.user': userId });
  if (conversation && conversation.participantFor(userId)?.role === 'SELLER') {
    if ((await draftRfqsAmong([conversation.rfq])).length > 0) return null;
  }
  return conversation;
}

/** Find the thread attached to a quotation, if the caller is in it. */
export async function findForQuotation(quotationId, userId) {
  if (!mongoose.isValidObjectId(quotationId)) return null;
  const quotation = await Quotation.findById(quotationId).select('rfq');
  if (!quotation) return null;
  return Conversation.findOne({ rfq: quotation.rfq, 'participants.user': userId });
}

export const conversationService = Object.freeze({
  openForRfq,
  openForProduct,
  linkQuotation,
  loadForParticipant,
  sendMessage,
  postSystemMessage,
  listMessages,
  markRead,
  signAttachment,
  listForUser,
  listRowsForUser,
  unreadCount,
  findForRfq,
  findForQuotation,
  ATTACHMENT_FOLDER,
});

export default conversationService;
