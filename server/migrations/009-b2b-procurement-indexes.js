/**
 * Phase F — B2B procurement: RFQ, Quotation, QuotationVersion, Conversation,
 * Message, plus the uniqueness constraint that makes order conversion idempotent.
 *
 * FOUR UNIQUENESS RULES, EACH PREVENTING A SPECIFIC EXPENSIVE FAILURE
 * -------------------------------------------------------------------
 *
 *   one_version_number_per_quotation   unique { quotation, version }
 *     Two simultaneous counter-offers both compute "next = 3". Without this,
 *     one silently overwrites the other's terms and the losing party's offer
 *     vanishes from a history that is supposed to be evidence. With it, the
 *     database rejects the second write.
 *
 *   one_conversation_per_rfq           unique { rfq }, partial
 *     Two "Message supplier" clicks produce two threads and half the exchange
 *     goes missing from each. Partial, because a conversation opened from a
 *     quotation has no RFQ link and a plain unique index would collide every
 *     one of those nulls with every other.
 *
 *   one_order_per_quotation            unique { b2b.quotation }, partial, on ORDERS
 *     THE conversion guard. An accepted quotation submitted twice — a double
 *     click, a retry after a dropped response — cannot produce two orders,
 *     because the second insert is refused by the database rather than by a
 *     check someone has to remember to write. Partial, since every B2C order
 *     has no quotation.
 *
 *   rfqNumber / quotationNumber        unique
 *     These appear on documents people email each other. Two RFQs sharing a
 *     number is a support conversation nobody can resolve.
 *
 * QUERY INDEXES
 * -------------
 * Built for the queries that actually exist in the services, not speculatively:
 *
 *   { seller, status, createdAt }   the supplier's RFQ inbox — the hottest read
 *   { buyer, createdAt }            the buyer's own list
 *   { rfq, createdAt }              every quotation against one RFQ (compare)
 *   { participants.user, lastMessageAt }  the conversation inbox AND the access
 *                                   check, which are the same query
 *   { conversation, createdAt }     one thread's messages
 *   { status, expiresAt }           the expiry sweeps
 *
 * The Order model is re-synced here because Phase F ADDED indexes to it
 * (`one_order_per_quotation` and the B2B list index). Its earlier indexes are
 * unchanged; syncIndexes adds the new ones without touching those.
 */

export const name = '009-b2b-procurement-indexes';

export async function up({ logger }) {
  const { default: RFQ } = await import('../src/models/RFQ.js');
  const { default: Quotation } = await import('../src/models/Quotation.js');
  const { default: QuotationVersion } = await import('../src/models/QuotationVersion.js');
  const { default: Conversation } = await import('../src/models/Conversation.js');
  const { default: Message } = await import('../src/models/Message.js');
  const { default: Order } = await import('../src/models/Order.js');

  for (const [label, Model] of [
    ['RFQ', RFQ],
    ['Quotation', Quotation],
    ['QuotationVersion', QuotationVersion],
    ['Conversation', Conversation],
    ['Message', Message],
    ['Order', Order],
  ]) {
    const dropped = await Model.syncIndexes();
    const built = await Model.collection.indexes();
    logger.info(`Indexes synced: ${label}`, {
      dropped: Array.isArray(dropped) ? dropped.length : 0,
      names: built.map((index) => index.name),
    });
  }
}
