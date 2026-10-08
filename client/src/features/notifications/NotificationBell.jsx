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
  groupForCategory,
  NOTIFICATION_GROUPS,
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
 *
 * THE CHIPS ARE A VIEW, NOT A QUERY
 * ---------------------------------
 * "Orders", "Payments" and the rest narrow the rows this panel has ALREADY
 * loaded, by the category each one arrived with. They ask the server for
 * nothing and change nothing about what is read or unread. A chip appears only
 * for a group that has something in the loaded list, and its number is the
 * number of rows on screen for it — not a claim about the whole inbox, which
 * "All notifications" opens.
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

/**
 * One quiet accent per group: the icon tile, the rule down the card's edge and
 * the unread dot. Colour says what KIND of thing this is; what happened is
 * still said in words, and an outcome icon (a tick, a cross) keeps its own
 * colour over the group's.
 */
const GROUP_STYLES = {
  trade: { tile: 'bg-trade-50 text-trade-700', rule: 'before:bg-trade-600', dot: 'bg-trade-600', text: 'text-trade-700' },
  brand: { tile: 'bg-brand-50 text-brand-700', rule: 'before:bg-brand-600', dot: 'bg-brand-600', text: 'text-brand-700' },
  success: { tile: 'bg-success/10 text-success', rule: 'before:bg-success', dot: 'bg-success', text: 'text-success' },
  accent: { tile: 'bg-accent-50 text-accent-600', rule: 'before:bg-accent-600', dot: 'bg-accent-600', text: 'text-accent-600' },
  neutral: { tile: 'bg-surface-sunken text-ink-soft', rule: 'before:bg-border-strong', dot: 'bg-brand-600', text: 'text-brand-700' },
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

/** One card. A link when the notification has somewhere to go, a button when not. */
function NotificationRow({ notification, onRead, onNavigate }) {
  const unread = !notification.read;
  const icon = notificationIcon(notification.type, notification.category);
  const group = GROUP_STYLES[groupForCategory(notification.category).tone] ?? GROUP_STYLES.neutral;

  const content = (
    <div className="flex items-start gap-3">
      <span
        aria-hidden="true"
        className={cn(
          'mt-0.5 grid size-9 shrink-0 place-items-center rounded-xl',
          ICON_TONES[icon] ?? group.tile,
        )}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className="size-[1.125rem]">
          {ICON_PATHS[icon] ?? ICON_PATHS.bell}
        </svg>
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <span
            className={cn(
              'min-w-0 break-words text-sm leading-snug',
              unread ? 'font-semibold text-ink' : 'font-medium text-ink-soft',
            )}
          >
            {notification.title}
          </span>
          {/* The unread marker: a dot, with the word for a screen reader. */}
          {unread && (
            <span className="mt-1.5 shrink-0">
              <span aria-hidden="true" className={cn('block size-2 rounded-full', group.dot)} />
              <span className="sr-only">Unread</span>
            </span>
          )}
        </div>
        <p
          className={cn(
            'mt-1 line-clamp-2 break-words text-[0.8125rem] leading-relaxed',
            unread ? 'text-ink-soft' : 'text-muted',
          )}
        >
          {notification.body}
        </p>
        <p className="mt-1.5 flex items-center justify-between gap-3 text-xs text-muted">
          <span>
            {relativeTime(notification.createdAt)}
            <span className="sr-only"> · {categoryLabel(notification.category)}</span>
          </span>
          {/* Says the card goes somewhere. The card itself is the link. */}
          {notification.link && (
            <span aria-hidden="true" className={cn('inline-flex items-center gap-0.5 font-semibold', group.text)}>
              View
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="size-3.5 transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none">
                <path d="m9 6 6 6-6 6" />
              </svg>
            </span>
          )}
        </p>
      </div>
    </div>
  );

  const className = cn(
    'group relative block w-full overflow-hidden rounded-xl border py-3 pl-4 pr-3 text-left no-underline',
    'transition-[background-color,border-color,box-shadow] duration-150 motion-reduce:transition-none',
    'hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-600',
    // The group's rule down the leading edge.
    "before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:content-['']",
    unread
      ? cn('border-border-subtle bg-surface shadow-soft hover:border-border-strong', group.rule)
      : 'border-transparent bg-transparent before:bg-transparent hover:bg-surface-muted',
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
        className={cn(className, 'cursor-pointer')}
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
  /** Which group's rows are shown. 'all', or a key from NOTIFICATION_GROUPS. */
  const [chip, setChip] = useState('all');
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

  // The groups present in what is loaded, each with how many rows it has here.
  const groups = NOTIFICATION_GROUPS.map((group) => ({
    ...group,
    count: items.filter((item) => groupForCategory(item.category).key === group.key).length,
  })).filter((group) => group.count > 0);
  // A chip whose group is not in this list falls back to everything.
  const activeChip = groups.some((group) => group.key === chip) ? chip : 'all';
  const visible =
    activeChip === 'all' ? items : items.filter((item) => groupForCategory(item.category).key === activeChip);

  const toggle = () => {
    if (!open) {
      setTab(count > 0 ? 'unread' : 'read');
      setChip('all');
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
            'sm:absolute sm:right-0 sm:mt-2 sm:w-[26rem] sm:max-w-[calc(100vw-2rem)]',
          )}
          style={{ '--sheet-top': sheetTop != null ? `${sheetTop}px` : '4rem' }}
          role="dialog"
          aria-label="Notifications"
        >
          <div className="flex shrink-0 items-start justify-between gap-3 px-4 pb-3 pt-4">
            <div className="flex min-w-0 items-center gap-3">
              <span
                aria-hidden="true"
                className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700"
              >
                <BellIcon className="size-5" />
              </span>
              <div className="min-w-0">
                <p className="font-display text-base font-semibold leading-tight text-ink">Notifications</p>
                <p className="mt-0.5 text-xs text-muted">
                  {count > 0 ? `${count > 99 ? '99+' : count} unread` : 'You are all caught up'}
                </p>
              </div>
            </div>
            {count > 0 && (
              <Button
                variant="ghost"
                size="sm"
                className="shrink-0"
                isLoading={markAllRead.isPending}
                onClick={() => markAllRead.mutate({})}
              >
                Mark all as read
              </Button>
            )}
          </div>

          <div role="tablist" aria-label="Show" className="mx-4 flex shrink-0 gap-1 rounded-full bg-surface-sunken p-1">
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
                  'flex-1 cursor-pointer rounded-full px-3 py-1.5 text-xs font-semibold transition-colors motion-reduce:transition-none',
                  tab === key ? 'bg-surface text-ink shadow-soft' : 'text-muted hover:text-ink',
                )}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Only when there is more than one kind of thing to tell apart. */}
          {groups.length > 1 && (
            <div
              role="group"
              aria-label="Filter by type"
              className="scroll-row flex shrink-0 gap-1.5 overflow-x-auto px-4 pt-3"
            >
              {[{ key: 'all', label: 'All', count: items.length }, ...groups].map((group) => (
                <button
                  key={group.key}
                  type="button"
                  aria-pressed={activeChip === group.key}
                  onClick={() => setChip(group.key)}
                  className={cn(
                    'inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors motion-reduce:transition-none',
                    activeChip === group.key
                      ? 'border-brand-900 bg-brand-900 text-white'
                      : 'border-border-subtle bg-surface text-ink-soft hover:border-border-strong hover:text-ink',
                  )}
                >
                  {group.label}
                  <span
                    className={cn(
                      'tabular-nums',
                      activeChip === group.key ? 'text-white/75' : 'text-muted',
                    )}
                  >
                    {group.count}
                  </span>
                </button>
              ))}
            </div>
          )}

          <div role="tabpanel" className="mt-3 min-h-0 flex-1 overflow-y-auto border-t border-border-subtle bg-surface-muted/60 p-2.5 sm:max-h-[26rem]">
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
              <div className="flex flex-col items-center gap-2 px-3 py-8 text-center">
                <span
                  aria-hidden="true"
                  className="grid size-10 place-items-center rounded-full bg-surface text-muted shadow-soft"
                >
                  <BellIcon className="size-5" />
                </span>
                <p className="text-sm text-muted">
                  {tab === 'unread' ? 'No unread notifications.' : 'No notifications yet.'}
                </p>
              </div>
            )}

            <ul className="flex flex-col gap-1.5">
              {visible.map((notification) => (
                <NotificationRow
                  key={notification.id}
                  notification={notification}
                  onRead={(id) => markRead.mutate({ notificationId: id })}
                  onNavigate={() => setOpen(false)}
                />
              ))}
            </ul>
          </div>

          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border-subtle bg-surface px-4 py-3">
            <Link
              // The inbox this bell is showing, not whichever one the page defaults to.
              to={inboxPathForScope(scope)}
              className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 no-underline hover:text-brand-800 hover:underline"
              onClick={() => setOpen(false)}
            >
              All notifications
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="size-3.5">
                <path d="m9 6 6 6-6 6" />
              </svg>
            </Link>
            <Link
              to={inboxPathForScope(scope, '#preferences')}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted no-underline hover:text-ink hover:underline"
              onClick={() => setOpen(false)}
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="size-3.5">
                <path d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM19.4 13.5a7.6 7.6 0 0 0 0-3l1.9-1.5-2-3.4-2.3.9a7.5 7.5 0 0 0-2.6-1.5L14 2.5h-4l-.4 2.5A7.5 7.5 0 0 0 7 6.5l-2.3-.9-2 3.4 1.9 1.5a7.6 7.6 0 0 0 0 3l-1.9 1.5 2 3.4 2.3-.9a7.5 7.5 0 0 0 2.6 1.5l.4 2.5h4l.4-2.5a7.5 7.5 0 0 0 2.6-1.5l2.3.9 2-3.4z" />
              </svg>
              Settings
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}

export default NotificationBell;
