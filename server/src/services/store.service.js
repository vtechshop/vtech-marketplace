import crypto from 'node:crypto';
import Store from '../models/Store.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import { SLUG_PROBLEMS, STORE_LIMITS, STORE_STATUS } from '../constants/stores.js';
import { checkSlugRules, numberedSlug, slugFromName, slugKey } from './storeSlug.js';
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
    // A DRAFT store's address may change freely; after that it needs an
    // administrator (S5), because shoppers may already have the link.
    slugEditable: store.status === STORE_STATUS.DRAFT,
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

/** Change the address. DRAFT stores only; afterwards it needs an administrator (S5). */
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

export const storeService = Object.freeze({
  toOwnerJSON,
  getOrCreateForSeller,
  updateBasics,
  checkSlug,
  setSlug,
  setMedia,
  removeMedia,
});

export default storeService;
