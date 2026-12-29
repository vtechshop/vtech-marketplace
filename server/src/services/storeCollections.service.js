import Store from '../models/Store.js';
import StoreCollection from '../models/StoreCollection.js';
import Product from '../models/Product.js';
import Category from '../models/Category.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import { STORE_COLLECTION_KINDS, STORE_COLLECTION_LIMITS } from '../constants/storeSections.js';
import { recordAudit } from './auditLog.service.js';
import { handleFromTitle, isValidHandle, uniqueHandle } from './storeCollectionHandles.js';
import { searchProducts } from './search.service.js';
import ApiError from '../utils/ApiError.js';
import logger from '../config/logger.js';

/**
 * ==========================================================================
 *  STORE COLLECTIONS (SaaS S6b): a store's own hand-picked product groups
 * ==========================================================================
 *
 * A seller groups some of their OWN products and features the group on their
 * home page. Every function takes the seller id the route resolved from the
 * TOKEN (`requireSellerContext`), and every lookup is by that seller, so one
 * seller can never read, change or use another's collection, and no product
 * of another seller can be put in one.
 *
 * A collection used by a section or a menu link (draft or published) cannot
 * be deleted: the seller removes it from their page first.
 *
 * S6c. Every collection has a handle, its web address, unique in the store:
 * made from the title unless the seller chooses one. A CATEGORY collection
 * names one active platform category and holds no picked products. A hidden
 * collection is kept but shown nowhere.
 */

const audit = (entry) =>
  recordAudit({ resourceType: 'StoreCollection', ...entry }).catch((error) => {
    logger.error('Could not audit a store collection change', {
      action: entry.action,
      message: error.message,
    });
  });

async function storeFor(sellerId) {
  const store = await Store.findOne({ seller: sellerId });
  if (!store) throw ApiError.notFound('Open Store settings first to set up your store.');
  return store;
}

const notFound = () =>
  ApiError.notFound('That collection does not exist.', { code: 'COLLECTION_NOT_FOUND' });

const { MANUAL, CATEGORY } = STORE_COLLECTION_KINDS;

/** The store's other handles. */
async function takenHandles(sellerId, exceptId = null) {
  const rows = await StoreCollection.find({
    seller: sellerId,
    handle: { $type: 'string' },
    ...(exceptId && { _id: { $ne: exceptId } }),
  })
    .select('handle')
    .lean();
  return new Set(rows.map((row) => row.handle));
}

const handleTaken = () =>
  ApiError.validation('Another collection already uses this web address.', [
    { field: 'body.handle', message: 'Another collection already uses this web address.' },
  ]);

/**
 * The handle to store: the one the seller chose (refused if badly formed or
 * another collection has it), or one made from the title.
 */
async function chooseHandle(sellerId, { handle, title }, exceptId = null) {
  const taken = await takenHandles(sellerId, exceptId);
  if (handle) {
    if (!isValidHandle(handle)) {
      throw ApiError.validation('That web address cannot be used.', [
        {
          field: 'body.handle',
          message: 'Use lowercase letters, numbers and single hyphens.',
        },
      ]);
    }
    if (taken.has(handle)) throw handleTaken();
    return handle;
  }
  return uniqueHandle(handleFromTitle(title), taken);
}

/** A category a collection may follow: one that exists and is active. */
async function activeCategory(categoryId) {
  const category = categoryId
    ? await Category.findOne({ _id: categoryId, isActive: { $ne: false } })
        .select('_id')
        .lean()
    : null;
  if (!category) {
    throw ApiError.validation('Choose a category.', [
      { field: 'body.categoryId', message: 'That category is not available.' },
    ]);
  }
  return category._id;
}

/** A duplicate handle written at the same moment by another request. */
const isDuplicateHandle = (error) => error?.code === 11000 && /handle/.test(error.message ?? '');

async function collectionFor(sellerId, collectionId) {
  const collection = await StoreCollection.findOne({ _id: collectionId, seller: sellerId });
  if (!collection) throw notFound();
  return collection;
}

/**
 * The products, in the order given, each checked to be this seller's own.
 * A product of anyone else (or none) is refused by name, with its position.
 */
async function ownProducts(sellerId, productIds) {
  const ids = [...new Set((productIds ?? []).map(String))];
  if (ids.length === 0) return [];
  const rows = await Product.find({ _id: { $in: ids }, seller: sellerId })
    .select('_id')
    .lean();
  const own = new Set(rows.map((row) => String(row._id)));
  const errors = ids
    .map((id, index) =>
      own.has(id)
        ? null
        : {
            field: `body.productIds.${index}`,
            message: 'That product is not one of yours, or no longer exists.',
          },
    )
    .filter(Boolean);
  if (errors.length) throw ApiError.validation('Some products cannot be added.', errors);
  return ids;
}

/** What the editor shows: the collection, with its products' names and pictures. */
export async function toCollectionJSON(collection, { withProducts = true } = {}) {
  const ids = (collection.products ?? []).map(String);
  const kind = collection.kind ?? MANUAL;
  const category = collection.category
    ? await Category.findById(collection.category).select('name isActive').lean()
    : null;
  let products = [];
  if (withProducts && ids.length) {
    const rows = await Product.find({ _id: { $in: ids }, seller: collection.seller })
      .select('name status media')
      .lean();
    const byId = new Map(rows.map((row) => [String(row._id), row]));
    products = ids
      .map((id) => byId.get(id))
      .filter(Boolean)
      .map((row) => ({
        id: String(row._id),
        name: row.name,
        status: row.status,
        image: row.media?.find((asset) => asset.kind === 'IMAGE' && asset.url)?.url ?? null,
      }));
  }
  return {
    id: String(collection._id),
    // S6c. Its web address: the handle (or the id, before migration 040).
    handle: collection.handle ?? null,
    ref: collection.handle || String(collection._id),
    kind,
    category: category
      ? { id: String(category._id), name: category.name, active: category.isActive !== false }
      : null,
    visible: collection.visible !== false,
    title: collection.title,
    description: collection.description ?? '',
    productIds: ids,
    productCount: ids.length,
    products,
    createdAt: collection.createdAt,
    updatedAt: collection.updatedAt,
  };
}

/** The seller's collections, most recently changed first. */
export async function listCollections(sellerId) {
  await storeFor(sellerId);
  const rows = await StoreCollection.find({ seller: sellerId }).sort({ updatedAt: -1, _id: -1 });
  return Promise.all(rows.map((row) => toCollectionJSON(row, { withProducts: false })));
}

export async function getCollection(sellerId, collectionId) {
  return collectionFor(sellerId, collectionId);
}

export async function createCollection(sellerId, input, { actorId = null, req } = {}) {
  const store = await storeFor(sellerId);
  const count = await StoreCollection.countDocuments({ seller: sellerId });
  if (count >= STORE_COLLECTION_LIMITS.perStore) {
    throw ApiError.conflict(
      `A store can have at most ${STORE_COLLECTION_LIMITS.perStore} collections. Delete one first.`,
      { code: 'COLLECTIONS_FULL' },
    );
  }
  const kind = input.kind ?? MANUAL;
  const category = kind === CATEGORY ? await activeCategory(input.categoryId) : null;
  const products = kind === MANUAL ? await ownProducts(sellerId, input.productIds) : [];
  const handle = await chooseHandle(sellerId, input);
  let collection;
  try {
    collection = await StoreCollection.create({
      store: store._id,
      seller: sellerId,
      handle,
      kind,
      category,
      visible: input.visible ?? true,
      title: input.title,
      description: input.description ?? '',
      products,
      createdBy: actorId,
    });
  } catch (error) {
    if (isDuplicateHandle(error)) throw handleTaken();
    throw error;
  }

  await audit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.STORE_COLLECTION_CREATED,
    resourceId: collection._id,
    message:
      kind === CATEGORY
        ? `Store collection "${collection.title}" created from a category`
        : `Store collection "${collection.title}" created with ${products.length} products`,
    after: { title: collection.title, handle, kind, products: products.length },
  });
  return collection;
}

export async function updateCollection(
  sellerId,
  collectionId,
  input,
  { actorId = null, req } = {},
) {
  const collection = await collectionFor(sellerId, collectionId);
  const summary = () => ({
    title: collection.title,
    handle: collection.handle ?? null,
    kind: collection.kind ?? MANUAL,
    visible: collection.visible !== false,
    products: collection.products.length,
  });
  const before = summary();

  if (input.title !== undefined) collection.title = input.title;
  if (input.description !== undefined) collection.description = input.description ?? '';
  if (input.visible !== undefined) collection.visible = input.visible;
  // A handle changes only when the seller asks (a title change keeps the address).
  if (input.handle !== undefined && input.handle !== collection.handle) {
    collection.handle = await chooseHandle(
      sellerId,
      { handle: input.handle, title: collection.title },
      collection._id,
    );
  } else if (!collection.handle) {
    collection.handle = await chooseHandle(sellerId, { title: collection.title }, collection._id);
  }

  const kind = input.kind ?? collection.kind ?? MANUAL;
  if (kind === CATEGORY) {
    if (input.categoryId !== undefined || collection.kind !== CATEGORY || !collection.category) {
      collection.category = await activeCategory(input.categoryId ?? collection.category);
    }
    collection.products = [];
  } else {
    collection.category = null;
    if (input.productIds !== undefined) {
      collection.products = await ownProducts(sellerId, input.productIds);
    }
  }
  collection.kind = kind;
  try {
    await collection.save();
  } catch (error) {
    if (isDuplicateHandle(error)) throw handleTaken();
    throw error;
  }

  await audit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.STORE_COLLECTION_UPDATED,
    resourceId: collection._id,
    message: `Store collection "${collection.title}" updated`,
    before,
    after: summary(),
  });
  return collection;
}

/** Is a section or a menu link (draft or published) using this collection? */
function inUse(store, collectionId) {
  const id = String(collectionId);
  const linksHere = (link) => link?.kind === 'collection' && String(link.collectionId) === id;
  const uses = (config) =>
    (config?.homepage?.sections ?? []).some(
      ({ type, settings }) =>
        (type === 'featuredCollection' && String(settings?.collectionId) === id) ||
        linksHere(settings?.cta?.link) ||
        linksHere(settings?.link),
    ) ||
    [...(config?.navigation?.header ?? []), ...(config?.navigation?.footer ?? [])].some((item) =>
      linksHere(item.link),
    );
  return uses(store.design?.draft) || uses(store.design?.published);
}

export async function deleteCollection(sellerId, collectionId, { actorId = null, req } = {}) {
  const [store, collection] = await Promise.all([
    storeFor(sellerId),
    collectionFor(sellerId, collectionId),
  ]);
  if (inUse(store, collection._id)) {
    throw ApiError.conflict(
      'This collection is on your store page or in a menu. Remove it there, and publish, before deleting it.',
      { code: 'COLLECTION_IN_USE' },
    );
  }
  await StoreCollection.deleteOne({ _id: collection._id, seller: sellerId });

  await audit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.STORE_COLLECTION_DELETED,
    resourceId: collection._id,
    message: `Store collection "${collection.title}" deleted`,
    before: { title: collection.title, products: collection.products.length },
  });
}

/* ========================================================================== *
 * S6c. Collection pages, as shoppers see them
 * ========================================================================== */

/**
 * A store's collection by its handle, or by its id (collections made before
 * migration 040 have no handle). Null when there is none, or it is hidden:
 * the caller answers both with the same "not found".
 */
export async function findPublicCollection(store, ref) {
  // S6d. While an administrator's removal of the design stands, no collection pages.
  if (store?.design?.removal?.at) return null;
  const value = String(ref ?? '')
    .trim()
    .toLowerCase();
  if (!value) return null;
  const or = [{ handle: value }];
  if (/^[0-9a-f]{24}$/.test(value)) or.push({ _id: value });
  const collection = await StoreCollection.findOne({ seller: store.seller, $or: or }).lean();
  if (!collection || collection.visible === false) return null;
  return collection;
}

/** How a collection page is sorted when the shopper has not chosen. */
export const defaultCollectionSort = (collection) =>
  (collection.kind ?? MANUAL) === CATEGORY ? 'newest' : 'featured';

/**
 * A page of a collection's products, by the shoppers' rules (on sale, retail,
 * seller approved), through the store's own search. A hand-picked collection
 * sorted `featured` keeps the seller's order; a category collection has no
 * order of its own, so `featured` means newest.
 */
export async function publicCollectionProducts(store, collection, { sort, page = 1, limit = 24 }) {
  const sellerId = store.seller;
  if ((collection.kind ?? MANUAL) === CATEGORY) {
    if (!collection.category) return { items: [], total: 0, page, limit, sort };
    const result = await searchProducts({
      sellerId,
      category: String(collection.category),
      sort: sort === 'featured' ? 'newest' : sort,
      page,
      limit,
    });
    return { items: result.items, total: result.total, page, limit, sort: result.sort };
  }

  const ids = (collection.products ?? []).map(String);
  if (ids.length === 0) return { items: [], total: 0, page, limit, sort };
  if (sort === 'featured') {
    // At most `productsMax` picks: all of them, then the page, in the seller's order.
    const all = await searchProducts({
      sellerId,
      productIds: ids,
      sort: 'newest',
      page: 1,
      limit: STORE_COLLECTION_LIMITS.productsMax,
    });
    const byId = new Map(all.items.map((item) => [item.id, item]));
    const ordered = ids.map((id) => byId.get(id)).filter(Boolean);
    return {
      items: ordered.slice((page - 1) * limit, page * limit),
      total: ordered.length,
      page,
      limit,
      sort: 'featured',
    };
  }
  const result = await searchProducts({ sellerId, productIds: ids, sort, page, limit });
  return { items: result.items, total: result.total, page, limit, sort: result.sort };
}

export const storeCollectionsService = Object.freeze({
  findPublicCollection,
  defaultCollectionSort,
  publicCollectionProducts,
  toCollectionJSON,
  listCollections,
  getCollection,
  createCollection,
  updateCollection,
  deleteCollection,
});

export default storeCollectionsService;
