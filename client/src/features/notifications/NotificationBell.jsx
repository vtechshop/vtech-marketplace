import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { cn } from '@/lib/cn';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Spinner } from '@/components/ui/Spinner';
import { useAuth } from '@/features/auth/useAuth';
import { useIsSeller } from '@/features/vendor/useVendor';
import {
  useNotifications,
  useUnreadCount,
  useMarkRead,
  useMarkAllRead,
} from './useNotifications';
import {
  scopeForPath,
  groupForScope,
  canUseScope,
  categoryTone,
  categoryLabel,
  relativeTime,
} from './notificationDisplay';

/**
 * ==========================================================================
 *  THE NOTIFICATION BELL
 * ==========================================================================
 *
 * ONE COMPONENT, FOUR SURFACES
 * ----------------------------
 * The audience comes from the ROUTE, not from the user's roles. An account that
 * both sells and promotes has genuinely separate inboxes on the server, and
 * roles cannot answer "which hat is this person wearing right now" — the URL
 * they navigated to can.
 *
 * So the bell on `/vendor/...` shows seller notifications and the same bell on
 * `/orders` shows customer ones, without either of them being a different
 * component.
 *
 * THE COUNT IS THE SERVER'S
 * -------------------------
 * Polled, never derived from the list. A client that counted unread rows in a
 * fetched page would be wrong the moment a notification arrived on another
 * device, and would be counting only the first page anyway.
 *
 * WHY THE PANEL DOES NOT AUTO-MARK-READ
 * -------------------------------------
 * Opening the panel does not mark anything read. Somebody glancing at a bell to
 * see whether anything needs them has not read the notifications, and clearing
 * the badge on a glance means the one thing that mattered scrolls away unread.
 * Reading is an explicit act: clicking through, or "mark all read".
 */

/** A bell, with a dot when something is waiting. */
function BellIcon({ className }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
    </svg>
  );
}

/** One row. A link when the notification has somewhere to go, a button when not. */
function NotificationRow({ notification, onRead, onNavigate }) {
  const unread = !notification.read;

  const content = (
    <>
      <div className="flex items-start gap-2">
        {/* The unread marker. A dot rather than bold text, so a long list of
            unread items does not become a wall of heavy type. */}
        <span
          className={cn(
            'mt-1.5 h-2 w-2 shrink-0 rounded-full',
            unread ? 'bg-brand-600' : 'bg-transparent',
          )}
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={cn('text-sm', unread ? 'font-semibold text-ink' : 'text-ink')}>
              {notification.title}
            </span>
            <Badge tone={categoryTone(notification.category)}>
              {categoryLabel(notification.category)}
            </Badge>
          </div>
          <p className="mt-0.5 text-xs text-muted">{notification.body}</p>
          <p className="mt-1 text-xs text-muted">{relativeTime(notification.createdAt)}</p>
        </div>
      </div>
    </>
  );

  const className = cn(
    'block w-full rounded-xl px-3 py-2.5 text-left no-underline transition-colors',
    'hover:bg-surface-muted hover:no-underline',
    unread && 'bg-brand-50/60',
  );

  /**
   * `link` is a server-built relative path, validated to contain no scheme, no
   * `//` and no traversal — see `notification.service.js`. A notification with
   * an unsafe target has `link: null` and renders as a plain row rather than a
   * link nobody should click.
   */
  if (notification.link) {
    return (
      <li>
        <Link
          to={notification.link}
          className={className}
          onClick={() => {
            if (unread) onRead(notification.id);
            onNavigate?.();
          }}
        >
          {content}
        </Link>
      </li>
    );
  }

  return (
    <li>
      <button
        type="button"
        className={className}
        onClick={() => unread && onRead(notification.id)}
      >
        {content}
      </button>
    </li>
  );
}

export function NotificationBell() {
  const { isAuthenticated, roles } = useAuth();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const panelRef = useRef(null);

  const scope = scopeForPath(pathname);
  const group = groupForScope(scope);

  /**
   * Poll only where this account could plausibly have something.
   *
   * A customer who never sells should not be issuing a vendor unread-count
   * request every minute for a number that is always zero. The server would
   * answer correctly either way — this is about not asking.
   *
   * The vendor inbox is decided on seller IDENTITY (`/vendor/me`), not the
   * VENDOR role: the server refuses that inbox to an account with no seller
   * profile, and a role-only account was earning a 403 on every poll.
   */
  const isSeller = useIsSeller();
  const usable = isAuthenticated && canUseScope(scope, { roles, isSeller });

  const unread = useUnreadCount(group, scope, { enabled: usable });
  // The list is fetched only while the panel is open. There is no reason to
  // hold ten notifications in memory behind a closed dropdown — and it is
  // gated on `usable` like the count, because an account with no inbox on this
  // surface earns a 403 for asking (a customer on /vendor did, on every visit).
  const list = useNotifications(group, scope, { page: 1, limit: 10 }, { enabled: usable && open });
  const markRead = useMarkRead(group, scope);
  const markAllRead = useMarkAllRead(group, scope);

  /** Close on an outside click and on Escape — a dropdown that traps focus is worse than none. */
  useEffect(() => {
    if (!open) return undefined;

    const onPointerDown = (event) => {
      if (panelRef.current && !panelRef.current.contains(event.target)) setOpen(false);
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') setOpen(false);
    };

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (!usable) return null;

  const count = unread.data ?? 0;
  const items = list.data?.items ?? [];

  return (
    <div className="relative" ref={panelRef}>
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-label={count > 0 ? `Notifications, ${count} unread` : 'Notifications'}
        aria-expanded={open}
        className="relative inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-ink-soft transition-colors hover:bg-ink/5 hover:text-ink"
      >
        <BellIcon className="h-5 w-5" />
        {count > 0 && (
          <span
            className="absolute -right-0.5 -top-0.5 inline-flex min-w-[1.15rem] items-center justify-center rounded-full bg-accent-600 px-1 text-[0.65rem] font-bold leading-4 text-white ring-2 ring-surface"
            // The badge is decorative — the count is already in the button's
            // accessible name, and announcing it twice is worse than once.
            aria-hidden="true"
          >
            {count > 99 ? '99+' : count}
          </span>
        )}
      </button>

      {open && (
        <div
          className="absolute right-0 z-50 mt-2 w-[22rem] max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl border border-border-subtle bg-surface shadow-lift"
          role="dialog"
          aria-label="Notifications"
        >
          <div className="flex items-center justify-between border-b border-border-subtle px-4 py-2.5">
            <span className="font-display text-[0.9375rem] font-semibold text-ink">Notifications</span>
            {count > 0 && (
              <Button
                variant="ghost"
                size="sm"
                isLoading={markAllRead.isPending}
                onClick={() => markAllRead.mutate({})}
              >
                Mark all read
              </Button>
            )}
          </div>

          <div className="max-h-[24rem] overflow-y-auto p-1.5">
            {list.isPending && (
              <div className="flex items-center gap-2 px-3 py-6 text-sm text-muted">
                <Spinner size="sm" /> Loading…
              </div>
            )}

            {list.isError && (
              <div className="px-3 py-6 text-sm text-danger">
                <p>Could not load notifications.</p>
                <Button variant="secondary" size="sm" className="mt-2" onClick={() => list.refetch()}>
                  Try again
                </Button>
              </div>
            )}

            {!list.isPending && !list.isError && items.length === 0 && (
              <p className="px-3 py-8 text-center text-sm text-muted">
                Nothing here yet. We will tell you when something happens.
              </p>
            )}

            <ul className="flex flex-col gap-0.5">
              {items.map((notification) => (
                <NotificationRow
                  key={notification.id}
                  notification={notification}
                  onRead={(id) => markRead.mutate({ notificationId: id })}
                  onNavigate={() => setOpen(false)}
                />
              ))}
            </ul>
          </div>

          <div className="flex items-center justify-between border-t border-border-subtle bg-surface-muted px-4 py-2.5">
            <Link
              to="/account/notifications"
              className="text-xs font-semibold text-brand-700 no-underline hover:text-brand-800 hover:underline"
              onClick={() => setOpen(false)}
            >
              All notifications
            </Link>
            <Link
              to="/account/notifications#preferences"
              className="text-xs font-semibold text-brand-700 no-underline hover:text-brand-800 hover:underline"
              onClick={() => setOpen(false)}
            >
              Settings
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}

export default NotificationBell;
