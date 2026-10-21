import mongoose from 'mongoose';
import StorefrontBanner from '../models/StorefrontBanner.js';
import Product from '../models/Product.js';
import ApiError from '../utils/ApiError.js';
import { withTransaction } from '../utils/withTransaction.js';
import { CHANNELS } from '../constants/status.js';
import { buildBuyerVisibilityFilter } from './product.service.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import { FOLDERS, isAssetInFolder, deleteAsset, VISIBILITY } from '../config/storage.js';
import logger from '../config/logger.js';

/**
 * ==========================================================================
 *  HOME BANNERS — what the storefront shows first, decided by an administrator
 * ==========================================================================
 *
 * ONE RULE FOR WHO SEES A BANNER, applied here and nowhere else, for the
 * website and the app alike: switched on, inside its window (if it has one),
 * and — when it links a product — that product visible on the storefront by
 * the catalogue's own rule (`buildBuyerVisibilityFilter`, retail). A banner
 * whose product is not visible is not shown at all: the artwork advertises that
 * product, and a shopper is never sent towards something they cannot buy.
 *
 * A product link is checked when it is set, and again on every read, because a
 * product that was visible yesterday may be archived, or its seller suspended,
 * today.
 */

export const BANNER_STATUS = Object.freeze({
  LIVE: 'LIVE',
  OFF: 'OFF',
  SCHEDULED: 'SCHEDULED',
  EXPIRED: 'EXPIRED',
  PRODUCT_UNAVAILABLE: 'PRODUCT_UNAVAILABLE',
});

const productField = (message) => ({ errors: [{ field: 'productId', message }] });

/** The subset of these product ids a shopper may see on the retail storefront. */
async function visibleProductIds(ids) {
  const wanted = [...new Set(ids.filter(Boolean).map(String))];
  if (wanted.length === 0) return new Set();
  const filter = await buildBuyerVisibilityFilter({ channel: CHANNELS.B2C });
  const found = await Product.find({ ...filter, _id: { $in: wanted } }).select('_id').lean();
  return new Set(found.map((product) => String(product._id)));
}

/** A product id an administrator wants to link: it must exist and be visible now. */
async function assertLinkableProduct(productId) {
  if (productId === null || productId === undefined) return null;
  if (!mongoose.isValidObjectId(productId)) {
    throw ApiError.validation('Choose a product from the storefront.', productField('PRODUCT_INVALID').errors);
  }
  const visible = await visibleProductIds([productId]);
  if (!visible.has(String(productId))) {
    throw ApiError.validation(
      'That product is not visible on the storefront, so a banner cannot link to it.',
      productField('PRODUCT_NOT_VISIBLE').errors,
    );
  }
  return new mongoose.Types.ObjectId(String(productId));
}

function assertWindow(startAt, endAt) {
  if (startAt && endAt && endAt <= startAt) {
    throw ApiError.validation('The banner must end after it starts.', [{ field: 'endAt', message: 'END_BEFORE_START' }]);
  }
}

function statusOf(banner, now, visible) {
  if (!banner.isActive) return BANNER_STATUS.OFF;
  if (banner.startAt && banner.startAt > now) return BANNER_STATUS.SCHEDULED;
  if (banner.endAt && banner.endAt <= now) return BANNER_STATUS.EXPIRED;
  if (banner.product && !visible.has(String(banner.product))) return BANNER_STATUS.PRODUCT_UNAVAILABLE;
  return BANNER_STATUS.LIVE;
}

const ORDER = { position: 1, createdAt: 1, _id: 1 };

/* ------------------------------------------------------------ storefront */

/** The banners a shopper sees, in order — the one answer both clients use. */
export async function liveBanners({ now = new Date() } = {}) {
  const candidates = await StorefrontBanner.find({
    isActive: true,
    $and: [
      { $or: [{ startAt: null }, { startAt: { $lte: now } }] },
      { $or: [{ endAt: null }, { endAt: { $gt: now } }] },
    ],
  })
    .sort(ORDER)
    .lean();

  const visible = await visibleProductIds(candidates.map((banner) => banner.product));
  return candidates
    .filter((banner) => !banner.product || visible.has(String(banner.product)))
    .map((banner) => ({
      id: String(banner._id),
      imageUrl: banner.image.url,
      width: banner.image.width ?? null,
      height: banner.image.height ?? null,
      altText: banner.altText,
      productId: banner.product ? String(banner.product) : null,
    }));
}

/* ----------------------------------------------------------------- admin */

/** Every banner, with what a shopper would see of it right now. */
export async function listForAdmin({ now = new Date() } = {}) {
  const banners = await StorefrontBanner.find({}).sort(ORDER).lean();
  const productIds = banners.map((banner) => banner.product).filter(Boolean);
  const visible = await visibleProductIds(productIds);
  const products = productIds.length
    ? await Product.find({ _id: { $in: productIds } }).select('_id name sku').lean()
    : [];
  const byId = new Map(products.map((product) => [String(product._id), product]));
  return banners.map((banner) => toAdminJSON(banner, { now, visible, byId }));
}

function toAdminJSON(banner, { now = new Date(), visible = new Set(), byId = new Map() } = {}) {
  const product = banner.product ? byId.get(String(banner.product)) : null;
  return {
    id: String(banner._id),
    name: banner.name,
    altText: banner.altText,
    image: { url: banner.image.url, width: banner.image.width ?? null, height: banner.image.height ?? null },
    product: banner.product
      ? {
          id: String(banner.product),
          name: product?.name ?? null,
          sku: product?.sku ?? null,
          visible: visible.has(String(banner.product)),
        }
      : null,
    isActive: banner.isActive,
    position: banner.position,
    startAt: banner.startAt ?? null,
    endAt: banner.endAt ?? null,
    status: statusOf(banner, now, visible),
    createdAt: banner.createdAt,
    updatedAt: banner.updatedAt,
  };
}

async function adminView(bannerId) {
  const [view] = (await listForAdmin()).filter((banner) => banner.id === String(bannerId));
  return view;
}

async function findOrThrow(bannerId) {
  if (!mongoose.isValidObjectId(bannerId)) throw ApiError.notFound('Banner not found');
  const banner = await StorefrontBanner.findById(bannerId);
  if (!banner) throw ApiError.notFound('Banner not found');
  return banner;
}

const snapshot = (banner) => ({
  name: banner.name,
  altText: banner.altText,
  product: banner.product ? String(banner.product) : null,
  isActive: banner.isActive,
  position: banner.position,
  startAt: banner.startAt ?? null,
  endAt: banner.endAt ?? null,
});

/**
 * A new banner with an already-uploaded image. The image must be one this
 * platform stored in the banners folder — the controller uploads it; nothing
 * else can supply one.
 */
export async function createBanner(fields, image, { actorId, req } = {}) {
  if (!image?.publicId || !isAssetInFolder(image.publicId, FOLDERS.STOREFRONT_BANNERS)) {
    throw ApiError.badRequest('The banner image was not stored by the platform.');
  }
  const product = await assertLinkableProduct(fields.productId ?? null);
  const startAt = fields.startAt ?? null;
  const endAt = fields.endAt ?? null;
  assertWindow(startAt, endAt);

  // At the end of the list unless a position is asked for.
  let position = fields.position;
  if (position === undefined) {
    const last = await StorefrontBanner.findOne({}).sort({ position: -1 }).select('position').lean();
    position = last ? last.position + 1 : 0;
  }

  const banner = await StorefrontBanner.create({
    name: fields.name,
    altText: fields.altText,
    image: {
      url: image.url,
      publicId: image.publicId,
      width: image.width ?? null,
      height: image.height ?? null,
      format: image.format ?? null,
      bytes: image.bytes ?? null,
    },
    product,
    isActive: fields.isActive ?? true,
    position,
    startAt,
    endAt,
    createdBy: actorId ?? null,
    updatedBy: actorId ?? null,
  });

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.STOREFRONT_BANNER_CREATED,
    resourceType: 'StorefrontBanner',
    resourceId: banner._id,
    message: `Home banner "${banner.name}" created`,
    after: snapshot(banner),
  }).catch(() => {});

  return adminView(banner._id);
}

/** Change a banner's details. The image has its own route. */
export async function updateBanner(bannerId, fields, { actorId, req } = {}) {
  const banner = await findOrThrow(bannerId);
  const before = snapshot(banner);

  if (fields.productId !== undefined) banner.product = await assertLinkableProduct(fields.productId);
  for (const key of ['name', 'altText', 'isActive', 'position', 'startAt', 'endAt']) {
    if (fields[key] !== undefined) banner[key] = fields[key];
  }
  assertWindow(banner.startAt, banner.endAt);
  banner.updatedBy = actorId ?? null;
  await banner.save();

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.STOREFRONT_BANNER_UPDATED,
    resourceType: 'StorefrontBanner',
    resourceId: banner._id,
    message: `Home banner "${banner.name}" updated`,
    before,
    after: snapshot(banner),
  }).catch(() => {});

  return adminView(banner._id);
}

/** Switch a banner on or off — its own action, so the log says exactly that. */
export async function setActive(bannerId, isActive, { actorId, req } = {}) {
  const banner = await findOrThrow(bannerId);
  const was = banner.isActive;
  banner.isActive = isActive;
  banner.updatedBy = actorId ?? null;
  await banner.save();

  if (was !== isActive) {
    await recordAudit({
      req,
      actor: actorId,
      action: AUDIT_ACTIONS.STOREFRONT_BANNER_STATUS_CHANGED,
      resourceType: 'StorefrontBanner',
      resourceId: banner._id,
      message: `Home banner "${banner.name}" ${isActive ? 'switched on' : 'switched off'}`,
      before: { isActive: was },
      after: { isActive },
    }).catch(() => {});
  }
  return adminView(banner._id);
}

/**
 * Point a banner at a newly uploaded image. Returns the image it replaced, for
 * the caller to remove once this has been saved — the old file is never deleted
 * before the new one is safely in place.
 */
export async function replaceImage(bannerId, image, { actorId, req } = {}) {
  if (!image?.publicId || !isAssetInFolder(image.publicId, FOLDERS.STOREFRONT_BANNERS)) {
    throw ApiError.badRequest('The banner image was not stored by the platform.');
  }
  const banner = await findOrThrow(bannerId);
  const previous = { publicId: banner.image.publicId, url: banner.image.url };
  banner.image = {
    url: image.url,
    publicId: image.publicId,
    width: image.width ?? null,
    height: image.height ?? null,
    format: image.format ?? null,
    bytes: image.bytes ?? null,
  };
  banner.updatedBy = actorId ?? null;
  await banner.save();

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.STOREFRONT_BANNER_IMAGE_CHANGED,
    resourceType: 'StorefrontBanner',
    resourceId: banner._id,
    message: `Home banner "${banner.name}" image replaced`,
    before: { image: previous.url },
    after: { image: banner.image.url },
  }).catch(() => {});

  return { view: await adminView(banner._id), previous };
}

/**
 * Put every banner in the order given. The list must name each banner exactly
 * once — an order that left one out would leave it nowhere.
 */
export async function reorder(bannerIds, { actorId, req } = {}) {
  const ids = bannerIds.map(String);
  if (new Set(ids).size !== ids.length) {
    throw ApiError.validation('Each banner may appear only once.', [{ field: 'bannerIds', message: 'DUPLICATE' }]);
  }
  const existing = await StorefrontBanner.find({}).select('_id position').lean();
  const known = new Set(existing.map((banner) => String(banner._id)));
  if (ids.length !== known.size || ids.some((id) => !known.has(id))) {
    throw ApiError.validation('The new order must list every banner exactly once.', [
      { field: 'bannerIds', message: 'INCOMPLETE_ORDER' },
    ]);
  }

  const before = existing
    .slice()
    .sort((a, b) => a.position - b.position)
    .map((banner) => String(banner._id));

  await withTransaction(
    async (session) => {
      await StorefrontBanner.bulkWrite(
        ids.map((id, index) => ({ updateOne: { filter: { _id: id }, update: { $set: { position: index, updatedBy: actorId ?? null } } } })),
        { session },
      );
    },
    { label: 'reorder banners' },
  );

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.STOREFRONT_BANNERS_REORDERED,
    resourceType: 'StorefrontBanner',
    resourceId: null,
    message: 'Home banners reordered',
    before: { order: before },
    after: { order: ids },
  }).catch(() => {});

  return listForAdmin();
}

/**
 * Delete a banner, and then its own image. Only an image in the banners folder
 * is ever removed — so no product photo or other shared file can be touched.
 */
export async function deleteBanner(bannerId, { actorId, req } = {}) {
  const banner = await findOrThrow(bannerId);
  await StorefrontBanner.deleteOne({ _id: banner._id });

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.STOREFRONT_BANNER_DELETED,
    resourceType: 'StorefrontBanner',
    resourceId: banner._id,
    message: `Home banner "${banner.name}" deleted`,
    before: { ...snapshot(banner), image: banner.image.url },
  }).catch(() => {});

  await removeBannerImage(banner.image.publicId);
}

/** Best effort: a file left behind is housekeeping, a banner left behind is not. */
export async function removeBannerImage(publicId) {
  if (!publicId || !isAssetInFolder(publicId, FOLDERS.STOREFRONT_BANNERS)) return;
  try {
    await deleteAsset(publicId, { resourceType: 'image', visibility: VISIBILITY.PUBLIC });
  } catch (error) {
    logger.warn('Banner image could not be removed from storage', { publicId, message: error?.message });
  }
}

export const storefrontBannerService = Object.freeze({
  BANNER_STATUS,
  liveBanners,
  listForAdmin,
  createBanner,
  updateBanner,
  setActive,
  replaceImage,
  reorder,
  deleteBanner,
  removeBannerImage,
});

export default storefrontBannerService;
