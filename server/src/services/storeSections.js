import crypto from 'node:crypto';
import { z } from 'zod';
import Product from '../models/Product.js';
import Category from '../models/Category.js';
import StoreCollection from '../models/StoreCollection.js';
import StoreImage from '../models/StoreImage.js';
import {
  COLLECTION_LAYOUTS,
  HERO_ALIGNMENTS,
  IMAGE_SIDES,
  PRODUCT_GRID_SOURCES,
  STORE_COLLECTION_KINDS,
  STORE_NAVIGATION_LIMITS as NAV,
  STORE_PAGE_KEYS,
  STORE_PLATFORM_POLICIES,
  STORE_SECTION_ID_PATTERN,
  STORE_SECTION_LIMITS as L,
  STORE_SECTIONS_MAX,
  STORE_TRUST_BADGES,
} from '../constants/storeSections.js';
import { CHANNELS } from '../constants/status.js';
import { REPLACEMENT_WINDOW_DAYS } from '../domain/replacementWindow.js';
import { rules } from '../modules/shared/fields.validation.js';
import productService from './product.service.js';
import { searchProducts } from './search.service.js';
import { withAvailability } from './storefrontAvailability.service.js';
import productHandlesService from './productHandles.service.js';
import platformSettingsService from './platformSettings.service.js';

/**
 * ==========================================================================
 *  STORE SECTIONS (SaaS S6b): checking, and drawing, a store's home page
 * ==========================================================================
 *
 * CHECKING. Every section's settings pass a strict schema below (unknown
 * fields refused, every text length-limited, plain text only), then
 * `checkReferences` makes sure everything a section names is the store's
 * own: its products, its collections, its uploaded pictures, and categories
 * that exist. Run on every save, and again on publish.
 *
 * DRAWING. `renderSections` turns stored sections into what a page shows:
 * links resolved to the store's own paths, pictures with the stored address,
 * products by the marketplace's usual visibility rules (on sale, seller
 * approved), trust badges from real data. A section with nothing to show
 * (an emptied collection, a badge whose fact is not true now) is left out
 * rather than drawn empty.
 *
 * NOTHING HERE IS HTML. Text is returned as text; the website and the app
 * draw it as text. "Rich text" is a tiny subset (bold, italic, lists) the
 * clients parse themselves, never as markup.
 *
 * S6c. The same rules for the store's header and footer menus and its About
 * page: menu links are the same typed links as a section's (now also to a
 * collection, a store page or the whole catalogue), checked to be the
 * store's own on save and publish, and drawn as the store's own paths.
 */

const objectId = z
  .string()
  .regex(/^[0-9a-fA-F]{24}$/, 'Choose an item from the list')
  .transform((value) => value.toLowerCase());

/** Plain text through the shared rule: trimmed, no control characters, length-limited. */
function text(label, { max, required = true, multiline = false }) {
  return z
    .union([z.string(), z.null()])
    .optional()
    .transform((raw, ctx) => {
      const { value, error } = rules.checkText(raw ?? '', { label, max, required, multiline });
      if (error) {
        ctx.addIssue({ code: 'custom', message: error });
        return z.NEVER;
      }
      return value ?? null;
    });
}

const optionalTitle = () => text('Title', { max: L.titleMax, required: false });

/**
 * A picture the store uploaded. `url` may come back from the editor, but is
 * never trusted: `checkReferences` replaces it with the stored address.
 */
const imageRef = z
  .object({
    publicId: z.string().trim().min(1, 'Upload a picture').max(300),
    url: z.string().max(2048).optional(),
    alt: text('Picture description', { max: L.imageAltMax, required: false }),
  })
  .strict();

/** Where a link goes: typed, and only ever to the store's own pages. */
const link = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('storeHome') }).strict(),
  z.object({ kind: z.literal('catalog') }).strict(),
  z.object({ kind: z.literal('product'), productId: objectId }).strict(),
  z
    .object({ kind: z.literal('storeSearch'), q: text('Search words', { max: L.searchTermMax }) })
    .strict(),
  z.object({ kind: z.literal('collection'), collectionId: objectId }).strict(),
  z.object({ kind: z.literal('page'), page: z.enum(STORE_PAGE_KEYS) }).strict(),
]);

const SETTINGS = {
  hero: z
    .object({
      heading: text('Heading', { max: L.headingMax }),
      subheading: text('Subheading', { max: L.subheadingMax, required: false }),
      image: imageRef.nullable().default(null),
      cta: z
        .object({ label: text('Button label', { max: L.ctaLabelMax }), link })
        .strict()
        .nullable()
        .default(null),
      align: z.enum(HERO_ALIGNMENTS).default('left'),
    })
    .strict(),

  featuredCollection: z
    .object({
      collectionId: objectId,
      title: optionalTitle(),
      maxItems: z
        .number()
        .int()
        .min(L.featuredItemsMin)
        .max(L.featuredItemsMax)
        .default(L.featuredItemsDefault),
      layout: z.enum(COLLECTION_LAYOUTS).default('grid'),
    })
    .strict(),

  productGrid: z
    .object({
      title: optionalTitle(),
      source: z.enum(PRODUCT_GRID_SOURCES).default('newest'),
      categoryId: objectId.nullable().default(null),
      productIds: z
        .array(objectId)
        .max(L.manualProductsMax, `Choose at most ${L.manualProductsMax} products`)
        .default([]),
      maxItems: z
        .number()
        .int()
        .min(L.gridItemsMin)
        .max(L.gridItemsMax)
        .default(L.gridItemsDefault),
    })
    .strict()
    .superRefine((value, ctx) => {
      if (value.source === 'category' && !value.categoryId) {
        ctx.addIssue({ code: 'custom', path: ['categoryId'], message: 'Choose a category' });
      }
      if (value.source === 'manual' && value.productIds.length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['productIds'],
          message: 'Choose at least one product',
        });
      }
    })
    .transform((value) => ({
      ...value,
      categoryId: value.source === 'category' ? value.categoryId : null,
      productIds: value.source === 'manual' ? [...new Set(value.productIds)] : [],
    })),

  imageWithText: z
    .object({
      image: imageRef,
      heading: text('Heading', { max: L.headingMax }),
      body: text('Text', { max: L.imageWithTextBodyMax, required: false, multiline: true }),
      imageSide: z.enum(IMAGE_SIDES).default('left'),
    })
    .strict(),

  richText: z
    .object({
      heading: text('Heading', { max: L.headingMax, required: false }),
      body: text('Text', { max: L.richTextBodyMax, multiline: true }),
    })
    .strict(),

  banner: z
    .object({
      image: imageRef,
      link: link.nullable().default(null),
    })
    .strict(),

  testimonials: z
    .object({
      title: optionalTitle(),
      items: z
        .array(
          z
            .object({
              quote: text('Quote', { max: L.testimonialQuoteMax, multiline: true }),
              name: text('Name', { max: L.testimonialNameMax }),
            })
            .strict(),
        )
        .min(1, 'Add at least one quote')
        .max(L.testimonialsMax, `Add at most ${L.testimonialsMax} quotes`),
    })
    .strict(),

  faq: z
    .object({
      title: optionalTitle(),
      items: z
        .array(
          z
            .object({
              question: text('Question', { max: L.faqQuestionMax }),
              answer: text('Answer', { max: L.faqAnswerMax, multiline: true }),
            })
            .strict(),
        )
        .min(1, 'Add at least one question')
        .max(L.faqMax, `Add at most ${L.faqMax} questions`),
    })
    .strict(),

  contact: z
    .object({
      title: optionalTitle(),
      showEmail: z.boolean().default(true),
      showPhone: z.boolean().default(true),
      showAddress: z.boolean().default(false),
    })
    .strict()
    .refine((value) => value.showEmail || value.showPhone || value.showAddress, {
      message: 'Show at least one way to reach you',
    }),

  trustBadges: z
    .object({
      title: optionalTitle(),
      badges: z
        .array(z.enum(STORE_TRUST_BADGES))
        .min(1, 'Choose at least one badge')
        .max(STORE_TRUST_BADGES.length)
        .refine((list) => new Set(list).size === list.length, 'Choose each badge once'),
    })
    .strict(),
};

const sectionSchema = z.discriminatedUnion(
  'type',
  Object.entries(SETTINGS).map(([type, settings]) =>
    z
      .object({
        id: z.string().regex(STORE_SECTION_ID_PATTERN).optional(),
        type: z.literal(type),
        settings,
      })
      .strict(),
  ),
);

/** PUT /vendor/store/design/sections: the whole list, in order. */
export const sectionsBodySchema = z
  .object({
    sections: z
      .array(sectionSchema)
      .max(STORE_SECTIONS_MAX, `A home page has at most ${STORE_SECTIONS_MAX} sections`),
  })
  .strict();

const newSectionId = () => `sec_${crypto.randomBytes(6).toString('hex')}`;

/**
 * Give every section a stable id: the one it came with, or a new one if it
 * had none (a section just added) or repeats an earlier one (a copy).
 */
export function withSectionIds(sections) {
  const seen = new Set();
  return sections.map((section) => {
    let { id } = section;
    if (!id || seen.has(id)) id = newSectionId();
    seen.add(id);
    return { id, type: section.type, settings: section.settings };
  });
}

/** Parse stored sections again (publish, restore): the same schema as a save. */
export function parseStoredSections(sections) {
  return sectionsBodySchema.safeParse({ sections: sections ?? [] });
}

/* S6c. The header and footer menus, and the About page. */

const navItem = z.object({ label: text('Link name', { max: NAV.labelMax }), link }).strict();

/** PUT /vendor/store/design/navigation: both menus, each in order. */
export const navigationBodySchema = z
  .object({
    header: z
      .array(navItem)
      .max(NAV.headerMax, `The header has at most ${NAV.headerMax} links`)
      .default([]),
    footer: z
      .array(navItem)
      .max(NAV.footerMax, `The footer has at most ${NAV.footerMax} links`)
      .default([]),
  })
  .strict();

/** PUT /vendor/store/design/pages: the About page (null removes it). */
export const pagesBodySchema = z
  .object({
    about: z
      .object({
        heading: text('Heading', { max: NAV.aboutHeadingMax, required: false }),
        body: text('About text', { max: NAV.aboutBodyMax, multiline: true }),
      })
      .strict()
      .nullable(),
  })
  .strict();

/** Parse stored menus and pages again (publish, restore). */
export const parseStoredNavigation = (navigation) =>
  navigationBodySchema.safeParse({
    header: navigation?.header ?? [],
    footer: navigation?.footer ?? [],
  });
export const parseStoredPages = (pages) =>
  pagesBodySchema.safeParse({ about: pages?.about ?? null });

/** What a typed link names, added to `refs`. */
function addLinkRef(refs, value, path) {
  if (value?.kind === 'product') refs.products.push({ id: value.productId, path });
  if (value?.kind === 'collection') refs.collections.push({ id: value.collectionId, path });
}

/** Everything the sections name, by kind, with where each was named. */
function referencesOf(sections, navigation) {
  const refs = { products: [], collections: [], categories: [], images: [] };
  const linkRef = (value, path) => addLinkRef(refs, value, path);
  for (const menu of ['header', 'footer']) {
    (navigation?.[menu] ?? []).forEach((item, index) =>
      linkRef(item.link, ['navigation', menu, index, 'link'].join('.')),
    );
  }
  sections.forEach(({ type, settings }, index) => {
    const at = (...rest) => ['sections', index, 'settings', ...rest].join('.');
    if (settings.image) refs.images.push({ id: settings.image.publicId, path: at('image') });
    if (type === 'hero' && settings.cta) linkRef(settings.cta.link, at('cta', 'link'));
    if (type === 'banner') linkRef(settings.link, at('link'));
    if (type === 'productGrid') {
      if (settings.categoryId)
        refs.categories.push({ id: settings.categoryId, path: at('categoryId') });
      settings.productIds.forEach((id, position) =>
        refs.products.push({ id, path: at('productIds', position) }),
      );
    }
    if (type === 'featuredCollection') {
      refs.collections.push({ id: settings.collectionId, path: at('collectionId') });
    }
  });
  return refs;
}

const unique = (list) => [...new Set(list.map((entry) => entry.id))];

/**
 * Is everything the sections name this store's own? Returns the sections with
 * each picture's address taken from the store's upload record, and a problem
 * for each reference that is not the store's (or no longer exists).
 */
export async function checkReferences(store, sections, { navigation = null } = {}) {
  const refs = referencesOf(sections, navigation);
  const [products, collections, categories, images] = await Promise.all([
    refs.products.length
      ? Product.find({ _id: { $in: unique(refs.products) }, seller: store.seller })
          .select('_id')
          .lean()
      : [],
    refs.collections.length
      ? StoreCollection.find({ _id: { $in: unique(refs.collections) }, seller: store.seller })
          .select('_id')
          .lean()
      : [],
    refs.categories.length
      ? Category.find({ _id: { $in: unique(refs.categories) }, isActive: { $ne: false } })
          .select('_id')
          .lean()
      : [],
    refs.images.length
      ? StoreImage.find({ store: store._id, publicId: { $in: unique(refs.images) } })
          .select('publicId url')
          .lean()
      : [],
  ]);

  const ids = (rows) => new Set(rows.map((row) => String(row._id)));
  const found = {
    products: ids(products),
    collections: ids(collections),
    categories: ids(categories),
  };
  const urls = new Map(images.map((row) => [row.publicId, row.url]));

  const errors = [];
  const missing = (list, set, message) =>
    list.forEach((ref) => {
      if (!set.has(ref.id)) errors.push({ field: ref.path, message });
    });
  missing(refs.products, found.products, 'That product is not one of yours, or no longer exists.');
  missing(refs.collections, found.collections, 'That collection no longer exists.');
  missing(refs.categories, found.categories, 'That category is not available.');
  refs.images.forEach((ref) => {
    if (!urls.has(ref.id)) {
      errors.push({ field: ref.path, message: 'Upload this picture again from your store.' });
    }
  });

  const withUrls = sections.map((section) =>
    section.settings.image
      ? {
          ...section,
          settings: {
            ...section.settings,
            image: {
              publicId: section.settings.image.publicId,
              url: urls.get(section.settings.image.publicId) ?? null,
              alt: section.settings.image.alt ?? null,
            },
          },
        }
      : section,
  );
  return { sections: withUrls, errors };
}

/* ========================================================================== *
 * Drawing
 * ========================================================================== */

const B2C = CHANNELS.B2C;

/** The products shoppers may see, of this seller, by id, in the order asked. */
async function visibleByIds(sellerId, productIds) {
  const wanted = [...new Set(productIds.map(String))];
  if (wanted.length === 0) return new Map();
  const filter = await productService.buildBuyerVisibilityFilter({ channel: B2C });
  // Narrow to this seller without widening a hidden-seller exclusion (as search does).
  const hidden = filter.seller?.$nin ?? [];
  if (hidden.some((id) => String(id) === String(sellerId))) return new Map();
  filter.seller = sellerId;
  filter._id = { $in: wanted };
  const docs = await Product.find(filter).lean();
  const dtos = await withAvailability(productService.toContractShapeList(docs, { channel: B2C }), {
    channel: B2C,
  });
  return new Map(dtos.map((dto) => [dto.id, dto]));
}

const inOrder = (ids, byId, limit) =>
  ids
    .map((id) => byId.get(String(id)))
    .filter(Boolean)
    .slice(0, limit);

/**
 * The facts behind the trust badges, from real data only. A badge whose fact
 * is not true right now is null, and is not shown.
 */
export async function trustFacts(sellerId) {
  const filter = await productService.buildBuyerVisibilityFilter({ channel: B2C });
  const hidden = filter.seller?.$nin ?? [];
  const sellerHidden = hidden.some((id) => String(id) === String(sellerId));
  filter.seller = sellerId;

  const [delivery] = sellerHidden
    ? []
    : await Product.aggregate([
        { $match: filter },
        {
          $project: {
            charged: { $gt: [{ $ifNull: ['$b2c.deliveryChargeMinor', 0] }, 0] },
            threshold: { $ifNull: ['$b2c.freeDeliveryThresholdMinor', null] },
          },
        },
        {
          $group: {
            _id: null,
            products: { $sum: 1 },
            // A product that charges for delivery and never waives it.
            alwaysCharged: {
              $sum: { $cond: [{ $and: ['$charged', { $eq: ['$threshold', null] }] }, 1, 0] },
            },
            charged: { $sum: { $cond: ['$charged', 1, 0] } },
            // The highest threshold among products that charge: an order from
            // this store above it is free whatever is in it (order.service.js).
            highest: { $max: { $cond: ['$charged', '$threshold', null] } },
          },
        },
      ]);

  let freeDelivery = null;
  if (delivery && delivery.products > 0 && delivery.alwaysCharged === 0) {
    freeDelivery = { thresholdMinor: delivery.charged > 0 ? (delivery.highest ?? null) : null };
  }

  const cod = await platformSettingsService.codConfig();
  return {
    freeDelivery,
    replacement: { days: REPLACEMENT_WINDOW_DAYS },
    cashOnDelivery: cod.enabled ? { maxOrderMinor: cod.maxOrderAmount ?? null } : null,
  };
}

/** S6c. A collection's address part: its handle, or its id before migration 040 gives it one. */
export const collectionRef = (collection) => collection.handle || String(collection._id);

export const collectionPath = (slug, collection) =>
  `/store/${slug}/collections/${encodeURIComponent(collectionRef(collection))}`;

/**
 * S6c. Which store pages have something to show: About when the seller wrote
 * one, Contact when the store shows at least one way to reach it.
 */
export function pageAvailability(store, pages) {
  const contact = store.contact ?? {};
  const address =
    contact.showAddress &&
    [contact.addressLine, contact.city, contact.state, contact.pincode].some(Boolean);
  return {
    about: Boolean(pages?.about?.body),
    contact: Boolean(contact.email || contact.phone || address),
  };
}

/**
 * A typed link, as a path on this store, or null when there is nothing there
 * for a shopper (a product not on sale, a hidden or deleted collection, an
 * empty page).
 */
function resolveLink(value, { slug, visible, handles, collections, pages }) {
  if (!value) return null;
  const base = `/store/${slug}`;
  if (value.kind === 'storeHome') return { kind: 'storeHome', href: base };
  if (value.kind === 'catalog') return { kind: 'catalog', href: `${base}/products` };
  if (value.kind === 'storeSearch') {
    return { kind: 'storeSearch', q: value.q, href: `${base}?q=${encodeURIComponent(value.q)}` };
  }
  if (value.kind === 'product') {
    if (!visible.has(value.productId)) return null;
    const ref = handles[value.productId] ?? value.productId;
    return { kind: 'product', ref, href: `${base}/products/${encodeURIComponent(ref)}` };
  }
  if (value.kind === 'collection') {
    const collection = collections?.get(String(value.collectionId));
    if (!collection || collection.visible === false) return null;
    return {
      kind: 'collection',
      ref: collectionRef(collection),
      href: collectionPath(slug, collection),
    };
  }
  if (value.kind === 'page') {
    if (!pages?.[value.page]) return null;
    return { kind: 'page', page: value.page, href: `${base}/pages/${value.page}` };
  }
  return null;
}

/** The collections these links and sections name, this seller's only, by id. */
async function collectionsNamed(sellerId, ids) {
  const wanted = [...new Set(ids.filter(Boolean).map(String))];
  if (wanted.length === 0) return new Map();
  const rows = await StoreCollection.find({ _id: { $in: wanted }, seller: sellerId }).lean();
  return new Map(rows.map((row) => [String(row._id), row]));
}

/**
 * S6c. The products a collection shows, by the shoppers' rules: a hand-picked
 * one in the seller's order; a category one newest first, from the store's
 * own search (subcategories included).
 */
export async function collectionProducts(store, collection, { limit, visible }) {
  if (collection.kind === STORE_COLLECTION_KINDS.CATEGORY) {
    if (!collection.category) return [];
    const result = await searchProducts({
      sellerId: store.seller,
      category: String(collection.category),
      sort: 'newest',
      page: 1,
      limit,
    });
    return result.items;
  }
  return inOrder(collection.products ?? [], visible, limit);
}

const picture = (image) => (image?.url ? { url: image.url, alt: image.alt ?? null } : null);

/**
 * What a page shows for these sections, in order. `store` is the store record
 * (its slug, seller and contact details). Sections with nothing to show are
 * left out.
 */
export async function renderSections(store, sections, { pages = null } = {}) {
  const list = sections ?? [];
  if (list.length === 0) return [];
  const sellerId = store.seller;
  const linksOf = ({ type, settings }) =>
    [type === 'hero' ? settings.cta?.link : null, type === 'banner' ? settings.link : null].filter(
      Boolean,
    );

  // Everything named by id: manual grids, collections' products, linked products and collections.
  const collectionsById = await collectionsNamed(sellerId, [
    ...list
      .filter((section) => section.type === 'featuredCollection')
      .map((section) => section.settings.collectionId),
    ...list
      .flatMap(linksOf)
      .map((value) => (value.kind === 'collection' ? value.collectionId : null)),
  ]);

  const namedIds = [];
  for (const section of list) {
    const { type, settings } = section;
    if (type === 'productGrid' && settings.source === 'manual')
      namedIds.push(...settings.productIds);
    if (type === 'featuredCollection') {
      const collection = collectionsById.get(settings.collectionId);
      if (collection && collection.kind !== STORE_COLLECTION_KINDS.CATEGORY) {
        namedIds.push(...(collection.products ?? []).map(String));
      }
    }
    linksOf(section).forEach((value) => value.kind === 'product' && namedIds.push(value.productId));
  }
  const visible = await visibleByIds(sellerId, namedIds);

  // S6c. Category collections: the store's own search, like a category grid.
  const fromCategory = new Map();
  await Promise.all(
    list
      .filter((section) => section.type === 'featuredCollection')
      .map(async (section) => {
        const collection = collectionsById.get(section.settings.collectionId);
        if (collection?.kind !== STORE_COLLECTION_KINDS.CATEGORY || collection.visible === false)
          return;
        fromCategory.set(
          section.id,
          await collectionProducts(store, collection, {
            limit: section.settings.maxItems,
            visible,
          }),
        );
      }),
  );

  // Newest and category grids: the store's own search, as on its page.
  const searched = new Map();
  await Promise.all(
    list
      .filter((section) => section.type === 'productGrid' && section.settings.source !== 'manual')
      .map(async (section) => {
        const result = await searchProducts({
          sellerId,
          category:
            section.settings.source === 'category' ? section.settings.categoryId : undefined,
          sort: 'newest',
          page: 1,
          limit: section.settings.maxItems,
        });
        searched.set(section.id, result.items);
      }),
  );

  const shownIds = [
    ...visible.keys(),
    ...[...searched.values(), ...fromCategory.values()].flat().map((product) => product.id),
  ];
  const handles = await productHandlesService.handlesFor(shownIds);
  const facts = list.some((section) => section.type === 'trustBadges')
    ? await trustFacts(sellerId)
    : null;
  const context = {
    slug: store.slug,
    visible,
    handles,
    collections: collectionsById,
    pages: pages ?? pageAvailability(store, null),
  };
  const handlesOf = (products) =>
    Object.fromEntries(
      products
        .filter((product) => handles[product.id])
        .map((product) => [product.id, handles[product.id]]),
    );

  const rendered = [];
  for (const { id, type, settings } of list) {
    const base = { id, type };
    switch (type) {
      case 'hero': {
        const cta = settings.cta
          ? { label: settings.cta.label, link: resolveLink(settings.cta.link, context) }
          : null;
        rendered.push({
          ...base,
          heading: settings.heading,
          subheading: settings.subheading ?? null,
          image: picture(settings.image),
          cta: cta?.link ? cta : null,
          align: settings.align,
        });
        break;
      }
      case 'featuredCollection': {
        const collection = collectionsById.get(settings.collectionId);
        if (!collection || collection.visible === false) break;
        const products =
          collection.kind === STORE_COLLECTION_KINDS.CATEGORY
            ? (fromCategory.get(id) ?? [])
            : inOrder(collection.products ?? [], visible, settings.maxItems);
        if (products.length === 0) break;
        rendered.push({
          ...base,
          title: settings.title ?? collection.title,
          description: collection.description || null,
          layout: settings.layout,
          products,
          handles: handlesOf(products),
          // S6c. "View all": the collection's own page.
          collection: {
            ref: collectionRef(collection),
            href: collectionPath(store.slug, collection),
          },
        });
        break;
      }
      case 'productGrid': {
        const products =
          settings.source === 'manual'
            ? inOrder(settings.productIds, visible, settings.maxItems)
            : (searched.get(id) ?? []);
        if (products.length === 0) break;
        rendered.push({
          ...base,
          title: settings.title ?? null,
          source: settings.source,
          products,
          handles: handlesOf(products),
        });
        break;
      }
      case 'imageWithText': {
        const image = picture(settings.image);
        if (!image) break;
        rendered.push({
          ...base,
          image,
          heading: settings.heading,
          body: settings.body ?? null,
          imageSide: settings.imageSide,
        });
        break;
      }
      case 'richText':
        rendered.push({ ...base, heading: settings.heading ?? null, body: settings.body });
        break;
      case 'banner': {
        const image = picture(settings.image);
        if (!image) break;
        rendered.push({ ...base, image, link: resolveLink(settings.link, context) });
        break;
      }
      case 'testimonials':
        rendered.push({
          ...base,
          title: settings.title ?? null,
          items: settings.items.map((item) => ({ quote: item.quote, name: item.name })),
        });
        break;
      case 'faq':
        rendered.push({
          ...base,
          title: settings.title ?? null,
          items: settings.items.map((item) => ({ question: item.question, answer: item.answer })),
        });
        break;
      case 'contact': {
        const contact = store.contact ?? {};
        // The address only if the store chose to show it in its settings too.
        const address =
          settings.showAddress && contact.showAddress
            ? [contact.addressLine, contact.city, contact.state, contact.pincode]
                .filter(Boolean)
                .join(', ') || null
            : null;
        const email = settings.showEmail ? (contact.email ?? null) : null;
        const phone = settings.showPhone ? (contact.phone ?? null) : null;
        if (!email && !phone && !address) break;
        rendered.push({ ...base, title: settings.title ?? null, email, phone, address });
        break;
      }
      case 'trustBadges': {
        const badges = settings.badges
          .filter((key) => facts?.[key])
          .map((key) => ({ key, ...facts[key] }));
        if (badges.length === 0) break;
        rendered.push({ ...base, title: settings.title ?? null, badges });
        break;
      }
      default:
        break;
    }
  }
  return rendered;
}

/* ========================================================================== *
 * S6c. Menus and the About page, drawn
 * ========================================================================== */

/** Menus with nothing chosen: what every store shows until its seller sets its own. */
const DEFAULT_HEADER = Object.freeze([
  { label: 'Home', link: { kind: 'storeHome' } },
  { label: 'All products', link: { kind: 'catalog' } },
]);
const DEFAULT_FOOTER = Object.freeze([
  { label: 'About us', link: { kind: 'page', page: 'about' } },
  { label: 'Contact', link: { kind: 'page', page: 'contact' } },
]);

/**
 * The store's header and footer menus as shoppers see them: each link drawn
 * as a path on this store, links to nothing left out. A menu the seller has
 * not set shows the default one. `policies` are the platform's own policy
 * pages, always in the footer: returns, refunds and shipping follow the
 * platform's rules for every order, so a store never writes its own.
 */
export async function renderNavigation(store, navigation, { pages }) {
  const header = navigation?.header?.length ? navigation.header : DEFAULT_HEADER;
  const footer = navigation?.footer?.length ? navigation.footer : DEFAULT_FOOTER;
  const links = [...header, ...footer].map((item) => item.link);

  const [collections, visible] = await Promise.all([
    collectionsNamed(
      store.seller,
      links.map((value) => (value?.kind === 'collection' ? value.collectionId : null)),
    ),
    visibleByIds(
      store.seller,
      links.filter((value) => value?.kind === 'product').map((value) => value.productId),
    ),
  ]);
  const handles = await productHandlesService.handlesFor([...visible.keys()]);
  const context = { slug: store.slug, visible, handles, collections, pages };

  const draw = (items) =>
    items
      .map((item) => ({ label: item.label, link: resolveLink(item.link, context) }))
      .filter((item) => item.link);
  return {
    header: draw(header),
    footer: draw(footer),
    policies: STORE_PLATFORM_POLICIES.map((policy) => ({ ...policy })),
  };
}

/** S6c. The About page as shoppers see it, or null when there is none. */
export function renderAbout(pages) {
  const about = pages?.about;
  if (!about?.body) return null;
  return { heading: about.heading ?? null, body: about.body };
}

/** S6c. The Contact page: the store's own details, the address only if the store shows it. */
export function renderContact(store) {
  const contact = store.contact ?? {};
  const address = contact.showAddress
    ? [contact.addressLine, contact.city, contact.state, contact.pincode]
        .filter(Boolean)
        .join(', ') || null
    : null;
  const email = contact.email ?? null;
  const phone = contact.phone ?? null;
  if (!email && !phone && !address) return null;
  return { email, phone, address };
}

export const storeSections = Object.freeze({
  sectionsBodySchema,
  navigationBodySchema,
  pagesBodySchema,
  withSectionIds,
  parseStoredSections,
  parseStoredNavigation,
  parseStoredPages,
  checkReferences,
  renderSections,
  renderNavigation,
  renderAbout,
  renderContact,
  pageAvailability,
  collectionProducts,
  collectionRef,
  collectionPath,
  trustFacts,
});

export default storeSections;
