import mongoose from 'mongoose';
import Order from '../../models/Order.js';
import Category from '../../models/Category.js';
import searchService from '../search.service.js';
import { summarise as summariseReviews } from '../review.service.js';
import { getProduct as getStorefrontProduct } from '../../modules/catalog/catalog.service.js';
import escapeRegex from '../../utils/escapeRegex.js';
import { CUSTOMER_CANCELLABLE } from '../order.service.js';
import { formatMoney } from '../../utils/money.js';
import { POLICY_TEXT } from './policyText.generated.js';

/**
 * ==========================================================================
 *  WHAT "ASK AI" CAN LOOK UP
 * ==========================================================================
 *
 * The model answers only from what these return. Each one reads through the
 * SAME rules the storefront and the customer's own order pages use — search's
 * visibility filter, an order filtered by its owner — so the assistant can
 * never see more than the person asking could see for themselves.
 *
 * WHAT IS SENT ON, AND WHAT IS NOT. A product is its name, brand, price, stock
 * band, category and the seller's own delivery and return terms; asked about one
 * product, also what its own page shows — description, features, specifications,
 * warranty and its rating from shoppers' reviews. An order is
 * its number, status, dates, total and the names and quantities of its items.
 * No address, phone number, payment reference, provider id, seller contact or
 * internal note ever leaves through here — the Privacy Policy says so.
 *
 * `run` returns `{ data, products?, orders? }`: `data` is what the model reads;
 * `products` and `orders` are what the person may be shown as cards, so a card
 * can only ever be something a tool actually returned.
 */

/** How much the assistant sees at once. Enough to answer, not a way to dump the catalogue. */
export const TOOL_LIMITS = Object.freeze({
  products: 6,
  orders: 10,
  query: 120,
  /** One product's details: enough to answer from, not the whole page. */
  description: 1_500,
  features: 12,
  specifications: 30,
});

/** The lists a shopper can ask for, as on the storefront. */
export const PRODUCT_LISTS = Object.freeze({
  top_deals: 'discount',
  new_arrivals: 'newest',
  lowest_price: 'price_asc',
  highest_price: 'price_desc',
});

export const POLICY_KEYS = Object.freeze(Object.keys(POLICY_TEXT));

const money = (minor) => (Number.isInteger(minor) ? formatMoney(minor) : null);

/** A product as the assistant reads it. */
function productFact(product) {
  const b2c = product.b2c ?? {};
  const price = b2c.offerPrice ?? b2c.retailPrice ?? null;
  return {
    id: product.id,
    name: product.name,
    brand: product.brand ?? null,
    price: money(price),
    mrp: b2c.mrp && price && b2c.mrp > price ? money(b2c.mrp) : null,
    discountPercent: b2c.mrp && price && b2c.mrp > price ? Math.round(((b2c.mrp - price) / b2c.mrp) * 100) : null,
    unit: b2c.unit ?? null,
    stock: product.availability?.availabilityBand ?? null,
    delivery: b2c.deliveryAvailable
      ? {
          charge: b2c.deliveryChargeMinor ? money(b2c.deliveryChargeMinor) : 'Free',
          freeAbove: b2c.freeDeliveryThresholdMinor ? money(b2c.freeDeliveryThresholdMinor) : null,
          estimatedDays: b2c.estimatedDeliveryDays ?? null,
        }
      : 'Not offered by the seller',
    returns: b2c.returnAvailable
      ? `Returnable within ${b2c.returnWindowDays} days of delivery`
      : 'Not returnable',
    replacement: b2c.replacementAvailable ? 'Available' : 'Not available',
  };
}

/** A product as the person is shown it: a card. */
function productCard(product) {
  const b2c = product.b2c ?? {};
  const image = (product.media ?? [])
    .filter((asset) => asset.kind === 'IMAGE')
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))[0];
  return {
    id: product.id,
    name: product.name,
    brand: product.brand ?? null,
    image: image?.url ?? null,
    price: b2c.offerPrice ?? b2c.retailPrice ?? null,
    mrp: b2c.mrp ?? null,
    currency: 'INR',
  };
}

/** An order as the assistant reads it — and as the person is shown it. */
function orderFact(order, { detail = false } = {}) {
  const fact = {
    id: order._id.toString(),
    orderNumber: order.orderNumber,
    channel: order.channel,
    status: order.status,
    paymentStatus: order.paymentStatus,
    paymentMethod: order.payment?.method ?? null,
    placedAt: order.placedAt ?? order.createdAt ?? null,
    total: money(order.totals?.grandTotal),
    items: order.items.map((item) => `${item.quantity} × ${item.name}`),
  };
  if (!detail) return fact;

  return {
    ...fact,
    canCancelFromAccount: order.channel !== 'B2B' && CUSTOMER_CANCELLABLE.includes(order.status),
    deliveryCharge: money(order.totals?.deliveryTotal),
    tax: money(order.totals?.taxTotal),
    cancelledAt: order.cancelledAt ?? null,
    refunded: order.refundedAmount ? money(order.refundedAmount) : null,
    timeline: (order.statusHistory ?? []).map((event) => ({ status: event.status, at: event.at })),
    shipped: order.fulfillment?.shippedAt ?? null,
    delivered: order.fulfillment?.deliveredAt ?? null,
  };
}

function orderCard(order) {
  return {
    id: order._id.toString(),
    orderNumber: order.orderNumber,
    // A wholesale order opens on its own page, in the website and the app.
    channel: order.channel,
    status: order.status,
    placedAt: order.placedAt ?? order.createdAt ?? null,
    grandTotal: order.totals?.grandTotal ?? null,
    currency: order.currency ?? 'INR',
    itemCount: order.items.length,
  };
}

const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const rupeesToMinor = (value) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value * 100) : undefined;

/* ========================================================================== *
 * The tools
 * ========================================================================== */

const searchProducts = {
  declaration: {
    name: 'search_products',
    description:
      'Search the live catalogue for products a shopper can buy now. Use it for any question about what is sold, ' +
      'prices, availability, delivery or returns of a product. Returns at most ' +
      TOOL_LIMITS.products +
      ' products.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING', description: 'What to look for, in a few words: a product, brand or kind of item.' },
        maxPriceRupees: { type: 'NUMBER', description: 'Only products at or below this price, in rupees.' },
        minPriceRupees: { type: 'NUMBER', description: 'Only products at or above this price, in rupees.' },
        sort: {
          type: 'STRING',
          enum: ['relevance', 'price_asc', 'price_desc', 'newest', 'discount'],
          description: 'relevance unless the person asked for cheapest, newest or best deals.',
        },
      },
      required: ['query'],
    },
  },
  async run(args) {
    const query = text(args?.query, TOOL_LIMITS.query);
    const sort = ['relevance', 'price_asc', 'price_desc', 'newest', 'discount'].includes(args?.sort)
      ? args.sort
      : 'relevance';
    const result = await searchService.searchProducts({
      q: query || undefined,
      minPrice: rupeesToMinor(args?.minPriceRupees),
      maxPrice: rupeesToMinor(args?.maxPriceRupees),
      sort: query ? sort : sort === 'relevance' ? 'newest' : sort,
      page: 1,
      limit: TOOL_LIMITS.products,
    });
    const items = result.items ?? [];
    return {
      data: { total: result.total ?? 0, products: items.map(productFact) },
      products: items.map(productCard),
    };
  },
};

/** A genuine reduction, as the Home page's "Today's deals" counts one: below its MRP. */
const isDeal = (product) => {
  const b2c = product.b2c ?? {};
  const price = b2c.offerPrice ?? b2c.retailPrice ?? null;
  return Boolean(b2c.mrp && price && price < b2c.mrp);
};

/** A live category by the name the person used — exact first, then the closest containing it. */
async function categoryByName(name) {
  const wanted = text(name, 80);
  if (!wanted) return null;
  const exact = await Category.findOne({ isActive: true, name: new RegExp(`^${escapeRegex(wanted)}$`, 'i') })
    .select('_id name')
    .lean();
  if (exact) return exact;
  return Category.findOne({ isActive: true, name: new RegExp(escapeRegex(wanted), 'i') })
    .sort({ depth: 1, position: 1 })
    .select('_id name')
    .lean();
}

const listProducts = {
  declaration: {
    name: 'list_products',
    description:
      'A list from the live catalogue, as the storefront shows it: top_deals (the biggest discounts off MRP, like ' +
      "the Home page's Today's deals), new_arrivals (newest first), lowest_price or highest_price — optionally " +
      'within one category or a price range. Use it for "top deals", "offers", "best discounts", "what is new", ' +
      '"cheapest", with or without a kind of item. Returns at most ' +
      TOOL_LIMITS.products +
      ' products.',
    parameters: {
      type: 'OBJECT',
      properties: {
        list: { type: 'STRING', enum: Object.keys(PRODUCT_LISTS), description: 'Which list.' },
        category: { type: 'STRING', description: 'Only this category, by the name the person used (optional).' },
        maxPriceRupees: { type: 'NUMBER', description: 'Only products at or below this price, in rupees.' },
        minPriceRupees: { type: 'NUMBER', description: 'Only products at or above this price, in rupees.' },
      },
      required: ['list'],
    },
  },
  async run(args) {
    const list = Object.hasOwn(PRODUCT_LISTS, args?.list) ? args.list : 'top_deals';
    let category = null;
    if (text(args?.category, 80)) {
      category = await categoryByName(args.category);
      if (!category) return { data: { list, categoryFound: false, products: [] } };
    }
    const result = await searchService.searchProducts({
      category: category ? String(category._id) : undefined,
      minPrice: rupeesToMinor(args?.minPriceRupees),
      maxPrice: rupeesToMinor(args?.maxPriceRupees),
      sort: PRODUCT_LISTS[list],
      page: 1,
      // Deals keep only genuine reductions, so ask for more than are shown.
      limit: list === 'top_deals' ? TOOL_LIMITS.products * 2 : TOOL_LIMITS.products,
    });
    const items = (result.items ?? []).filter((product) => list !== 'top_deals' || isDeal(product));
    const shown = items.slice(0, TOOL_LIMITS.products);
    return {
      data: { list, category: category?.name ?? null, products: shown.map(productFact) },
      products: shown.map(productCard),
    };
  },
};

const getProductDetails = {
  declaration: {
    name: 'get_product_details',
    description:
      "Everything one product's own page shows: description, features, specifications, warranty, price and " +
      'discount, stock, delivery and returns, and its rating from shoppers\' reviews. Use it for any question about ' +
      'one particular product — what it is, what it does, its size, material, specifications, warranty, whether ' +
      'it is good. Give productId when a product came from an earlier lookup; otherwise its name.',
    parameters: {
      type: 'OBJECT',
      properties: {
        productId: { type: 'STRING', description: 'The id of a product an earlier lookup returned.' },
        name: { type: 'STRING', description: 'The product’s name, as the person gave it, when there is no id.' },
      },
    },
  },
  async run(args) {
    let productId = text(args?.productId, 40);
    if (!mongoose.isValidObjectId(productId)) {
      const name = text(args?.name, TOOL_LIMITS.query);
      if (!name) return { data: { found: false } };
      const match = await searchService.searchProducts({ q: name, sort: 'relevance', page: 1, limit: 1 });
      productId = match.items?.[0]?.id ?? null;
      if (!productId) return { data: { found: false, name } };
    }

    // The storefront's own read: an unpublished product, or one whose seller may
    // no longer sell, is "not found" here exactly as on its page.
    let product;
    try {
      product = await getStorefrontProduct(productId);
    } catch (error) {
      if (error?.statusCode === 404 || error?.status === 404) return { data: { found: false } };
      throw error;
    }

    const [category, reviews] = await Promise.all([
      product.category ? Category.findById(product.category).select('name').lean() : null,
      summariseReviews(product.id),
    ]);
    const description = text(product.description, TOOL_LIMITS.description);
    return {
      data: {
        found: true,
        product: {
          ...productFact(product),
          category: category?.name ?? null,
          summary: product.shortDescription ?? null,
          description: description || null,
          descriptionShortened: (product.description ?? '').trim().length > TOOL_LIMITS.description,
          features: (product.features ?? []).slice(0, TOOL_LIMITS.features),
          specifications: (product.specifications ?? [])
            .slice(0, TOOL_LIMITS.specifications)
            .map((spec) => `${spec.key}: ${spec.value}`),
          warranty: product.warranty
            ? `${product.warranty.months} months${product.warranty.coverage ? ` — ${product.warranty.coverage}` : ''}`
            : 'None stated',
          rating: reviews.count ? { average: reviews.average, reviews: reviews.count } : 'No reviews yet',
        },
      },
      products: [productCard(product)],
    };
  },
};

const listCategories = {
  declaration: {
    name: 'list_categories',
    description: 'The top-level product categories in the catalogue, each with how many products it holds.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  async run() {
    const categories = await searchService.categoryTree({ parent: null, withCounts: true });
    return {
      data: {
        categories: categories
          .filter((category) => (category.productCount ?? 0) > 0)
          .map((category) => ({ name: category.name, products: category.productCount })),
      },
    };
  },
};

const listMyOrders = {
  declaration: {
    name: 'list_my_orders',
    description:
      "The signed-in person's own most recent orders (newest first): number, status, payment, date, total and items. " +
      'Use it when they ask about their orders without giving an order number.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  async run(_args, { userId }) {
    const orders = await Order.find({ user: userId }).sort({ createdAt: -1 }).limit(TOOL_LIMITS.orders);
    return {
      data: { orders: orders.map((order) => orderFact(order)) },
      orders: orders.map(orderCard),
    };
  },
};

const getMyOrder = {
  declaration: {
    name: 'get_my_order',
    description:
      "One of the signed-in person's own orders in detail — its progress, whether they can still cancel it from their " +
      'account, delivery and refund — by its order number.',
    parameters: {
      type: 'OBJECT',
      properties: { orderNumber: { type: 'STRING', description: 'The order number, as the person gave it.' } },
      required: ['orderNumber'],
    },
  },
  async run(args, { userId }) {
    const orderNumber = text(args?.orderNumber, 60).toUpperCase();
    // Filtered by its owner: another person's order is simply not found.
    const order = orderNumber && mongoose.isValidObjectId(userId)
      ? await Order.findOne({ user: userId, orderNumber })
      : null;
    if (!order) return { data: { found: false, orderNumber } };
    return { data: { found: true, order: orderFact(order, { detail: true }) }, orders: [orderCard(order)] };
  },
};

const readPolicy = {
  declaration: {
    name: 'read_policy',
    description:
      'The full published text of one of the marketplace policy pages. Read the relevant one before answering any ' +
      'question about cancellation, refunds, returns, replacements, delivery, payment, accounts, privacy, selling ' +
      'or how to contact support.',
    parameters: {
      type: 'OBJECT',
      properties: {
        policy: {
          type: 'STRING',
          enum: [...POLICY_KEYS],
          description:
            'refund (cancellation, refunds, returns, replacements, COD), shipping (delivery charges, times, areas), ' +
            'terms, privacy, contact (support details and hours), about, accountDeletion, sellerTerms (selling here).',
        },
      },
      required: ['policy'],
    },
  },
  async run(args) {
    const policy = POLICY_TEXT[args?.policy];
    if (!policy) return { data: { found: false, available: POLICY_KEYS } };
    return { data: { found: true, title: policy.title, page: policy.url, text: policy.text } };
  },
};

export const TOOLS = Object.freeze([
  searchProducts,
  getProductDetails,
  listProducts,
  listCategories,
  listMyOrders,
  getMyOrder,
  readPolicy,
]);

export const TOOL_DECLARATIONS = Object.freeze(TOOLS.map((tool) => tool.declaration));

const byName = new Map(TOOLS.map((tool) => [tool.declaration.name, tool]));

/** Run one tool the model asked for. An unknown tool, or one that throws, is an answer the model can read. */
export async function runTool(name, args, context) {
  const tool = byName.get(name);
  if (!tool) return { data: { error: `There is no tool called ${String(name).slice(0, 60)}.` } };
  try {
    return await tool.run(args ?? {}, context);
  } catch {
    return { data: { error: 'That lookup failed. Answer without it, and suggest contacting support if needed.' } };
  }
}

export default { TOOLS, TOOL_DECLARATIONS, TOOL_LIMITS, PRODUCT_LISTS, POLICY_KEYS, runTool };
