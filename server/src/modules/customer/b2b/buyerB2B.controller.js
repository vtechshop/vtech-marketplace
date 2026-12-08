import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendCreated, sendPaginated } from '../../../utils/ApiResponse.js';
import rfqService from '../../../services/rfq.service.js';
import quotationService from '../../../services/quotation.service.js';
import conversationService from '../../../services/conversation.service.js';
import rfqThreadService, { AUDIENCE } from '../../../services/rfqThread.service.js';
import businessBuyerService from '../../../services/businessBuyer.service.js';
import { QUOTE_STATUS, RFQ_STATUS } from '../../../constants/status.js';

/**
 * Buyer-side B2B procurement. Person 1.
 *
 * OWNERSHIP IS STRUCTURAL, AS EVERYWHERE ELSE
 * -------------------------------------------
 * No handler below reads a buyer id from the request. Every service call takes
 * `req.auth.userId` and the service scopes its QUERY with it, so another
 * buyer's RFQ, quotation or conversation is not found rather than
 * found-and-refused. There is no route here that takes a foreign id and works.
 *
 * A 403 would confirm the id exists. In procurement that is worse than usual:
 * it would let a competitor establish that a given buyer is talking to a given
 * supplier, which is commercially valuable on its own.
 */

/* -------------------------------------------------------------------------- *
 * RFQ
 * -------------------------------------------------------------------------- */

export const createRfq = asyncHandler(async (req, res) => {
  const rfq = await rfqService.create(req.auth.userId, req.validated.body, { req });

  // Open the thread alongside a SENT request, so the buyer can ask a question
  // without a second click. Never for a draft: the supplier is a participant,
  // so a thread would put the unsent request in their inbox (Security Fix 3).
  // Best-effort: a chat failure must not lose the RFQ.
  if (rfq.status !== RFQ_STATUS.DRAFT) {
    await conversationService.openForRfq(rfq._id, req.auth.userId).catch(() => {});
  }

  return sendCreated(res, {
    message: req.validated.body.submit ? 'Request sent to the supplier' : 'Draft saved',
    data: { rfq: rfq.toBuyerJSON() },
  });
});

export const listRfqs = asyncHandler(async (req, res) => {
  // Each row carries where it stands and whether it is waiting on this buyer
  // — see `rfqThread.service.js`.
  const { items, total, page, limit } = await rfqThreadService.listDescribed(
    AUDIENCE.BUYER,
    req.auth.userId,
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

export const rfqSummary = asyncHandler(async (req, res) => {
  const summary = await rfqThreadService.summarise(AUDIENCE.BUYER, req.auth.userId);
  return sendSuccess(res, { message: 'Summary fetched', data: summary });
});

export const getRfq = asyncHandler(async (req, res) => {
  const rfq = await rfqService.getForBuyer(req.validated.params.rfqId, req.auth.userId);
  const conversation = await conversationService.findForRfq(rfq._id, req.auth.userId);
  let thread = await rfqThreadService.thread(rfq, AUDIENCE.BUYER, req.auth.userId);

  // The request page is where a buyer now reads their quotation, so opening
  // it counts as opening the quotation — as `getQuotation` always has.
  const unopened = thread.quotations.find(({ quotation }) => quotation.status === QUOTE_STATUS.SUBMITTED);
  if (unopened) {
    await quotationService.markViewedByBuyer(unopened.quotation.id, req.auth.userId);
    thread = await rfqThreadService.thread(rfq, AUDIENCE.BUYER, req.auth.userId);
  }

  return sendSuccess(res, {
    message: 'Request fetched',
    data: {
      rfq: rfq.toBuyerJSON(),
      conversationId: conversation?._id?.toString() ?? null,
      thread,
    },
  });
});

export const submitRfq = asyncHandler(async (req, res) => {
  const rfq = await rfqService.submit(req.validated.params.rfqId, req.auth.userId, { req });
  // Now it has been sent, it gets the thread a request sent directly gets.
  await conversationService.openForRfq(rfq._id, req.auth.userId).catch(() => {});
  return sendSuccess(res, { message: 'Request sent', data: { rfq: rfq.toBuyerJSON() } });
});

export const withdrawRfq = asyncHandler(async (req, res) => {
  const rfq = await rfqService.withdraw(req.validated.params.rfqId, req.auth.userId, {
    reason: req.validated.body.reason,
    req,
  });
  return sendSuccess(res, { message: 'Request withdrawn', data: { rfq: rfq.toBuyerJSON() } });
});

export const answerClarification = asyncHandler(async (req, res) => {
  const rfq = await rfqService.answerClarification(req.validated.params.rfqId, req.auth.userId, {
    ...req.validated.body,
    req,
  });
  return sendSuccess(res, { message: 'Answer sent', data: { rfq: rfq.toBuyerJSON() } });
});

/* -------------------------------------------------------------------------- *
 * Quotations
 * -------------------------------------------------------------------------- */

export const listQuotations = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await quotationService.listForBuyer(
    req.auth.userId,
    req.validated.query,
  );

  return sendPaginated(res, {
    items: items.map((quotation) => quotation.toBuyerJSON()),
    page,
    limit,
    total,
    message: 'Quotations fetched',
  });
});

/**
 * One quotation with its FULL history.
 *
 * The negotiation is the version chain, so the history is returned with the
 * quotation rather than behind a second call — a buyer deciding whether to
 * accept needs to see what was offered before, and a screen that has to fetch
 * that separately is a screen that will sometimes render without it.
 */
export const getQuotation = asyncHandler(async (req, res) => {
  const quotation = await quotationService.markViewedByBuyer(
    req.validated.params.quotationId,
    req.auth.userId,
  );
  const versions = await quotationService.listVersions(quotation._id);
  const conversation = await conversationService.findForQuotation(quotation._id, req.auth.userId);

  return sendSuccess(res, {
    message: 'Quotation fetched',
    data: {
      quotation: quotation.toBuyerJSON(),
      versions: versions.map((version) => version.toJSONShape()),
      conversationId: conversation?._id?.toString() ?? null,
    },
  });
});

/** Every quotation against one RFQ, with current terms resolved, side by side. */
export const compareQuotations = asyncHandler(async (req, res) => {
  const { rfq, entries } = await quotationService.compareForRfq(
    req.validated.params.rfqId,
    req.auth.userId,
  );

  return sendSuccess(res, {
    message: 'Quotations compared',
    data: {
      rfq: rfq.toBuyerJSON(),
      entries: entries.map((entry) => ({
        quotation: entry.quotation.toBuyerJSON(),
        currentVersion: entry.currentVersion?.toJSONShape() ?? null,
      })),
    },
  });
});

export const counterQuotation = asyncHandler(async (req, res) => {
  const quotation = await quotationService.counterAsBuyer(
    req.validated.params.quotationId,
    req.auth.userId,
    req.validated.body,
    { req },
  );
  const versions = await quotationService.listVersions(quotation._id);

  return sendSuccess(res, {
    message: 'Counter-offer sent',
    data: {
      quotation: quotation.toBuyerJSON(),
      versions: versions.map((version) => version.toJSONShape()),
    },
  });
});

export const rejectQuotation = asyncHandler(async (req, res) => {
  const quotation = await quotationService.rejectAsBuyer(
    req.validated.params.quotationId,
    req.auth.userId,
    { reason: req.validated.body.reason, req },
  );
  return sendSuccess(res, { message: 'Quotation declined', data: { quotation: quotation.toBuyerJSON() } });
});

/**
 * Accept, and convert to an order.
 *
 * The response reports `alreadyAccepted` rather than erroring on a repeat: a
 * double-clicked Accept, or a retry after a dropped connection, resolves to the
 * one order that exists. See the acceptance section of quotation.service.js.
 */
export const acceptQuotation = asyncHandler(async (req, res) => {
  const { quotation, orderId, alreadyAccepted } = await quotationService.acceptAsBuyer(
    req.validated.params.quotationId,
    req.auth.userId,
    { ...req.validated.body, req },
  );

  return sendSuccess(res, {
    message: alreadyAccepted ? 'This quotation was already accepted' : 'Quotation accepted',
    data: {
      quotation: quotation.toBuyerJSON(),
      orderId,
      alreadyAccepted,
    },
  });
});

/* -------------------------------------------------------------------------- *
 * Conversations
 * -------------------------------------------------------------------------- */

export const listConversations = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await conversationService.listForUser(
    req.auth.userId,
    req.validated.query,
  );

  return sendPaginated(res, {
    items: items.map((conversation) => conversation.toJSONFor(req.auth.userId)),
    page,
    limit,
    total,
    message: 'Conversations fetched',
  });
});

/**
 * Open or return a thread, by whichever context the body carries.
 *
 * The schema has already established that exactly one of the two is present,
 * so this is a dispatch and not a judgement. Both services are idempotent
 * against their own unique index, so this endpoint answers the same
 * conversation however many times it is called — which is what lets the client
 * treat the button as "take me to the thread" rather than "create a thread".
 */
export const openConversation = asyncHandler(async (req, res) => {
  const { rfqId, productId } = req.validated.body;

  const conversation = productId
    ? await conversationService.openForProduct(productId, req.auth.userId)
    : await conversationService.openForRfq(rfqId, req.auth.userId);

  return sendSuccess(res, {
    message: 'Conversation opened',
    data: { conversation: conversation.toJSONFor(req.auth.userId) },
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

/** Membership is established inside the service BEFORE a URL is signed. */
export const signAttachment = asyncHandler(async (req, res) => {
  const asset = await conversationService.signAttachment(
    req.validated.params.conversationId,
    req.auth.userId,
    req.validated.params,
  );
  return sendSuccess(res, { message: 'Attachment link created', data: { asset } });
});

/* ========================================================================== *
 * Becoming a business buyer
 * ========================================================================== */

/**
 * POST /customer/b2b/register
 *
 * Adds the business buyer role to the SIGNED-IN account. No body is read and no
 * id is accepted: the account is `req.auth.userId`, which only `authenticate`
 * can set. Answers 200 either way — the first call adds the role, any later one
 * finds it already there — so a double click or a retried request is harmless.
 */
export const registerBuyer = asyncHandler(async (req, res) => {
  const { user, changed } = await businessBuyerService.registerBusinessBuyer(req.auth.userId, { req });

  return sendSuccess(res, {
    message: changed
      ? 'Business buyer access added to your account.'
      : 'This account already has business buyer access.',
    data: { user: user.toPublicJSON(), changed },
  });
});
