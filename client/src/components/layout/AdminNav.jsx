import { NavLink } from 'react-router-dom';
import { cn } from '@/lib/cn';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';

/**
 * The console's own navigation.
 *
 * ONE LINK PER PERMISSION, NOT ONE PER SCREEN
 * -------------------------------------------
 * Each entry names the permission its screen's endpoints actually require, and
 * an operator only sees the links they can use. That is a courtesy rather than
 * a control — the server re-authorises every request — but it is the right
 * courtesy: offering somebody a page that will answer 403 teaches them to
 * ignore errors.
 *
 * It also means a narrower operations role added later gets a sensible console
 * for free, rather than a wall of links that mostly fail.
 */

const SECTIONS = [
  { to: '/admin/dashboard', label: 'Overview', permission: PERMISSIONS.ADMIN_PANEL_ACCESS },
  { to: '/admin/users', label: 'Users', permission: PERMISSIONS.USER_READ_ANY },
  { to: '/admin/sellers', label: 'Sellers', permission: PERMISSIONS.SELLER_APPROVE },
  { to: '/admin/products', label: 'Products', permission: PERMISSIONS.PRODUCT_APPROVE },
  { to: '/admin/inventory', label: 'Inventory', permission: PERMISSIONS.INVENTORY_MANAGE },
  { to: '/admin/orders', label: 'Orders', permission: PERMISSIONS.ORDER_READ_ANY },
  { to: '/admin/b2b', label: 'B2B', permission: PERMISSIONS.B2B_READ_ANY },
  { to: '/admin/disputes', label: 'Disputes', permission: PERMISSIONS.DISPUTE_MANAGE },
  { to: '/admin/ads', label: 'Ads', permission: PERMISSIONS.SPONSORSHIP_MODERATE },
  {
    to: '/admin/affiliates',
    label: 'Affiliates',
    permission: PERMISSIONS.AFFILIATE_READ_ANY,
  },
  { to: '/admin/settlements', label: 'Settlement', permission: PERMISSIONS.SETTLEMENT_READ_ANY },
  { to: '/admin/payouts', label: 'Payouts', permission: PERMISSIONS.PAYOUT_READ_ANY },
  {
    to: '/admin/reconciliation',
    label: 'Reconciliation',
    permission: PERMISSIONS.RECONCILIATION_MANAGE,
  },
  {
    to: '/admin/notification-delivery',
    label: 'Delivery',
    permission: PERMISSIONS.NOTIFICATION_READ_ANY,
  },
  {
    to: '/admin/notification-templates',
    label: 'Templates',
    permission: PERMISSIONS.NOTIFICATION_TEMPLATE_MANAGE,
  },
  { to: '/admin/audit', label: 'Audit', permission: PERMISSIONS.AUDIT_LOG_READ },
  { to: '/admin/settings', label: 'Settings', permission: PERMISSIONS.PLATFORM_SETTINGS_READ },
];

export function AdminNav() {
  const { hasPermission } = useAuth();
  const visible = SECTIONS.filter((section) => hasPermission(section.permission));

  if (visible.length === 0) return null;

  return (
    <nav
      aria-label="Console sections"
      className="overflow-x-auto border-b border-border-subtle bg-surface"
    >
      <ul className="mx-auto flex w-full max-w-7xl items-center gap-1 px-4 py-2 sm:px-6 lg:px-8">
        <li aria-hidden="true" className="mr-2 hidden shrink-0 items-center gap-1.5 2xl:flex">
          <span className="size-1.5 rounded-full bg-brand-600" />
          <span className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">
            Console
          </span>
        </li>
        {visible.map((section) => (
          <li key={section.to} className="shrink-0">
            <NavLink
              to={section.to}
              className={({ isActive }) =>
                cn(
                  'inline-block whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium no-underline',
                  'transition-colors hover:no-underline',
                  isActive
                    ? 'bg-brand-600 text-white'
                    : 'text-ink-soft hover:bg-ink/5 hover:text-ink',
                )
              }
            >
              {section.label}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export default AdminNav;
