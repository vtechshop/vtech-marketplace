import SellerProfile from '../../models/SellerProfile.js';
import VendorPlatformFee from '../../models/VendorPlatformFee.js';
import logger from '../../config/logger.js';
import { SELLER_STATUS } from '../../constants/status.js';
import { FEATURES } from '../../constants/featureSwitches.js';
import { isFeatureEnabled } from '../featureSwitches.service.js';
import platformSettingsService from '../platformSettings.service.js';
import { FEE_STATE, computeFeeState } from './feeState.js';

/**
 * ==========================================================================
 *  PLATFORM FEE — selling access.
 * ==========================================================================
 *
 * Deliberately small, and importing nothing that imports the seller
 * visibility service, so that service can ask "who has lapsed" without a cycle.
 *
 * FAILURE BEHAVIOUR
 * -----------------
 *   - `lapsedSellerIds` (storefront listing) fails OPEN: if the fee cannot be
 *     read, nobody is hidden for it. Hiding every seller because a settings
 *     read failed is a worse outage than a lapsed seller staying visible for
 *     fifteen seconds.
 *   - `feeAccessFor` (used before a write: list a product, accept a quotation,
 *     pay) THROWS when it cannot read what it needs, so the write it guards is
 *     refused rather than let through. With the switch off nothing is refused.
 */

/** The state of one seller's fee now. `seller` may be a doc, or an id. */
export async function feeAccessFor(sellerOrId, { now = new Date(), fresh = false } = {}) {
  const enabled = await isFeatureEnabled(FEATURES.VENDOR_PLATFORM_FEE, { fresh });
  const seller =
    sellerOrId && typeof sellerOrId === 'object' && 'status' in sellerOrId
      ? sellerOrId
      : await SellerProfile.findById(sellerOrId).select('status approvedAt').lean();
  if (!seller) return computeFeeState({ enabled: false, seller: null, now });

  if (!enabled) return computeFeeState({ enabled: false, seller, now });

  const [settings, account] = await Promise.all([
    platformSettingsService.current({ fresh }),
    VendorPlatformFee.findOne({ seller: seller._id }).lean(),
  ]);
  return computeFeeState({ enabled: true, seller, account, settings, now });
}

/** True when the fee takes selling away from this seller now. */
export async function isSellerFeeLapsed(sellerOrId, options = {}) {
  const state = await feeAccessFor(sellerOrId, options);
  return state.state === FEE_STATE.LAPSED;
}

/**
 * Every APPROVED seller the fee has lapsed for. Empty while the switch is off.
 *
 * Walks every approved seller: their due dates depend on their own approval
 * date as well as their account, so it cannot be one query. The caller caches
 * the answer (`sellerVisibility.service.js`, 15 seconds).
 */
export async function lapsedSellerIds({ now = new Date() } = {}) {
  try {
    if (!(await isFeatureEnabled(FEATURES.VENDOR_PLATFORM_FEE))) return [];
    const settings = await platformSettingsService.current();
    const [sellers, accounts] = await Promise.all([
      SellerProfile.find({ status: SELLER_STATUS.APPROVED }).select('_id status approvedAt').lean(),
      VendorPlatformFee.find({}).select('seller paidThrough firstDueAt waivedUntil').lean(),
    ]);
    const bySeller = new Map(accounts.map((account) => [String(account.seller), account]));
    return sellers
      .filter(
        (seller) =>
          computeFeeState({
            enabled: true,
            seller,
            account: bySeller.get(String(seller._id)) ?? null,
            settings,
            now,
          }).state === FEE_STATE.LAPSED,
      )
      .map((seller) => seller._id);
  } catch (error) {
    logger.error('Could not resolve fee-lapsed sellers; none hidden for the fee', {
      message: error.message,
    });
    return [];
  }
}

export default Object.freeze({ feeAccessFor, isSellerFeeLapsed, lapsedSellerIds });
