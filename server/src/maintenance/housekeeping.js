import env from '../config/env.js';
import { registerDomainSubscribers } from '../domain/subscribers.js';
import settlementService from '../services/settlement.service.js';
import inventoryService from '../services/inventory.service.js';
import sponsorshipService from '../services/sponsorship.service.js';
import spaceAuctionService from '../services/spaceAuction.service.js';
import commissionService from '../services/commission.service.js';
import affiliateService from '../services/affiliate.service.js';

/**
 * ==========================================================================
 *  HOUSEKEEPING RUNNERS — one implementation, three callers
 * ==========================================================================
 *
 * Each function here is one pass of an existing, idempotent service sweep,
 * reported in one shape. They are called by:
 *
 *   - the in-process scheduler (`maintenance/index.js`), on a timer;
 *   - the scripts the Render crons run (`scripts/*-housekeeping.js`), which
 *     re-export these so a cron, a manual emergency run and the scheduler can
 *     never drift apart;
 *   - tests.
 *
 * SUBSCRIBERS FIRST. Every runner registers the domain event subscribers before
 * it does anything (`domain/subscribers.js`). A script never loads `app.js`, so
 * without this every event a cron run emitted — an auction won, a payment due,
 * a commission reversed — reached nobody. Registration is idempotent, so inside
 * the API, where `app.js` already registered them, it is a no-op.
 *
 * NO NEW BUSINESS LOGIC. Batch bounds, claims and transactions all belong to
 * the services; these only call them and count.
 */

export const HOUSEKEEPING_DEFAULT_LIMIT = 200;

/** Seller earnings past their hold window: HELD -> PAYABLE. */
export async function runSettlementRelease({ limit = 500, now = new Date() } = {}) {
  registerDomainSubscribers();
  const result = await settlementService.releaseDueEntries({ limit, now });
  return {
    action: 'SETTLEMENT_RELEASE',
    limit,
    released: result.released,
    amount: result.amount,
    withheld: result.withheld,
    examined: result.examined,
    at: new Date().toISOString(),
  };
}

/** Stock holds past their expiry, whichever channel placed them. */
export async function runReservationRelease({ limit = 100 } = {}) {
  registerDomainSubscribers();
  const result = await inventoryService.releaseExpired({ limit });
  return {
    action: 'RESERVATION_RELEASE',
    limit,
    released: result.released,
    examined: result.examined,
    at: new Date().toISOString(),
  };
}

/** Sponsored-ad campaigns: start what is due, then end what has elapsed. */
export async function runAdsHousekeeping({ limit = HOUSEKEEPING_DEFAULT_LIMIT } = {}) {
  registerDomainSubscribers();
  const activation = await sponsorshipService.activateDue({ limit });
  const expiry = await sponsorshipService.expireElapsed({ limit });
  return {
    action: 'SPONSORED_ADS_HOUSEKEEPING',
    limit,
    activated: activation.activated,
    activationExamined: activation.examined,
    ended: expiry.ended,
    expiryExamined: expiry.examined,
    at: new Date().toISOString(),
  };
}

/** Sponsored-space auctions and bookings: one full pass, in dependency order. */
export async function runAuctionHousekeeping({ limit = HOUSEKEEPING_DEFAULT_LIMIT, now = new Date() } = {}) {
  registerDomainSubscribers();
  const result = await spaceAuctionService.runHousekeeping({ limit, now });
  return {
    action: 'SPACE_AUCTION_HOUSEKEEPING',
    limit,
    generated: result.generated.created,
    generationSkipped: result.generated.existing,
    opened: result.opened.opened,
    // Auctions inside their last day this pass, each bidder reminded once
    // (the reminder is keyed per auction and bidder, so repeats add nothing).
    closingSoon: result.closingSoon.closingSoon,
    closed: result.closed.closed,
    awarded: result.awarded.awarded,
    unsold: result.awarded.unsold,
    paymentReminders: result.reminded.reminded,
    expiredUnpaid: result.expired.expired,
    reAwarded: result.expired.reAwarded,
    wentLive: result.display.started,
    retired: result.display.ended,
    at: new Date().toISOString(),
  };
}

/** Affiliate commissions past their return window: APPROVED -> PAYABLE. */
export async function runAffiliateHousekeeping({
  limit = HOUSEKEEPING_DEFAULT_LIMIT,
  holdDays = env.AFFILIATE_HOLD_DAYS,
} = {}) {
  registerDomainSubscribers();
  const promotion = await commissionService.promotePayable({ limit, holdDays });
  return {
    action: 'AFFILIATE_HOUSEKEEPING',
    limit,
    holdDays,
    promoted: promotion.promoted,
    // Due, but left APPROVED because the order's refund or cancellation could
    // not be confirmed as reversed first. Retried on the next run.
    withheld: promotion.withheld,
    examined: promotion.examined,
    at: new Date().toISOString(),
  };
}

/** Referrals whose attribution window has closed: ACTIVE -> EXPIRED. */
export async function runReferralExpiry({ limit = HOUSEKEEPING_DEFAULT_LIMIT } = {}) {
  registerDomainSubscribers();
  const result = await affiliateService.expireLapsedReferrals({ limit });
  return {
    action: 'REFERRAL_EXPIRY',
    limit,
    expired: result.expired,
    examined: result.examined,
    at: new Date().toISOString(),
  };
}

export default {
  runSettlementRelease,
  runReservationRelease,
  runAdsHousekeeping,
  runAuctionHousekeeping,
  runAffiliateHousekeeping,
  runReferralExpiry,
};
