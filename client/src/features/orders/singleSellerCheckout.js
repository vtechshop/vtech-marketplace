/**
 * One retail order, one seller — the launch rule, as checkout shows it.
 *
 * The SERVER enforces it: `POST /customer/orders` refuses a cart spanning
 * several sellers (409, `errors[0].message === 'MULTI_SELLER_CART'`) before
 * any order exists or any stock is held. The checkout summary says so up front
 * (`blockedReason`) and numbers each line's seller (`sellerGroup`: 1, 2, …), so
 * the page can explain it and show which items go together. A number, not the
 * seller's name: the storefront does not show who sells what.
 *
 * Mobile has the same rule and the same words: mobile/src/features/commerce/
 * singleSellerCheckout.ts.
 */

export const MULTI_SELLER_CART = 'MULTI_SELLER_CART';

/** True when a refused placement was refused for this reason. */
export function isMultiSellerRefusal(error) {
  return (error?.errors ?? []).some((entry) => entry?.message === MULTI_SELLER_CART);
}

/** Lines grouped by `sellerGroup`, in the order the groups first appear. */
export function linesBySeller(lines = []) {
  const groups = new Map();
  for (const line of lines) {
    const key = line.sellerGroup ?? 1;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(line);
  }
  return [...groups.entries()].map(([group, groupLines]) => ({ group, lines: groupLines }));
}

/**
 * A cart that WILL be placed as one order per seller (the summary's
 * `multiSellerCheckout`): what the customer is told before pressing anything.
 */
export function splitCheckoutMessage(sellerCount) {
  return {
    title: `Your items will be placed as ${sellerCount} orders, one for each seller`,
    body:
      'You pay for all of them together, in one payment. Each seller then sends their own '
      + 'order, and you can follow each one on its own.',
  };
}

/** What the customer is told, and what to do next. */
export function multiSellerMessage(sellerCount) {
  return {
    title: `Your cart has items from ${sellerCount} sellers`,
    body:
      'For now, each order can contain items from one seller only. In your cart, remove the '
      + 'items from all but one seller and place that order. Then add the other items back and '
      + 'place a second order.',
  };
}
