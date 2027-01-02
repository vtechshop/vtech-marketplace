import mongoose from 'mongoose';
import Product from '../models/Product.js';
import SellerProfile from '../models/SellerProfile.js';
import ApiError from '../utils/ApiError.js';
import escapeRegex from '../utils/escapeRegex.js';
import sellerVisibilityService from './sellerVisibility.service.js';
import { DOMAIN_EVENTS, emit } from '../domain/events.js';
import { createStateMachine } from '../utils/stateMachine.js';
import { withTransaction } from '../utils/withTransaction.js';
import { recordAudit } from './auditLog.service.js';
import AuditLog, { AUDIT_ACTIONS } from '../models/AuditLog.js';
import categoryService from './category.service.js';
import productAiReview from './productAiReview.service.js';
import { PERMISSIONS } from '../constants/permissions.js';
import { systemActorCan, systemActorRole } from '../constants/systemActors.js';

/** What Mongoose reports when a guarded save (`doc.$where`) finds the document has moved on. */
const STALE_PRODUCT_WRITE = Object.freeze(['DocumentNotFoundError', 'VersionError']);
import {
  CHANNELS,
  CHANNEL_VALUES,
  INVENTORY_MODE,
  PRODUCT_STATUS,
  SELLER_STATUS,
} from '../constants/status.js';

/**
 * ==========================================================================
 *  THE PRODUCT SERVICE CONTRACT
 *
 *  The single sanctioned way to reach product data. PERSON 2 owns this file
 *  (vendor product management); PERSON 1 consumes it (customer, B2C and B2B
 *  buyer). Neither engineer queries the `products` collection directly from a
 *  feature module.
 *
 *  Full prose contract: docs/PRODUCT_SERVICE_CONTRACT.md
 *  Ownership map:       docs/MODULE_OWNERSHIP.md
 * ==========================================================================
 *
 * Why a service and not just the model
 * ------------------------------------
 * Two engineers building B2C and B2B in parallel against ONE product identity
 * (§8, §68.6-10) will otherwise each grow their own way of asking "what does
 * this product cost for this buyer?" and "may this buyer see it?". Two answers
 * to those questions is how a marketplace ends up quoting a retail price on a
 * wholesale order. Both questions are answered here, once.
 *
 * What is implemented in Phase 1, and what is not
 * -----------------------------------------------
 * The line is MUTATION:
 *
 *   IMPLEMENTED  pure logic + ownership-checked reads. These ARE the contract
 *                surface, both engineers need them from day one of Phase 2,
 *                and none of them is a business workflow.
 *
 *   DECLARED     every function that WRITES a product. PERSON 1 never writes one -
 *                every mutation here is PERSON 2's. Signature, preconditions,
 *                postconditions and audit obligations are fixed NOW so that filling
 *                a body in later cannot drift the read surface and the DTO, which
 *                is what PERSON 1 actually builds against. Until then the body
 *                throws. Writing them now would be implementing the catalog
 *                workflow, which Phase 1 excludes.
 *
 * A declared-but-unimplemented function throws ContractNotImplementedError,
 * never returns undefined, so a premature call fails loudly.
 */

/* ========================================================================== *
 * Types
 * ========================================================================== */

/**
 * @typedef {'B2C'|'B2B'} Channel
 * @typedef {'SHARED'|'SPLIT'} InventoryMode
 *
 * @typedef {object} PriceQuote
 * @property {Channel} channel        Which channel priced it
 * @property {number}  unitPrice      Minor units (paise). NEVER a float.
 * @property {number}  quantity
 * @property {number}  lineTotal      Minor units
 * @property {number}  taxRateBasisPoints
 * @property {string|null} tierApplied  e.g. '100-499', or null when no band matched
 *
 * @typedef {object} VisibilityFilter
 * A Mongoose filter object. Always spread into a query; never bypassed.
 */

export class ContractNotImplementedError extends Error {
  constructor(fn, phase, owner) {
    super(
      `productService.${fn}() is declared but not implemented. ` +
        `Scheduled for ${phase}, owned by ${owner}. See docs/PRODUCT_SERVICE_CONTRACT.md`,
    );
    this.name = 'ContractNotImplementedError';
    this.fn = fn;
    this.phase = phase;
    this.owner = owner;
  }
}

// ContractNotImplementedError stays exported: order.service.js uses the same
// shape for its Person 2 seams, and future declared-but-unbuilt functions will
// throw it again. Phase C implemented every product mutation, so the local
// helper that raised it here is gone.

/* ========================================================================== *
 * 0. The contract shape (DTO)
 * ========================================================================== */

/**
 * The stable, immutable projection of a product across a service boundary.
 *
 * Why this exists
 * ---------------
 * A Mongoose document is a live handle on a database row. Handing one to a
 * consumer leaks three things that are not part of this contract:
 *
 *   1. MUTABILITY. `product.b2b.wholesalePrice = 1` followed by `.save()`
 *      anywhere in Person 1's buyer-side code would write to Person 2's vendor
 *      catalog, straight through the boundary docs/MODULE_OWNERSHIP.md draws.
 *   2. INTERNALS. `$__`, `_doc`, `$set`, `populate`, `__v` are implementation,
 *      not interface. A consumer that reaches for them is coupled to Mongoose.
 *   3. LAZY BEHAVIOUR. Virtuals and populated refs resolve differently
 *      depending on how the document was loaded, so the shape a consumer sees
 *      varies by caller. A DTO is the same every time.
 *
 * The shape is deep-frozen, carries no Mongoose surface, and every field is a
 * primitive, a plain object or a frozen array. Money stays an integer number of
 * minor units; dates become ISO 8601 strings so nothing in the DTO is mutable
 * (a Date is not - `date.setTime()` mutates in place).
 *
 * `_id` is deliberately absent - `id` is a string. A consumer comparing ids
 * should never have to know about ObjectId.
 */

/** The locked field list. The contract test fails if this drifts. */
export const PRODUCT_DTO_FIELDS = Object.freeze([
  'id',
  'seller',
  'name',
  'slug',
  'brand',
  'sku',
  'productCode',
  'category',
  'subcategory',
  'description',
  'shortDescription',
  'features',
  'specifications',
  'warranty',
  'media',
  'channels',
  'b2c',
  'b2b',
  'inventoryMode',
  'status',
  'publishedAt',
  'archivedAt',
  'createdAt',
  'updatedAt',
]);

/** Mongoose surface that must never appear on a DTO. */
export const FORBIDDEN_DTO_KEYS = Object.freeze([
  '_id',
  '__v',
  '$__',
  '_doc',
  '$isNew',
  'save',
  'toObject',
  'toJSON',
  'populate',
  '$set',
  'validate',
  'deleteOne',
  'schema',
  'db',
  'collection',
  'modelName',
]);

/** Recursively freeze. Arrays and nested config objects included. */
function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

const idOf = (value) => {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  return (value._id ?? value).toString();
};

const isoOf = (value) => {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
};

/**
 * Convert a Mongoose sub-document (or an already-plain object) to plain data.
 * `toObject` is called only here, inside the service that owns the model.
 */
function plain(value) {
  if (value === null || value === undefined) return null;
  if (typeof value.toObject === 'function') return value.toObject({ depopulate: true });
  return value;
}

/**
 * Project the B2C configuration (§11). Every field of the frozen schema is
 * carried through - a DTO that silently drops a field is worse than no DTO.
 */
function b2cShape(config) {
  if (!config) return null;
  const c = plain(config);
  return {
    mrp: c.mrp ?? null,
    retailPrice: c.retailPrice ?? null,
    offerPrice: c.offerPrice ?? null,
    taxRateBasisPoints: c.taxRateBasisPoints ?? 0,
    minimumOrderQuantity: c.minimumOrderQuantity ?? 1,
    unit: c.unit ?? null,
    deliveryAvailable: c.deliveryAvailable ?? false,
    deliveryChargeMinor: c.deliveryChargeMinor ?? 0,
    freeDeliveryThresholdMinor: c.freeDeliveryThresholdMinor ?? null,
    estimatedDeliveryDays: c.estimatedDeliveryDays ?? null,
    serviceablePincodes: [...(c.serviceablePincodes ?? [])],
    serviceableLocations: [...(c.serviceableLocations ?? [])],
    packSize: c.packSize ?? 1,
    unitsPerPack: c.unitsPerPack ?? 1,
    packagingNotes: c.packagingNotes ?? null,
    returnAvailable: c.returnAvailable ?? false,
    replacementAvailable: c.replacementAvailable ?? false,
    refundAvailable: c.refundAvailable ?? false,
    returnWindowDays: c.returnWindowDays ?? 0,
    returnConditions: c.returnConditions ?? null,
    support: {
      contactName: c.support?.contactName ?? null,
      phone: c.support?.phone ?? null,
      email: c.support?.email ?? null,
      whatsapp: c.support?.whatsapp ?? null,
      businessHours: c.support?.businessHours ?? null,
    },
  };
}

/** Project the B2B configuration (§12). */
function b2bShape(config) {
  if (!config) return null;
  const c = plain(config);
  return {
    wholesalePrice: c.wholesalePrice ?? null,
    moq: c.moq ?? null,
    maxOrderQuantity: c.maxOrderQuantity ?? null,
    moqUnit: c.moqUnit ?? null,
    tierPrices: (c.tierPrices ?? []).map((tier) => ({
      minQuantity: tier.minQuantity,
      maxQuantity: tier.maxQuantity ?? null,
      unitPrice: tier.unitPrice,
    })),
    taxRateBasisPoints: c.taxRateBasisPoints ?? 0,
    leadTimeDays: c.leadTimeDays ?? null,
    readyStock: c.readyStock ?? false,
    madeToOrder: c.madeToOrder ?? false,
    productionCapacity: c.productionCapacity ?? null,
    monthlyCapacity: c.monthlyCapacity ?? null,
    wholesalePackaging: c.wholesalePackaging ?? null,
    packSize: c.packSize ?? null,
    cartonSize: c.cartonSize ?? null,
    unitsPerCarton: c.unitsPerCarton ?? null,
    customPackagingAvailable: c.customPackagingAvailable ?? false,
    sampleAvailable: c.sampleAvailable ?? false,
    samplePriceMinor: c.samplePriceMinor ?? null,
    sampleShippingMinor: c.sampleShippingMinor ?? null,
    sampleLeadTimeDays: c.sampleLeadTimeDays ?? null,
    deliveryLocations: [...(c.deliveryLocations ?? [])],
    deliveryTimeDays: c.deliveryTimeDays ?? null,
    shippingTerms: c.shippingTerms ?? null,
    minimumShippingQuantity: c.minimumShippingQuantity ?? null,
    advancePaymentRequired: c.advancePaymentRequired ?? false,
    advancePercentBasisPoints: c.advancePercentBasisPoints ?? 0,
    paymentTerms: c.paymentTerms ?? null,
    creditAvailable: c.creditAvailable ?? false,
    creditTerms: c.creditTerms ?? null,
    quoteAvailable: c.quoteAvailable ?? false,
    bulkInquiryEnabled: c.bulkInquiryEnabled ?? false,
    rfqEnabled: c.rfqEnabled ?? false,
    negotiationEnabled: c.negotiationEnabled ?? false,
    chatEnabled: c.chatEnabled ?? false,
    contact: {
      personName: c.contact?.personName ?? null,
      designation: c.contact?.designation ?? null,
      salesManager: c.contact?.salesManager ?? null,
      email: c.contact?.email ?? null,
      phone: c.contact?.phone ?? null,
      whatsapp: c.contact?.whatsapp ?? null,
      procurementContact: c.contact?.procurementContact ?? null,
      businessHours: c.contact?.businessHours ?? null,
    },
    terms: {
      quality: c.terms?.quality ?? null,
      delivery: c.terms?.delivery ?? null,
      payment: c.terms?.payment ?? null,
      packaging: c.terms?.packaging ?? null,
      cancellation: c.terms?.cancellation ?? null,
      notes: c.terms?.notes ?? null,
    },
  };
}

/**
 * Project a product to its contract shape.
 *
 * @param {object}  product            Mongoose document or an existing DTO
 * @param {object}  [options]
 * @param {Channel} [options.channel]  Scope to ONE channel. A retail buyer has
 *                                     no business seeing wholesale tier pricing,
 *                                     so buyer-facing reads pass this. Omit for
 *                                     the seller's own dashboard, which sees
 *                                     both configurations.
 * @returns {Readonly<object>} deep-frozen
 */
export function toContractShape(product, { channel = null } = {}) {
  if (!product) return null;
  if (channel) assertValidChannel(channel);

  const source = plain(product);
  const channels = [...(source.channels ?? [])];

  const includeB2C = !channel || channel === CHANNELS.B2C;
  const includeB2B = !channel || channel === CHANNELS.B2B;

  const dto = {
    id: idOf(source._id ?? source.id),
    seller: idOf(source.seller),

    name: source.name ?? null,
    slug: source.slug ?? null,
    brand: source.brand ?? null,
    sku: source.sku ?? null,
    productCode: source.productCode ?? null,

    category: idOf(source.category),
    subcategory: idOf(source.subcategory),

    description: source.description ?? null,
    shortDescription: source.shortDescription ?? null,
    features: [...(source.features ?? [])],
    specifications: (source.specifications ?? []).map((spec) => ({
      key: spec.key,
      value: spec.value,
      group: spec.group ?? null,
    })),
    warranty: source.warranty?.months
      ? {
          months: source.warranty.months,
          provider: source.warranty.provider ?? null,
          coverage: source.warranty.coverage ?? null,
        }
      : null,
    media: (source.media ?? []).map((asset) => ({
      url: asset.url,
      publicId: asset.publicId ?? null,
      kind: asset.kind,
      alt: asset.alt ?? null,
      position: asset.position ?? 0,
      visibility: asset.visibility ?? 'PUBLIC',
    })),

    channels,
    b2c: includeB2C ? b2cShape(source.b2c) : null,
    b2b: includeB2B ? b2bShape(source.b2b) : null,

    inventoryMode: source.inventoryMode ?? INVENTORY_MODE.SHARED,
    status: source.status ?? null,

    publishedAt: isoOf(source.publishedAt),
    archivedAt: isoOf(source.archivedAt),
    createdAt: isoOf(source.createdAt),
    updatedAt: isoOf(source.updatedAt),
  };

  return deepFreeze(dto);
}

/** Project a list. */
export function toContractShapeList(products, options = {}) {
  return (products ?? []).map((product) => toContractShape(product, options));
}

/** Is this value already a contract shape rather than a live document? */
export function isContractShape(value) {
  return Boolean(
    value &&
      typeof value === 'object' &&
      Object.isFrozen(value) &&
      typeof value.id === 'string' &&
      typeof value.save !== 'function',
  );
}

/* ========================================================================== *
 * 1. Status handling — the legal transitions (§67, risk R9)
 * ========================================================================== */

/**
 * Product lifecycle. Declared here rather than in a controller so both
 * engineers see the same edges.
 *
 * Note what is ABSENT: there is no DRAFT -> PUBLISHED edge. A product reaches
 * the marketplace only via PENDING_REVIEW -> APPROVED -> PUBLISHED, which is
 * what makes §4 and §68.17 true in code rather than in prose. Seller approval
 * does not appear here at all — the two approvals are independent (§68.16).
 */
export const productStateMachine = createStateMachine('Product', {
  [PRODUCT_STATUS.DRAFT]: [PRODUCT_STATUS.PENDING_REVIEW, PRODUCT_STATUS.ARCHIVED],
  [PRODUCT_STATUS.PENDING_REVIEW]: [
    PRODUCT_STATUS.APPROVED,
    PRODUCT_STATUS.REJECTED,
    PRODUCT_STATUS.DRAFT,
  ],
  [PRODUCT_STATUS.APPROVED]: [PRODUCT_STATUS.PUBLISHED, PRODUCT_STATUS.ARCHIVED],
  [PRODUCT_STATUS.PUBLISHED]: [
    PRODUCT_STATUS.SUSPENDED,
    PRODUCT_STATUS.ARCHIVED,
    PRODUCT_STATUS.DRAFT,
  ],
  [PRODUCT_STATUS.REJECTED]: [PRODUCT_STATUS.DRAFT, PRODUCT_STATUS.ARCHIVED],
  /**
   * SUSPENDED -> PUBLISHED is the platform team's reinstatement only (admin-only
   * in transitionStatus). SUSPENDED -> DRAFT is the seller correcting the
   * listing: it happens only as part of an edit (`returnToDraftIfLive`), and the
   * corrected draft must be submitted and reviewed again before it is sold.
   */
  [PRODUCT_STATUS.SUSPENDED]: [
    PRODUCT_STATUS.PUBLISHED,
    PRODUCT_STATUS.ARCHIVED,
    PRODUCT_STATUS.DRAFT,
  ],
  [PRODUCT_STATUS.ARCHIVED]: [],
});

/** Statuses at which a product is buyable. The ONLY definition of "live". */
export const SELLABLE_STATUSES = Object.freeze([PRODUCT_STATUS.PUBLISHED]);

export function isSellable(product) {
  return SELLABLE_STATUSES.includes(product?.status);
}

/* ========================================================================== *
 * 2. Seller ownership rules (§33, §58, §68.14-15)
 * ========================================================================== */

/**
 * The ownership rule, in one place.
 *
 * `middleware/sellerContext.js` enforces this at the HTTP boundary. This is the
 * same rule for service-to-service calls, which do not pass through middleware
 * — Person 1's RFQ, quote and B2B checkout flows load products this way.
 *
 * Throws 404, never 403: confirming that a product exists but belongs to
 * someone else lets a competitor enumerate a catalogue (§33).
 *
 * @param {object} product
 * @param {string|mongoose.Types.ObjectId} sellerId
 */
export function assertOwnership(product, sellerId) {
  if (!product) throw ApiError.notFound('Product not found');
  if (!sellerId) throw ApiError.internal('assertOwnership called without a sellerId');

  const owner = product.seller?._id ?? product.seller;
  if (!owner || owner.toString() !== sellerId.toString()) {
    throw ApiError.notFound('Product not found');
  }
  return product;
}

export function isOwnedBy(product, sellerId) {
  const owner = product?.seller?._id ?? product?.seller;
  return Boolean(owner && sellerId && owner.toString() === sellerId.toString());
}

/* ========================================================================== *
 * 3. Channel configuration (§5, §10)
 * ========================================================================== */

export function assertValidChannel(channel) {
  if (!CHANNEL_VALUES.includes(channel)) {
    throw ApiError.badRequest(`Unknown selling channel: ${channel}`);
  }
  return channel;
}

/** Is this listing offered in the given channel? */
export function isInChannel(product, channel) {
  assertValidChannel(channel);
  return Boolean(product?.channels?.includes(channel));
}

/**
 * The channel's configuration sub-document, or null.
 *
 * Use this rather than reaching for `product.b2b` directly: it keeps the field
 * names in one place, so a future rename is one edit rather than a repo-wide
 * grep through both engineers' modules.
 */
export function getChannelConfig(product, channel) {
  assertValidChannel(channel);
  if (!isInChannel(product, channel)) return null;
  return channel === CHANNELS.B2C ? (product.b2c ?? null) : (product.b2b ?? null);
}

/** Throws if the product is not configured for the channel (§13). */
export function assertChannelConfigured(product, channel) {
  const config = getChannelConfig(product, channel);
  if (!config) {
    throw ApiError.badRequest(
      `This product is not available for ${channel === CHANNELS.B2C ? 'retail' : 'wholesale'}`,
    );
  }
  return config;
}

/** B2C configuration accessor (§11). */
export function getB2CConfig(product) {
  return getChannelConfig(product, CHANNELS.B2C);
}

/** B2B configuration accessor (§12). */
export function getB2BConfig(product) {
  return getChannelConfig(product, CHANNELS.B2B);
}

/** Are RFQs enabled on this listing? Gates Person 1's buyer RFQ entry points (§21). */
export function isRfqEnabled(product) {
  const config = getB2BConfig(product);
  return Boolean(config?.rfqEnabled && isSellable(product));
}

/** Is buyer↔seller chat enabled? Gates Person 1's buyer chat CTA (§21). */
export function isChatEnabled(product) {
  const config = getB2BConfig(product);
  return Boolean(config?.chatEnabled && isSellable(product));
}

/** Is price negotiation permitted? Gates negotiation on both sides (§40). */
export function isNegotiationEnabled(product) {
  const config = getB2BConfig(product);
  return Boolean(config?.negotiationEnabled && isSellable(product));
}

/* ========================================================================== *
 * 4. Product visibility — enforced server-side (§14, §68.42)
 * ========================================================================== */

/**
 * Build the marketplace visibility filter.
 *
 * THE RULE (§14): a B2C buyer must never receive a B2B-only listing and vice
 * versa. §68.42 forbids expressing that as a frontend filter. Every buyer-facing
 * query — catalog browse, search, RFQ product picker, chat product reference —
 * spreads this filter, so the rule is enforced in exactly one place.
 *
 *   const filter = { ...buildVisibilityFilter({ channel: 'B2B' }), category };
 *   await Product.find(filter);
 *
 * @param {object}  options
 * @param {Channel} options.channel        Required. The audience's channel.
 * @param {string|mongoose.Types.ObjectId} [options.sellerId]  Scope to one seller's store
 * @param {boolean} [options.includeUnpublished=false]  SELLER DASHBOARD ONLY — never
 *                                                      for a buyer-facing query
 * @returns {VisibilityFilter}
 */
/**
 * The BUYER-FACING visibility filter.
 *
 * `buildVisibilityFilter` narrows by channel and product status. This adds the
 * thing it cannot know synchronously: whether the SELLER is still allowed to be
 * sold from. A seller suspended for fraud kept every published listing on the
 * storefront until this existed.
 *
 * Async, and therefore separate — `buildVisibilityFilter` is called from a
 * dozen synchronous places (a seller's own dashboard, internal checks) that
 * neither need nor want the seller exclusion. Every storefront path uses THIS
 * one; see docs/HARDENING.md and the header of search.service.js.
 */
export async function buildBuyerVisibilityFilter({ channel } = {}) {
  const filter = buildVisibilityFilter({ channel });
  const hidden = await sellerVisibilityService.hiddenSellerIds();

  // Only when there is something to exclude — an empty `$nin` is a pointless
  // clause on the platform's hottest query.
  if (hidden.length > 0) filter.seller = { $nin: hidden };

  return filter;
}

export function buildVisibilityFilter({ channel, sellerId, includeUnpublished = false } = {}) {
  assertValidChannel(channel);

  const filter = { channels: channel };

  if (!includeUnpublished) {
    filter.status = { $in: SELLABLE_STATUSES };
  }
  if (sellerId) {
    filter.seller = sellerId;
  }

  return filter;
}

/**
 * Would this product be visible to a buyer in this channel? The single-document
 * counterpart of `buildVisibilityFilter`, for after-the-fact checks — a chat
 * message referencing a product, an RFQ naming one.
 */
export function isVisibleTo(product, channel) {
  return isInChannel(product, channel) && isSellable(product);
}

/**
 * Guard for a buyer-facing fetch. Throws 404 — not 403 — when the product
 * exists but is not offered in the caller's channel, so the other marketplace's
 * catalogue cannot be probed.
 */
export function assertVisibleTo(product, channel) {
  if (!product || !isVisibleTo(product, channel)) {
    throw ApiError.notFound('Product not found');
  }
  return product;
}

/* ========================================================================== *
 * 5. Pricing interaction boundary (§11, §12, §68.9-13)
 * ========================================================================== */

/**
 * Resolve what one unit costs, in the given channel, at the given quantity.
 *
 * BOUNDARY — read this before using it:
 *
 *   This service owns the LIST price of a product: the retail/offer price for
 *   B2C, and the MOQ-and-tier-resolved price for B2B. That is all.
 *
 *   It does NOT own, and must never compute:
 *     - taxes payable          (tax service, Phase 7)
 *     - shipping charges       (shipping service, Phase 8)
 *     - order totals           (order services)
 *     - commission             (commission engine - Person 2)
 *     - settlement or payout   (Person 2)
 *     - negotiated prices      (quotation service - TWO-SIDED, see
 *                               docs/MODULE_OWNERSHIP.md)
 *
 *   A NEGOTIATED price always beats this one. Once a quote is accepted, the
 *   agreed unit price on the QuotationVersion is authoritative and this
 *   function must not be consulted again for that order (§39, §40). The agreed
 *   price is snapshotted onto the order line at acceptance; nothing re-derives
 *   it. Person 1 owns buyer-side acceptance; Person 2 owns seller-side issue.
 *
 * All money is integer minor units (paise). Returns no floats.
 *
 * @param {object}  product
 * @param {object}  options
 * @param {Channel} options.channel
 * @param {number}  [options.quantity=1]  Required and meaningful for B2B
 * @returns {PriceQuote}
 */
export function resolveUnitPrice(product, { channel, quantity = 1 } = {}) {
  assertValidChannel(channel);
  const config = assertChannelConfigured(product, channel);

  if (!Number.isInteger(quantity) || quantity < 1) {
    throw ApiError.badRequest('Quantity must be a positive whole number');
  }

  if (channel === CHANNELS.B2C) {
    // The offer price is what a retail customer actually pays when set;
    // otherwise the retail price. MRP is a display comparison only.
    const unitPrice = config.offerPrice ?? config.retailPrice;
    return {
      channel,
      unitPrice,
      quantity,
      lineTotal: unitPrice * quantity,
      taxRateBasisPoints: config.taxRateBasisPoints ?? 0,
      tierApplied: null,
    };
  }

  // B2B: MOQ is a hard precondition, and the band is resolved server-side.
  assertMeetsMoq(product, quantity);

  // resolveTierBand, not the model's resolveTierPrice method: this must work on
  // a DTO as well as a document, and a DTO carries no Mongoose methods. The
  // contract test asserts the two never disagree.
  const band = resolveTierBand(config, quantity);
  const unitPrice = band ? band.unitPrice : config.wholesalePrice;

  return {
    channel,
    unitPrice,
    quantity,
    lineTotal: unitPrice * quantity,
    taxRateBasisPoints: config.taxRateBasisPoints ?? 0,
    tierApplied: band ? `${band.minQuantity}-${band.maxQuantity ?? '+'}` : null,
  };
}

/**
 * Which tier band applies at this quantity? Pure: works on a document's
 * sub-document and on a DTO's plain object alike.
 *
 * This mirrors `Product.prototype.resolveTierPrice`. The duplication is
 * deliberate and constrained: the Product schema is FROZEN, so the instance
 * method cannot be removed, and a DTO cannot carry it. The contract test
 * asserts both paths agree across the full quantity range, so they cannot
 * drift silently. If you change one, change the other in the same commit.
 *
 * @param {object} b2bConfig  b2b sub-document or DTO section
 * @param {number} quantity
 * @returns {object|null} the matching band, or null when none matches
 */
export function resolveTierBand(b2bConfig, quantity) {
  if (!b2bConfig) return null;
  return (
    (b2bConfig.tierPrices ?? []).find(
      (tier) =>
        quantity >= tier.minQuantity && (tier.maxQuantity == null || quantity <= tier.maxQuantity),
    ) ?? null
  );
}

/** MOQ precondition, server-side (§68.12). Throws a 400 naming the minimum. */
export function assertMeetsMoq(product, quantity) {
  const config = assertChannelConfigured(product, CHANNELS.B2B);

  if (!Number.isInteger(quantity) || quantity < 1) {
    throw ApiError.badRequest('Quantity must be a positive whole number');
  }
  if (quantity < config.moq) {
    throw ApiError.badRequest(
      `Minimum order quantity for this product is ${config.moq} ${config.moqUnit ?? 'units'}`,
      { errors: [{ field: 'quantity', message: `Minimum is ${config.moq}` }] },
    );
  }
  if (config.maxOrderQuantity != null && quantity > config.maxOrderQuantity) {
    throw ApiError.badRequest(
      `Maximum order quantity for this product is ${config.maxOrderQuantity}`,
      { errors: [{ field: 'quantity', message: `Maximum is ${config.maxOrderQuantity}` }] },
    );
  }
  return true;
}

/**
 * Full precondition check before a line may enter a cart, RFQ or order.
 * Composes visibility, channel configuration and MOQ.
 */
export function assertOrderable(product, { channel, quantity = 1 } = {}) {
  assertVisibleTo(product, channel);
  assertChannelConfigured(product, channel);
  if (channel === CHANNELS.B2B) assertMeetsMoq(product, quantity);
  return true;
}

/* ========================================================================== *
 * 6. Inventory interaction boundary (§43, §68.11, §68.22-23)
 * ========================================================================== */

/**
 * BOUNDARY — the product service does NOT know stock levels.
 *
 * Product owns the inventory MODE (a catalog decision: does this listing draw
 * from one pool or two?). The Inventory collection owns the COUNTS, and
 * `inventoryService` — PERSON 2 (vendor inventory) — owns every reservation,
 * decrement and release, inside `withTransaction`.
 *
 * Nothing here may read or write a stock number. Person 1's B2C and B2B
 * checkout flows call inventoryService directly for availability; they do not
 * ask this service, and never compute availability themselves (§68.11, §68.14).
 *
 * @returns {InventoryMode}
 */
export function getInventoryMode(product) {
  return product?.inventoryMode ?? INVENTORY_MODE.SHARED;
}

/** Do the two channels draw from one stock pool? Decides which bucket to hold. */
export function usesSharedInventory(product) {
  return getInventoryMode(product) === INVENTORY_MODE.SHARED;
}

/* ========================================================================== *
 * 7. Retrieval
 * ========================================================================== */

/**
 * Load one product for the SELLER who owns it, as a DTO.
 *
 * Ownership is asserted here, so a caller cannot forget. Returns the full
 * contract shape (both channel configurations) because a seller looking at
 * their own listing is entitled to see everything they configured.
 *
 * Needs to MUTATE it? Use getDocumentForSeller - and only from inside the
 * catalog service that owns writes.
 *
 * @param {string} productId
 * @param {string} sellerId  From req.sellerId - never from the request body
 * @returns {Promise<Readonly<object>>} contract shape
 */
export async function getForSeller(productId, sellerId) {
  const product = await getDocumentForSeller(productId, sellerId);
  return toContractShape(product);
}

/**
 * INTERNAL. The live Mongoose document, for the service that owns writes.
 *
 * Named to be obvious at the call site: if you are reading `getDocumentForSeller`
 * in a controller or anywhere in Person 1's buyer-side code, that is the bug.
 * Every consumer outside Person 2's catalog service takes a DTO. Ownership is
 * still asserted.
 *
 * @returns {Promise<import('mongoose').Document>}
 */
export async function getDocumentForSeller(productId, sellerId) {
  if (!mongoose.isValidObjectId(productId)) throw ApiError.notFound('Product not found');
  const product = await Product.findById(productId);
  return assertOwnership(product, sellerId);
}

/**
 * Load one product for a BUYER in a channel, as a DTO.
 *
 * Applies visibility, so an unpublished or wrong-channel listing is
 * indistinguishable from a missing one. The DTO is SCOPED to the caller's
 * channel: a retail buyer receives `b2b: null`, because wholesale tier pricing
 * and payment terms are not theirs to read.
 *
 * @returns {Promise<Readonly<object>>} contract shape, channel-scoped
 */
export async function getForBuyer(productId, { channel } = {}) {
  assertValidChannel(channel);
  if (!mongoose.isValidObjectId(productId)) throw ApiError.notFound('Product not found');
  const product = await Product.findById(productId);
  assertVisibleTo(product, channel);

  /**
   * The seller must still be allowed to sell.
   *
   * 404, not 403, and checked AFTER product visibility so the two are
   * indistinguishable — a buyer learns nothing about why a listing is gone,
   * which is the established convention and stops the detail page becoming an
   * oracle for "which sellers are suspended".
   */
  if (!(await sellerVisibilityService.isSellerSellable(product.seller))) {
    throw ApiError.notFound('Product not found');
  }

  return toContractShape(product, { channel });
}

/**
 * Paginated listing, returning DTOs.
 *
 * `channel` is required. Pass `includeUnpublished` ONLY for a seller's own
 * dashboard - it also decides the projection:
 *
 *   includeUnpublished: false  -> buyer-facing, DTOs scoped to `channel`
 *   includeUnpublished: true   -> seller dashboard, full DTOs (both configs)
 *
 * @returns {Promise<{items: Readonly<object>[], total: number, page: number, limit: number}>}
 */
export async function list({
  channel,
  sellerId,
  includeUnpublished = false,
  category,
  search,
  page = 1,
  limit = 20,
} = {}) {
  const filter = buildVisibilityFilter({ channel, sellerId, includeUnpublished });
  if (category) filter.category = category;
  if (search) {
    const safe = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [
      { name: { $regex: safe, $options: 'i' } },
      { sku: { $regex: safe, $options: 'i' } },
      { brand: { $regex: safe, $options: 'i' } },
    ];
  }

  const [docs, total] = await Promise.all([
    Product.find(filter)
      .sort({ updatedAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Product.countDocuments(filter),
  ]);

  // A seller sees their own full configuration; a buyer sees only their channel.
  const items = toContractShapeList(docs, includeUnpublished ? {} : { channel });

  return { items, total, page, limit };
}

/* ========================================================================== *
 * 8. MUTATIONS — declared, not implemented
 *
 * Everything below writes a product, so every one of them is Person 2's - Person 1
 * never writes a product. The signatures and obligations are locked now so that
 * implementing a body cannot drift the read surface and the DTO, which is what
 * Person 1 builds against. Person 2 uses the same reads; locking them serves both.
 * ========================================================================== */

/* -------------------------------------------------------------------------- *
 * Shared preconditions
 * -------------------------------------------------------------------------- */

/** The seller must exist, be APPROVED, and own the channels they are using. */
async function assertSellerMayList(sellerId, channels = []) {
  const seller = await SellerProfile.findById(sellerId);
  if (!seller) throw ApiError.forbidden('Seller not found');

  if (seller.status !== SELLER_STATUS.APPROVED) {
    throw ApiError.forbidden(
      `Your seller account is ${seller.status} and cannot list products yet`,
    );
  }

  for (const channel of channels) {
    if (!seller.sellingChannels.includes(channel)) {
      throw ApiError.badRequest(
        `Your account is not enabled for ${channel === CHANNELS.B2C ? 'retail' : 'wholesale'} selling. Update your selling channels first.`,
      );
    }
  }

  return seller;
}

/** Only a DRAFT-ish product may be edited freely. */
function assertEditable(product) {
  if (product.status === PRODUCT_STATUS.ARCHIVED) {
    throw ApiError.badRequest('An archived product cannot be edited');
  }
  if (product.status === PRODUCT_STATUS.PENDING_REVIEW) {
    throw ApiError.badRequest(
      'This product is under review. Withdraw it to DRAFT before editing.',
    );
  }
  // SUSPENDED is editable: the edit takes it to DRAFT (`returnToDraftIfLive`),
  // so the platform team can no longer reinstate it unreviewed.
  return product;
}

/** Statuses an edit takes back to DRAFT. */
const RETURNS_TO_DRAFT_ON_EDIT = Object.freeze([
  PRODUCT_STATUS.PUBLISHED,
  PRODUCT_STATUS.APPROVED,
  PRODUCT_STATUS.SUSPENDED,
]);

/**
 * A reviewed product that is edited must be reviewed again.
 *
 * Otherwise a seller could pass review with a modest description and then
 * rewrite the listing afterwards, which is the loophole §4 exists to close.
 *
 * A SUSPENDED product goes the same way: the seller's correction lands in a
 * DRAFT, never on the suspended listing the platform team could reinstate as
 * it stands. Nothing here moves a product towards buyers.
 *
 * The save that follows applies only if the product is STILL in the status it
 * was read in (`$where`), so an administrator suspending or reinstating it
 * meanwhile is not silently overwritten — the edit gets a 409 instead.
 *
 * @returns {string|null} the status it left, or null when it stays as it was
 */
function returnToDraftIfLive(product) {
  if (!RETURNS_TO_DRAFT_ON_EDIT.includes(product.status)) return null;
  const previous = product.status;
  // The new edge is checked against the table; PUBLISHED/APPROVED keep the
  // edit-demotion they always had (APPROVED -> DRAFT is not a table edge).
  if (previous === PRODUCT_STATUS.SUSPENDED) productStateMachine.assertTransition(previous, PRODUCT_STATUS.DRAFT);
  product.status = PRODUCT_STATUS.DRAFT;
  product.publishedAt = null;
  product.$where = { status: previous };
  return previous;
}

/** Save a seller's edit; a status changed underneath it is a conflict. */
async function saveEdit(product) {
  try {
    await product.save();
  } catch (error) {
    if (STALE_PRODUCT_WRITE.includes(error?.name)) {
      throw ApiError.conflict('This product changed while the request was being handled. Reload it and try again.');
    }
    throw error;
  }
}

/**
 * A suspended listing corrected by its seller: its own audit row, beside the
 * edit's, so the status change is findable as one. The PRODUCT_SUSPENDED row
 * (who, when, why) is never touched — audit rows are append-only.
 */
async function auditSuspendedCorrection(product, sellerId, req) {
  await recordAudit({
    req,
    actor: req?.auth?.userId,
    seller: sellerId,
    action: AUDIT_ACTIONS.PRODUCT_UPDATED,
    resourceType: 'Product',
    resourceId: product._id,
    before: { status: PRODUCT_STATUS.SUSPENDED },
    after: { status: PRODUCT_STATUS.DRAFT },
    message: 'Suspended listing corrected by the seller; returned to draft. It must be submitted and reviewed again.',
  });
}

/** The edit's audit message for the status it left. */
function draftMessage(from, what) {
  if (!from) return undefined;
  return from === PRODUCT_STATUS.SUSPENDED
    ? `Suspended listing corrected (${what}); returned to draft for review`
    : `Returned to draft for re-review after ${what}`;
}

/**
 * The latest suspension of a product — reason and time — from its
 * PRODUCT_SUSPENDED audit row. What the seller is shown about why it was
 * taken down; who did it is not included.
 */
export async function latestSuspension(productId) {
  const row = await AuditLog.findOne({
    resourceType: 'Product',
    resourceId: productId,
    action: AUDIT_ACTIONS.PRODUCT_SUSPENDED,
  })
    .sort({ createdAt: -1, _id: -1 })
    .select('message createdAt')
    .lean();
  return row ? { reason: row.message ?? null, at: row.createdAt } : null;
}

/** Fields a seller may set directly. Status is deliberately absent. */
const COMMON_EDITABLE = Object.freeze([
  'name',
  'brand',
  'productCode',
  'description',
  'shortDescription',
  'features',
  'specifications',
  'warranty',
  'inventoryMode',
]);

/* -------------------------------------------------------------------------- *
 * Mutations
 * -------------------------------------------------------------------------- */

/**
 * Create a product in DRAFT.
 *
 * Preconditions
 *   - seller is APPROVED
 *   - every requested channel is enabled on the SellerProfile (§5)
 *   - each requested channel carries a complete configuration (§13)
 * Postconditions
 *   - status = DRAFT, never PUBLISHED
 *   - AuditLog PRODUCT_CREATED
 *
 * @returns {Promise<Readonly<object>>} contract shape
 */
export async function create(input, sellerId, { req } = {}) {
  const channels = input.channels ?? [CHANNELS.B2C];

  await assertSellerMayList(sellerId, channels);
  const category = await categoryService.assertAssignable(input.category);

  const doc = {
    ...input,
    seller: sellerId,
    channels,
    // A product ALWAYS starts as a draft. There is no argument that skips this.
    status: PRODUCT_STATUS.DRAFT,
    publishedAt: null,
    slug: input.slug ?? slugFromName(input.name),
  };

  // Inherit the category default only when the seller did not state a rate.
  if (doc.b2c && doc.b2c.taxRateBasisPoints === undefined) {
    doc.b2c.taxRateBasisPoints = category.defaultTaxRateBasisPoints;
  }
  if (doc.b2b && doc.b2b.taxRateBasisPoints === undefined) {
    doc.b2b.taxRateBasisPoints = category.defaultTaxRateBasisPoints;
  }

  let product;
  try {
    product = await Product.create(doc);
  } catch (error) {
    if (error?.code === 11000) {
      throw ApiError.conflict('You already have a product with this SKU', {
        errors: [{ field: 'sku', message: 'Already used by one of your products' }],
      });
    }
    throw error;
  }

  // Give the product an inventory record immediately, at zero. A product with
  // no record is a seller who has not set stock yet - never "unlimited".
  // Imported lazily to keep the product/inventory dependency one-directional.
  const { default: inventoryService } = await import('./inventory.service.js');
  await inventoryService.ensureFor(product._id).catch(() => {});

  await recordAudit({
    req,
    actor: req?.auth?.userId,
    seller: sellerId,
    action: AUDIT_ACTIONS.PRODUCT_CREATED,
    resourceType: 'Product',
    resourceId: product._id,
    after: { name: product.name, sku: product.sku, channels: product.channels },
  });

  return toContractShape(product);
}

/** Fallback slug when the seller did not supply one. */
function slugFromName(name) {
  return String(name ?? '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 160);
}

/**
 * Update common (channel-agnostic) product data.
 *
 * Channel configuration does NOT go through here — that is `configureChannel`,
 * so a price change is always attributable to one channel in the audit trail.
 */
export async function update(productId, patch, sellerId, { req } = {}) {
  const product = await getDocumentForSeller(productId, sellerId);
  assertEditable(product);

  const before = toContractShape(product);

  for (const field of COMMON_EDITABLE) {
    if (patch[field] !== undefined) product[field] = patch[field];
  }

  if (patch.category !== undefined) {
    await categoryService.assertAssignable(patch.category);
    product.category = patch.category;
  }
  if (patch.subcategory !== undefined) {
    if (patch.subcategory) await categoryService.assertAssignable(patch.subcategory);
    product.subcategory = patch.subcategory || null;
  }

  const leftStatus = returnToDraftIfLive(product);
  await saveEdit(product);

  await recordAudit({
    req,
    actor: req?.auth?.userId,
    seller: sellerId,
    action: AUDIT_ACTIONS.PRODUCT_UPDATED,
    resourceType: 'Product',
    resourceId: product._id,
    before,
    after: toContractShape(product),
    message: draftMessage(leftStatus, 'edit'),
  });
  if (leftStatus === PRODUCT_STATUS.SUSPENDED) await auditSuspendedCorrection(product, sellerId, req);

  return toContractShape(product);
}

/* -------------------------------------------------------------------------- *
 * Media
 * -------------------------------------------------------------------------- */

/**
 * May this seller change this product's images right now?
 *
 * Called BEFORE anything is sent to storage, so a refused request uploads
 * nothing. Ownership and the edit rule are the same two every other edit
 * passes: `getDocumentForSeller`, then `assertEditable`.
 */
export async function assertMediaEditable(productId, sellerId) {
  assertEditable(await getDocumentForSeller(productId, sellerId));
}

/**
 * Attach an already-stored image to a product.
 *
 * An image is part of the listing a reviewer approved, so changing one is an
 * edit like any other: refused while the product is under review or archived,
 * and a live product goes back to DRAFT for re-review. Without that, a seller
 * could pass review with one picture and swap in another afterwards.
 *
 * The product is loaded again here rather than trusted from the earlier check:
 * the upload took time, and the product may have been submitted meanwhile. If
 * this throws, the caller owns removing the asset it just stored.
 *
 * @param {object} asset  `{ url, publicId, bytes }` as storage returned it
 */
export async function addMedia(productId, asset, sellerId, { alt, position, req } = {}) {
  const product = await getDocumentForSeller(productId, sellerId);
  assertEditable(product);

  product.media.push({
    url: asset.url,
    publicId: asset.publicId,
    kind: 'IMAGE',
    alt: alt ?? product.name,
    position: position ?? product.media.length,
    visibility: 'PUBLIC',
  });

  const leftStatus = returnToDraftIfLive(product);
  await saveEdit(product);

  await recordAudit({
    req,
    actor: req?.auth?.userId,
    seller: sellerId,
    action: AUDIT_ACTIONS.ATTACHMENT_UPLOADED,
    resourceType: 'Product',
    resourceId: product._id,
    after: { publicId: asset.publicId, bytes: asset.bytes },
    message: draftMessage(leftStatus, 'image change'),
  });
  if (leftStatus === PRODUCT_STATUS.SUSPENDED) await auditSuspendedCorrection(product, sellerId, req);

  return toContractShape(product);
}

/**
 * Detach an image from a product. The same rule as `addMedia`.
 *
 * Only the reference is removed here; the caller removes the stored asset
 * afterwards, once nothing points at it.
 */
export async function removeMedia(productId, publicId, sellerId, { req } = {}) {
  const product = await getDocumentForSeller(productId, sellerId);
  assertEditable(product);

  const index = product.media.findIndex((asset) => asset.publicId === publicId);
  if (index === -1) throw ApiError.notFound('Image not found on this product');

  product.media.splice(index, 1);

  const leftStatus = returnToDraftIfLive(product);
  await saveEdit(product);

  await recordAudit({
    req,
    actor: req?.auth?.userId,
    seller: sellerId,
    action: AUDIT_ACTIONS.PRODUCT_UPDATED,
    resourceType: 'Product',
    resourceId: product._id,
    before: { publicId },
    message: leftStatus
      ? (leftStatus === PRODUCT_STATUS.SUSPENDED
        ? draftMessage(leftStatus, 'image removed')
        : 'Image removed; returned to draft for re-review')
      : 'Image removed',
  });
  if (leftStatus === PRODUCT_STATUS.SUSPENDED) await auditSuspendedCorrection(product, sellerId, req);

  return toContractShape(product);
}

/**
 * Add, remove or replace a channel configuration.
 *
 * THE INVARIANT THIS FUNCTION PROTECTS (§68.9-10): writing the B2C
 * configuration must never read, touch or invalidate the B2B configuration, or
 * the reverse. Person 2 owns both, so this is not a boundary between engineers
 * — it is a boundary between two commercial agreements that share a document.
 * A retail repricing must not silently move a wholesale price a buyer is
 * quoting against.
 *
 * @param {string} productId
 * @param {'B2C'|'B2B'} channel
 * @param {object|null} config   null removes the channel
 */
export async function configureChannel(productId, channel, config, sellerId, { req } = {}) {
  assertValidChannel(channel);

  const product = await getDocumentForSeller(productId, sellerId);
  assertEditable(product);

  const key = channel === CHANNELS.B2C ? 'b2c' : 'b2b';
  const otherKey = key === 'b2c' ? 'b2b' : 'b2c';

  // Snapshot the OTHER channel before touching anything, so the assertion
  // below can prove it was not disturbed.
  const untouchedBefore = JSON.stringify(product[otherKey] ?? null);
  const before = toContractShape(product);

  if (config === null) {
    if (!product.channels.includes(channel)) {
      throw ApiError.badRequest(`This product is not offered in ${channel}`);
    }
    if (product.channels.length === 1) {
      throw ApiError.badRequest(
        'A product must remain in at least one selling channel. Archive it instead.',
      );
    }
    product.channels = product.channels.filter((entry) => entry !== channel);
    product[key] = undefined;
  } else {
    await assertSellerMayList(sellerId, [channel]);
    if (!product.channels.includes(channel)) product.channels.push(channel);
    product[key] = config;
  }

  const leftStatus = returnToDraftIfLive(product);
  await saveEdit(product);

  // The other channel's configuration must be byte-identical. The schema does
  // not enforce this; nothing but discipline would, so it is asserted.
  if (JSON.stringify(product[otherKey] ?? null) !== untouchedBefore) {
    throw ApiError.internal(
      `configureChannel(${channel}) altered the ${otherKey} configuration`,
    );
  }

  await recordAudit({
    req,
    actor: req?.auth?.userId,
    seller: sellerId,
    action: AUDIT_ACTIONS.PRODUCT_CHANNEL_CHANGED,
    resourceType: 'Product',
    resourceId: product._id,
    before,
    after: toContractShape(product),
    message: draftMessage(leftStatus, 'channel change'),
  });
  if (leftStatus === PRODUCT_STATUS.SUSPENDED) await auditSuspendedCorrection(product, sellerId, req);

  return toContractShape(product);
}

/** Convenience wrapper for configureChannel(product, 'B2C', ...) (§11). */
export async function setB2CConfig(productId, config, sellerId, options = {}) {
  return configureChannel(productId, CHANNELS.B2C, config, sellerId, options);
}

/** Convenience wrapper for configureChannel(product, 'B2B', ...) (§12). */
export async function setB2BConfig(productId, config, sellerId, options = {}) {
  return configureChannel(productId, CHANNELS.B2B, config, sellerId, options);
}

/**
 * Move a product through its lifecycle.
 *
 * The transition table is consulted BEFORE anything is written, so there is no
 * path from a controller to an arbitrary status (master spec rule 10).
 *
 * `actorRole` decides which edges are permitted. A seller may submit, withdraw,
 * unpublish and archive their own; only an admin may approve, reject or
 * publish. A seller who calls this with 'APPROVED' is refused by the guard
 * below, not merely by the route's permission check.
 */
export async function transitionStatus(
  productId,
  nextStatus,
  { sellerId, adminUserId, systemActor, note, req, session, afterCommit } = {},
) {
  /**
   * Phase 3.5. A SYSTEM actor (`constants/systemActors.js`) may act with the
   * permissions it carries — recognised by identity, so nothing from a request
   * can pose as one. Only one holding PRODUCT_APPROVE is treated as the
   * platform team here; anything else passed as a system actor is refused.
   */
  if (systemActor !== undefined && !systemActorCan(systemActor, PERMISSIONS.PRODUCT_APPROVE)) {
    throw ApiError.forbidden('This actor may not change a product’s status');
  }
  const isAdmin = Boolean(adminUserId) || systemActor !== undefined;

  const product = isAdmin
    ? await Product.findById(productId).session(session ?? null)
    : await getDocumentForSeller(productId, sellerId);

  if (!product) throw ApiError.notFound('Product not found');

  const ADMIN_ONLY = [
    PRODUCT_STATUS.APPROVED,
    PRODUCT_STATUS.REJECTED,
    PRODUCT_STATUS.PUBLISHED,
    PRODUCT_STATUS.SUSPENDED,
  ];

  if (!isAdmin && ADMIN_ONLY.includes(nextStatus)) {
    // A seller can never move their own product into a state that puts it in
    // front of buyers (§4, §68.16).
    throw ApiError.forbidden('Only the platform team can approve or publish a product');
  }

  /**
   * A suspended listing reaches DRAFT only through a correction (an edit), not
   * by asking for the status. Archiving it stays open to the seller.
   */
  if (
    !isAdmin
    && product.status === PRODUCT_STATUS.SUSPENDED
    && nextStatus === PRODUCT_STATUS.DRAFT
  ) {
    throw ApiError.badRequest(
      'This listing was suspended by the platform team. Edit it to correct the problem — saving a change returns it to draft — and then submit it for review.',
      { errors: [{ field: 'status', message: 'CORRECT_BY_EDITING' }] },
    );
  }

  productStateMachine.assertTransition(product.status, nextStatus);

  const previous = product.status;
  product.status = nextStatus;
  if (nextStatus === PRODUCT_STATUS.PUBLISHED) product.publishedAt = new Date();
  if (nextStatus === PRODUCT_STATUS.ARCHIVED) product.archivedAt = new Date();
  if (nextStatus === PRODUCT_STATUS.DRAFT) product.publishedAt = null;

  /**
   * The write applies only if the product is STILL in the status this
   * transition was checked from. Without it, two decisions racing — an
   * administrator and the auto-approver, two administrators, a seller
   * withdrawing — could each read the same status and the later save would
   * silently overwrite the earlier one. The loser gets a conflict instead.
   * (The same guard quotations and RFQs use.)
   */
  product.$where = { status: previous };
  try {
    await product.save({ session: session ?? undefined });
  } catch (error) {
    if (STALE_PRODUCT_WRITE.includes(error?.name)) {
      throw ApiError.conflict('This product changed while the request was being handled. Reload it and try again.');
    }
    throw error;
  }

  const ACTION_BY_STATUS = {
    [PRODUCT_STATUS.PENDING_REVIEW]: AUDIT_ACTIONS.PRODUCT_SUBMITTED,
    [PRODUCT_STATUS.APPROVED]: AUDIT_ACTIONS.PRODUCT_APPROVED,
    [PRODUCT_STATUS.REJECTED]: AUDIT_ACTIONS.PRODUCT_REJECTED,
    [PRODUCT_STATUS.PUBLISHED]: AUDIT_ACTIONS.PRODUCT_PUBLISHED,
    [PRODUCT_STATUS.ARCHIVED]: AUDIT_ACTIONS.PRODUCT_ARCHIVED,
    [PRODUCT_STATUS.SUSPENDED]: AUDIT_ACTIONS.PRODUCT_SUSPENDED,
  };
  // Back on sale after a suspension is a reinstatement, not a first publication.
  const reinstated = previous === PRODUCT_STATUS.SUSPENDED && nextStatus === PRODUCT_STATUS.PUBLISHED;

  await recordAudit({
    req,
    // A system actor is recorded the system way: no user, and its name as the role.
    actor: systemActor ? null : (adminUserId ?? req?.auth?.userId),
    ...(systemActor ? { actorRoles: [systemActorRole(systemActor)] } : {}),
    seller: product.seller,
    action: reinstated
      ? AUDIT_ACTIONS.PRODUCT_REINSTATED
      : (ACTION_BY_STATUS[nextStatus] ?? AUDIT_ACTIONS.PRODUCT_UPDATED),
    resourceType: 'Product',
    resourceId: product._id,
    before: { status: previous },
    after: { status: nextStatus },
    message: note ?? undefined,
    session,
  });

  /**
   * After the commit. Only the three transitions a seller needs to hear about;
   * a draft moving to PENDING_REVIEW is their own action and needs no telling.
   */
  const NOTIFIABLE = {
    [PRODUCT_STATUS.PUBLISHED]: DOMAIN_EVENTS.PRODUCT_APPROVED,
    [PRODUCT_STATUS.REJECTED]: DOMAIN_EVENTS.PRODUCT_REJECTED,
    [PRODUCT_STATUS.SUSPENDED]: DOMAIN_EVENTS.PRODUCT_SUSPENDED,
  };

  // "Approved" would be the wrong thing to tell a seller whose listing was reinstated.
  const event = reinstated ? DOMAIN_EVENTS.PRODUCT_REINSTATED : NOTIFIABLE[nextStatus];
  if (event) {
    const send = () => emit(event, { productId: product._id, reason: note });
    // Inside a transaction the seller is told only once it has committed: an
    // "approved" message for a decision that was rolled back would be false.
    if (Array.isArray(afterCommit)) afterCommit.push(send);
    else await send();
  }

  return toContractShape(product);
}

/**
 * Seller submits for review: DRAFT -> PENDING_REVIEW.
 *
 * Runs the §13 completeness checks first. The Product schema already refuses a
 * declared channel with no configuration, so what is added here is the
 * business-readiness the schema cannot express: a listing needs a name, a
 * category, at least one image, and a price in every channel it claims.
 */
export async function submitForApproval(productId, sellerId, { req } = {}) {
  const product = await getDocumentForSeller(productId, sellerId);
  await assertSellerMayList(sellerId, product.channels);

  const problems = validateForSubmission(product);
  if (problems.length > 0) {
    throw ApiError.validation('This product is not ready to submit', problems);
  }

  const submitted = await transitionStatus(productId, PRODUCT_STATUS.PENDING_REVIEW, { sellerId, req });

  // An ADVISORY AI review for the administrator, when one is configured. It
  // never throws and never changes the product; the response is unchanged.
  const review = await productAiReview.enqueueReview(productId, { req });

  // No review will run (none configured, or it could not be queued): the
  // product waits for an administrator from now, so they are told now.
  if (!review) await emit(DOMAIN_EVENTS.PRODUCT_HELD_FOR_REVIEW, { productId: String(productId), reviewId: null });

  return submitted;
}

/** Business-readiness checks (§13). Returns a field-keyed problem list. */
export function validateForSubmission(product) {
  const problems = [];

  if (!product.name?.trim()) problems.push({ field: 'name', message: 'Add a product name' });
  if (!product.category) problems.push({ field: 'category', message: 'Choose a category' });
  if (!product.description?.trim()) {
    problems.push({ field: 'description', message: 'Add a description' });
  }
  if (!(product.media ?? []).some((asset) => asset.kind === 'IMAGE')) {
    problems.push({ field: 'media', message: 'Add at least one product image' });
  }

  if (product.channels.includes(CHANNELS.B2C)) {
    if (!product.b2c?.retailPrice) {
      problems.push({ field: 'b2c.retailPrice', message: 'Set a retail price' });
    }
    if (!product.b2c?.mrp) {
      problems.push({ field: 'b2c.mrp', message: 'Set an MRP' });
    }
  }

  if (product.channels.includes(CHANNELS.B2B)) {
    if (!product.b2b?.wholesalePrice) {
      problems.push({ field: 'b2b.wholesalePrice', message: 'Set a wholesale price' });
    }
    if (!product.b2b?.moq) {
      problems.push({ field: 'b2b.moq', message: 'Set a minimum order quantity' });
    }
  }

  return problems;
}

/**
 * Admin decision on a submitted product.
 *
 * APPROVED moves straight on to PUBLISHED in the same call: an approved but
 * unpublished product is a state with no meaning to anyone, and leaving the
 * publish step to a second click is how catalogues end up with products that
 * passed review months ago and were never shown.
 *
 * Requires PRODUCT_APPROVE, which the permission matrix grants only to ADMIN —
 * VENDOR does not hold it, and a test asserts that.
 */
/**
 * THE approval: PENDING_REVIEW → APPROVED → PUBLISHED, through the state
 * machine and its audit rows, inside the caller's transaction (`session`).
 * Both ways a product is approved come through here — an administrator's
 * decision (`reviewProduct`) and Phase 3.5's AI auto-approval (with the
 * AI_AUTO_APPROVE system actor) — so there is one publishing path, not two.
 *
 * Notifications are pushed to `afterCommit`; the caller sends them once the
 * transaction has committed.
 */
export async function approveAndPublish(productId, { adminUserId, systemActor, note, req, session, afterCommit } = {}) {
  if (!adminUserId && !systemActorCan(systemActor, PERMISSIONS.PRODUCT_APPROVE)) {
    throw ApiError.forbidden('Only the platform team can approve or publish a product');
  }
  const actor = { adminUserId, systemActor, note, req, session, afterCommit };
  await transitionStatus(productId, PRODUCT_STATUS.APPROVED, actor);
  return transitionStatus(productId, PRODUCT_STATUS.PUBLISHED, actor);
}

export async function reviewProduct(
  productId,
  { decision, reviewNote },
  adminUserId,
  { req } = {},
) {
  if (!mongoose.isValidObjectId(productId)) throw ApiError.notFound('Product not found');

  const product = await Product.findById(productId);
  if (!product) throw ApiError.notFound('Product not found');

  if (product.status !== PRODUCT_STATUS.PENDING_REVIEW) {
    throw ApiError.badRequest(
      `This product is ${product.status} and is not awaiting review`,
    );
  }

  if (decision === 'APPROVED') {
    const { published, afterCommit } = await withTransaction(async (session) => {
      const pending = [];
      const result = await approveAndPublish(productId, { adminUserId, note: reviewNote, req, session, afterCommit: pending });
      return { published: result, afterCommit: pending };
    }, { label: 'approveProduct' });
    for (const send of afterCommit) await send();
    return published;
  }

  if (decision === 'REJECTED') {
    return transitionStatus(productId, PRODUCT_STATUS.REJECTED, {
      adminUserId,
      note: reviewNote,
      req,
    });
  }

  if (decision === 'CHANGES_REQUIRED') {
    // Back to the seller's hands, with the note attached to the audit entry.
    return transitionStatus(productId, PRODUCT_STATUS.DRAFT, {
      adminUserId,
      note: reviewNote,
      req,
    });
  }

  throw ApiError.badRequest('Decision must be APPROVED, REJECTED or CHANGES_REQUIRED');
}

/** Admin queue: everything awaiting a decision, oldest first. */
export async function listPendingReview({ page = 1, limit = 20 } = {}) {
  const filter = { status: PRODUCT_STATUS.PENDING_REVIEW };

  const [docs, total] = await Promise.all([
    Product.find(filter)
      .sort({ updatedAt: 1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('seller', 'businessName sellerType status'),
    Product.countDocuments(filter),
  ]);

  return { items: docs, total, page, limit };
}

/* ========================================================================== *
 * Admin — every listing, and taking ONE down (Task 5)
 * ========================================================================== */

/**
 * Every product, across sellers, for the platform team: paginated, searchable
 * by name, SKU, brand or the seller's business name, and filterable by status,
 * channel and seller. Newest change first. Read only.
 */
export async function listForAdmin({ page = 1, limit = 20, q, status, channel, sellerId } = {}) {
  const filter = {};
  if (status) filter.status = status;
  if (channel) filter.channels = channel;
  if (sellerId) filter.seller = sellerId;

  const term = q?.trim();
  if (term) {
    const pattern = new RegExp(escapeRegex(term), 'i');
    const sellers = await SellerProfile.find({ businessName: pattern }).select('_id').limit(200).lean();
    filter.$or = [
      { name: pattern },
      { sku: pattern },
      { brand: pattern },
      ...(sellers.length > 0 ? [{ seller: { $in: sellers.map((entry) => entry._id) } }] : []),
    ];
  }

  const [docs, total] = await Promise.all([
    Product.find(filter)
      .sort({ updatedAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('seller', 'businessName sellerType status sellingChannels'),
    Product.countDocuments(filter),
  ]);

  return { items: docs, total, page, limit };
}

/**
 * Whether a suspended listing may go back on sale NOW, by the rules that put it
 * there: the seller is still approved and still enabled for every channel the
 * listing is in, and the listing is still complete (the checks a submission
 * passes). Its content is the content that was reviewed — any edit by the
 * seller takes it out of SUSPENDED to DRAFT (`returnToDraftIfLive`), so a
 * listing still SUSPENDED is unchanged since. Returns the reasons it may not.
 */
export function reinstatementProblemsFor(product, seller) {
  const problems = [];

  if (!seller) {
    problems.push({ field: 'seller', message: 'The seller no longer exists.' });
  } else {
    if (seller.status !== SELLER_STATUS.APPROVED) {
      problems.push({
        field: 'seller',
        message: `The seller's account is ${seller.status}. Reinstate the seller before this listing.`,
      });
    }
    for (const channel of product.channels ?? []) {
      if (!(seller.sellingChannels ?? []).includes(channel)) {
        problems.push({
          field: 'channels',
          message: `The seller is no longer enabled for ${channel === CHANNELS.B2C ? 'retail' : 'wholesale'} selling.`,
        });
      }
    }
  }

  return [...problems, ...validateForSubmission(product)];
}

/** The same, reading the seller as it stands now. */
async function reinstatementProblems(product) {
  const seller = await SellerProfile.findById(product.seller).select('status sellingChannels').lean();
  return reinstatementProblemsFor(product, seller);
}

/**
 * Take ONE live listing down: PUBLISHED -> SUSPENDED, with the reason the
 * seller is told. The seller's account is not touched — that is SELLER_SUSPEND.
 *
 * Through `transitionStatus`, the one place a status moves: the state machine
 * decides what may be suspended, only an administrator may, the write is
 * conditional on the status it was checked from (a race gets a 409), and it is
 * audited (PRODUCT_SUSPENDED, with the reason) and notified to the seller.
 *
 * Already SUSPENDED: nothing is written, audited or sent again (`changed: false`).
 * Anything other than PUBLISHED: refused — only a live listing can be taken down.
 */
export async function suspendByAdmin(productId, { adminUserId, reason, req } = {}) {
  if (!adminUserId) throw ApiError.forbidden('Only the platform team can suspend a product');
  if (!mongoose.isValidObjectId(productId)) throw ApiError.notFound('Product not found');

  const product = await Product.findById(productId).select('status');
  if (!product) throw ApiError.notFound('Product not found');

  if (product.status === PRODUCT_STATUS.SUSPENDED) {
    return { product: toContractShape(await Product.findById(productId)), changed: false };
  }
  if (product.status !== PRODUCT_STATUS.PUBLISHED) {
    throw ApiError.conflict(
      `This product is ${product.status}. Only a live (published) listing can be suspended.`,
      { errors: [{ field: 'status', message: 'NOT_PUBLISHED' }] },
    );
  }

  /**
   * The status and its PRODUCT_SUSPENDED row commit together, or neither does.
   * That row is the record AI auto-approval reads to send a once-suspended
   * listing to a person (`productAiAutoApprove` PREVIOUSLY_SUSPENDED); outside
   * a transaction a failed audit write is only logged, which would leave a
   * suspension with no record of it. The seller is told after the commit.
   */
  const { suspended, afterCommit } = await withTransaction(async (session) => {
    const pending = [];
    const result = await transitionStatus(productId, PRODUCT_STATUS.SUSPENDED, {
      adminUserId,
      note: reason,
      req,
      session,
      afterCommit: pending,
    });
    return { suspended: result, afterCommit: pending };
  }, { label: 'suspendProduct' });
  for (const send of afterCommit) await send();
  return { product: suspended, changed: true };
}

/**
 * Put a suspended listing back on sale: SUSPENDED -> PUBLISHED, only if
 * `reinstatementProblems` finds nothing. It is published exactly as it was
 * reviewed; nothing about its approval, the seller's verification or the AI
 * review is bypassed — a listing that never passed them was never PUBLISHED,
 * and so was never SUSPENDED.
 *
 * Already PUBLISHED: nothing changes (`changed: false`). Anything other than
 * SUSPENDED — rejected, draft, archived — is refused: they were not taken down,
 * and publishing them would skip review.
 */
export async function reinstateByAdmin(productId, { adminUserId, note, req } = {}) {
  if (!adminUserId) throw ApiError.forbidden('Only the platform team can reinstate a product');
  if (!mongoose.isValidObjectId(productId)) throw ApiError.notFound('Product not found');

  const product = await Product.findById(productId);
  if (!product) throw ApiError.notFound('Product not found');

  if (product.status === PRODUCT_STATUS.PUBLISHED) {
    return { product: toContractShape(product), changed: false };
  }
  if (product.status !== PRODUCT_STATUS.SUSPENDED) {
    throw ApiError.conflict(
      `This product is ${product.status}. Only a suspended listing can be reinstated.`,
      { errors: [{ field: 'status', message: 'NOT_SUSPENDED' }] },
    );
  }

  const problems = await reinstatementProblems(product);
  if (problems.length > 0) {
    throw ApiError.conflict(
      `This listing cannot be reinstated yet: ${problems.map((problem) => problem.message).join(' ')}`,
      { errors: problems },
    );
  }

  const reinstated = await transitionStatus(productId, PRODUCT_STATUS.PUBLISHED, {
    adminUserId,
    note,
    req,
  });
  return { product: reinstated, changed: true };
}

/* ========================================================================== *
 * Namespace export
 * ========================================================================== */

export const productService = Object.freeze({
  // status
  productStateMachine,
  SELLABLE_STATUSES,
  isSellable,
  // ownership
  assertOwnership,
  isOwnedBy,
  // channels
  assertValidChannel,
  isInChannel,
  getChannelConfig,
  assertChannelConfigured,
  getB2CConfig,
  getB2BConfig,
  isRfqEnabled,
  isChatEnabled,
  isNegotiationEnabled,
  // visibility
  buildVisibilityFilter,
  // Phase M. The storefront's filter — channel, status, AND seller sellability.
  buildBuyerVisibilityFilter,
  isVisibleTo,
  assertVisibleTo,
  // pricing
  resolveUnitPrice,
  resolveTierBand,
  assertMeetsMoq,
  assertOrderable,
  // inventory boundary
  getInventoryMode,
  usesSharedInventory,
  // contract shape (DTO)
  toContractShape,
  toContractShapeList,
  isContractShape,
  PRODUCT_DTO_FIELDS,
  FORBIDDEN_DTO_KEYS,
  // retrieval
  getForSeller,
  getDocumentForSeller,
  getForBuyer,
  list,
  // mutations (declared)
  create,
  update,
  configureChannel,
  setB2CConfig,
  setB2BConfig,
  assertMediaEditable,
  addMedia,
  removeMedia,
  transitionStatus,
  submitForApproval,
  reviewProduct,
  approveAndPublish,
  validateForSubmission,
  listPendingReview,
  // Admin: every listing, and one taken down / put back (Task 5).
  listForAdmin,
  suspendByAdmin,
  reinstateByAdmin,
  reinstatementProblemsFor,
  latestSuspension,
});

export default productService;
