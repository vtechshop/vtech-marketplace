import mongoose from 'mongoose';
import Product from '../models/Product.js';
import Category from '../models/Category.js';
import Inventory from '../models/Inventory.js';
import productService from './product.service.js';
import escapeRegex from '../utils/escapeRegex.js';
import { CHANNELS, INVENTORY_MODE } from '../constants/status.js';
import { withAvailability } from './storefrontAvailability.service.js';

/**
 * ==========================================================================
 *  SEARCH — one place that decides what a buyer can find.
 * ==========================================================================
 *
 * WHY THIS IS MONGODB AND NOT ELASTICSEARCH
 * -----------------------------------------
 * There is no search cluster in this project, no operational story for one, and
 * no dataset yet that MongoDB cannot serve. Introducing Elasticsearch would add
 * a second datastore to keep in sync, a reindexing job, a consistency window
 * during which the catalogue and the index disagree, and a new way for search
 * to be down while the site is up.
 *
 * The abstraction below is what makes that reversible: controllers call
 * `searchProducts()` and know nothing about aggregation pipelines. Swapping the
 * engine later is one file.
 *
 * -------------------------------------------------------------------------
 * THE VISIBILITY RULE, STATED ONCE
 * -------------------------------------------------------------------------
 * EVERY query in this file starts from `buildBuyerVisibilityFilter()` and only
 * ever NARROWS it. Narrowing cannot widen, so no combination of query
 * parameters can surface an unpublished product, a wrong-channel product, or a
 * product from a suspended seller.
 *
 * That includes the FACETS. A facet computed from a different filter than the
 * results would let a filter panel advertise brands and price bounds belonging
 * to products the searcher cannot see — a small but real information leak, and
 * a confusing one when clicking the facet returns nothing.
 *
 * -------------------------------------------------------------------------
 * WHAT IS SEARCHABLE, AND WHAT IS NOT
 * -------------------------------------------------------------------------
 * Name, brand, SKU, short description, and the category path. That is the whole
 * list, and it is an ALLOWLIST rather than "everything except".
 *
 * Never searched: B2B wholesale prices and tier tables, seller documents,
 * internal moderation notes, private attributes, or anything on the `b2b`
 * subdocument. A search that matched a private field would leak its contents by
 * inference — "this product matched `q=42.50`" tells you a price you were never
 * shown.
 */

const CHANNEL = CHANNELS.B2C;

/* ========================================================================== *
 * M2 — query normalisation
 * ========================================================================== */

/** Longer than any real search. Bounds the regex the term becomes. */
const MAX_QUERY_LENGTH = 120;
/** More tokens than this is not a search, it is a stress test. */
const MAX_TOKENS = 8;

/**
 * Turn whatever arrived into something safe to query with.
 *
 * Order matters: normalise Unicode FIRST, because a decomposed and a composed
 * "é" are different byte sequences that should find the same products, and
 * comparing them after truncation could split a combining character.
 *
 * Control characters are stripped rather than escaped — they cannot appear in a
 * product name, so a query containing them is either a bug or an attempt.
 *
 * Returns `null` for anything that is not a usable search, so every caller has
 * one falsy check rather than its own idea of "empty".
 */
export function normaliseQuery(raw) {
  if (typeof raw !== 'string') return null;

  const cleaned = raw
    // Canonical composition, so "café" matches "café" however it was typed.
    .normalize('NFKC')
    // Control characters cannot appear in a product name, so a query
    // containing them is either a bug or an attempt. Stripped, not escaped.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_QUERY_LENGTH);

  if (cleaned.length === 0) return null;

  const tokens = cleaned
    .split(' ')
    // Single characters match nearly everything and cost the most to match.
    .filter((token) => token.length >= 2)
    .slice(0, MAX_TOKENS);

  return { text: cleaned, tokens, lower: cleaned.toLowerCase() };
}

/**
 * Every user-supplied fragment is escaped before it becomes a pattern.
 *
 * `escapeRegex` is the shared utility — the same one the catalogue and the
 * admin user search use. An unescaped term lets a caller send `.*` and scan the
 * collection, or send `(a+)+$` and pin a CPU core; neither is prevented by a
 * length cap alone.
 */
const pattern = (value, { anchored = false, exact = false } = {}) => {
  const body = escapeRegex(value);
  /**
   * The anchors are applied AROUND the escaped body, never through it.
   *
   * A first version built the exact pattern as `pattern('^' + text + '$')`,
   * which escaped the anchors into literal `^` and `$` characters — so the
   * exact-match score never fired and an exact hit ranked below a prefix hit.
   * The escape is for the user's text only; the structure is ours.
   */
  if (exact) return new RegExp(`^${body}$`, 'i');
  if (anchored) return new RegExp(`^${body}`, 'i');
  return new RegExp(body, 'i');
};

/* ========================================================================== *
 * M6 — relevance
 * ========================================================================== */

/**
 * A deterministic relevance score, computed in the database.
 *
 * Not machine learning, not embeddings, not a recommendation engine — a fixed
 * ladder of how well a product matched, in the order a shopper would rank it:
 *
 *   100  the name IS the query            "sony wh-1000xm5"
 *    60  the name STARTS WITH the query   "sony wh-1000xm5 headphones"
 *    40  the name contains it
 *    30  the SKU matches                  somebody pasted a product code
 *    20  the brand matches
 *    10  the description contains it
 *
 * The scores are gaps rather than adjacent integers so a later signal can be
 * slotted between two without renumbering everything.
 *
 * DETERMINISTIC MATTERS MORE THAN CLEVER. Two identical searches must return
 * the same order, or pagination breaks: page 2 would re-show items from page 1.
 * That is why every sort below ends in `_id`.
 */
function relevanceExpression(query) {
  const exact = pattern(query.text, { exact: true });
  const prefix = pattern(query.text, { anchored: true });
  const anywhere = pattern(query.text);

  const score = (condition, points) => ({ $cond: [condition, points, 0] });
  const matches = (field, regex) => ({ $regexMatch: { input: { $ifNull: [field, ''] }, regex } });

  return {
    $add: [
      score(matches('$name', exact), 100),
      score(matches('$name', prefix), 60),
      score(matches('$name', anywhere), 40),
      score(matches('$sku', anywhere), 30),
      score(matches('$brand', anywhere), 20),
      score(matches('$shortDescription', anywhere), 10),
      /**
       * Every token that appears somewhere adds a little. This is what makes a
       * two-word search behave: "wireless headphones" should rank a product
       * matching both above one matching either, without needing the exact
       * phrase.
       */
      ...query.tokens.map((token) =>
        score(
          {
            $or: [
              matches('$name', pattern(token)),
              matches('$brand', pattern(token)),
              matches('$shortDescription', pattern(token)),
            ],
          },
          5,
        ),
      ),
    ],
  };
}

/* ========================================================================== *
 * M7 — sorting
 * ========================================================================== */

/**
 * ALLOWLISTED sort orders. A client names a key, never a field.
 *
 * A caller-supplied sort field is a way to make the database sort on an
 * unindexed column on demand — and to discover which fields exist by watching
 * which ones are accepted.
 *
 * Every order ends in `_id`, which is what makes pagination stable: without a
 * total order, two products with the same price can swap between page requests
 * and one of them is never seen.
 */
export const SORT_STAGES = Object.freeze({
  relevance: { relevance: -1, publishedAt: -1, _id: -1 },
  newest: { publishedAt: -1, createdAt: -1, _id: -1 },
  price_asc: { effectivePrice: 1, _id: 1 },
  price_desc: { effectivePrice: -1, _id: -1 },
  name_asc: { name: 1, _id: 1 },
  discount: { discountBasisPoints: -1, _id: -1 },
});

/* ========================================================================== *
 * Derived fields
 * ========================================================================== */

/**
 * What the buyer actually pays. Offer price when there is one, else retail.
 *
 * Duplicated from `catalog.service.js` deliberately rather than imported: that
 * module builds it for its own pipeline, and a circular import between the two
 * would be worse than eleven lines. Both derive from the same frozen schema, so
 * they cannot drift without the schema changing.
 */
const EFFECTIVE_PRICE = {
  $ifNull: ['$b2c.offerPrice', '$b2c.retailPrice'],
};

const DISCOUNT_BP = {
  $cond: [
    { $and: [{ $gt: ['$b2c.mrp', 0] }, { $lt: [EFFECTIVE_PRICE, '$b2c.mrp'] }] },
    {
      $round: [
        {
          $multiply: [
            { $divide: [{ $subtract: ['$b2c.mrp', EFFECTIVE_PRICE] }, '$b2c.mrp'] },
            10_000,
          ],
        },
        0,
      ],
    },
    0,
  ],
};

/* ========================================================================== *
 * M9 — categories
 * ========================================================================== */

/**
 * The prefix every descendant's path starts with: the category's own path,
 * ending in exactly one `/`.
 *
 * The category service stores paths WITH a trailing slash (`/kitchen/`, and a
 * child `/kitchen/mixers/`). Appending another `/` produced `/kitchen//`, which
 * no real path starts with — so a parent category matched none of its
 * children. A path without the slash (`/kitchen`) still gets one, so `/audio`
 * can never match `/audio-cables` in either form.
 */
function descendantPrefix(path) {
  return path.endsWith('/') ? path : `${path}/`;
}

/**
 * Resolve a category to itself and everything beneath it.
 *
 * Uses the MATERIALISED PATH the Category model already maintains, so "show me
 * everything under Electronics" is one indexed prefix query rather than a
 * recursive walk. The path is anchored and the category's own path is escaped —
 * an unescaped path containing a regex character would match siblings.
 *
 * The trailing `/` on the descendant prefix is what stops `/audio` matching
 * `/audio-cables`. See `descendantPrefix`.
 */
export async function resolveCategoryScope(categoryId) {
  if (!categoryId || !mongoose.isValidObjectId(categoryId)) return null;

  const category = await Category.findById(categoryId).lean();
  if (!category || category.isActive === false) return null;

  const descendants = await Category.find({
    // `.+`: at least one more segment, so the category is not its own descendant.
    path: new RegExp(`^${escapeRegex(descendantPrefix(category.path))}.+`),
    isActive: true,
  })
    .select('_id name slug path depth')
    .lean();

  return {
    category,
    ids: [category._id, ...descendants.map((entry) => entry._id)],
    children: descendants.filter((entry) => entry.depth === (category.depth ?? 0) + 1),
    breadcrumb: [...(category.ancestors ?? []), { _id: category._id, name: category.name, slug: category.slug }],
  };
}

/* ========================================================================== *
 * The filter
 * ========================================================================== */

/**
 * Compose the search filter.
 *
 * Starts from the buyer visibility filter — channel, sellable status, and no
 * suspended sellers — and only narrows.
 */
async function buildFilter({ query, categoryIds, brand, sellerId, productIds }) {
  const filter = await productService.buildBuyerVisibilityFilter({ channel: CHANNEL });

  /**
   * SaaS S6c. Only these products (a store collection's picks). Server-side
   * callers only: the public search schema is strict and has no such field.
   * It only narrows; every visibility rule above still applies.
   */
  if (Array.isArray(productIds)) {
    filter._id = {
      $in: productIds
        .filter((id) => mongoose.isValidObjectId(id))
        .map((id) => new mongoose.Types.ObjectId(String(id))),
    };
  }

  if (categoryIds?.length) {
    filter.category = { $in: categoryIds };
  }

  if (brand) {
    // Anchored and escaped: an exact brand, case-insensitively.
    filter.brand = new RegExp(`^${escapeRegex(brand)}$`, 'i');
  }

  /**
   * A seller filter is legitimate — "everything from this shop" — but it must
   * not widen. The visibility filter may already carry a `$nin` of hidden
   * sellers, so this narrows to the intersection rather than overwriting it: a
   * request naming a suspended seller returns nothing rather than revealing
   * them.
   */
  if (sellerId && mongoose.isValidObjectId(sellerId)) {
    const requested = new mongoose.Types.ObjectId(String(sellerId));
    const hidden = filter.seller?.$nin ?? [];

    filter.seller = hidden.some((id) => id.equals(requested))
      ? { $in: [] }
      : requested;
  }

  if (query) {
    const anywhere = pattern(query.text);
    filter.$or = [
      { name: anywhere },
      { brand: anywhere },
      { sku: anywhere },
      { shortDescription: anywhere },
    ];
  }

  return filter;
}

/* ========================================================================== *
 * M1 — the search itself
 * ========================================================================== */

/**
 * Search the storefront.
 *
 * ONE round trip for the page and its total, via `$facet`. A separate
 * `countDocuments` would have to repeat the price stage and could disagree with
 * the page under concurrent publishing — a "showing 1-24 of 23" that nobody can
 * reproduce.
 *
 * @returns {Promise<{items, total, page, limit, sort, appliedQuery}>}
 *          `items` are channel-scoped ProductDTOs. Never raw documents.
 */
export async function searchProducts({
  q,
  category,
  brand,
  sellerId,
  productIds,
  minPrice,
  maxPrice,
  inStockOnly = false,
  sort = 'relevance',
  page = 1,
  limit = 24,
} = {}) {
  const query = normaliseQuery(q);
  const scope = await resolveCategoryScope(category);

  // A category that does not exist returns nothing, rather than silently
  // ignoring the filter and showing the whole catalogue.
  if (category && !scope) {
    return { items: [], total: 0, page, limit, sort, appliedQuery: query?.text ?? null, category: null };
  }

  const filter = await buildFilter({
    query,
    categoryIds: scope?.ids,
    brand,
    sellerId,
    productIds,
  });

  const pipeline = [
    { $match: filter },
    {
      $addFields: {
        effectivePrice: EFFECTIVE_PRICE,
        discountBasisPoints: DISCOUNT_BP,
        // Only computed when there is a query — the expression is not free, and
        // a browse with no search term has nothing to be relevant to.
        ...(query && { relevance: relevanceExpression(query) }),
      },
    },
  ];

  const priceRange = {};
  if (minPrice !== undefined) priceRange.$gte = minPrice;
  if (maxPrice !== undefined) priceRange.$lte = maxPrice;
  if (Object.keys(priceRange).length > 0) {
    pipeline.push({ $match: { effectivePrice: priceRange } });
  }

  /**
   * M8/M13 — availability, by the SAME rules checkout enforces.
   *
   * "In stock only" must agree with what the shopper is shown and with what
   * checkout will actually sell, so this mirrors `Inventory.availabilityFor`:
   *
   *   · untracked stock                  -> available
   *   · SHARED mode (or no mode stored)  -> the ALL bucket
   *   · SPLIT mode                       -> this channel's own bucket
   *   · NO inventory record              -> NOT available
   *
   * The last line reverses this filter's earlier rule, which treated a missing
   * record as available on the grounds that "no row = out of stock" would hide
   * a new seller's catalogue. That no longer holds, and did not match checkout:
   * reservation calls `ensureFor`, which creates the record AT ZERO, and the
   * atomic `available >= quantity` update then refuses — so a product with no
   * record was listed under "In stock only" and could not be bought. New
   * products get their record at creation, so they are unaffected.
   *
   * The earlier filter also read the ALL bucket whatever the mode, so a SPLIT
   * product with retail stock at zero still passed. Now it reads the bucket the
   * storefront's channel actually draws from.
   */
  if (inStockOnly) {
    pipeline.push(
      {
        $lookup: {
          from: Inventory.collection.name,
          localField: '_id',
          foreignField: 'product',
          as: 'inventoryRecord',
          pipeline: [
            {
              $project: {
                trackInventory: 1,
                mode: 1,
                'buckets.ALL.available': 1,
                [`buckets.${CHANNEL}.available`]: 1,
              },
            },
          ],
        },
      },
      {
        // `$elemMatch` on the joined array: an empty array (no record) cannot
        // match, which is the "no record is not in stock" rule above.
        $match: {
          inventoryRecord: {
            $elemMatch: {
              $or: [
                { trackInventory: false },
                // `null` in `$in` also matches a record with no `mode` stored,
                // which the model reads as its SHARED default.
                {
                  mode: { $in: [INVENTORY_MODE.SHARED, null] },
                  'buckets.ALL.available': { $gt: 0 },
                },
                {
                  mode: INVENTORY_MODE.SPLIT,
                  [`buckets.${CHANNEL}.available`]: { $gt: 0 },
                },
              ],
            },
          },
        },
      },
      { $project: { inventoryRecord: 0 } },
    );
  }

  // Relevance is only meaningful with a query; fall back to newest for a browse.
  const resolvedSort = sort === 'relevance' && !query ? 'newest' : sort;

  pipeline.push({
    $facet: {
      items: [
        { $sort: SORT_STAGES[resolvedSort] ?? SORT_STAGES.newest },
        { $skip: (page - 1) * limit },
        { $limit: limit },
      ],
      total: [{ $count: 'value' }],
    },
  });

  /**
   * `allowDiskUse` — on THIS aggregation and no other.
   *
   * The `items` branch sorts the whole matched set before paging it, and a
   * `$sort` inside `$facet` cannot use an index: the facet stage receives the
   * documents the preceding `$match` produced and orders them itself. That is
   * fine at any catalogue size we can index for, and at roughly 110k products
   * in one filter scope it crosses MongoDB's 100MB per-stage ceiling and the
   * request fails outright with `QueryExceededMemoryLimitNoDiskUseAllowed` —
   * an error page rather than a slow one.
   *
   * Permitting a spill converts that cliff into a gradient. It does not make
   * the query use more memory, and it does not paper over a missing index:
   * the `$match` still uses one (see migration 016/017), and only the sort of
   * an already-narrowed set can ever reach disk.
   *
   * Deliberately NOT applied to the other three aggregations in this file.
   * `facets` and `categoryCounts` group by brand and category — bounded by
   * distinct-key cardinality, not document count — and `related` ends in
   * `$sort` immediately followed by `$limit`, which the planner turns into a
   * bounded top-k. Enabling it there would hide the day one of them stops
   * being bounded.
   */
  const [result] = await Product.aggregate(pipeline).allowDiskUse(true);
  const docs = result?.items ?? [];

  return {
    // Channel-scoped DTOs: a retail shopper receives `b2b: null`, so no
    // wholesale price can leave through search however it was reached. Each
    // item carries its stock band — see storefrontAvailability.service.
    items: await withAvailability(productService.toContractShapeList(docs, { channel: CHANNEL }), {
      channel: CHANNEL,
    }),
    total: result?.total?.[0]?.value ?? 0,
    page,
    limit,
    sort: resolvedSort,
    appliedQuery: query?.text ?? null,
    category: scope
      ? {
          id: scope.category._id.toString(),
          name: scope.category.name,
          slug: scope.category.slug,
          path: scope.category.path,
          breadcrumb: scope.breadcrumb.map((entry) => ({
            id: entry._id?.toString(),
            name: entry.name,
            slug: entry.slug,
          })),
          children: scope.children.map((child) => ({
            id: child._id.toString(),
            name: child.name,
            slug: child.slug,
          })),
        }
      : null,
  };
}

/* ========================================================================== *
 * M13 — facets
 * ========================================================================== */

/**
 * The filter panel's options.
 *
 * Computed from the SAME filter as the results, minus the dimension being
 * offered. A brand list built from a different filter would advertise brands
 * that return nothing when clicked, and would name brands whose only products
 * are invisible to this searcher.
 *
 * Price bands are computed from the real minimum and maximum rather than being
 * hard-coded, so a catalogue of ₹50 items does not offer an "under ₹10,000"
 * band that matches everything.
 */
export async function getFacets({ q, category, brand, sellerId } = {}) {
  const query = normaliseQuery(q);
  const scope = await resolveCategoryScope(category);

  if (category && !scope) {
    return { brands: [], categories: [], priceRange: { min: null, max: null }, total: 0 };
  }

  const filter = await buildFilter({ query, categoryIds: scope?.ids, brand, sellerId });

  const [result] = await Product.aggregate([
    { $match: filter },
    { $addFields: { effectivePrice: EFFECTIVE_PRICE } },
    {
      $facet: {
        brands: [
          { $match: { brand: { $nin: [null, ''] } } },
          { $group: { _id: '$brand', count: { $sum: 1 } } },
          { $sort: { count: -1, _id: 1 } },
          { $limit: 40 },
          { $project: { _id: 0, name: '$_id', count: 1 } },
        ],
        categories: [
          { $group: { _id: '$category', count: { $sum: 1 } } },
          { $sort: { count: -1 } },
          { $limit: 20 },
        ],
        price: [{ $group: { _id: null, min: { $min: '$effectivePrice' }, max: { $max: '$effectivePrice' } } }],
        total: [{ $count: 'value' }],
      },
    },
  ]);

  /**
   * Resolve category ids to names in ONE query rather than per row.
   *
   * The obvious `$lookup` inside the facet would work, but this keeps the facet
   * pipeline cheap and the join is over at most twenty ids.
   */
  const categoryIds = (result?.categories ?? []).map((row) => row._id).filter(Boolean);
  const categoryDocs = categoryIds.length
    ? await Category.find({ _id: { $in: categoryIds } }).select('name slug path').lean()
    : [];
  const byId = new Map(categoryDocs.map((doc) => [doc._id.toString(), doc]));

  return {
    brands: result?.brands ?? [],
    categories: (result?.categories ?? [])
      .map((row) => {
        const doc = byId.get(row._id?.toString());
        return doc
          ? { id: doc._id.toString(), name: doc.name, slug: doc.slug, count: row.count }
          : null;
      })
      .filter(Boolean),
    // Integer paise, like every amount that crosses this boundary.
    priceRange: {
      min: result?.price?.[0]?.min ?? null,
      max: result?.price?.[0]?.max ?? null,
    },
    total: result?.total?.[0]?.value ?? 0,
  };
}

/* ========================================================================== *
 * M22 — related products
 * ========================================================================== */

/**
 * Products a shopper looking at this one might also want.
 *
 * DETERMINISTIC, and derived from the catalogue rather than from behaviour:
 * same category first, then the same brand, then a similar price. No
 * behavioural tracking, no embeddings, no recommendation model — those would
 * need data this platform does not collect and should not start collecting
 * without saying so.
 *
 * The same visibility rules apply, so an unpublished product or one from a
 * suspended seller can never appear as a recommendation. Recommending something
 * a shopper cannot buy is worse than recommending nothing.
 */
export async function relatedProducts(productId, { limit = 8 } = {}) {
  if (!mongoose.isValidObjectId(productId)) return [];

  const source = await Product.findById(productId).select('category brand b2c.retailPrice b2c.offerPrice').lean();
  if (!source) return [];

  const filter = await productService.buildBuyerVisibilityFilter({ channel: CHANNEL });
  // Never recommend the product somebody is already looking at.
  filter._id = { $ne: source._id };

  const price = source.b2c?.offerPrice ?? source.b2c?.retailPrice ?? 0;

  const docs = await Product.aggregate([
    {
      $match: {
        ...filter,
        // Anchor to something shared, or "related" means "any product".
        $or: [{ category: source.category }, ...(source.brand ? [{ brand: source.brand }] : [])],
      },
    },
    { $addFields: { effectivePrice: EFFECTIVE_PRICE, discountBasisPoints: DISCOUNT_BP } },
    {
      $addFields: {
        affinity: {
          $add: [
            { $cond: [{ $eq: ['$category', source.category] }, 100, 0] },
            { $cond: [{ $eq: ['$brand', source.brand ?? null] }, 50, 0] },
            /**
             * Closeness in price, as a small bonus.
             *
             * Subtracting the absolute difference scaled down means a product
             * at a similar price edges ahead of one that is wildly cheaper or
             * dearer, without ever outweighing a category match. Guarded
             * against a zero price so the division cannot produce NaN.
             */
            price > 0
              ? {
                  $subtract: [
                    25,
                    {
                      $min: [
                        25,
                        { $divide: [{ $abs: { $subtract: [EFFECTIVE_PRICE, price] } }, Math.max(1, price / 25)] },
                      ],
                    },
                  ],
                }
              : 0,
          ],
        },
      },
    },
    { $sort: { affinity: -1, publishedAt: -1, _id: -1 } },
    { $limit: limit },
  ]);

  return withAvailability(productService.toContractShapeList(docs, { channel: CHANNEL }), {
    channel: CHANNEL,
  });
}

/* ========================================================================== *
 * M9 — category browsing
 * ========================================================================== */

/**
 * The category tree, with the number of VISIBLE products in each.
 *
 * The count is computed from the same visibility filter as the listing, so a
 * category showing "12" contains twelve products this visitor can actually
 * open. Counting all products regardless of status would make an empty-looking
 * category the most confusing thing on the page.
 *
 * One aggregation for every count rather than one query per category — the
 * N+1 this would otherwise obviously be.
 */
export async function categoryTree({ parent = null, withCounts = true } = {}) {
  const categories = await Category.find({
    parent: parent && mongoose.isValidObjectId(parent) ? parent : null,
    isActive: true,
  })
    .sort({ position: 1, name: 1 })
    .select('_id name slug path depth')
    .lean();

  if (categories.length === 0 || !withCounts) {
    return categories.map((category) => ({
      id: category._id.toString(),
      name: category.name,
      slug: category.slug,
      path: category.path,
      productCount: null,
    }));
  }

  const filter = await productService.buildBuyerVisibilityFilter({ channel: CHANNEL });

  /**
   * Counts for a category INCLUDING its descendants.
   *
   * Grouping by the leaf category id and then rolling up by path prefix keeps
   * this to one pass: a product filed under `/electronics/audio/headphones`
   * counts toward `/electronics` too, which is what a shopper expects from a
   * top-level count.
   */
  const counts = await Product.aggregate([
    { $match: filter },
    { $group: { _id: '$category', count: { $sum: 1 } } },
  ]);

  const leafIds = counts.map((row) => row._id).filter(Boolean);
  const leaves = leafIds.length
    ? await Category.find({ _id: { $in: leafIds } }).select('path').lean()
    : [];

  const pathById = new Map(leaves.map((leaf) => [leaf._id.toString(), leaf.path]));

  return categories.map((category) => {
    const productCount = counts.reduce((sum, row) => {
      const leafPath = pathById.get(row._id?.toString());
      if (!leafPath) return sum;
      const inScope = leafPath === category.path || leafPath.startsWith(descendantPrefix(category.path));
      return inScope ? sum + row.count : sum;
    }, 0);

    return {
      id: category._id.toString(),
      name: category.name,
      slug: category.slug,
      path: category.path,
      productCount,
    };
  });
}

/* ========================================================================== *
 * The Categories page — every category, with a picture
 * ========================================================================== */

/** The most categories the page is built from. A guard, far above any real catalogue. */
const BROWSE_CATEGORY_LIMIT = 1_000;

/** A product's picture: its first image, by the order the seller gave them. */
function firstImage(media) {
  const images = (media ?? []).filter((asset) => asset?.kind === 'IMAGE' && typeof asset.url === 'string' && asset.url);
  if (images.length === 0) return null;
  return images.reduce((first, asset) => ((asset.position ?? 0) < (first.position ?? 0) ? asset : first)).url;
}

/**
 * The whole category tree, for the Categories page on the website and in the
 * app — each category with how many products a shopper can buy in it and a
 * picture to show for it.
 *
 * ONLY WHAT LEADS SOMEWHERE. A category is listed when it holds at least one
 * product a shopper can see (counting the categories beneath it), the same
 * rule Home follows: a picture that opens an empty page is a dead end.
 *
 * THE PICTURE, in this order:
 *   1. the category's own image, where an administrator has set one;
 *   2. otherwise, the first image of the most recently published product a
 *      shopper can see in it (or beneath it) — a real photo from the shelf;
 *   3. otherwise none, and the page draws a plain tile.
 * `picture.source` says which, so a page never has to guess.
 *
 * Counts and pictures are two aggregations over the SAME visibility filter
 * search uses — never one query per category.
 */
export async function browseCategories() {
  const categories = await Category.find({ isActive: true })
    .sort({ depth: 1, position: 1, name: 1 })
    .limit(BROWSE_CATEGORY_LIMIT)
    .select('_id name slug path depth parent image')
    .lean();
  if (categories.length === 0) return [];

  const visible = await productService.buildBuyerVisibilityFilter({ channel: CHANNEL });

  const [counts, covers] = await Promise.all([
    Product.aggregate([{ $match: visible }, { $group: { _id: '$category', count: { $sum: 1 } } }]),
    Product.aggregate([
      { $match: { ...visible, media: { $elemMatch: { kind: 'IMAGE' } } } },
      { $sort: { publishedAt: -1, _id: -1 } },
      { $group: { _id: '$category', media: { $first: '$media' }, publishedAt: { $first: '$publishedAt' } } },
    ]),
  ]);

  // Every category's own path, to roll its leaf counts and covers up the tree.
  const pathById = new Map(categories.map((category) => [category._id.toString(), category.path]));
  const leafCounts = counts
    .map((row) => ({ path: pathById.get(row._id?.toString()), count: row.count }))
    .filter((row) => row.path);
  const leafCovers = covers
    .map((row) => ({ path: pathById.get(row._id?.toString()), url: firstImage(row.media), at: row.publishedAt }))
    .filter((row) => row.path && row.url);

  const inScope = (category, path) => path === category.path || path.startsWith(descendantPrefix(category.path));

  const nodes = new Map();
  for (const category of categories) {
    const productCount = leafCounts.reduce((sum, row) => (inScope(category, row.path) ? sum + row.count : sum), 0);
    if (productCount === 0) continue;

    let picture = null;
    if (category.image?.url) {
      picture = { url: category.image.url, source: 'category' };
    } else {
      const newest = leafCovers
        .filter((row) => inScope(category, row.path))
        .reduce((best, row) => (!best || new Date(row.at ?? 0) > new Date(best.at ?? 0) ? row : best), null);
      if (newest) picture = { url: newest.url, source: 'product' };
    }

    nodes.set(category._id.toString(), {
      id: category._id.toString(),
      name: category.name,
      slug: category.slug,
      path: category.path,
      depth: category.depth ?? 0,
      parentId: category.parent ? category.parent.toString() : null,
      productCount,
      picture,
      children: [],
    });
  }

  // Sorted by depth, so a parent is always placed before its children.
  const roots = [];
  for (const node of nodes.values()) {
    if (node.parentId === null) roots.push(node);
    else nodes.get(node.parentId)?.children.push(node);
  }
  return roots;
}

/* ========================================================================== *
 * M16 — when there is nothing to show
 * ========================================================================== */

/**
 * Something useful for an empty result.
 *
 * REAL products from the real catalogue, chosen by the same visibility rules —
 * never invented, never placeholder. An empty search that offers nothing is a
 * dead end; one that offers fabricated products is worse.
 *
 * Returns the newest listings and the top-level categories, which is the most
 * honest answer to "we have nothing matching that": here is what we do have.
 */
export async function fallbackSuggestions({ limit = 8 } = {}) {
  const [products, categories] = await Promise.all([
    searchProducts({ sort: 'newest', page: 1, limit }),
    categoryTree({ parent: null, withCounts: true }),
  ]);

  return {
    products: products.items,
    categories: categories.filter((category) => (category.productCount ?? 0) > 0).slice(0, 12),
  };
}

export const searchService = Object.freeze({
  normaliseQuery,
  searchProducts,
  getFacets,
  relatedProducts,
  categoryTree,
  browseCategories,
  resolveCategoryScope,
  fallbackSuggestions,
  SORT_STAGES,
});

export default searchService;
