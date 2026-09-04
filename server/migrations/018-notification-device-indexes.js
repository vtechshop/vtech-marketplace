/**
 * ==========================================================================
 *  018 — push notification devices  (Phase P C20)
 * ==========================================================================
 *
 * One new collection, `notificationdevices`, and its indexes. Nothing existing
 * is altered: the PUSH channel reuses `NotificationDelivery` exactly as EMAIL
 * does, so no index on any established collection changes.
 *
 * WHAT EACH INDEX IS FOR
 * ----------------------
 *   { token } UNIQUE            'one_row_per_token'
 *     The correctness constraint of the whole feature. One handset can be
 *     signed in as different people over its life — a shared phone, a shop
 *     tablet, a developer switching accounts — and the token is the same string
 *     each time. Unique on the token makes re-registration a REASSIGNMENT
 *     rather than a duplicate, so the previous owner stops receiving
 *     notifications on a handset they no longer hold.
 *
 *     It is also the idempotency guarantee. Both platforms tell an app to
 *     register on every launch because a token can rotate, so this endpoint is
 *     called constantly; without the unique index that is one row per launch.
 *
 *   { user, active }            'active_devices_by_user'
 *     The fan-out query, run once per push delivery: "where can I reach this
 *     person?". Equality on both keys, which is the whole predicate.
 *
 *   { active, lastSeenAt }      'stale_devices'
 *     For retiring handsets nobody has opened in months. An app deleted
 *     without signing out leaves a token the provider will keep accepting and
 *     nobody will ever read.
 *
 *   { deviceKey }
 *     How a client addresses its own registration for deletion, without the
 *     token being echoed back to it.
 *
 * BACKFILL
 * --------
 * None. The collection starts empty; a device exists only once an app
 * registers one.
 *
 * PRODUCTION ORDERING
 * -------------------
 * Safe before or after the code deploy. Until the app ships there is nothing
 * to register, and an empty collection with indexes costs nothing.
 *
 * WHY createIndexes() AND NOT syncIndexes()
 * -----------------------------------------
 * `syncIndexes()` drops anything not declared in the schema. This migration
 * owns one brand-new collection and has no business dropping from it, and the
 * habit is what matters: 017 established `createIndexes()` for exactly this
 * reason. It also makes the migration idempotent by construction.
 */

export const name = '018-notification-device-indexes';

export async function up({ logger }) {
  const { default: NotificationDevice } = await import('../src/models/NotificationDevice.js');

  await NotificationDevice.createIndexes();

  const built = await NotificationDevice.collection.indexes();
  logger.info('Indexes ensured: NotificationDevice', {
    count: built.length,
    names: built.map((index) => index.name),
  });
}
