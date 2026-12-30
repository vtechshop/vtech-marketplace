/**
 * Multi-seller checkout — the indexes of the two new collections, and one on
 * orders.
 *
 *   CheckoutGroup  unique_checkout_number, customer_checkouts_recent
 *   PaymentGroup   one_group_attempt_per_key (unique),
 *                  unique_group_provider_payment (unique, partial),
 *                  checkout_attempts_recent
 *   Order          checkout_group_orders (partial: only orders placed as part
 *                  of a checkout)
 *
 * The two unique indexes on PaymentGroup are what make one gateway payment
 * belong to exactly one group, and a resent request open no second group —
 * so this must run BEFORE the `multiSellerCheckout` switch is turned on
 * anywhere `autoIndex` is off (production).
 *
 * Writes no documents. Production holds no checkout groups yet (the switch is
 * not even available there), so the new collections are empty and the Order
 * index is built over no entries. A second run changes nothing.
 *
 * NOT RUN IN PRODUCTION. Needs the owner's go-ahead, like 038, 039 and 040.
 */

export const name = '041-checkout-group-indexes';

export async function up({ logger }) {
  const { default: CheckoutGroup } = await import('../src/models/CheckoutGroup.js');
  const { default: PaymentGroup } = await import('../src/models/PaymentGroup.js');
  const { default: Order } = await import('../src/models/Order.js');

  for (const [label, Model] of [
    ['CheckoutGroup', CheckoutGroup],
    ['PaymentGroup', PaymentGroup],
  ]) {
    await Model.createIndexes();
    const built = await Model.collection.indexes();
    logger.info(`Indexes ensured: ${label}`, { names: built.map((index) => index.name) });
  }

  // Only the one new Order index: the others are not this migration's to build.
  await Order.collection.createIndex(
    { 'checkout.group': 1 },
    { name: 'checkout_group_orders', partialFilterExpression: { 'checkout.group': { $type: 'objectId' } } },
  );
  logger.info('Index ensured: Order.checkout_group_orders');
}
