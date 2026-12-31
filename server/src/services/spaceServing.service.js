import mongoose from 'mongoose';
import SponsoredSpace from '../models/SponsoredSpace.js';
import SpaceBooking from '../models/SpaceBooking.js';
import Product from '../models/Product.js';
import productService from './product.service.js';
import sellerVisibilityService from './sellerVisibility.service.js';
import { periodOf } from './spaceAuction.service.js';
import { isFeatureEnabled } from './featureSwitches.service.js';
import { FEATURES } from '../constants/featureSwitches.js';
import {
  BOOKING_DISPLAY_STATUS,
  BOOKING_PAYMENT_STATUS,
  CHANNELS,
  SPACE_PLACEMENT,
} from '../constants/status.js';

/**
 * ==========================================================================
 *  SPACE SERVING — what actually appears in a sold placement. Person 2.
 * ==========================================================================
 *
 * The last step of the fixed-placement system, and the smallest. Everything
 * expensive was decided months earlier: who won, at what price, and whether the
 * creative may run. What is left at request time is one indexed lookup.
 *
 * NO AUCTION HAPPENS HERE, AND NOTHING IS CHARGED
 * -----------------------------------------------
 * There is no bid ranking, no budget check, no signed placement token and no
 * spend. A monthly placement was paid for in advance, so serving it costs
 * nothing and decides nothing — which is why this file is a fraction of the
 * size of the pay-per-click serving it replaces.
 *
 * FIVE CONDITIONS, ALL OF THEM REQUIRED
 * -------------------------------------
 *   paymentStatus === PAID          the placement was bought
 *   approvedContent exists          a moderator said yes to THIS creative
 *   displayStatus === LIVE          the lifecycle sweep started it
 *   periodStart <= now              its month has begun
 *   periodEnd > now                 and has not ended
 *
 * THE APPROVAL CONDITION IS THE SNAPSHOT, NOT THE STATUS, AND THAT MATTERS.
 * ------------------------------------------------------------------------
 * `approvalStatus` describes the WORKING COPY. A vendor revising a running
 * placement moves it to SUBMITTED, and a moderator declining that revision
 * moves it to REJECTED — in both cases the previously approved creative is
 * untouched and, by the promise the moderation step makes, keeps running.
 * Filtering on the status would mean a vendor could take their own live ad down
 * by starting an edit, and a moderator could take it down by declining one.
 *
 * `approvedContent` is null until the first approval and is only ever written
 * by an approval, so requiring it to exist is exactly "a moderator has said yes
 * to what is about to be shown" — which is the rule the status was standing in
 * for.
 *
 * The clock is re-checked alongside the status for the same reason the old
 * campaign serving re-checked it: a booking still marked LIVE whose month ended
 * an hour ago must not serve while waiting for the next sweep.
 *
 * ONLY `approvedContent` IS EVER READ
 * -----------------------------------
 * `content` is the vendor's working copy and may hold an unreviewed revision.
 * Reading it here would undo the whole moderation step — a vendor could get
 * bland creative approved and then edit it into whatever they liked. The draft
 * is not consulted anywhere in this file.
 *
 * THE PRODUCT IS RE-CHECKED AGAINST LIVE DATA
 * -------------------------------------------
 * A placement approved three weeks ago knows nothing about a listing
 * unpublished this morning. The same visibility filter the organic catalogue
 * uses decides, so a sponsored card can never show a product an ordinary query
 * would hide.
 */

/** The public shape of a space. Nothing commercial: no reserve, no bids. */
function publicSpace(space) {
  return {
    id: space._id.toString(),
    key: space.key,
    name: space.name,
    placement: space.placement,
    categoryId: space.category?.toString() ?? null,
  };
}

/**
 * The public shape of what runs in it.
 *
 * WHAT IS ABSENT IS THE POINT: no seller, no winning amount, no booking id, no
 * period, no approval history. A shopper is being shown an advertisement, and a
 * competitor reading the same response learns nothing about who bought the
 * space or what they paid.
 */
function publicPlacement(booking, product) {
  const approved = booking.approvedContent ?? {};

  return {
    headline: approved.headline ?? null,
    subtext: approved.subtext ?? null,
    imageUrl: approved.imageUrl ?? null,
    ctaUrl: approved.ctaUrl ?? null,
    // The ordinary public product DTO, channel-scoped — `toContractShape`
    // strips B2B configuration, so a sponsored card cannot leak a wholesale
    // price any more than a catalogue card can.
    product: product ? productService.toContractShape(product, { channel: CHANNELS.B2C }) : null,
    isSponsored: true,
  };
}

/**
 * Which spaces belong to this page, and what is running in each.
 *
 * Returns one entry per ACTIVE space, with `sponsored: null` where nothing
 * valid is booked. The caller renders the area or hides it; an empty month is
 * an ordinary state of affairs, not an error, and a space that simply did not
 * sell must render as nothing rather than as somebody else's advertisement.
 *
 * @param {'HOME'|'CATEGORY'} placement
 * @param {string} [categoryId]  required for CATEGORY, ignored for HOME
 */
export async function serveForPlacement({ placement, categoryId = null, now = new Date() } = {}) {
  // SaaS S2. Sponsor Ads switched off: no space is shown. Bookings, payments
  // and approved artwork are untouched, and show again when it is switched on.
  if (!(await isFeatureEnabled(FEATURES.SPONSOR_ADS))) return [];

  const spaceFilter = { placement, isActive: true };

  if (placement === SPACE_PLACEMENT.CATEGORY) {
    if (!categoryId || !mongoose.isValidObjectId(categoryId)) return [];
    spaceFilter.category = categoryId;
  } else {
    // A home space is not scoped to a category, and the model refuses one — so
    // this is belt and braces against a row written before that rule existed.
    spaceFilter.category = null;
  }

  const spaces = await SponsoredSpace.find(spaceFilter).sort({ createdAt: 1 });
  if (spaces.length === 0) return [];

  const period = periodOf(now);

  /**
   * THE serving query. Every one of the five conditions, stated here rather
   * than filtered afterwards, so an ineligible booking never leaves the
   * database. `booking_serving` covers the equalities.
   */
  const bookings = await SpaceBooking.find({
    space: { $in: spaces.map((space) => space._id) },
    period,
    paymentStatus: BOOKING_PAYMENT_STATUS.PAID,
    // The snapshot, not the status of the draft beside it. See the header.
    approvedContent: { $ne: null },
    displayStatus: BOOKING_DISPLAY_STATUS.LIVE,
    periodStart: { $lte: now },
    periodEnd: { $gt: now },
  });

  const bySpace = new Map(bookings.map((booking) => [booking.space.toString(), booking]));

  // --- Re-check the products against LIVE data ------------------------------
  const productIds = bookings
    .map((booking) => booking.approvedContent?.product)
    .filter(Boolean);

  const visibility = productService.buildVisibilityFilter({ channel: CHANNELS.B2C });

  const products =
    productIds.length > 0
      ? await Product.find({ ...visibility, _id: { $in: productIds } })
      : [];

  const productById = new Map(products.map((product) => [product._id.toString(), product]));
  // A seller whose annual platform fee has lapsed past grace is not shown.
  // The booking stays recorded and paid; nothing is refunded automatically.
  const hiddenSellers = new Set((await sellerVisibilityService.feeLapsedSellerIds()).map(String));

  return spaces.map((space) => {
    const booking = bySpace.get(space._id.toString());

    if (!booking) return { space: publicSpace(space), sponsored: null };
    if (booking.seller && hiddenSellers.has(String(booking.seller))) {
      return { space: publicSpace(space), sponsored: null };
    }

    const wantedProduct = booking.approvedContent?.product?.toString() ?? null;
    const product = wantedProduct ? (productById.get(wantedProduct) ?? null) : null;

    /**
     * The listing was unpublished, suspended or moved out of the channel since
     * approval. The placement simply does not run: nothing is logged as an
     * error, because this is an ordinary state of affairs, and showing a card
     * for an unavailable product would be worse than showing nothing.
     */
    if (wantedProduct && !product) {
      return { space: publicSpace(space), sponsored: null };
    }

    // A space that asks for a product and somehow has none serves nothing
    // either — the moderator approved something that no longer holds.
    if (space.contentSpec?.requiresProduct !== false && !product) {
      return { space: publicSpace(space), sponsored: null };
    }

    return { space: publicSpace(space), sponsored: publicPlacement(booking, product) };
  });
}

/** The home page's spaces. */
export function serveHome({ now = new Date() } = {}) {
  return serveForPlacement({ placement: SPACE_PLACEMENT.HOME, now });
}

/** One category page's spaces. Never another category's. */
export function serveCategory(categoryId, { now = new Date() } = {}) {
  return serveForPlacement({ placement: SPACE_PLACEMENT.CATEGORY, categoryId, now });
}

export const spaceServingService = Object.freeze({
  serveForPlacement,
  serveHome,
  serveCategory,
});

export default spaceServingService;
