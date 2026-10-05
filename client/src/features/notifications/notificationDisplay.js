import { ENDPOINTS } from '@/api/endpoints';
import { ROLES } from '@/constants/roles';

/**
 * Presentation helpers for notifications.
 *
 * A plain module rather than a component file: exporting a non-component
 * alongside components breaks React Fast Refresh. Same arrangement as
 * `features/b2b/disputeDisplay.js` and `features/settlement/settlementDisplay.js`.
 */

/**
 * Which notification surface the current route belongs to.
 *
 * The four audiences are separate inboxes on the server — an account that both
 * sells and promotes has genuinely different lists, and mixing them would mean
 * a seller's order notifications burying their affiliate commission ones.
 *
 * Derived from the PATH rather than from the user's roles, deliberately: roles
 * cannot answer "which hat is this person wearing right now", and a
 * multi-role account would otherwise get an arbitrary one.
 */
export function scopeForPath(pathname = '') {
  if (pathname.startsWith('/admin')) return 'admin';
  if (pathname.startsWith('/vendor')) return 'vendor';
  if (pathname.startsWith('/affiliate')) return 'affiliate';
  return 'customer';
}

/** The one page that lists notifications, for every audience. */
export const INBOX_PATH = '/account/notifications';

/**
 * Where "all notifications" is, for the inbox a surface is showing.
 *
 * There is ONE inbox page and it switches between audiences, so the audience
 * has to travel with the link: the page's own path says nothing about which
 * workspace the reader came from, and a bare link opened Shopping for a seller
 * and for an administrator alike. Shopping stays the bare path it always was.
 *
 * This only ASKS for an inbox. The page offers it if the account can hold it
 * (`canUseScope`) and the server decides what any request returns.
 */
export function inboxPathForScope(scope, hash = '') {
  const query = scope && scope !== 'customer' ? `?scope=${encodeURIComponent(scope)}` : '';
  return `${INBOX_PATH}${query}${hash}`;
}

/** The endpoint group for a scope. */
export function groupForScope(scope) {
  return (
    {
      admin: ENDPOINTS.admin.notifications,
      vendor: ENDPOINTS.vendor.notifications,
      affiliate: ENDPOINTS.affiliate.notifications,
      customer: ENDPOINTS.customer.notifications,
    }[scope] ?? ENDPOINTS.customer.notifications
  );
}

/**
 * Whether this account could plausibly have notifications on this surface.
 *
 * Used to decide whether to POLL, not to decide what the API returns — the
 * server scopes every query by the authenticated user regardless. A customer
 * who never sells should not be issuing a vendor unread-count request every
 * minute for a number that will always be zero.
 *
 * THE VENDOR INBOX NEEDS A SELLER, NOT A ROLE. The server mounts it behind
 * `requireSellerIdentity`: a SellerProfile, in any status. The VENDOR role is
 * not that — an account can hold it with no profile behind it (a signup from
 * before sellers needed one, an administrator's role change) — and deciding on
 * the role earned such an account a 403 on every poll. `isSeller` is
 * `GET /vendor/me`'s answer, the same one the navbar's Earnings link keys off,
 * and until it has arrived the vendor inbox is not asked.
 *
 * @param {string} scope
 * @param {{ roles?: string[], isSeller?: boolean }} account
 */
export function canUseScope(scope, { roles = [], isSeller = false } = {}) {
  if (scope === 'admin') return roles.includes(ROLES.ADMIN);
  if (scope === 'vendor') return isSeller === true;
  if (scope === 'affiliate') return roles.includes(ROLES.AFFILIATE);
  return true;
}

/** Category labels, in the words a person would use. */
export const CATEGORY_LABELS = Object.freeze({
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
});

/** What each category actually covers, so a toggle is not a guess. */
export const CATEGORY_DESCRIPTIONS = Object.freeze({
  ACCOUNT: 'Sign-in, account status and security changes.',
  ORDER: 'Dispatch, delivery and cancellation.',
  PAYMENT: 'Payment outcomes and refunds.',
  CATALOG: 'Product approvals and moderation decisions.',
  SELLER: 'Your seller application and account status.',
  B2B: 'Requests for quotation, quotations and negotiation.',
  DISPUTE: 'Cases opened, responded to and decided.',
  AFFILIATE: 'Your affiliate account and commission.',
  SETTLEMENT: 'Earnings becoming available, and adjustments.',
  PAYOUT: 'Money sent to your bank account.',
  ADS: 'Campaign moderation and budget.',
  ADMIN_OPS: 'Operational alerts for administrators.',
});

/**
 * The few groups a reader thinks in, for the bell's filter chips and the accent
 * on each row. PRESENTATION ONLY: every notification already carries its
 * `category` from the server, and this maps those twelve onto five words. It
 * filters what the panel has already loaded and asks the server for nothing.
 *
 * Tones are names, not classes — the component owns its own colours.
 */
export const NOTIFICATION_GROUPS = Object.freeze([
  { key: 'orders', label: 'Orders', tone: 'trade', categories: ['ORDER'] },
  { key: 'payments', label: 'Payments', tone: 'brand', categories: ['PAYMENT', 'SETTLEMENT', 'PAYOUT'] },
  { key: 'products', label: 'Products', tone: 'success', categories: ['CATALOG'] },
  { key: 'wholesale', label: 'Wholesale', tone: 'accent', categories: ['B2B', 'DISPUTE'] },
  { key: 'other', label: 'Other', tone: 'neutral', categories: [] },
]);

const GROUP_BY_CATEGORY = Object.freeze(
  Object.fromEntries(
    NOTIFICATION_GROUPS.flatMap((group) => group.categories.map((category) => [category, group])),
  ),
);
const OTHER_GROUP = NOTIFICATION_GROUPS[NOTIFICATION_GROUPS.length - 1];

/** The group a category belongs to. Anything unlisted is "Other", never dropped. */
export function groupForCategory(category) {
  return GROUP_BY_CATEGORY[category] ?? OTHER_GROUP;
}

export const categoryLabel = (category) =>
  CATEGORY_LABELS[category] ??
  String(category ?? '')
    .toLowerCase()
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');

/** A tone per category, so a list scans by colour rather than by reading. */
export const CATEGORY_TONES = Object.freeze({
  ACCOUNT: 'brand',
  PAYMENT: 'success',
  PAYOUT: 'success',
  SETTLEMENT: 'success',
  DISPUTE: 'danger',
  ADMIN_OPS: 'warning',
});

export const categoryTone = (category) => CATEGORY_TONES[category] ?? 'neutral';

/**
 * "3 minutes ago". Falls back to a date beyond a week.
 *
 * Relative time is right for a notification list — "2 hours ago" answers the
 * question a reader actually has — but it stops being useful past a few days,
 * where an absolute date is easier to place.
 */
export function relativeTime(value) {
  const at = new Date(value).getTime();
  if (Number.isNaN(at)) return '';

  const seconds = Math.floor((Date.now() - at) / 1000);

  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 604_800) return `${Math.floor(seconds / 86_400)}d ago`;

  return new Date(value).toLocaleDateString();
}

/** Delivery statuses, for the admin monitoring screen. */
export const DELIVERY_LABELS = Object.freeze({
  PENDING: 'Queued',
  PROCESSING: 'Sending',
  SENT: 'Sent',
  RETRYING: 'Retrying',
  PERMANENTLY_FAILED: 'Failed',
  UNKNOWN: 'Needs checking',
  SKIPPED: 'Not sent',
});

export const DELIVERY_TONES = Object.freeze({
  PENDING: 'neutral',
  PROCESSING: 'brand',
  SENT: 'success',
  RETRYING: 'warning',
  PERMANENTLY_FAILED: 'danger',
  // Warning, not danger. UNKNOWN is an open question, not a failure — colouring
  // it red would say the message failed when it may well have arrived.
  UNKNOWN: 'warning',
  SKIPPED: 'neutral',
});

export const deliveryLabel = (status) => DELIVERY_LABELS[status] ?? status;

/**
 * Which picture a notification gets in the bell, from its type — so a list
 * scans by what happened ("a counter-offer", "an order") before it is read.
 * The picture is decoration; the title beside it says the same in words.
 */
export function notificationIcon(type = '', category = '') {
  if (/COUNTER/.test(type)) return 'counter';
  if (/EXPIRED/.test(type)) return 'clock';
  if (/(REJECTED|DECLINED|FAILED|CANCELLED|SUSPENDED)/.test(type)) return 'cross';
  if (/(ACCEPTED|ORDER_CREATED|APPROVED|DELIVERED|PAID|SUCCESS)/.test(type)) return 'check';
  if (/CLARIFICATION/.test(type)) return 'question';
  if (/QUOTATION/.test(type)) return 'quote';
  if (/RFQ/.test(type)) return 'request';
  if (category === 'ORDER') return 'box';
  if (['PAYMENT', 'PAYOUT', 'SETTLEMENT'].includes(category)) return 'money';
  return 'bell';
}
