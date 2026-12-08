import type { NotificationDTO } from '../../api/types';

/**
 * ==========================================================================
 *  HOW A NOTIFICATION IS SHOWN — `features/notifications/notificationDisplay.js`
 * ==========================================================================
 *
 * The website's own names, groups and tones, repeated here word for word so a
 * notification reads the same on a phone as it does there. Nothing here decides
 * what a person is told or whether it was read: it names what the server sent.
 */

/** The category's name — the website's `CATEGORY_LABELS`. */
export const CATEGORY_LABELS: Record<string, string> = {
  ACCOUNT: 'Account and security',
  ORDER: 'Orders and delivery',
  PAYMENT: 'Payments and refunds',
  CATALOG: 'My products',
  SELLER: 'Selling account',
  B2B: 'Wholesale enquiries',
  DISPUTE: 'Disputes',
  AFFILIATE: 'Affiliate programme',
  SETTLEMENT: 'Earnings',
  PAYOUT: 'Payouts',
  ADS: 'Sponsored campaigns',
  ADMIN_OPS: 'Platform operations',
};

/** A category this app has no name for yet is shown in Title Case, as on the website. */
export function categoryLabel(category: string | null | undefined): string {
  if (!category) return '';
  return (
    CATEGORY_LABELS[category] ??
    category
      .toLowerCase()
      .split('_')
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ')
  );
}

export type CategoryTone = 'brand' | 'success' | 'danger' | 'warning' | 'neutral';

const CATEGORY_TONES: Record<string, CategoryTone> = {
  ACCOUNT: 'brand',
  PAYMENT: 'success',
  PAYOUT: 'success',
  SETTLEMENT: 'success',
  DISPUTE: 'danger',
  ADMIN_OPS: 'warning',
};

/** The badge's colour — the website's `categoryTone`. */
export function categoryTone(category: string | null | undefined): CategoryTone {
  return (category && CATEGORY_TONES[category]) || 'neutral';
}

/** The "type" chips — the website's `NOTIFICATION_GROUPS`, in its order. */
export const NOTIFICATION_GROUPS: { id: string; label: string; categories: string[] }[] = [
  { id: 'orders', label: 'Orders', categories: ['ORDER'] },
  { id: 'payments', label: 'Payments', categories: ['PAYMENT', 'SETTLEMENT', 'PAYOUT'] },
  { id: 'products', label: 'Products', categories: ['CATALOG'] },
  { id: 'wholesale', label: 'Wholesale', categories: ['B2B', 'DISPUTE'] },
  { id: 'other', label: 'Other', categories: [] },
];

/** Which chip a category belongs under. Anything not named above is "other". */
export function groupOf(category: string | null | undefined): string {
  const group = NOTIFICATION_GROUPS.find((entry) => category && entry.categories.includes(category));
  return group ? group.id : 'other';
}

export interface GroupChip {
  id: string;
  label: string;
  count: number;
}

/**
 * The chips to offer for what has been loaded: one for each group that has
 * something in it, with how many. As on the website's bell, they are offered
 * only when there is more than one group to choose between — a single chip
 * narrows nothing.
 */
export function groupChips(items: Pick<NotificationDTO, 'category'>[]): GroupChip[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    const id = groupOf(item.category);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const chips = NOTIFICATION_GROUPS.filter((group) => counts.has(group.id)).map((group) => ({
    id: group.id,
    label: group.label,
    count: counts.get(group.id) ?? 0,
  }));
  return chips.length > 1 ? chips : [];
}

/** Narrow what is LOADED to one group. `null` is "All". Nothing is asked of the server. */
export function filterByGroup<T extends Pick<NotificationDTO, 'category'>>(items: T[], group: string | null): T[] {
  if (!group) return items;
  return items.filter((item) => groupOf(item.category) === group);
}

/**
 * "5m ago" — the website's `relativeTime`, threshold for threshold: under a
 * minute "just now", then minutes, hours, days, and after a week the date.
 */
export function relativeTime(value: string | number | Date | null | undefined, now: number = Date.now()): string {
  if (!value) return '';
  const then = new Date(value).getTime();
  if (Number.isNaN(then)) return '';

  const seconds = Math.floor((now - then) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 604_800) return `${Math.floor(seconds / 86_400)}d ago`;
  return new Date(then).toLocaleDateString();
}

/** Which notifications the inbox is showing. */
export type ReadFilter = 'all' | 'unread' | 'read';

/**
 * The server's own filter for each — `listNotificationsSchema` takes
 * `unreadOnly` and `readOnly`. "All" sends neither.
 */
export function readFilterParams(filter: ReadFilter): { unreadOnly?: 'true'; readOnly?: 'true' } {
  if (filter === 'unread') return { unreadOnly: 'true' };
  if (filter === 'read') return { readOnly: 'true' };
  return {};
}
