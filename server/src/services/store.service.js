import crypto from 'node:crypto';
import Store from '../models/Store.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import {
  SLUG_PROBLEMS,
  SLUG_REQUEST_STATUS,
  STORE_LIMITS,
  STORE_STATUS,
} from '../constants/stores.js';
import SellerProfile from '../models/SellerProfile.js';
import { checkSlugRules, normalizeSlug, numberedSlug, slugFromName, slugKey } from './storeSlug.js';
import { hiddenSellerIds, isSellerSellable } from './sellerVisibility.service.js';
import { searchProducts } from './search.service.js';
import escapeRegex from '../utils/escapeRegex.js';
import { recordAudit } from './auditLog.service.js';
import {
  uploadAsset,
  deleteAsset,
  FOLDERS,
  VISIBILITY,
  isAssetInFolder,
} from '../config/storage.js';
import ApiError from '../utils/ApiError.js';
import logger from '../config/logger.js';

/**
 * ==========================================================================
 *  STORES (SaaS S3): a seller's own store, as its owner manages it
 * ==========================================================================
 *
 * Every function takes the seller id the route resolved from the TOKEN
 * (`requireSellerContext`). Nothing here reads a seller or store id from a
 * request, so no seller can reach another seller's store.
 *
 * Writes are allowlisted field by field, as in platformSettings.service.js:
 * a request body is never spread onto the document.
 */

const audit = (entry) =>
  recordAudit({ resourceType: 'Store', ...entry }).catch((error) => {
    logger.error('Could not audit a store change', {
      action: entry.action,
      message: error.message,
    });
  });

/** What the owner sees. */
export function toOwnerJSON(store) {
  return {
    id: store._id.toString(),
    slug: store.slug,
    path: `/store/${store.slug}`,
    name: store.name,
    description: store.description ?? '',
    contact: {
      email: store.contact?.email ?? null,
      phone: store.contact?.phone ?? null,
      addressLine: store.contact?.addressLine ?? null,
      city: store.contact?.city ?? null,
      state: store.contact?.state ?? null,
      pincode: store.contact?.pincode ?? null,
      showAddress: store.contact?.showAddress ?? false,
    },
    branding: {
      logo: store.branding?.logo ? { url: store.branding.logo.url } : null,
      banner: store.branding?.banner
        ? { url: store.branding.banner.url, alt: store.branding.banner.alt ?? null }
        : null,
    },
    status: store.status,
    publishedAt: store.publishedAt ?? null,
    pausedAt: store.pausedAt ?? null,
    // A DRAFT store's address may change freely; after that it needs an
    // administrator (S5), because shoppers may already have the link.
    slugEditable: store.status === STORE_STATUS.DRAFT,
    // S5. The address request, if any, and why the store was suspended.
    slugRequest: store.slugRequest
      ? {
          slug: store.slugRequest.slug,
          note: store.slugRequest.note ?? '',
          status: store.slugRequest.status,
          requestedAt: store.slugRequest.requestedAt,
          decidedAt: store.slugRequest.decidedAt ?? null,
          reason: store.slugRequest.reason ?? null,
        }
      : null,
    suspension:
      store.status === STORE_STATUS.SUSPENDED && store.suspension
        ? { reason: store.suspension.reason, at: store.suspension.at }
        : null,
    createdAt: store.createdAt,
    updatedAt: store.updatedAt,
  };
}

/** Is this key held by a store, or by an address a store gave up? */
async function keyTaken(key, { exceptStoreId = null } = {}) {
  const filter = { $or: [{ slugKey: key }, { 'slugHistory.key': key }] };
  if (exceptStoreId) filter._id = { $ne: exceptStoreId };
  return Boolean(await Store.exists(filter));
}

/** A free address made from the name, or a random one if the name gives none. */
async function suggestSlug(name) {
  const base = slugFromName(name);
  if (base) {
    if (!(await keyTaken(slugKey(base)))) return base;
    for (let number = 2; number <= 20; number += 1) {
      const candidate = numberedSlug(base, number);
      if (!(await keyTaken(slugKey(candidate)))) return candidate;
    }
  }
  return `store-${crypto.randomBytes(3).toString('hex')}`;
}

function nameFor(seller) {
  const name = String(seller?.businessName ?? '')
    .trim()
    .slice(0, STORE_LIMITS.nameMax)
    .trim();
  return name.length >= STORE_LIMITS.nameMin ? name : 'My store';
}

const isDuplicate = (error, field) =>
  error?.code === 11000 &&
  (field ? JSON.stringify(error.keyPattern ?? error.keyValue ?? {}).includes(field) : true);

/**
 * The seller's store, created as a DRAFT the first time they ask for it.
 *
 * Two first requests at once cannot make two stores: `seller` is unique, and
 * the loser of that race reads the winner's store. A suggested address taken
 * at the same moment by someone else is retried with another.
 */
export async function getOrCreateForSeller(seller, { actorId = null, req } = {}) {
  const existing = await Store.findOne({ seller: seller._id });
  if (existing) return existing;

  const name = nameFor(seller);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const slug = await suggestSlug(name);
    try {
      const store = await Store.create({
        seller: seller._id,
        slug,
        slugKey: slugKey(slug),
        name,
        createdBy: actorId,
      });
      await audit({
        req,
        actor: actorId,
        seller: seller._id,
        action: AUDIT_ACTIONS.STORE_CREATED,
        resourceId: store._id,
        message: `Store created as a draft at /store/${slug}`,
        after: { slug, status: store.status },
      });
      return store;
    } catch (error) {
      if (isDuplicate(error, 'seller')) {
        const winner = await Store.findOne({ seller: seller._id });
        if (winner) return winner;
      }
      if (!isDuplicate(error)) throw error;
      // The address was taken between the check and the insert: try another.
    }
  }
  throw ApiError.conflict('Could not set up your store just now. Please try again.');
}

async function storeFor(sellerId) {
  const store = await Store.findOne({ seller: sellerId });
  if (!store) throw ApiError.notFound('Open Store settings first to set up your store.');
  return store;
}

const BASIC_FIELDS = ['name', 'description'];
const CONTACT_FIELDS = ['email', 'phone', 'addressLine', 'city', 'state', 'pincode', 'showAddress'];

const snapshot = (store) => ({
  name: store.name,
  description: store.description ?? '',
  contact: Object.fromEntries(
    CONTACT_FIELDS.map((field) => [field, store.contact?.[field] ?? null]),
  ),
});

/** Change the store's name, description and contact details (the draft). */
export async function updateBasics(sellerId, patch = {}, { actorId = null, req } = {}) {
  const store = await storeFor(sellerId);
  const before = snapshot(store);

  for (const field of BASIC_FIELDS) {
    if (patch[field] !== undefined) store[field] = patch[field];
  }
  for (const field of CONTACT_FIELDS) {
    if (patch.contact?.[field] !== undefined) store.contact[field] = patch.contact[field];
  }

  await store.save();
  await audit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.STORE_UPDATED,
    resourceId: store._id,
    message: 'Store settings updated',
    before,
    after: snapshot(store),
  });
  return store;
}

/**
 * Could this seller's store use this address? Never throws for a bad address:
 * it says why, for the settings screen to show while the seller types.
 */
export async function checkSlug(sellerId, input) {
  const rules = checkSlugRules(input);
  if (!rules.ok)
    return { slug: rules.slug, available: false, problem: rules.problem, message: rules.message };

  const store = await Store.findOne({ seller: sellerId }).select('_id slug');
  if (store?.slug === rules.slug) return { slug: rules.slug, available: true, current: true };

  if (await keyTaken(slugKey(rules.slug), { exceptStoreId: store?._id })) {
    return {
      slug: rules.slug,
      available: false,
      problem: SLUG_PROBLEMS.TAKEN,
      message: 'That address, or one that looks just like it, is already in use.',
    };
  }
  return { slug: rules.slug, available: true };
}

/** Change the address. DRAFT stores only; afterwards it needs an administrator (S5, `requestSlug`). */
export async function setSlug(sellerId, input, { actorId = null, req } = {}) {
  const store = await storeFor(sellerId);

  if (store.status !== STORE_STATUS.DRAFT) {
    throw ApiError.conflict(
      'Your store is live, so its address can only be changed by an administrator.',
      { code: SLUG_PROBLEMS.LOCKED },
    );
  }

  const check = await checkSlug(sellerId, input);
  if (!check.available) {
    throw ApiError.conflict(check.message, { code: check.problem });
  }
  if (check.current) return store;

  const before = store.slug;
  store.slug = check.slug;
  store.slugKey = slugKey(check.slug);
  try {
    await store.save();
  } catch (error) {
    if (isDuplicate(error)) {
      throw ApiError.conflict('That address was just taken. Please choose another.', {
        code: SLUG_PROBLEMS.TAKEN,
      });
    }
    throw error;
  }

  await audit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.STORE_SLUG_CHANGED,
    resourceId: store._id,
    message: `Store address changed from /store/${before} to /store/${store.slug}`,
    before: { slug: before },
    after: { slug: store.slug },
  });
  return store;
}

/** Forget an old picture, if it is one this feature stored. Never fails the request. */
async function discard(image) {
  if (!image?.publicId || !isAssetInFolder(image.publicId, FOLDERS.STORE_MEDIA)) return;
  try {
    await deleteAsset(image.publicId, { resourceType: 'image' });
  } catch (error) {
    logger.warn('Could not delete a replaced store picture', { message: error.message });
  }
}

/** Upload a new logo or banner, replacing the old one. */
export async function setMedia(sellerId, kind, file, { alt = null, actorId = null, req } = {}) {
  const store = await storeFor(sellerId);
  if (!file?.buffer) {
    throw ApiError.validation('Choose an image.', [{ field: 'file', message: 'IMAGE_REQUIRED' }]);
  }

  const stored = await uploadAsset(file.buffer, {
    folder: FOLDERS.STORE_MEDIA,
    visibility: VISIBILITY.PUBLIC,
    resourceType: 'image',
    filename: file.originalname,
  });

  const previous = store.branding?.[kind] ?? null;
  store.branding[kind] = {
    publicId: stored.publicId,
    url: stored.url,
    alt: kind === 'banner' ? alt : null,
  };
  try {
    await store.save();
  } catch (error) {
    // The picture is stored but not used: remove it rather than leave it behind.
    await discard({ publicId: stored.publicId });
    throw error;
  }
  await discard(previous);

  await audit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.STORE_MEDIA_CHANGED,
    resourceId: store._id,
    message: `Store ${kind} ${previous ? 'replaced' : 'added'}`,
    // `replaced` (not `set`), so a replacement is not an unchanged diff.
    before: { [kind]: previous ? 'set' : 'none' },
    after: { [kind]: previous ? 'replaced' : 'set' },
  });
  return store;
}

/** Remove the logo or banner. */
export async function removeMedia(sellerId, kind, { actorId = null, req } = {}) {
  const store = await storeFor(sellerId);
  const previous = store.branding?.[kind] ?? null;
  if (!previous) return store;

  store.branding[kind] = null;
  await store.save();
  await discard(previous);

  await audit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.STORE_MEDIA_CHANGED,
    resourceId: store._id,
    message: `Store ${kind} removed`,
    before: { [kind]: 'set' },
    after: { [kind]: 'none' },
  });
  return store;
}

/* ========================================================================== *
 * SaaS S6a: what a store needs before it opens
 * ========================================================================== */

/**
 * The checks, in the order the settings screen lists them. `label` is what
 * the seller reads beside a tick or a cross.
 *
 * Checked every time the store is opened (first publish, and reopening after
 * a pause), so a store never opens without them. Subscription entitlement
 * joins this list with S7; enforcement is off until then.
 */
export const READINESS_CHECKS = Object.freeze([
  { key: 'sellerApproved', label: 'Your seller account is approved' },
  { key: 'name', label: 'Your store has a name' },
  { key: 'slug', label: 'Your store has a valid address' },
  { key: 'logo', label: 'Your store has a logo' },
  { key: 'contactEmail', label: 'Your store has a contact email' },
  { key: 'publishedProduct', label: 'At least one of your products is on sale' },
]);

/**
 * Is the store ready to open? "On sale" means what the store page itself
 * would show: the same search, narrowed to this seller (published, retail,
 * seller approved).
 */
export async function publishReadiness(sellerId, { store = null } = {}) {
  const current = store ?? (await storeFor(sellerId));
  const [sellable, products] = await Promise.all([
    isSellerSellable(sellerId),
    searchProducts({ sellerId, page: 1, limit: 1 }),
  ]);
  const name = String(current.name ?? '').trim();
  const passed = {
    sellerApproved: sellable,
    name: name.length >= STORE_LIMITS.nameMin,
    slug: checkSlugRules(current.slug).ok,
    logo: Boolean(current.branding?.logo?.url),
    contactEmail: Boolean(current.contact?.email),
    publishedProduct: (products?.total ?? 0) > 0,
  };
  const checks = READINESS_CHECKS.map(({ key, label }) => ({ key, label, ok: passed[key] }));
  return { ready: checks.every((check) => check.ok), checks };
}

/* ========================================================================== *
 * SaaS S4a: opening the store to shoppers
 * ========================================================================== */

/**
 * Open the store to shoppers. From DRAFT or PAUSED; a SUSPENDED store only an
 * administrator can reopen (S5). Publishing again is a no-op.
 *
 * S6a. Refused (409 STORE_NOT_READY, each missing item in `errors`) until
 * every readiness check passes.
 *
 * Once PUBLISHED the address is locked (`slugEditable`): shoppers may already
 * have the link.
 */
export async function publish(sellerId, { actorId = null, req } = {}) {
  const store = await storeFor(sellerId);
  if (store.status === STORE_STATUS.PUBLISHED) return store;
  if (store.status === STORE_STATUS.SUSPENDED) {
    throw ApiError.conflict(
      'Your store has been suspended by the marketplace. Please contact support.',
      {
        code: 'STORE_SUSPENDED',
      },
    );
  }

  const readiness = await publishReadiness(sellerId, { store });
  if (!readiness.ready) {
    throw ApiError.conflict('Your store is not ready to open yet.', {
      code: 'STORE_NOT_READY',
      errors: readiness.checks
        .filter((check) => !check.ok)
        .map((check) => ({ field: check.key, message: check.label })),
    });
  }

  const before = store.status;
  store.status = STORE_STATUS.PUBLISHED;
  store.publishedAt = new Date();
  store.pausedAt = null;
  await store.save();

  await audit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.STORE_PUBLISHED,
    resourceId: store._id,
    message: `Store opened to shoppers at /store/${store.slug}`,
    before: { status: before },
    after: { status: store.status },
  });
  return store;
}

/** Close the store to shoppers for now. Orders and products are untouched. */
export async function pause(sellerId, { actorId = null, req } = {}) {
  const store = await storeFor(sellerId);
  if (store.status === STORE_STATUS.PAUSED) return store;
  if (store.status !== STORE_STATUS.PUBLISHED) {
    throw ApiError.conflict('Only a store that is open to shoppers can be paused.', {
      code: 'STORE_NOT_LIVE',
    });
  }

  store.status = STORE_STATUS.PAUSED;
  store.pausedAt = new Date();
  await store.save();

  await audit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.STORE_PAUSED,
    resourceId: store._id,
    message: `Store paused at /store/${store.slug}`,
    before: { status: STORE_STATUS.PUBLISHED },
    after: { status: store.status },
  });
  return store;
}

/* ========================================================================== *
 * SaaS S4a: what shoppers see
 * ========================================================================== */

/**
 * The store a shopper may see at this address, or null.
 *
 * Null for every reason alike (no such address, not PUBLISHED, seller not
 * APPROVED), so the caller answers one identical 404 and a store's status
 * never leaks. Fails closed: if the seller cannot be checked, it is hidden.
 *
 * S5. An address the store gave up (an approved change) still finds it: the
 * store comes back with its CURRENT slug, and the page moves to that address.
 * Nobody else can take an old address (`keyTaken`), so it cannot lead astray.
 */
export async function findPublicBySlug(input) {
  const slug = normalizeSlug(input);
  if (!slug || slug.length > STORE_LIMITS.slugMax) return null;

  let store = await Store.findOne({ slug, status: STORE_STATUS.PUBLISHED }).lean();
  if (!store) {
    const moved = await Store.findOne({
      'slugHistory.key': slugKey(slug),
      status: STORE_STATUS.PUBLISHED,
    }).lean();
    if (moved?.slugHistory?.some((entry) => entry.slug === slug)) store = moved;
  }
  if (!store) return null;
  if (!(await isSellerSellable(store.seller))) return null;
  return store;
}

/**
 * What a shopper sees. Only what the seller chose to show: the address only
 * with `showAddress`, never storage ids, never the seller's account or status.
 *
 * S6a. `theme` is the PUBLISHED design's resolved theme, or null (no design
 * published, or the `storeBuilder` switch is off): the caller decides.
 *
 * S6b. `sections` is the published home page, drawn (storeSections.js), or
 * null: the page then shows the store's products as before.
 */
export function toPublicJSON(store, { theme = null, sections = null, navigation = null } = {}) {
  const contact = store.contact ?? {};
  const address = contact.showAddress
    ? {
        line: contact.addressLine ?? null,
        city: contact.city ?? null,
        state: contact.state ?? null,
        pincode: contact.pincode ?? null,
      }
    : null;
  return {
    slug: store.slug,
    path: `/store/${store.slug}`,
    name: store.name,
    description: store.description ?? '',
    contact: {
      email: contact.email ?? null,
      phone: contact.phone ?? null,
      address: address && Object.values(address).some(Boolean) ? address : null,
    },
    branding: {
      logo: store.branding?.logo?.url ? { url: store.branding.logo.url } : null,
      banner: store.branding?.banner?.url
        ? { url: store.branding.banner.url, alt: store.branding.banner.alt ?? null }
        : null,
    },
    publishedAt: store.publishedAt ?? null,
    theme,
    sections,
    // S6c. The header and footer menus (null while the store builder is off).
    navigation,
  };
}

/* ========================================================================== *
 * SaaS S4b: the store directory
 * ========================================================================== */

/** A directory card: enough to choose a store, nothing more. */
export function toDirectoryJSON(store) {
  const description = store.description ?? '';
  return {
    slug: store.slug,
    path: `/store/${store.slug}`,
    name: store.name,
    description: description.length > 160 ? `${description.slice(0, 157).trimEnd()}…` : description,
    logo: store.branding?.logo?.url ? { url: store.branding.logo.url } : null,
  };
}

/**
 * PUBLISHED stores of sellers who may sell, searchable by name. The same
 * hidden-seller rule as the storefront (a suspended seller's store is not
 * listed).
 */
export async function listPublic({ q, sort = 'newest', page = 1, limit = 24 } = {}) {
  const filter = { status: STORE_STATUS.PUBLISHED };
  const hidden = await hiddenSellerIds();
  if (hidden.length) filter.seller = { $nin: hidden };
  const term = String(q ?? '').trim();
  if (term) filter.name = new RegExp(escapeRegex(term), 'i');

  const order = sort === 'name' ? { name: 1, _id: 1 } : { publishedAt: -1, _id: -1 };
  const [items, total] = await Promise.all([
    Store.find(filter)
      .sort(order)
      .skip((page - 1) * limit)
      .limit(limit)
      .select('slug name description branding.logo')
      .lean(),
    Store.countDocuments(filter),
  ]);
  return { items: items.map(toDirectoryJSON), total, page, limit };
}

/* ========================================================================== *
 * SaaS S5: changing a live store's address (seller side)
 * ========================================================================== */

/**
 * Ask to change a live store's address. A DRAFT store changes it directly
 * (`setSlug`); a SUSPENDED store cannot ask. The address is checked now and
 * again when an administrator approves. A new request replaces the last one.
 */
export async function requestSlug(
  sellerId,
  { slug: input, note = '' } = {},
  { actorId = null, req } = {},
) {
  const store = await storeFor(sellerId);
  if (store.status === STORE_STATUS.DRAFT) {
    throw ApiError.conflict('Your store is not live yet: change its address directly.', {
      code: 'STORE_NOT_LIVE',
    });
  }
  if (store.status === STORE_STATUS.SUSPENDED) {
    throw ApiError.conflict(
      'Your store has been suspended by the marketplace. Please contact support.',
      { code: 'STORE_SUSPENDED' },
    );
  }

  const check = await checkSlug(sellerId, input);
  if (check.current) {
    throw ApiError.conflict('That is already your store’s address.', { code: 'SLUG_UNCHANGED' });
  }
  if (!check.available) throw ApiError.conflict(check.message, { code: check.problem });

  const replaced =
    store.slugRequest?.status === SLUG_REQUEST_STATUS.PENDING ? store.slugRequest.slug : null;
  store.slugRequest = {
    slug: check.slug,
    key: slugKey(check.slug),
    note: note ?? '',
    status: SLUG_REQUEST_STATUS.PENDING,
    requestedAt: new Date(),
    requestedBy: actorId,
  };
  await store.save();

  await audit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.STORE_SLUG_REQUESTED,
    resourceId: store._id,
    message: `Asked to change the store address from /store/${store.slug} to /store/${check.slug}`,
    before: { requested: replaced },
    after: { requested: check.slug },
  });
  return store;
}

/** Withdraw a pending request, or dismiss a rejected one. Nothing to do is not an error. */
export async function withdrawSlugRequest(sellerId, { actorId = null, req } = {}) {
  const store = await storeFor(sellerId);
  const previous = store.slugRequest;
  if (!previous) return store;

  store.slugRequest = null;
  await store.save();
  if (previous.status === SLUG_REQUEST_STATUS.PENDING) {
    await audit({
      req,
      actor: actorId,
      seller: sellerId,
      action: AUDIT_ACTIONS.STORE_SLUG_REQUEST_WITHDRAWN,
      resourceId: store._id,
      message: `Withdrew the request to change the store address to /store/${previous.slug}`,
      before: { requested: previous.slug },
      after: { requested: null },
    });
  }
  return store;
}

/* ========================================================================== *
 * SaaS S5: administrators
 * ========================================================================== */

/** What an administrator sees: the owner's view, the seller, and the history. */
export function toAdminJSON(store) {
  const seller =
    store.seller && typeof store.seller === 'object' && store.seller._id ? store.seller : null;
  return {
    ...toOwnerJSON(store),
    seller: seller
      ? {
          id: seller._id.toString(),
          businessName: seller.businessName ?? null,
          status: seller.status ?? null,
        }
      : { id: String(store.seller), businessName: null, status: null },
    suspension: store.suspension
      ? {
          reason: store.suspension.reason,
          at: store.suspension.at,
          by: store.suspension.by ? String(store.suspension.by) : null,
        }
      : null,
    slugHistory: (store.slugHistory ?? []).map((entry) => ({
      slug: entry.slug,
      changedAt: entry.changedAt,
    })),
  };
}

/** A row of the administrators' list: no contact details. */
function toAdminRow(store) {
  const full = toAdminJSON(store);
  return {
    id: full.id,
    slug: full.slug,
    path: full.path,
    name: full.name,
    status: full.status,
    seller: full.seller,
    slugRequest: full.slugRequest,
    publishedAt: full.publishedAt,
    updatedAt: full.updatedAt,
    // S6d. Whether shoppers see a design, and whether an administrator removed one.
    design: {
      published: Boolean(store.design?.published),
      version: store.design?.version ?? 0,
      removed: Boolean(store.design?.removal?.at),
    },
  };
}

async function storeById(storeId) {
  const store = await Store.findById(storeId);
  if (!store) throw ApiError.notFound('Store not found', { code: 'STORE_NOT_FOUND' });
  return store;
}

const withSeller = (store) =>
  store.populate({ path: 'seller', select: 'businessName status', model: SellerProfile });

/**
 * Every store, newest change first; with `slugRequest=PENDING`, the requests
 * waiting for a decision, oldest first. Searches name and address.
 */
export async function listForAdmin({ q, status, slugRequest, design, page = 1, limit = 25 } = {}) {
  const filter = {};
  if (status) filter.status = status;
  if (slugRequest) filter['slugRequest.status'] = slugRequest;
  // S6d. Stores whose design shoppers see; stores whose design an administrator removed.
  if (design === 'published') filter['design.published'] = { $ne: null };
  if (design === 'removed') filter['design.removal.at'] = { $exists: true };
  const term = String(q ?? '').trim();
  if (term) {
    const pattern = new RegExp(escapeRegex(term), 'i');
    filter.$or = [{ name: pattern }, { slug: pattern }];
  }
  const order =
    slugRequest === SLUG_REQUEST_STATUS.PENDING
      ? { 'slugRequest.requestedAt': 1, _id: 1 }
      : { updatedAt: -1, _id: -1 };

  const [items, total, pendingSlugRequests] = await Promise.all([
    Store.find(filter)
      .sort(order)
      .skip((page - 1) * limit)
      .limit(limit)
      .populate({ path: 'seller', select: 'businessName status', model: SellerProfile }),
    Store.countDocuments(filter),
    Store.countDocuments({ 'slugRequest.status': SLUG_REQUEST_STATUS.PENDING }),
  ]);
  return { items: items.map(toAdminRow), total, page, limit, pendingSlugRequests };
}

export async function getForAdmin(storeId) {
  return withSeller(await storeById(storeId));
}

/**
 * Take a store offline. Overrides the seller: they cannot reopen it. Products,
 * orders and every setting are kept; unsuspending brings it back.
 */
export async function suspend(storeId, { reason }, { actorId = null, req } = {}) {
  const store = await storeById(storeId);
  if (store.status === STORE_STATUS.SUSPENDED) {
    throw ApiError.conflict('This store is already suspended.', {
      code: 'STORE_ALREADY_SUSPENDED',
    });
  }
  const before = store.status;
  store.status = STORE_STATUS.SUSPENDED;
  store.suspension = { reason, by: actorId, at: new Date() };
  await store.save();

  await audit({
    req,
    actor: actorId,
    seller: store.seller,
    action: AUDIT_ACTIONS.STORE_SUSPENDED,
    resourceId: store._id,
    message: `Store /store/${store.slug} suspended: ${reason}`,
    before: { status: before },
    after: { status: store.status },
  });
  return withSeller(store);
}

/**
 * Lift a suspension. The store does not reopen by itself: it comes back
 * PAUSED if it had been open before (DRAFT if never), and the seller reopens it.
 */
export async function unsuspend(storeId, { reason }, { actorId = null, req } = {}) {
  const store = await storeById(storeId);
  if (store.status !== STORE_STATUS.SUSPENDED) {
    throw ApiError.conflict('This store is not suspended.', { code: 'STORE_NOT_SUSPENDED' });
  }
  store.status = store.publishedAt ? STORE_STATUS.PAUSED : STORE_STATUS.DRAFT;
  if (store.status === STORE_STATUS.PAUSED) store.pausedAt = new Date();
  store.suspension = null;
  await store.save();

  await audit({
    req,
    actor: actorId,
    seller: store.seller,
    action: AUDIT_ACTIONS.STORE_UNSUSPENDED,
    resourceId: store._id,
    message: `Store /store/${store.slug} unsuspended: ${reason}`,
    before: { status: STORE_STATUS.SUSPENDED },
    after: { status: store.status },
  });
  return withSeller(store);
}

/**
 * Approve or reject a pending address request. Approving checks the address
 * again (it may have been taken since), keeps the old one in `slugHistory` so
 * old links still find the store, and clears the request. Rejecting needs a
 * reason, which the seller sees.
 */
export async function decideSlugRequest(
  storeId,
  { decision, reason = null },
  { actorId = null, req } = {},
) {
  const store = await storeById(storeId);
  const request = store.slugRequest;
  if (request?.status !== SLUG_REQUEST_STATUS.PENDING) {
    throw ApiError.conflict('There is no address request waiting for a decision.', {
      code: 'NO_SLUG_REQUEST',
    });
  }

  if (decision === 'REJECTED') {
    store.slugRequest.status = SLUG_REQUEST_STATUS.REJECTED;
    store.slugRequest.decidedAt = new Date();
    store.slugRequest.decidedBy = actorId;
    store.slugRequest.reason = reason;
    await store.save();
    await audit({
      req,
      actor: actorId,
      seller: store.seller,
      action: AUDIT_ACTIONS.STORE_SLUG_DECIDED,
      resourceId: store._id,
      message: `Rejected the request to change /store/${store.slug} to /store/${request.slug}: ${reason}`,
      before: { requested: request.slug },
      after: { decision: 'REJECTED' },
    });
    return withSeller(store);
  }

  const rules = checkSlugRules(request.slug);
  if (!rules.ok) throw ApiError.conflict(rules.message, { code: rules.problem });
  const key = slugKey(rules.slug);
  if (await keyTaken(key, { exceptStoreId: store._id })) {
    throw ApiError.conflict(
      'That address, or one that looks just like it, has been taken since the request. Reject it instead.',
      { code: SLUG_PROBLEMS.TAKEN },
    );
  }

  const before = store.slug;
  const now = new Date();
  store.slugHistory = [
    ...(store.slugHistory ?? []).filter((entry) => entry.key !== key),
    { slug: before, key: store.slugKey, changedAt: now, changedBy: actorId },
  ];
  store.slug = rules.slug;
  store.slugKey = key;
  store.slugRequest = null;
  try {
    await store.save();
  } catch (error) {
    if (isDuplicate(error)) {
      throw ApiError.conflict('That address was just taken. Reject the request instead.', {
        code: SLUG_PROBLEMS.TAKEN,
      });
    }
    throw error;
  }

  await audit({
    req,
    actor: actorId,
    seller: store.seller,
    action: AUDIT_ACTIONS.STORE_SLUG_DECIDED,
    resourceId: store._id,
    message: `Approved: store address changed from /store/${before} to /store/${store.slug}`,
    before: { slug: before },
    after: { slug: store.slug, decision: 'APPROVED' },
  });
  return withSeller(store);
}

export const storeService = Object.freeze({
  publishReadiness,
  requestSlug,
  withdrawSlugRequest,
  toAdminJSON,
  listForAdmin,
  getForAdmin,
  suspend,
  unsuspend,
  decideSlugRequest,
  toOwnerJSON,
  toDirectoryJSON,
  listPublic,
  toPublicJSON,
  publish,
  pause,
  findPublicBySlug,
  getOrCreateForSeller,
  updateBasics,
  checkSlug,
  setSlug,
  setMedia,
  removeMedia,
});

export default storeService;
