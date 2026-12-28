import Store from '../models/Store.js';
import StoreCollection from '../models/StoreCollection.js';
import Product from '../models/Product.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import { STORE_COLLECTION_LIMITS } from '../constants/storeSections.js';
import { recordAudit } from './auditLog.service.js';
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
 * A collection used by a section (draft or published) cannot be deleted:
 * the seller removes it from their page first.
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
  const products = await ownProducts(sellerId, input.productIds);
  const collection = await StoreCollection.create({
    store: store._id,
    seller: sellerId,
    title: input.title,
    description: input.description ?? '',
    products,
    createdBy: actorId,
  });

  await audit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.STORE_COLLECTION_CREATED,
    resourceId: collection._id,
    message: `Store collection "${collection.title}" created with ${products.length} products`,
    after: { title: collection.title, products: products.length },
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
  const before = { title: collection.title, products: collection.products.length };

  if (input.title !== undefined) collection.title = input.title;
  if (input.description !== undefined) collection.description = input.description ?? '';
  if (input.productIds !== undefined) {
    collection.products = await ownProducts(sellerId, input.productIds);
  }
  await collection.save();

  await audit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.STORE_COLLECTION_UPDATED,
    resourceId: collection._id,
    message: `Store collection "${collection.title}" updated`,
    before,
    after: { title: collection.title, products: collection.products.length },
  });
  return collection;
}

/** Is a section (draft or published) using this collection? */
function inUse(store, collectionId) {
  const uses = (config) =>
    (config?.homepage?.sections ?? []).some(
      (section) =>
        section.type === 'featuredCollection' &&
        String(section.settings?.collectionId) === String(collectionId),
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
      'This collection is on your store page. Remove its section, and publish, before deleting it.',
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

export const storeCollectionsService = Object.freeze({
  toCollectionJSON,
  listCollections,
  getCollection,
  createCollection,
  updateCollection,
  deleteCollection,
});

export default storeCollectionsService;
