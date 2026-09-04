/**
 * Phase I — sponsored ads: SponsoredCampaign and AdEvent.
 *
 * ONE UNIQUENESS RULE, AND IT IS THE WHOLE PHASE
 * ----------------------------------------------
 *
 *   one_event_per_campaign_event_id   unique { campaign, eventId }
 *     Every charge inserts an AdEvent BEFORE it touches the budget, so a
 *     replayed click, a double-fired beacon, or two instances processing the
 *     same report cannot charge twice — the second insert is refused by the
 *     database rather than by an `if (alreadySeen)` that both copies would
 *     pass.
 *
 *     `eventId` is `<placementId>:<type>`, derived from the SIGNED placement
 *     token the server minted when it served the ad. A client cannot invent
 *     one, so it cannot forge a fresh id to slip past this index.
 *
 * QUERY INDEXES
 * -------------
 * Built for queries that exist in the services, not speculatively:
 *
 *   SponsoredCampaign
 *     { seller, status, createdAt }        the vendor's campaign list
 *     { status, channel, startAt, endAt, remainingBudget }
 *                                          THE serving query. Field order is
 *                                          deliberate: the two equalities
 *                                          narrow first, then the ranges, with
 *                                          remainingBudget last as the least
 *                                          selective.
 *     { product, status } / { category, status }
 *                                          resolving what targets a product or
 *                                          a category
 *     { status, submittedAt }              the moderation queue
 *
 *   AdEvent
 *     { campaign, type, at }               per-campaign reporting
 *     { product, type, at }                per-product reporting
 *     { seller, at }                       a seller's spend timeline
 *
 * No TTL anywhere. An ad event is what a seller was billed for; expiring the
 * events would destroy the answer to "why is my spend this figure?", which is
 * the only question anyone ever asks about them. It would also retire the
 * replay guard, so an old report could be processed and charged a second time.
 */

export const name = '012-sponsored-ads-indexes';

export async function up({ logger }) {
  const { default: SponsoredCampaign } = await import('../src/models/SponsoredCampaign.js');
  const { default: AdEvent } = await import('../src/models/AdEvent.js');

  for (const [label, Model] of [
    ['SponsoredCampaign', SponsoredCampaign],
    ['AdEvent', AdEvent],
  ]) {
    const dropped = await Model.syncIndexes();
    const built = await Model.collection.indexes();
    logger.info(`Indexes synced: ${label}`, {
      dropped: Array.isArray(dropped) ? dropped.length : 0,
      names: built.map((index) => index.name),
    });
  }
}
