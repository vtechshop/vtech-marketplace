import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Spinner } from '@/components/ui/Spinner';
import { Alert } from '@/components/ui/Alert';
import { useConversations } from '@/features/b2b/useB2B';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';
import { cn } from '@/lib/cn';

/**
 * ==========================================================================
 *  MESSAGES — a phone-style inbox in the header, beside the bell
 * ==========================================================================
 *
 * A supplier gets messages from buyers and had nowhere to read them. The
 * threads existed and the API that lists them existed; what was missing was a
 * way in. This is that way in, and nothing more: one icon, one list, and a tap
 * that opens the thread.
 *
 * NO NEW CHAT ANYTHING
 * --------------------
 * The list is `GET /vendor/b2b/conversations` through the existing
 * `useConversations` hook. A row navigates to the existing thread page, which
 * renders the existing `ConversationPanel`. No message model, no new endpoint,
 * no second rendering of an exchange.
 *
 * WHY A DROPDOWN AND NOT A PAGE
 * -----------------------------
 * Asked for: no "Messages" entry in the nav. It also suits the shape of the
 * thing — an inbox is a glance, and the icon sits where a glance belongs. The
 * THREAD is a page, because replying in a 26rem popover that closes when you
 * click away is not somewhere anyone can write a sentence.
 *
 * THE BADGE IS HONEST ABOUT WHAT IT COUNTS
 * ----------------------------------------
 * `unreadCount` is per thread and already in the list response, so the badge
 * sums the page it fetched — the twenty most recent threads. An unread thread
 * has by definition just received a message, and the list is ordered by
 * `lastMessageAt`, so an unread thread outside the first page would need twenty
 * more recent threads above it. Possible; rare. It is a badge, not a ledger,
 * and no count is invented for the rows it has not read.
 */

/** One page is enough for a glance. Module-level, so the query key is stable. */
const INBOX_PAGE = Object.freeze({ page: 1, limit: 20 });

function MessageIcon({ className }) {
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
      <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8z" />
    </svg>
  );
}

/** "14:32" today, "Mon" this week, "4 Oct" beyond — what a phone shows. */
function whenLabel(value) {
  if (!value) return '';
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return '';

  const now = new Date();
  const sameDay = at.toDateString() === now.toDateString();
  if (sameDay) {
    return at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  }

  const days = Math.floor((now - at) / 86_400_000);
  if (days < 7) return at.toLocaleDateString(undefined, { weekday: 'short' });
  return at.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/**
 * What this thread is about, in one line.
 *
 * The product's name and SKU when the server sent them, the subject otherwise.
 * An RFQ thread has no product and its subject is the RFQ number, which is
 * exactly the right label for it — so this needs no special case for RFQs.
 */
function contextLabel(row) {
  if (row.product?.name) {
    return row.product.sku ? `${row.product.name} · ${row.product.sku}` : row.product.name;
  }
  return row.subject ?? null;
}

function ConversationRow({ row, onOpen }) {
  const unread = row.unreadCount > 0;
  const context = contextLabel(row);

  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(row.id)}
        className={cn(
          'flex w-full items-start gap-3 rounded-xl p-2.5 text-left transition-colors hover:bg-ink/5',
          unread && 'bg-brand-50/60',
        )}
      >
        {/* An initial, like a contact without a photo. */}
        <span
          aria-hidden="true"
          className="grid size-9 shrink-0 place-items-center rounded-full bg-brand-100 text-sm font-semibold text-brand-800"
        >
          {(row.counterparty?.name ?? '?').trim().charAt(0).toUpperCase()}
        </span>

        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className={cn('truncate text-sm text-ink', unread && 'font-semibold')}>
              {row.counterparty?.name ?? 'Unnamed account'}
            </span>
            <span className="shrink-0 text-[0.6875rem] text-muted tabular-nums">
              {whenLabel(row.lastMessageAt ?? row.createdAt)}
            </span>
          </span>

          {context && <span className="mt-0.5 block truncate text-xs text-muted">{context}</span>}

          <span className="mt-0.5 flex items-center justify-between gap-2">
            <span className={cn('truncate text-xs', unread ? 'text-ink-soft' : 'text-muted')}>
              {row.lastMessagePreview ?? 'No messages yet'}
            </span>
            {unread && (
              <span className="inline-flex min-w-[1.15rem] shrink-0 items-center justify-center rounded-full bg-accent-600 px-1 text-[0.65rem] font-bold leading-4 text-white">
                {row.unreadCount > 9 ? '9+' : row.unreadCount}
              </span>
            )}
          </span>
        </span>
      </button>
    </li>
  );
}

export function MessagesMenu() {
  const { isAuthenticated, hasPermission } = useAuth();
  const { pathname } = useLocation();
  const navigate = useNavigate();

  const [open, setOpen] = useState(false);
  const [sheetTop, setSheetTop] = useState(null);
  const panelRef = useRef(null);
  const buttonRef = useRef(null);

  /**
   * Audience from the route, like the bell beside it. Under `/vendor` the
   * supplier's own threads; elsewhere the buyer's — the hook picks the URL
   * prefix and the server scopes by membership either way.
   */
  const scope = pathname.startsWith('/vendor') ? 'vendor' : 'customer';

  // `chat:read` is what the list endpoint itself requires. An account without
  // it would get a 403, so it gets no icon.
  const usable = isAuthenticated && hasPermission(PERMISSIONS.CHAT_READ);

  /**
   * Hoisted, not inline. An object literal here is a NEW object on every
   * render, and it is part of the React Query key — the query would be a
   * different query each time and refetch forever.
   */
  const {
    data,
    isPending,
    isError,
    error,
  } = useConversations(scope, INBOX_PAGE, { enabled: usable && open });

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

  /**
   * `usePaginated` answers `{ items, pagination }`. Reading `data` as the array
   * is the mistake that left the product card blank on the thread page; it is
   * named here so the next reader does not have to rediscover it.
   */
  const items = data?.items ?? [];
  const count = items.reduce((sum, row) => sum + (row.unreadCount ?? 0), 0);

  const toggle = () => {
    if (!open) {
      setSheetTop(
        buttonRef.current ? Math.round(buttonRef.current.getBoundingClientRect().bottom + 8) : null,
      );
    }
    setOpen((current) => !current);
  };

  const openThread = (conversationId) => {
    setOpen(false);
    navigate(scope === 'vendor' ? `/vendor/messages/${conversationId}` : `/b2b/messages/${conversationId}`);
  };

  return (
    <div className="relative" ref={panelRef}>
      <button
        ref={buttonRef}
        type="button"
        onClick={toggle}
        aria-label={count > 0 ? `Messages, ${count} unread` : 'Messages'}
        aria-expanded={open}
        className="relative inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-ink-soft transition-colors hover:bg-ink/5 hover:text-ink"
      >
        <MessageIcon className="h-5 w-5" />
        {count > 0 && (
          // Decorative: the count is already in the accessible name above.
          <span
            aria-hidden="true"
            className="absolute -right-0.5 -top-0.5 inline-flex min-w-[1.15rem] items-center justify-center rounded-full bg-accent-600 px-1 text-[0.65rem] font-bold leading-4 text-white ring-2 ring-surface"
          >
            {count > 99 ? '99+' : count}
          </span>
        )}
      </button>

      {open && (
        <div
          className={cn(
            'z-50 flex flex-col overflow-hidden rounded-2xl border border-border-subtle bg-surface shadow-lift',
            'max-sm:fixed max-sm:inset-x-3 max-sm:top-[var(--sheet-top)] max-sm:max-h-[calc(100dvh-var(--sheet-top)-0.75rem)]',
            'sm:absolute sm:right-0 sm:mt-2 sm:w-[24rem] sm:max-w-[calc(100vw-2rem)]',
          )}
          style={{ '--sheet-top': sheetTop != null ? `${sheetTop}px` : '4rem' }}
          role="dialog"
          aria-label="Messages"
        >
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border-subtle px-4 py-3">
            <p className="text-sm font-semibold text-ink">Messages</p>
            {count > 0 && <p className="text-xs text-muted">{count} unread</p>}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-2 sm:max-h-[26rem]">
            {isPending && (
              <p className="flex items-center gap-2 px-2.5 py-6 text-sm text-muted">
                <Spinner size="sm" /> Loading messages…
              </p>
            )}

            {isError && (
              <div className="p-1.5">
                <Alert tone="danger">{error.message}</Alert>
              </div>
            )}

            {!isPending && !isError && items.length === 0 && (
              <p className="px-2.5 py-8 text-center text-sm text-muted">
                No messages yet. Buyers who enquire about your listings will appear here.
              </p>
            )}

            {items.length > 0 && (
              <ul className="flex flex-col gap-0.5">
                {items.map((row) => (
                  <ConversationRow key={row.id} row={row} onOpen={openThread} />
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default MessagesMenu;
