import Order from '../../src/models/Order.js';
import orderService from '../../src/services/order.service.js';

/**
 * A RETAIL ORDER CARRYING SEVERAL SELLERS' GOODS, AS CHECKOUT WROTE ONE BEFORE
 * THE ONE-SELLER RULE (src/domain/singleSellerOrder.js).
 *
 * Checkout now refuses a cart spanning sellers, and a shared order cannot be
 * paid for or confirmed for cash on delivery. But such orders may already exist,
 * and the protections around them — what each seller may see, ship, invoice or
 * collect — still have to hold. Specs for those protections build one here.
 *
 * Take an order placed (and, if the spec needs it, paid or confirmed for cash)
 * through the REAL routes for one seller's goods, then rewrite it as the old
 * checkout would have written the combined basket: every line priced together
 * by the real `priceLines` — per-seller delivery included — those totals, and
 * every seller on it. Nothing here is a second pricing implementation.
 *
 * @param {string} orderId
 * @param {{ product: { _id?: unknown, id?: string }, quantity: number }[]} extra  the other sellers' lines
 */
export async function asLegacySharedOrder(orderId, extra) {
  const order = await Order.findById(orderId);
  const lines = [
    ...order.items.map((item) => ({ productId: String(item.product), quantity: item.quantity })),
    ...extra.map(({ product, quantity }) => ({ productId: String(product._id ?? product.id), quantity })),
  ];

  const priced = await orderService.priceLines(lines);
  await Order.updateOne(
    { _id: orderId },
    {
      $set: {
        items: priced.lines,
        totals: priced.totals,
        sellers: [...new Set(priced.lines.map((line) => String(line.seller)))],
      },
    },
  );

  return Order.findById(orderId);
}

export default asLegacySharedOrder;
