import mongoose from 'mongoose';
import Conversation from '../models/Conversation.js';
import Message from '../models/Message.js';
import RFQ from '../models/RFQ.js';
import Quotation from '../models/Quotation.js';
import SellerProfile from '../models/SellerProfile.js';
import ApiError from '../utils/ApiError.js';
import { withTransaction } from '../utils/withTransaction.js';
import { signPrivateUrl, isAssetInFolder, FOLDERS } from '../config/storage.js';
import { MESSAGE_STATUS } from '../constants/status.js';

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

  // Scoped read: the opener must already have access to the RFQ itself.
  const rfq = await RFQ.findOne(
    asSeller ? { _id: rfqId, seller: sellerId } : { _id: rfqId, buyer: userId },
  );
  if (!rfq) throw ApiError.notFound('RFQ not found');

  const existing = await Conversation.findOne({ rfq: rfq._id });
  if (existing) return existing;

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
  return conversation;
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
  const trimmed = typeof body === 'string' ? body.trim() : '';

  // An attachment is a private asset id, and one that arrives in a request is
  // one the server never stored. Refused here as well as at validation, so no
  // caller of this service can file somebody else's asset under a message.
  if (attachments.length > 0) {
    throw ApiError.badRequest('Attachments cannot be sent yet');
  }
  if (!trimmed) throw ApiError.badRequest('A message needs text');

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
  const filter = { 'participants.user': userId };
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

/** Total unread across every thread, for a header badge. */
export async function unreadCount(userId) {
  const conversations = await Conversation.find({ 'participants.user': userId }).select('participants');
  return conversations.reduce((sum, conversation) => {
    const me = conversation.participantFor(userId);
    return sum + (me?.unreadCount ?? 0);
  }, 0);
}

/** Find the thread attached to an RFQ, if the caller is in it. */
export async function findForRfq(rfqId, userId) {
  if (!mongoose.isValidObjectId(rfqId)) return null;
  return Conversation.findOne({ rfq: rfqId, 'participants.user': userId });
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
  linkQuotation,
  loadForParticipant,
  sendMessage,
  postSystemMessage,
  listMessages,
  markRead,
  signAttachment,
  listForUser,
  unreadCount,
  findForRfq,
  findForQuotation,
  ATTACHMENT_FOLDER,
});

export default conversationService;
