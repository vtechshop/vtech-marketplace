import type { AdminSummary } from './types';

/**
 * ==========================================================================
 *  THE CONSOLE'S FIGURES — one reading of `GET /admin/dashboard`
 * ==========================================================================
 *
 * The queues, the health checks, the headline counts and the quick actions,
 * worked out once from the server's summary — the website's
 * `pages/admin/AdminDashboard.jsx`. The console's own screen and the admin's
 * Profile both draw from this, so the two can never disagree about a number
 * or about where it leads.
 *
 * `reach(to)` returns the route when this account may open it, else null. A
 * queue it may not open keeps its count — the number is the point — and is
 * simply not a link. Nothing here is a lock: every screen behind these links
 * asks the server again.
 */

/** "3 out of stock · 1 suspended" — only the parts that are not zero. */
export function joinCounts(parts: [number | undefined, string, string?][]): string {
  return parts
    .filter(([count]) => (count ?? 0) > 0)
    .map(([count, one, many]) => `${count} ${count === 1 ? one : (many ?? one)}`)
    .join(' · ');
}

export type Reach = (to: string) => string | null;

export function adminOverview(summary: AdminSummary, reach: Reach) {
  const { people, catalogue, commerce, procurement, growth, actionRequired } = summary;

  const queues = [
    { key: 'sellers', label: 'Seller applications', short: 'Sellers', count: actionRequired.sellers, to: reach('/admin/sellers'), description: 'Awaiting verification review' },
    { key: 'products', label: 'Products', short: 'Products', count: actionRequired.products, to: reach('/admin/products'), description: 'Submitted and awaiting approval' },
    { key: 'disputes', label: 'Disputes', short: 'Disputes', count: actionRequired.disputes, to: reach('/admin/disputes'), description: 'Open cases with no decision yet' },
    { key: 'campaigns', label: 'Sponsored campaigns', short: 'Campaigns', count: actionRequired.campaigns, to: reach('/admin/ads'), description: 'Submitted for moderation' },
    { key: 'businessBuyers', label: 'Business buyer applications', short: 'Buyers', count: actionRequired.businessBuyers ?? 0, to: reach('/admin/business-buyers'), description: 'PAN and GST documents to verify' },
    { key: 'affiliates', label: 'Affiliate applications', short: 'Affiliates', count: actionRequired.affiliates, to: reach('/admin/affiliates'), description: 'Awaiting a decision' },
    { key: 'payouts', label: 'Payouts', short: 'Payouts', count: actionRequired.payouts ?? 0, to: reach('/admin/reconciliation'), description: 'Outcome unknown — money is held' },
  ];
  const waiting = queues.filter((queue) => queue.count > 0);

  const checks = [
    {
      key: 'catalogue',
      label: 'Catalogue',
      issues: (catalogue.outOfStockProducts ?? 0) + (catalogue.suspendedProducts ?? 0),
      issueText: joinCounts([
        [catalogue.outOfStockProducts, 'out of stock'],
        [catalogue.suspendedProducts, 'suspended'],
      ]),
      okText: 'Every listing in stock, none suspended',
      to: reach('/admin/inventory') ?? reach('/admin/products'),
    },
    {
      key: 'orders',
      label: 'Order exceptions',
      issues: (commerce.refundRequested ?? 0) + (commerce.failedPayments ?? 0),
      issueText: joinCounts([
        [commerce.refundRequested, 'refund requested', 'refunds requested'],
        [commerce.failedPayments, 'failed payment', 'failed payments'],
      ]),
      okText: 'No refund requests or failed payments',
      to: reach('/admin/orders'),
    },
    {
      key: 'accounts',
      label: 'Accounts',
      issues: (people.suspendedUsers ?? 0) + (people.suspendedSellers ?? 0),
      issueText: joinCounts([
        [people.suspendedUsers, 'suspended user', 'suspended users'],
        [people.suspendedSellers, 'suspended seller', 'suspended sellers'],
      ]),
      okText: 'No suspended users or sellers',
      to: reach('/admin/users'),
    },
    {
      key: 'disputes',
      label: 'Disputes',
      issues: (procurement.openDisputes ?? 0) + (procurement.disputesUnderReview ?? 0),
      issueText: joinCounts([
        [procurement.openDisputes, 'open'],
        [procurement.disputesUnderReview, 'under review'],
      ]),
      okText: 'No open or in-review disputes',
      to: reach('/admin/disputes'),
    },
  ];
  const flagged = checks.filter((check) => check.issues > 0).length;

  const kpis = [
    { key: 'users', label: 'Users', value: people.users, detail: `${people.activeUsers ?? 0} active`, to: reach('/admin/users') },
    { key: 'sellers', label: 'Sellers', value: people.sellers, detail: `${people.approvedSellers ?? 0} approved`, to: reach('/admin/sellers') },
    { key: 'products', label: 'Products', value: catalogue.products, detail: `${catalogue.publishedProducts ?? 0} published`, to: reach('/admin/products') },
    { key: 'orders', label: 'Orders', value: commerce.orders, detail: `${commerce.b2cOrders ?? 0} retail · ${commerce.b2bOrders ?? 0} wholesale`, to: reach('/admin/orders') },
    { key: 'affiliates', label: 'Affiliates', value: growth.affiliates, detail: `${growth.activeAffiliates ?? 0} active`, to: null },
    { key: 'campaigns', label: 'Campaigns', value: growth.campaigns, detail: `${growth.activeCampaigns ?? 0} running`, to: reach('/admin/ads') },
  ];

  const quickActions = [
    { key: 'sellers', to: reach('/admin/sellers'), label: 'Review sellers', waiting: actionRequired.sellers },
    { key: 'products', to: reach('/admin/products'), label: 'Review products', waiting: actionRequired.products },
    { key: 'orders', to: reach('/admin/orders'), label: 'View orders', waiting: 0 },
    { key: 'disputes', to: reach('/admin/disputes'), label: 'Check disputes', waiting: actionRequired.disputes },
    { key: 'ads', to: reach('/admin/ads'), label: 'Manage ads', waiting: actionRequired.campaigns },
    { key: 'inventory', to: reach('/admin/inventory'), label: 'Inventory', waiting: 0 },
    { key: 'settlements', to: reach('/admin/settlements'), label: 'Settlement', waiting: 0 },
    { key: 'payouts', to: reach('/admin/payouts'), label: 'Payouts', waiting: 0 },
  ].filter((action): action is { key: string; to: string; label: string; waiting: number } => Boolean(action.to));

  return { queues, waiting, checks, flagged, kpis, quickActions };
}
