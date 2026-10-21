import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendCreated, sendPaginated } from '../../../utils/ApiResponse.js';
import rfqService from '../../../services/rfq.service.js';
import quotationService from '../../../services/quotation.service.js';
import conversationService from '../../../services/conversation.service.js';
import rfqThreadService, { AUDIENCE } from '../../../services/rfqThread.service.js';

/**
 * Seller-side B2B procurement. Person 2.
 *
 * These handlers call the SAME core services the buyer's do — `rfqService`,
 * `quotationService`, `conversationService`. That is the two-sided rule working
 * as intended: one model and one core service per domain, endpoints split by
 * audience. There is no VendorRFQ, no SellerQuotation and no second chat.
 *
 * OWNERSHIP COMES FROM `req.sellerId`
 * -----------------------------------
 * `requireSellerContext` resolves the seller profile from the authenticated
 * account before any handler runs. Every service call passes `req.sellerId`,
 * and the service scopes its query with it — another supplier's RFQ is not
 * found rather than found-and-refused. No route accepts a seller id.
 *
 * `req.auth.userId` is passed separately as `actorId`: the SELLER is a business,
 * the ACTOR is the person at that business who did the thing. Audit entries need
 * both, and a team member acting for a seller must be recorded as themselves.
 */

/* -------------------------------------------------------------------------- *
 * RFQ inbox
 * -------------------------------------------------------------------------- */

export const listRfqs = asyncHandler(async (req, res) => {
  // Each row carries where it stands and whether it is waiting on this
  // supplier — see `rfqThread.service.js`.
  const { items, total, page, limit } = await rfqThreadService.listDescribed(
    AUDIENCE.SELLER,
    req.sellerId,
    req.validated.query,
  );

  return sendPaginated(res, {
    items,
    page,
    limit,
    total,
    message: 'Requests fetched',
  });
});

/** Opening an RFQ marks it read. That is the seller's own state, not a receipt. */
export const rfqSummary = asyncHandler(async (req, res) => {
  const summary = await rfqThreadService.summarise(AUDIENCE.SELLER, req.sellerId);
  return sendSuccess(res, { message: 'Summary fetched', data: summary });
});

export const getRfq = asyncHandler(async (req, res) => {
  const rfq = await rfqService.markViewed(req.validated.params.rfqId, req.sellerId);
  const conversation = await conversationService.findForRfq(rfq._id, req.auth.userId);
  const { items: quotations } = await quotationService.listForSeller(req.sellerId, {
    rfqId: rfq._id.toString(),
    limit: 50,
  });
  const thread = await rfqThreadService.thread(rfq, AUDIENCE.SELLER, req.sellerId);

  return sendSuccess(res, {
    message: 'Request fetched',
    data: {
      rfq: rfq.toSellerJSON(),
      // Unchanged, for existing callers. `thread.quotations` carries the same
      // quotations with their versions, oldest first.
      quotations: quotations.map((quotation) => quotation.toSellerJSON()),
      conversationId: conversation?._id?.toString() ?? null,
      thread,
    },
  });
});

export const requestClarification = asyncHandler(async (req, res) => {
  const rfq = await rfqService.requestClarification(req.validated.params.rfqId, req.sellerId, {
    question: req.validated.body.question,
    actorId: req.auth.userId,
    req,
  });
  return sendSuccess(res, { message: 'Question sent', data: { rfq: rfq.toSellerJSON() } });
});

export const markResponding = asyncHandler(async (req, res) => {
  const rfq = await rfqService.markResponding(req.validated.params.rfqId, req.sellerId, {
    actorId: req.auth.userId,
  });
  return sendSuccess(res, { message: 'Marked as in progress', data: { rfq: rfq.toSellerJSON() } });
});

export const rejectRfq = asyncHandler(async (req, res) => {
  const rfq = await rfqService.reject(req.validated.params.rfqId, req.sellerId, {
    reason: req.validated.body.reason,
    actorId: req.auth.userId,
    req,
  });
  return sendSuccess(res, { message: 'Request declined', data: { rfq: rfq.toSellerJSON() } });
});

/* -------------------------------------------------------------------------- *
 * Quotations
 * -------------------------------------------------------------------------- */

export const listQuotations = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await quotationService.listForSeller(
    req.sellerId,
    req.validated.query,
  );

  return sendPaginated(res, {
    items: items.map((quotation) => quotation.toSellerJSON()),
    page,
    limit,
    total,
    message: 'Quotations fetched',
  });
});

export const getQuotation = asyncHandler(async (req, res) => {
  const quotation = await quotationService.getForSeller(
    req.validated.params.quotationId,
    req.sellerId,
  );
  const versions = await quotationService.listVersions(quotation._id);

  return sendSuccess(res, {
    message: 'Quotation fetched',
    data: {
      quotation: quotation.toSellerJSON(),
      versions: versions.map((version) => version.toJSONShape()),
    },
  });
});

/** Draft a quotation against an RFQ. Buyer and seller come from the RFQ. */
export const createQuotation = asyncHandler(async (req, res) => {
  const quotation = await quotationService.createForRfq(
    req.validated.params.rfqId,
    req.sellerId,
    req.validated.body,
    { actorId: req.auth.userId, req },
  );
  const versions = await quotationService.listVersions(quotation._id);

  return sendCreated(res, {
    message: req.validated.body.submit ? 'Quotation sent' : 'Draft saved',
    data: {
      quotation: quotation.toSellerJSON(),
      versions: versions.map((version) => version.toJSONShape()),
    },
  });
});

export const submitQuotation = asyncHandler(async (req, res) => {
  const quotation = await quotationService.submitQuotation(
    req.validated.params.quotationId,
    req.sellerId,
    { actorId: req.auth.userId, req },
  );

  // A note in the thread, so the buyer sees the quote arrive where they are
  // already talking. Best-effort — a chat failure must not undo a sent quote.
  const conversation = await conversationService.findForRfq(quotation.rfq, req.auth.userId);
  if (conversation) {
    await conversationService.linkQuotation(quotation.rfq, quotation._id).catch(() => {});
    await conversationService
      .postSystemMessage(conversation._id, `Quotation ${quotation.quotationNumber} sent.`)
      .catch(() => {});
  }

  return sendSuccess(res, { message: 'Quotation sent', data: { quotation: quotation.toSellerJSON() } });
});

/**
 * Revise, counter, or issue a final.
 *
 * `final: true` closes the door on further counters from either side. The
 * quotation service refuses to revise after a final has been issued, which is
 * what makes "final" mean something.
 */
export const reviseQuotation = asyncHandler(async (req, res) => {
  const { final, ...input } = req.validated.body;

  const quotation = await quotationService.reviseQuotation(
    req.validated.params.quotationId,
    req.sellerId,
    input,
    { actorId: req.auth.userId, req, final },
  );
  const versions = await quotationService.listVersions(quotation._id);

  return sendSuccess(res, {
    message: final ? 'Final offer sent' : 'Quotation revised',
    data: {
      quotation: quotation.toSellerJSON(),
      versions: versions.map((version) => version.toJSONShape()),
    },
  });
});

export const acceptCounter = asyncHandler(async (req, res) => {
  const quotation = await quotationService.acceptCounterAsSeller(
    req.validated.params.quotationId,
    req.sellerId,
    { message: req.validated.body.message, actorId: req.auth.userId, req },
  );
  return sendSuccess(res, {
    message: 'Counter-offer accepted. The buyer can now confirm the order.',
    data: { quotation: quotation.toSellerJSON() },
  });
});

export const declineQuotation = asyncHandler(async (req, res) => {
  const quotation = await quotationService.declineAsSeller(
    req.validated.params.quotationId,
    req.sellerId,
    { reason: req.validated.body.reason, actorId: req.auth.userId, req },
  );
  return sendSuccess(res, {
    message: 'Negotiation declined',
    data: { quotation: quotation.toSellerJSON() },
  });
});

export const withdrawQuotation = asyncHandler(async (req, res) => {
  const quotation = await quotationService.withdrawQuotation(
    req.validated.params.quotationId,
    req.sellerId,
    { reason: req.validated.body.reason, actorId: req.auth.userId, req },
  );
  return sendSuccess(res, {
    message: 'Quotation withdrawn',
    data: { quotation: quotation.toSellerJSON() },
  });
});

/* -------------------------------------------------------------------------- *
 * Conversations — same service, seller audience
 * -------------------------------------------------------------------------- */

/**
 * The supplier's message inbox.
 *
 * `listRowsForUser` is `listForUser` plus the counterparty's display name and
 * the product's name and SKU — the two things a list of threads has to print to
 * be readable. Same service, same access rule (`participants.user`), same
 * pagination; see the note on that function for why the name is disclosed here
 * when `RFQ.toSellerJSON` withholds it.
 *
 * The BUYER's list deliberately still calls `listForUser`. Nothing on the buyer
 * side renders an inbox yet, and widening a response nobody reads would be a
 * disclosure with no feature behind it.
 */
export const listConversations = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await conversationService.listRowsForUser(
    req.auth.userId,
    req.validated.query,
  );

  return sendPaginated(res, {
    items,
    page,
    limit,
    total,
    message: 'Conversations fetched',
  });
});

export const getConversation = asyncHandler(async (req, res) => {
  const conversation = await conversationService.loadForParticipant(
    req.validated.params.conversationId,
    req.auth.userId,
  );
  return sendSuccess(res, {
    message: 'Conversation fetched',
    data: { conversation: conversation.toJSONFor(req.auth.userId) },
  });
});

export const listMessages = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await conversationService.listMessages(
    req.validated.params.conversationId,
    req.auth.userId,
    req.validated.query,
  );

  return sendPaginated(res, {
    items: items.map((message) => message.toJSONFor(req.auth.userId)),
    page,
    limit,
    total,
    message: 'Messages fetched',
  });
});

export const sendMessage = asyncHandler(async (req, res) => {
  const message = await conversationService.sendMessage(
    req.validated.params.conversationId,
    req.auth.userId,
    req.validated.body,
  );
  return sendCreated(res, {
    message: 'Message sent',
    data: { message: message.toJSONFor(req.auth.userId) },
  });
});

export const markConversationRead = asyncHandler(async (req, res) => {
  const conversation = await conversationService.markRead(
    req.validated.params.conversationId,
    req.auth.userId,
  );
  return sendSuccess(res, {
    message: 'Marked as read',
    data: { conversation: conversation.toJSONFor(req.auth.userId) },
  });
});

export const signAttachment = asyncHandler(async (req, res) => {
  const asset = await conversationService.signAttachment(
    req.validated.params.conversationId,
    req.auth.userId,
    req.validated.params,
  );
  return sendSuccess(res, { message: 'Attachment link created', data: { asset } });
});
