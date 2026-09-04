/**
 * Phase G — B2B order fulfilment: Shipment, Dispute, and the operational
 * indexes the seller queue needs on Order.
 *
 * TWO UNIQUENESS RULES, EACH PREVENTING A SPECIFIC VISIBLE FAILURE
 * ----------------------------------------------------------------
 *
 *   one_shipment_per_key           unique { order, idempotencyKey }
 *     A double-clicked "Create shipment", or a retry after a dropped response,
 *     would otherwise put two dispatch notices in front of the buyer for one
 *     pallet. The application reads the key first, but two concurrent copies
 *     both read "not there" before either writes — the index is what decides.
 *
 *   one_live_dispute_per_order     unique { order }, partial over the LIVE states
 *     Two cases against one order means the supplier answers one of them and
 *     the buyer watches the other go quiet. Partial, because a resolved dispute
 *     legitimately leaves a row behind and a genuinely new problem with the
 *     same order must still be raisable later. A plain unique index would make
 *     the first dispute the only one an order could ever have.
 *
 * QUERY INDEXES
 * -------------
 * Built for queries that exist in `fulfillment.service.js`, not speculatively:
 *
 *   Order   { sellers, channel, status, createdAt }  the supplier's fulfilment
 *           queue — the hottest read in this phase, and the one that decides
 *           whether the dashboard is usable at a thousand orders.
 *   Shipment { order, createdAt }   the buyer's tracking view
 *            { seller, status, createdAt }  the supplier's consignment list
 *            { buyer, createdAt }   a buyer's shipment lookup without joining
 *   Dispute  { seller, status, createdAt }  the supplier's dispute inbox
 *            { buyer, createdAt }   the buyer's own cases
 *
 * Order is re-synced because Phase G ADDED an index to it. Its earlier indexes
 * are untouched; `syncIndexes` adds the new one without disturbing them.
 *
 * No TTL anywhere. A shipment and a dispute are commercial records — the first
 * thing anyone asks for in a chargeback or a claim is what was dispatched, when,
 * and what was said about it.
 */

export const name = '010-b2b-fulfillment-indexes';

export async function up({ logger }) {
  const { default: Shipment } = await import('../src/models/Shipment.js');
  const { default: Dispute } = await import('../src/models/Dispute.js');
  const { default: Order } = await import('../src/models/Order.js');

  for (const [label, Model] of [
    ['Shipment', Shipment],
    ['Dispute', Dispute],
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
