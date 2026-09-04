/**
 * Phase L — notifications.
 *
 * FOUR UNIQUENESS RULES
 * ---------------------
 *
 *   one_notification_per_event_recipient   unique { idempotencyKey }
 *     THE notification idempotency guard. The key is derived from the source
 *     entity, the recipient and the type —
 *     `order:<id>:user:<id>:ORDER_DELIVERED` — so a replayed domain event, a
 *     retried request, or two instances handling the same event all compute the
 *     same string and the second insert is refused by the database rather than
 *     by an `if (!existing)` that both callers would pass.
 *
 *     The RECIPIENT is in the key because one event legitimately notifies
 *     several people: a dispute tells the buyer, the seller and every
 *     administrator, and those must not collide with each other.
 *
 *   one_delivery_per_channel   unique { notification, channel }
 *     The second half of the same story. Even if two callers somehow both got
 *     past the notification insert, neither can create a second email row for
 *     the same notification — so the worst case is one extra attempt, never two
 *     delivery lifecycles racing.
 *
 *   one_active_template   unique { type, channel, locale } where active
 *     PARTIAL on `active: true`, which is what lets every superseded version
 *     stay in the collection while still guaranteeing the renderer has exactly
 *     one row to choose. A plain unique index would force deleting history, and
 *     a deleted template makes an old notification unexplainable.
 *
 *   one_preference_per_user   unique { user }
 *     Two rows for one person would mean two different answers to "may we email
 *     them", decided by whichever the query happened to read first.
 *
 * THE INDEX THAT MAKES THE BELL ICON AFFORDABLE
 * ---------------------------------------------
 *   unread_by_recipient   { recipient, recipientType } where readAt: null
 *
 * PARTIAL, so the index holds ONLY unread rows. A user with ten thousand read
 * notifications and three unread has an index with three entries in it, and the
 * unread count is a constant-time answer rather than one that degrades the
 * longer somebody uses the platform.
 *
 * That matters more than it looks: every open tab polls this endpoint, so it is
 * the most-requested query in the system. A full `{recipient, readAt}` index
 * would grow without bound and be scanned on every poll.
 *
 * OTHER QUERY INDEXES
 * -------------------
 * Built for queries that exist in the services, not speculatively:
 *
 *   Notification
 *     { recipient, recipientType, createdAt }  the list, newest first
 *     { status, createdAt }                    admin monitoring
 *     { type, createdAt }                      "what did this event produce"
 *
 *   NotificationDelivery
 *     { status, nextAttemptAt }   THE worker query. Status first because it is
 *                                 the selective half — most rows in a healthy
 *                                 system are SENT and are excluded before any
 *                                 date comparison happens.
 *     { status, leaseUntil }      recovering deliveries whose worker died
 *     { status, createdAt }       admin monitoring
 *     { notification }            "what happened to this one's email"
 *
 *   NotificationTemplate
 *     { type, channel, locale, version } version history, newest first
 *
 * NO TTL, AND NO CLEANUP BY DEFAULT.
 * ----------------------------------
 * Notification history is how a person answers "was I told about this?", which
 * is a question asked precisely when something has gone wrong — a disputed
 * order, a payout somebody says they never heard about. Expiring it would
 * destroy the answer, and it would retire the idempotency guard with it, so an
 * old event could be replayed and re-sent (L48).
 *
 * Retention, if it is ever wanted, belongs in an explicit configurable policy
 * with a floor — not in an index that silently deletes.
 */

export const name = '015-notification-indexes';

export async function up({ logger }) {
  const { default: Notification } = await import('../src/models/Notification.js');
  const { default: NotificationDelivery } = await import(
    '../src/models/NotificationDelivery.js'
  );
  const { default: NotificationTemplate } = await import(
    '../src/models/NotificationTemplate.js'
  );
  const { default: NotificationPreference } = await import(
    '../src/models/NotificationPreference.js'
  );

  for (const [label, Model] of [
    ['Notification', Notification],
    ['NotificationDelivery', NotificationDelivery],
    ['NotificationTemplate', NotificationTemplate],
    ['NotificationPreference', NotificationPreference],
  ]) {
    const dropped = await Model.syncIndexes();
    const built = await Model.collection.indexes();
    logger.info(`Indexes synced: ${label}`, {
      dropped: Array.isArray(dropped) ? dropped.length : 0,
      names: built.map((index) => index.name),
    });
  }
}
