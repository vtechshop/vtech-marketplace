/**
 * Phase A3, Person 1 — cart and wishlist.
 *
 * Two uniqueness guarantees are established here, and both are the database's
 * backstop for a rule the services also enforce:
 *
 *   one_cart_per_user_channel      { user, channel } unique. A second cart for
 *                                  the same shopper would split their basket in
 *                                  two, and whichever one checkout happened to
 *                                  load would silently lose the other.
 *
 *   one_wishlist_entry_per_product { user, product } unique. Makes a double-tap
 *                                  on a heart icon idempotent under a genuine
 *                                  race rather than producing a duplicate row.
 *
 * A new migration file rather than an edit to 001 or 002: applied migrations
 * are immutable, and editing one silently never runs.
 */

export const name = '003-cart-wishlist-indexes';

export async function up({ logger }) {
  const { default: Cart } = await import('../src/models/Cart.js');
  const { default: WishlistItem } = await import('../src/models/WishlistItem.js');

  for (const [label, Model] of [
    ['Cart', Cart],
    ['WishlistItem', WishlistItem],
  ]) {
    const dropped = await Model.syncIndexes();
    const built = await Model.collection.indexes();
    logger.info(`Indexes synced: ${label}`, {
      dropped: Array.isArray(dropped) ? dropped.length : 0,
      names: built.map((index) => index.name),
    });
  }
}
