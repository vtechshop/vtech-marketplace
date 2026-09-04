/**
 * Phase D, Person 2 — inventory and reservations.
 *
 * Two uniqueness rules, both structural rather than advisory:
 *
 *   Inventory.product          unique. One stock record per product. A second
 *     would split the counters and let the same unit be sold twice.
 *
 *   one_active_reservation_per_order  partial unique on { order } filtered to
 *     status HELD. A retried checkout that reaches reserveForOrder twice cannot
 *     double-hold the same stock. Partial, because a cancelled order legitimately
 *     leaves a RELEASED row behind and may later be re-reserved.
 *
 * DELIBERATELY NOT A TTL INDEX on `expiresAt`. TTL would delete the reservation
 * document and leave the `reserved` counters holding units with nothing to
 * explain them — stock that could never be sold again. Expiry is a sweep
 * (`inventoryService.releaseExpired`) that restores the counters first and then
 * marks the row EXPIRED. The index here exists to make that sweep cheap.
 */

export const name = '007-inventory-indexes';

export async function up({ logger }) {
  const { default: Inventory } = await import('../src/models/Inventory.js');
  const { default: InventoryReservation } = await import('../src/models/InventoryReservation.js');

  for (const [label, Model] of [
    ['Inventory', Inventory],
    ['InventoryReservation', InventoryReservation],
  ]) {
    const dropped = await Model.syncIndexes();
    const built = await Model.collection.indexes();
    logger.info(`Indexes synced: ${label}`, {
      dropped: Array.isArray(dropped) ? dropped.length : 0,
      names: built.map((index) => index.name),
    });
  }
}
