import RFQ from '../models/RFQ.js';
import Quotation from '../models/Quotation.js';
import QuotationVersion from '../models/QuotationVersion.js';
import Conversation from '../models/Conversation.js';
import SellerProfile from '../models/SellerProfile.js';
import Product from '../models/Product.js';
import Order from '../models/Order.js';
import {
  QUOTE_AUTHOR,
  QUOTE_STATUS,
  QUOTE_VERSION_KIND,
  RFQ_STATUS,
  RFQ_VIEW_VALUES,
} from '../constants/status.js';

/**
 * ==========================================================================
 *  RFQ THREADS — one request, read as one conversation.
 * ==========================================================================
 *
 * The RFQ, its quotation and the quotation's version chain are three records
 * with three status fields. None of them, alone, answers the two questions a
 * person opening their procurement desk actually has:
 *
 *   1. Where does this stand, in words?
 *   2. Is it waiting for ME, or for them?
 *
 * This module answers both, once, from those records — for the list, the detail
 * page and the attention counts alike, so the three can never disagree. It
 * DERIVES; it never writes. Every transition is still made by `rfq.service.js`
 * and `quotation.service.js`, and every rule about who may do what is still
 * enforced there. A stage computed here that looked actionable when the server
 * would refuse the action would be a bug in this file, not a loophole.
 *
 * OWNERSHIP
 * ---------
 * Every function takes the audience's identity and scopes its queries with it,
 * exactly as the services it reads from do. There is no function here that
 * takes an RFQ id alone.
 *
 * WHAT EACH SIDE SEES
 * -------------------
 * A buyer never sees a supplier's unsent draft, nor whether the supplier has
 * opened the request. A supplier never sees the buyer's name — the existing
 * conversation design deliberately carries none, and a list is not the place to
 * start. The buyer sees the supplier's business name, which their listings
 * already show publicly.
 */

export const AUDIENCE = Object.freeze({ BUYER: 'BUYER', SELLER: 'SELLER' });

/** Who a stage is waiting on. `REQUIRED` means the viewer. */
export const ATTENTION = Object.freeze({
  REQUIRED: 'REQUIRED',
  WAITING: 'WAITING',
  DONE: 'DONE',
});

/** The list filters. Each is a question about a derived row, not a stored status. */
export const VIEWS = RFQ_VIEW_VALUES;

/** How many recent requests a filtered view or a count considers. */
const WINDOW = 500;

const LIVE = Quotation.LIVE;

/* ========================================================================== *
 * Picking the quotation that matters
 * ========================================================================== */

/**
 * The one quotation a row is about.
 *
 * An RFQ normally carries one quotation. It can carry more — a supplier may
 * withdraw a quote and send a fresh one — so the order of preference is: the
 * accepted one (the deal), then the newest live one (the table), then, for the
 * supplier only, their newest unsent draft, then the newest of the rest (how it
 * ended). A buyer's list never considers a draft; they have not been sent it.
 */
export function primaryQuotation(quotations, audience) {
  const visible = quotations.filter(
    (quotation) => audience === AUDIENCE.SELLER || quotation.status !== QUOTE_STATUS.DRAFT,
  );
  const newest = (list) =>
    [...list].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0] ?? null;

  return (
    visible.find((quotation) => quotation.status === QUOTE_STATUS.ACCEPTED) ??
    newest(visible.filter((quotation) => LIVE.includes(quotation.status))) ??
    newest(visible.filter((quotation) => quotation.status === QUOTE_STATUS.DRAFT)) ??
    newest(visible)
  );
}

/**
 * Whether a supplier version simply adopts the buyer's counter before it — the
 * "accept counter-offer" move. Same lines, same quantities, same prices.
 */
function adoptsPrevious(version, previous) {
  if (!version || !previous) return false;
  if (version.authorType !== QUOTE_AUTHOR.SELLER || previous.authorType !== QUOTE_AUTHOR.BUYER) {
    return false;
  }
  if (version.lines.length !== previous.lines.length) return false;
  return version.lines.every((line, index) => {
    const other = previous.lines[index];
    return (
      String(line.product) === String(other.product) &&
      line.quantity === other.quantity &&
      line.unitPrice === other.unitPrice
    );
  });
}

/* ========================================================================== *
 * Stage — the derivation
 * ========================================================================== */

const stage = (key, label, attention, waitingFor, message, tone) => ({
  key,
  label,
  attention,
  waitingFor: attention === ATTENTION.WAITING ? waitingFor : null,
  message,
  tone,
});

/**
 * Where one RFQ stands, for one audience.
 *
 * @param {object}   args
 * @param {object}   args.rfq            RFQ document
 * @param {object}   [args.quotation]    the primary quotation, if any
 * @param {object}   [args.current]      its current version
 * @param {object}   [args.previous]     the version before that
 * @param {string}   args.audience       AUDIENCE.BUYER | AUDIENCE.SELLER
 * @param {Date}     [args.now]
 * @returns {{ key, label, attention, waitingFor, message, tone }}
 */
export function describeStage({ rfq, quotation = null, current = null, previous = null, audience, now = new Date() }) {
  const buyer = audience === AUDIENCE.BUYER;
  const { REQUIRED, WAITING, DONE } = ATTENTION;
  const SUPPLIER = 'SUPPLIER';
  const BUYER = 'BUYER';

  /* --- The request is closed ------------------------------------------- */
  switch (rfq.status) {
    case RFQ_STATUS.WON:
      return stage(
        'ORDER_CREATED',
        'Order created',
        DONE,
        null,
        buyer
          ? 'You accepted the quotation and it became an order.'
          : 'The buyer accepted your quotation and it became an order.',
        'success',
      );
    case RFQ_STATUS.LOST:
      return stage(
        'REJECTED',
        buyer ? 'Quote rejected' : 'Rejected by buyer',
        DONE,
        null,
        buyer ? 'You declined the quotation.' : 'The buyer declined your quotation.',
        'danger',
      );
    case RFQ_STATUS.REJECTED:
      return stage(
        'DECLINED',
        buyer ? 'Declined by supplier' : 'Declined',
        DONE,
        null,
        buyer
          ? 'The supplier will not be quoting on this request.'
          : 'You declined this request.',
        'danger',
      );
    case RFQ_STATUS.EXPIRED:
      return stage('EXPIRED', 'Expired', DONE, null, 'The request passed its deadline.', 'neutral');
    case RFQ_STATUS.WITHDRAWN:
      return stage(
        'WITHDRAWN',
        buyer ? 'Withdrawn' : 'Withdrawn by buyer',
        DONE,
        null,
        buyer ? 'You withdrew this request.' : 'The buyer withdrew this request.',
        'neutral',
      );
    case RFQ_STATUS.DRAFT:
      return stage('DRAFT', 'Draft', REQUIRED, null, 'Not sent yet. Send it to the supplier.', 'neutral');
    default:
      break;
  }

  /* --- A quotation is on the table ------------------------------------- */
  if (quotation && LIVE.includes(quotation.status) && current) {
    if (current.authorType === QUOTE_AUTHOR.BUYER) {
      return buyer
        ? stage(
            'COUNTER_SENT',
            'Counter-offer sent',
            WAITING,
            SUPPLIER,
            'Your counter-offer is with the supplier.',
            'warning',
          )
        : stage(
            'COUNTER_RECEIVED',
            'Counter-offer received',
            REQUIRED,
            null,
            'The buyer has sent a counter-offer. Accept it, counter or decline.',
            'warning',
          );
    }

    const validUntil = current.terms?.validUntil ?? quotation.validUntil;
    if (validUntil && new Date(validUntil) < now) {
      return buyer
        ? stage(
            'QUOTE_LAPSED',
            'Quote expired',
            WAITING,
            SUPPLIER,
            'The quotation’s validity has passed. The supplier needs to send fresh terms.',
            'neutral',
          )
        : stage(
            'QUOTE_LAPSED',
            'Quote expired',
            REQUIRED,
            null,
            'Your quotation’s validity has passed. Send updated terms.',
            'warning',
          );
    }

    if (adoptsPrevious(current, previous)) {
      return buyer
        ? stage(
            'COUNTER_ACCEPTED',
            'Supplier accepted your offer',
            REQUIRED,
            null,
            'The supplier agreed to your counter-offer. Accept it to create the order.',
            'success',
          )
        : stage(
            'COUNTER_ACCEPTED',
            'Counter-offer accepted',
            WAITING,
            BUYER,
            'You agreed to the buyer’s price. Waiting for them to confirm the order.',
            'success',
          );
    }

    if (current.kind === QUOTE_VERSION_KIND.FINAL) {
      return buyer
        ? stage(
            'FINAL_RECEIVED',
            'Final offer received',
            REQUIRED,
            null,
            'This is the supplier’s final offer. Accept it or reject it.',
            'brand',
          )
        : stage('FINAL_SENT', 'Final offer sent', WAITING, BUYER, 'Waiting for the buyer to decide.', 'brand');
    }

    if (current.version > 1) {
      return buyer
        ? stage(
            'SUPPLIER_REPLIED',
            'Supplier replied',
            REQUIRED,
            null,
            'The supplier sent new terms. Accept them, counter or reject.',
            'brand',
          )
        : stage(
            'COUNTER_SENT',
            'Counter-offer sent',
            WAITING,
            BUYER,
            'Your revised terms are with the buyer.',
            'brand',
          );
    }

    return buyer
      ? stage(
          'QUOTE_RECEIVED',
          'Quote received',
          REQUIRED,
          null,
          'The supplier sent a quotation. Accept it, counter or reject.',
          'brand',
        )
      : stage(
          quotation.status === QUOTE_STATUS.VIEWED ? 'BUYER_REVIEWING' : 'QUOTE_SENT',
          quotation.status === QUOTE_STATUS.VIEWED ? 'Buyer reviewing' : 'Quote sent',
          WAITING,
          BUYER,
          'Your quotation is with the buyer.',
          'brand',
        );
  }

  /* --- Nothing on the table yet (or any more) --------------------------- */
  if (!buyer && quotation?.status === QUOTE_STATUS.DRAFT) {
    return stage('QUOTE_DRAFT', 'Quote not sent', REQUIRED, null, 'Your quotation is a draft. Send it to the buyer.', 'warning');
  }

  if (quotation?.status === QUOTE_STATUS.EXPIRED || quotation?.status === QUOTE_STATUS.WITHDRAWN) {
    const expired = quotation.status === QUOTE_STATUS.EXPIRED;
    return buyer
      ? stage(
          expired ? 'QUOTE_LAPSED' : 'QUOTE_WITHDRAWN',
          expired ? 'Quote expired' : 'Quote withdrawn',
          WAITING,
          SUPPLIER,
          'The request is still open. Waiting for the supplier to send new terms.',
          'neutral',
        )
      : stage(
          expired ? 'QUOTE_LAPSED' : 'QUOTE_WITHDRAWN',
          expired ? 'Quote expired' : 'Quote withdrawn',
          REQUIRED,
          null,
          'The request is still open. Send a new quotation or decline the request.',
          'warning',
        );
  }

  const openQuestion = (rfq.clarifications ?? []).some(
    (entry) => entry.askedByType === 'SELLER' && !entry.answer,
  );
  if (openQuestion) {
    return buyer
      ? stage(
          'QUESTION_RECEIVED',
          'Supplier asked a question',
          REQUIRED,
          null,
          'Answer the supplier’s question so they can quote.',
          'warning',
        )
      : stage('QUESTION_SENT', 'Question sent', WAITING, BUYER, 'Waiting for the buyer to answer your question.', 'neutral');
  }

  const answered = (rfq.clarifications ?? []).some((entry) => entry.askedByType === 'SELLER' && entry.answer);

  if (rfq.status === RFQ_STATUS.NEW) {
    return buyer
      ? stage('QUOTE_REQUESTED', 'Quote requested', WAITING, SUPPLIER, 'Your request has been sent to the supplier.', 'neutral')
      : stage('NEW_REQUEST', 'New request', REQUIRED, null, 'A buyer is asking for a quotation.', 'brand');
  }

  return buyer
    ? stage(
        'WAITING_FOR_SUPPLIER',
        'Waiting for supplier',
        WAITING,
        SUPPLIER,
        answered ? 'You answered the supplier’s question.' : 'The supplier is reviewing your request.',
        'neutral',
      )
    : stage(
        answered ? 'QUESTION_ANSWERED' : 'REVIEWING',
        answered ? 'Buyer answered' : 'Reviewing request',
        REQUIRED,
        null,
        answered ? 'The buyer answered your question. Send a quotation.' : 'Send a quotation, ask a question or decline.',
        'brand',
      );
}

/** The list filters, as predicates over a described row. */
const BUCKETS = {
  all: () => true,
  action: (row) => row.progress.attention === ATTENTION.REQUIRED,
  waiting: (row) => row.progress.attention === ATTENTION.WAITING,
  negotiating: (row) =>
    ['COUNTER_SENT', 'COUNTER_RECEIVED', 'SUPPLIER_REPLIED', 'COUNTER_ACCEPTED', 'FINAL_RECEIVED', 'FINAL_SENT'].includes(
      row.progress.key,
    ),
  accepted: (row) => row.progress.key === 'ORDER_CREATED',
  rejected: (row) => ['REJECTED', 'DECLINED'].includes(row.progress.key),
  completed: (row) => row.progress.attention === ATTENTION.DONE,
};

/* ========================================================================== *
 * Loading — batched, scoped
 * ========================================================================== */

/**
 * Everything a set of RFQs needs to be described, in five queries whatever the
 * number of rows: their quotations, those quotations' current and previous
 * versions, the conversations, and (for a buyer) the suppliers' names.
 */
async function loadContext(rfqs, audience) {
  const ids = rfqs.map((rfq) => rfq._id);
  if (ids.length === 0) return { quotationsByRfq: new Map(), versionsById: new Map(), conversations: new Map(), sellers: new Map() };

  const quotations = await Quotation.find({ rfq: { $in: ids } }).sort({ createdAt: 1 });

  const quotationsByRfq = new Map();
  for (const quotation of quotations) {
    const key = quotation.rfq.toString();
    if (!quotationsByRfq.has(key)) quotationsByRfq.set(key, []);
    quotationsByRfq.get(key).push(quotation);
  }

  const currentIds = quotations.map((quotation) => quotation.currentVersion).filter(Boolean);
  const current = await QuotationVersion.find({ _id: { $in: currentIds } });
  const previousIds = current.map((version) => version.previousVersion).filter(Boolean);
  const previous = previousIds.length ? await QuotationVersion.find({ _id: { $in: previousIds } }) : [];
  const versionsById = new Map([...current, ...previous].map((version) => [version._id.toString(), version]));

  const conversations = new Map(
    (await Conversation.find({ rfq: { $in: ids } }).catch(() => [])).map((conversation) => [
      conversation.rfq.toString(),
      conversation,
    ]),
  );

  let sellers = new Map();
  if (audience === AUDIENCE.BUYER) {
    const sellerIds = [...new Set(rfqs.map((rfq) => rfq.seller.toString()))];
    sellers = new Map(
      (await SellerProfile.find({ _id: { $in: sellerIds } }).select('businessName')).map((seller) => [
        seller._id.toString(),
        seller.businessName,
      ]),
    );
  }

  return { quotationsByRfq, versionsById, conversations, sellers };
}

/** The viewer's unread count in the RFQ's conversation — by ROLE, so a seller's staff see the seller's. */
function unreadFor(conversation, audience) {
  if (!conversation) return 0;
  const role = audience === AUDIENCE.BUYER ? 'BUYER' : 'SELLER';
  return conversation.participants?.find((participant) => participant.role === role)?.unreadCount ?? 0;
}

/** One list row: the RFQ as its audience sees it, plus where it stands. */
function describeRow(rfq, context, audience, now) {
  const quotations = context.quotationsByRfq.get(rfq._id.toString()) ?? [];
  const quotation = primaryQuotation(quotations, audience);
  const current = quotation?.currentVersion
    ? context.versionsById.get(quotation.currentVersion.toString()) ?? null
    : null;
  const previous = current?.previousVersion
    ? context.versionsById.get(current.previousVersion.toString()) ?? null
    : null;

  const progress = describeStage({ rfq, quotation, current, previous, audience, now });
  const base = audience === AUDIENCE.BUYER ? rfq.toBuyerJSON() : rfq.toSellerJSON();

  const first = current?.lines?.[0] ?? null;
  const conversation = context.conversations.get(rfq._id.toString());
  const activity = [rfq.updatedAt, quotation?.updatedAt, conversation?.lastMessageAt]
    .filter(Boolean)
    .map((value) => new Date(value).getTime());

  return {
    ...base,
    progress,
    /** The terms on the table, or null while nothing has been quoted. */
    latest: current
      ? {
          quotationId: quotation.id,
          quotationNumber: quotation.quotationNumber,
          authorType: current.authorType,
          kind: current.kind,
          version: current.version,
          unitPrice: first?.unitPrice ?? null,
          quantity: current.lines.reduce((sum, line) => sum + line.quantity, 0),
          lineCount: current.lines.length,
          grandTotal: current.totals?.grandTotal ?? null,
          validUntil: current.terms?.validUntil ?? null,
        }
      : null,
    counterparty:
      audience === AUDIENCE.BUYER
        ? { role: 'SUPPLIER', name: context.sellers.get(rfq.seller.toString()) ?? null }
        : { role: 'BUYER', name: null },
    unreadMessages: unreadFor(conversation, audience),
    orderId: quotation?.order?.toString() ?? null,
    lastActivityAt: activity.length ? new Date(Math.max(...activity)) : rfq.updatedAt,
  };
}

function ownerFilter(audience, ownerId) {
  return audience === AUDIENCE.BUYER
    ? { buyer: ownerId }
    : // A supplier never sees a buyer's unsent draft — as `listForSeller`.
      { seller: ownerId, status: { $ne: RFQ_STATUS.DRAFT } };
}

/* ========================================================================== *
 * Public — lists and counts
 * ========================================================================== */

/**
 * A page of described RFQs.
 *
 * Without a `view` this pages in the database exactly as the plain list does.
 * With one, the filter is a question about the DERIVED stage — "is it waiting
 * for me?" — which no stored field answers, so the most recent WINDOW requests
 * are described and filtered here. A procurement desk with more than five
 * hundred requests in flight is past what a filter chip is for; the plain list
 * still reaches every one of them.
 */
export async function listDescribed(audience, ownerId, { page = 1, limit = 20, status, view = 'all' } = {}) {
  const filter = ownerFilter(audience, ownerId);
  if (status) {
    // A supplier asking for drafts gets none: a buyer's unsent draft was never offered to them.
    if (audience === AUDIENCE.SELLER && status === RFQ_STATUS.DRAFT) return { items: [], total: 0, page, limit };
    filter.status = status;
  }
  const now = new Date();

  if (!view || view === 'all') {
    const [rfqs, total] = await Promise.all([
      RFQ.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit),
      RFQ.countDocuments(filter),
    ]);
    const context = await loadContext(rfqs, audience);
    return { items: rfqs.map((rfq) => describeRow(rfq, context, audience, now)), total, page, limit };
  }

  const rfqs = await RFQ.find(filter).sort({ createdAt: -1 }).limit(WINDOW);
  const context = await loadContext(rfqs, audience);
  const matching = rfqs
    .map((rfq) => describeRow(rfq, context, audience, now))
    .filter(BUCKETS[view] ?? BUCKETS.all);

  return {
    items: matching.slice((page - 1) * limit, page * limit),
    total: matching.length,
    page,
    limit,
  };
}

/**
 * How many requests fall in each filter — the chips' counts and the
 * navigation badges. Over the same window as a filtered list, so the number on
 * a chip is the number of rows it shows.
 */
export async function summarise(audience, ownerId) {
  const rfqs = await RFQ.find(ownerFilter(audience, ownerId)).sort({ createdAt: -1 }).limit(WINDOW);
  const context = await loadContext(rfqs, audience);
  const now = new Date();
  const rows = rfqs.map((rfq) => describeRow(rfq, context, audience, now));

  const counts = Object.fromEntries(VIEWS.map((view) => [view, rows.filter(BUCKETS[view]).length]));
  return { counts };
}

/* ========================================================================== *
 * Public — one thread
 * ========================================================================== */

/**
 * The whole conversation for one RFQ, oldest first.
 *
 * Built from the records themselves — the request, each question and answer,
 * every version in the chain, and the status moves that ended things — so the
 * timeline IS the history rather than a separate log that could drift from it.
 * The supplier opening a request is NOT an event here: that is the supplier's
 * own business, as `toBuyerJSON` already decides.
 */
function buildEvents(rfq, entries, order, audience) {
  const events = [];

  events.push({
    id: `rfq-${rfq.id}`,
    kind: 'REQUESTED',
    actor: 'BUYER',
    at: rfq.submittedAt ?? rfq.createdAt,
  });

  for (const entry of rfq.clarifications ?? []) {
    events.push({
      id: `q-${entry._id}`,
      kind: 'QUESTION',
      actor: entry.askedByType === 'SELLER' ? 'SUPPLIER' : 'BUYER',
      at: entry.askedAt,
      clarificationId: entry._id.toString(),
      text: entry.question,
      answered: Boolean(entry.answer),
    });
    if (entry.answer) {
      events.push({
        id: `a-${entry._id}`,
        kind: 'ANSWER',
        actor: entry.askedByType === 'SELLER' ? 'BUYER' : 'SUPPLIER',
        at: entry.answeredAt ?? entry.askedAt,
        text: entry.answer,
      });
    }
  }

  for (const { quotation, versions } of entries) {
    const draft = quotation.status === QUOTE_STATUS.DRAFT;

    versions.forEach((version, index) => {
      const previous = versions[index - 1] ?? null;
      const agreed = adoptsPrevious(version, previous);
      const kind =
        index === 0
          ? 'QUOTE'
          : agreed
            ? 'COUNTER_ACCEPTED'
            : version.kind === QUOTE_VERSION_KIND.FINAL
              ? 'FINAL'
              : 'COUNTER';
      events.push({
        id: `v-${version._id}`,
        kind,
        actor: version.authorType === QUOTE_AUTHOR.BUYER ? 'BUYER' : 'SUPPLIER',
        // A quotation drafted then sent reads as sent when it was sent.
        at: index === 0 && quotation.submittedAt ? quotation.submittedAt : version.createdAt,
        quotationId: quotation.id,
        quotationNumber: quotation.quotationNumber,
        draft,
        version: version.toJSONShape(),
      });
    });

    for (const move of quotation.statusHistory ?? []) {
      const actor = move.byType === 'BUYER' ? 'BUYER' : move.byType === 'SELLER' ? 'SUPPLIER' : 'SYSTEM';
      const kind = {
        [QUOTE_STATUS.ACCEPTED]: 'ACCEPTED',
        [QUOTE_STATUS.REJECTED]: 'REJECTED',
        [QUOTE_STATUS.WITHDRAWN]: 'QUOTE_WITHDRAWN',
        [QUOTE_STATUS.EXPIRED]: 'QUOTE_EXPIRED',
      }[move.status];
      if (!kind) continue;
      events.push({
        id: `qs-${quotation.id}-${move.status}`,
        kind,
        actor,
        at: move.at,
        quotationId: quotation.id,
        quotationNumber: quotation.quotationNumber,
        text: kind === 'REJECTED' ? quotation.rejectionReason : kind === 'QUOTE_WITHDRAWN' ? move.note : null,
      });
    }
  }

  for (const move of rfq.statusHistory ?? []) {
    const kind = {
      [RFQ_STATUS.WITHDRAWN]: 'WITHDRAWN',
      [RFQ_STATUS.REJECTED]: 'DECLINED',
      [RFQ_STATUS.EXPIRED]: 'EXPIRED',
    }[move.status];
    if (!kind) continue;
    events.push({
      id: `rs-${move.status}`,
      kind,
      actor: kind === 'WITHDRAWN' ? 'BUYER' : kind === 'DECLINED' ? 'SUPPLIER' : 'SYSTEM',
      at: move.at,
      text: kind === 'DECLINED' ? rfq.closeReason : null,
    });
  }

  if (order) {
    events.push({
      id: `o-${order._id}`,
      kind: 'ORDER_CREATED',
      actor: 'SYSTEM',
      at: order.createdAt,
      orderId: order._id.toString(),
      orderNumber: order.orderNumber,
    });
  }

  // A buyer never sees the supplier's unsent draft, nor anything about it.
  const visible = audience === AUDIENCE.BUYER ? events.filter((event) => !event.draft) : events;
  return visible.sort((a, b) => new Date(a.at) - new Date(b.at));
}

/**
 * The published wholesale terms of the products in a request — MOQ, unit and
 * volume tiers. The same public listing data the wholesale catalogue shows, so
 * a quotation can be read against the supplier's own published position.
 */
async function publishedTerms(rfq) {
  const ids = rfq.lines.map((line) => line.product);
  const products = await Product.find({ _id: { $in: ids } }).select('b2b').catch(() => []);
  return Object.fromEntries(
    products.map((product) => [
      product._id.toString(),
      {
        moq: product.b2b?.moq ?? null,
        moqUnit: product.b2b?.moqUnit ?? null,
        leadTimeDays: product.b2b?.leadTimeDays ?? null,
        tierPrices: (product.b2b?.tierPrices ?? []).map((tier) => ({
          minQuantity: tier.minQuantity,
          maxQuantity: tier.maxQuantity ?? null,
          unitPrice: tier.unitPrice,
        })),
      },
    ]),
  );
}

/**
 * One RFQ as a conversation, for the audience that owns it.
 *
 * `rfq` has already been loaded through the scoped `getForBuyer`/`getForSeller`,
 * so ownership is settled before this runs; the quotations are read with the
 * same owner clause regardless.
 */
export async function thread(rfq, audience, ownerId) {
  const scope = audience === AUDIENCE.BUYER ? { buyer: ownerId } : { seller: ownerId };
  const quotations = await Quotation.find({ rfq: rfq._id, ...scope }).sort({ createdAt: 1 });
  const visible = quotations.filter(
    (quotation) => audience === AUDIENCE.SELLER || quotation.status !== QUOTE_STATUS.DRAFT,
  );

  const entries = await Promise.all(
    visible.map(async (quotation) => ({
      quotation,
      versions: await QuotationVersion.find({ quotation: quotation._id }).sort({ version: 1 }),
    })),
  );

  const primary = primaryQuotation(visible, audience);
  const primaryEntry = entries.find((entry) => entry.quotation.id === primary?.id) ?? null;
  const current = primaryEntry?.versions.at(-1) ?? null;
  const previous = primaryEntry?.versions.at(-2) ?? null;

  const order = primary?.order ? await Order.findById(primary.order).select('orderNumber createdAt') : null;
  const seller =
    audience === AUDIENCE.BUYER ? await SellerProfile.findById(rfq.seller).select('businessName') : null;

  return {
    progress: describeStage({ rfq, quotation: primary, current, previous, audience }),
    primaryQuotationId: primary?.id ?? null,
    quotations: entries.map(({ quotation, versions }) => ({
      quotation: audience === AUDIENCE.BUYER ? quotation.toBuyerJSON() : quotation.toSellerJSON(),
      versions: versions.map((version) => version.toJSONShape()),
    })),
    events: buildEvents(rfq, entries, order, audience),
    counterparty:
      audience === AUDIENCE.BUYER
        ? { role: 'SUPPLIER', name: seller?.businessName ?? null }
        : { role: 'BUYER', name: null },
    order: order ? { id: order._id.toString(), orderNumber: order.orderNumber } : null,
    publishedTerms: await publishedTerms(rfq),
  };
}

export const rfqThreadService = Object.freeze({
  AUDIENCE,
  ATTENTION,
  VIEWS,
  describeStage,
  primaryQuotation,
  listDescribed,
  summarise,
  thread,
});

export default rfqThreadService;
