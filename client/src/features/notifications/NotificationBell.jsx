import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { cn } from '@/lib/cn';
import { Button } from '@/components/ui/Button';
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
  inboxPathForScope,
  categoryLabel,
  relativeTime,
  notificationIcon,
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
 *
 * UNREAD AND READ
 * ---------------
 * Two lists rather than one mixed one, filtered by the server. The panel opens
 * on Unread when there is anything unread — that is what the badge promised —
 * and on Read otherwise, so an empty inbox still shows its history rather than
 * a blank panel.
 */

/** The picture for each kind of notification. Decorative: the title says it in words. */
const ICON_PATHS = {
  request: <path d="M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h4" />,
  quote: <path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8ZM7.5 7.5h.01" />,
  counter: <path d="M7 7h11l-3-3M17 17H6l3 3" />,
  check: <path d="m5 12 5 5L20 7" />,
  cross: <path d="M6 6l12 12M18 6 6 18" />,
  clock: <path d="M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />,
  question: <path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />,
  box: <path d="M21 8 12 3 3 8v8l9 5 9-5ZM3 8l9 5 9-5M12 13v8" />,
  money: <path d="M3 7h18v10H3zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z" />,
  bell: <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.73 21a2 2 0 0 1-3.46 0" />,
};

const ICON_TONES = {
  check: 'bg-success/10 text-success',
  cross: 'bg-danger/10 text-danger',
  counter: 'bg-warning/10 text-warning',
  clock: 'bg-surface-sunken text-muted',
};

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
  const icon = notificationIcon(notification.type, notification.category);

  const content = (
    <div className="flex items-start gap-3">
      <span
        aria-hidden="true"
        className={cn(
          'mt-0.5 grid size-8 shrink-0 place-items-center rounded-full',
          ICON_TONES[icon] ?? 'bg-brand-50 text-brand-700',
        )}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="size-4">
          {ICON_PATHS[icon] ?? ICON_PATHS.bell}
        </svg>
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <span className={cn('min-w-0 break-words text-sm', unread ? 'font-semibold text-ink' : 'text-ink')}>
            {notification.title}
          </span>
          {/* The unread marker: a dot, with the word for a screen reader. */}
          {unread && (
            <span className="mt-1.5 shrink-0">
              <span aria-hidden="true" className="block size-2 rounded-full bg-brand-600" />
              <span className="sr-only">Unread</span>
            </span>
          )}
        </div>
        <p className="mt-0.5 line-clamp-2 break-words text-xs leading-relaxed text-ink-soft">{notification.body}</p>
        <p className="mt-1 text-xs text-muted">
          {relativeTime(notification.createdAt)}
          <span className="sr-only"> · {categoryLabel(notification.category)}</span>
        </p>
      </div>
    </div>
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
  /** 'unread' or 'read' — chosen when the panel opens, see the header. */
  const [tab, setTab] = useState('unread');
  /** Below `sm` the panel is pinned to the viewport's sides, just under the bell. */
  const [sheetTop, setSheetTop] = useState(null);
  const buttonRef = useRef(null);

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
  const list = useNotifications(
    group,
    scope,
    { page: 1, limit: 10, ...(tab === 'unread' ? { unreadOnly: true } : { readOnly: true }) },
    { enabled: usable && open },
  );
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

  const toggle = () => {
    if (!open) {
      setTab(count > 0 ? 'unread' : 'read');
      setSheetTop(buttonRef.current ? Math.round(buttonRef.current.getBoundingClientRect().bottom + 8) : null);
    }
    setOpen((current) => !current);
  };

  return (
    <div className="relative" ref={panelRef}>
      <button
        ref={buttonRef}
        type="button"
        onClick={toggle}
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
          className={cn(
            'z-50 flex flex-col overflow-hidden rounded-2xl border border-border-subtle bg-surface shadow-lift',
            // A phone: the full width between the gutters, never off an edge.
            'max-sm:fixed max-sm:inset-x-3 max-sm:top-[var(--sheet-top)] max-sm:max-h-[calc(100dvh-var(--sheet-top)-0.75rem)]',
            // From `sm`: a dropdown under the bell.
            'sm:absolute sm:right-0 sm:mt-2 sm:w-[24rem] sm:max-w-[calc(100vw-2rem)]',
          )}
          style={{ '--sheet-top': sheetTop != null ? `${sheetTop}px` : '4rem' }}
          role="dialog"
          aria-label="Notifications"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border-subtle px-4 py-2.5">
            <span className="font-display text-[0.9375rem] font-semibold text-ink">Notifications</span>
            {count > 0 && (
              <Button
                variant="ghost"
                size="sm"
                isLoading={markAllRead.isPending}
                onClick={() => markAllRead.mutate({})}
              >
                Mark all as read
              </Button>
            )}
          </div>

          <div role="tablist" aria-label="Show" className="flex gap-1 border-b border-border-subtle px-3 py-2">
            {[
              ['unread', count > 0 ? `Unread (${count > 99 ? '99+' : count})` : 'Unread'],
              ['read', 'Read'],
            ].map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => setTab(key)}
                className={cn(
                  'cursor-pointer rounded-full px-3 py-1 text-xs font-semibold transition-colors',
                  tab === key ? 'bg-trade-900 text-white' : 'text-ink-soft hover:bg-surface-muted hover:text-ink',
                )}
              >
                {label}
              </button>
            ))}
          </div>

          <div role="tabpanel" className="min-h-0 flex-1 overflow-y-auto p-1.5 sm:max-h-[24rem]">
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
                {tab === 'unread' ? 'No unread notifications.' : 'No notifications yet.'}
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
              // The inbox this bell is showing, not whichever one the page defaults to.
              to={inboxPathForScope(scope)}
              className="text-xs font-semibold text-brand-700 no-underline hover:text-brand-800 hover:underline"
              onClick={() => setOpen(false)}
            >
              All notifications
            </Link>
            <Link
              to={inboxPathForScope(scope, '#preferences')}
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
