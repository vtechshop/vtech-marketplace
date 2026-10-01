import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Alert } from '@/components/ui/Alert';
import { Checkbox, ToggleRow } from '@/components/ui/Checkbox';
import { Select } from '@/components/ui/Input';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useAuth } from '@/features/auth/useAuth';
import { useIsSeller } from '@/features/vendor/useVendor';
import {
  useNotifications,
  useUnreadCount,
  useMarkRead,
  useMarkAllRead,
  useNotificationPreferences,
  useUpdatePreferences,
} from '@/features/notifications/useNotifications';
import {
  groupForScope,
  canUseScope,
  categoryLabel,
  categoryTone,
  relativeTime,
  CATEGORY_DESCRIPTIONS,
} from '@/features/notifications/notificationDisplay';

/**
 * ==========================================================================
 *  NOTIFICATIONS — the full list, and what to be told about.
 * ==========================================================================
 *
 * ONE PAGE FOR EVERY AUDIENCE
 * ---------------------------
 * An account that sells, promotes and shops has three inboxes on the server. A
 * switcher at the top picks between the ones this account can actually have —
 * which is better than three near-identical pages, and better than one mixed
 * list where a seller's order notifications bury their commission ones.
 *
 * Only the scopes this account can actually have are offered — a role for the
 * affiliate and platform inboxes, a seller profile for the selling one — so a
 * plain customer sees no switcher at all.
 *
 * WHICH INBOX OPENS IS IN THE URL
 * -------------------------------
 * `?scope=` names it, and the bell sends the one it was showing — so "All
 * notifications" from the seller workspace opens Selling, not Shopping. The URL
 * is the only record of the choice: the switcher writes it and the page reads
 * it back, so the two cannot disagree. A scope this account cannot hold, or one
 * that does not exist, is simply not in the list and Shopping opens instead —
 * asking for an inbox by URL grants nothing, and the server would refuse it.
 *
 * PREFERENCES SIT ON THE SAME PAGE
 * --------------------------------
 * "Why am I getting these?" and "how do I stop them?" are the same thought.
 * Splitting them across two screens means the answer to the second is a menu
 * hunt at the exact moment somebody is annoyed.
 */

/**
 * The scopes this account can hold notifications for.
 *
 * "Selling" needs a seller profile, not the VENDOR role — see `canUseScope`. An
 * account with the role and no profile was offered a Selling inbox the server
 * refuses to open.
 */
function availableScopes({ roles, isSeller }) {
  return [
    { value: 'customer', label: 'Shopping' },
    { value: 'vendor', label: 'Selling' },
    { value: 'affiliate', label: 'Affiliate' },
    { value: 'admin', label: 'Platform' },
  ].filter((scope) => canUseScope(scope.value, { roles, isSeller }));
}

/* ========================================================================== *
 * Preferences
 * ========================================================================== */

function PreferencesCard({ scope }) {
  const group = groupForScope(scope);
  const { data: preferences, isPending, isError, error } = useNotificationPreferences(group, scope);
  const update = useUpdatePreferences(group, scope);

  if (isPending) {
    return (
      <Card>
        <Card.Body>
          <Spinner size="sm" />
        </Card.Body>
      </Card>
    );
  }

  if (isError) {
    return (
      <Alert tone="danger" title="Could not load your settings">
        {error.message}
      </Alert>
    );
  }

  const setCategory = (category, channel, value) =>
    update.mutate({ categories: { [category]: { [channel]: value } } });

  return (
    <Card id="preferences">
      <Card.Header
        title="What we tell you about"
        description="In-app notifications always appear here. Email is optional for most things."
      />
      <Card.Body className="flex flex-col gap-4">
        <div className="border-b border-border-subtle pb-1">
          <ToggleRow
            label="Email me at all"
            description="Turning this off stops every optional email. Security and money alerts still arrive."
            checked={preferences.emailEnabled}
            disabled={update.isPending}
            onChange={(event) => update.mutate({ emailEnabled: event.target.checked })}
          />
        </div>

        <div className="grid gap-3">
          <div className="hidden grid-cols-[1fr_auto_auto] gap-4 text-xs font-medium text-muted sm:grid">
            <span>Category</span>
            <span className="w-12 text-center">In app</span>
            <span className="w-12 text-center">Email</span>
          </div>

          {Object.entries(preferences.categories).map(([category, value]) => (
            <div
              key={category}
              className="grid grid-cols-[1fr_auto_auto] items-center gap-4 border-b border-border-subtle pb-3 last:border-0"
            >
              <div className="min-w-0">
                <p className="text-sm text-ink">{categoryLabel(category)}</p>
                <p className="text-xs text-muted">{CATEGORY_DESCRIPTIONS[category]}</p>
                {/*
                  A fixed toggle needs an explanation, or it reads as broken.
                  This is the honest one: it is not that we want to email you,
                  it is that there is no other way to tell you.
                */}
                {value.critical && (
                  <p className="mt-1 text-xs text-warning">
                    Always on — this is how you find out about account and money changes.
                  </p>
                )}
              </div>

              {/*
                The two columns of this grid. `justify-center` keeps each box
                under its own heading — a bare checkbox in a `w-12` cell sat
                hard against the left edge of a column whose label was centred.
              */}
              <Checkbox
                containerClassName="w-12 justify-center"
                checked={value.inApp}
                disabled={value.critical || update.isPending}
                onChange={(event) => setCategory(category, 'inApp', event.target.checked)}
                aria-label={`${categoryLabel(category)} in app`}
              />
              <Checkbox
                containerClassName="w-12 justify-center"
                checked={value.email}
                disabled={value.critical || update.isPending}
                onChange={(event) => setCategory(category, 'email', event.target.checked)}
                aria-label={`${categoryLabel(category)} email`}
              />
            </div>
          ))}
        </div>

        {update.isError && <Alert tone="danger">{update.error.message}</Alert>}

        <p className="text-xs text-muted">
          We only send notifications about things you did or that happened to your account. There is
          no marketing email on this platform.
        </p>
      </Card.Body>
    </Card>
  );
}

/* ========================================================================== *
 * The page
 * ========================================================================== */

export function Notifications() {
  useDocumentTitle('Notifications');

  const { roles } = useAuth();
  const isSeller = useIsSeller();
  const [searchParams, setSearchParams] = useSearchParams();
  const scopes = availableScopes({ roles, isSeller });

  const requested = searchParams.get('scope');
  const scope = scopes.some((entry) => entry.value === requested) ? requested : 'customer';

  // The page number belongs to the inbox it was turned to: arriving at another
  // inbox, by the switcher or by a link, starts that one at its first page.
  const [paging, setPaging] = useState({ scope, page: 1 });
  const page = paging.scope === scope ? paging.page : 1;
  const setPage = (next) => setPaging({ scope, page: next });
  const [unreadOnly, setUnreadOnly] = useState(false);

  const group = groupForScope(scope);
  const list = useNotifications(group, scope, { page, limit: 20, unreadOnly });
  const unread = useUnreadCount(group, scope);
  const markRead = useMarkRead(group, scope);
  const markAllRead = useMarkAllRead(group, scope);

  const items = list.data?.items ?? [];
  const pagination = list.data?.pagination;

  return (
    <Container className="flex flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Notifications</h1>
          <p className="mt-1 text-sm text-muted">
            {unread.data > 0
              ? `${unread.data} unread`
              : 'Everything here has been read.'}
          </p>
        </div>

        {unread.data > 0 && (
          <Button
            variant="secondary"
            isLoading={markAllRead.isPending}
            onClick={() => markAllRead.mutate({})}
          >
            Mark all read
          </Button>
        )}
      </header>

      <div className="flex flex-wrap items-end gap-3">
        {/* Only shown when this account genuinely has more than one inbox. */}
        {scopes.length > 1 && (
          <Select
            label="Notifications for"
            value={scope}
            onChange={(event) => {
              const next = event.target.value;
              setSearchParams(next === 'customer' ? {} : { scope: next });
            }}
            options={scopes}
            containerClassName="max-w-xs"
          />
        )}

        <Checkbox
          label="Unread only"
          containerClassName="pb-2"
          checked={unreadOnly}
          onChange={(event) => {
            setUnreadOnly(event.target.checked);
            setPage(1);
          }}
        />
      </div>

      {list.isPending && (
        <div className="flex items-center gap-2 py-8 text-sm text-muted">
          <Spinner size="sm" /> Loading notifications…
        </div>
      )}

      {list.isError && (
        <Alert tone="danger" title="Could not load notifications">
          <p>{list.error.message}</p>
          <Button variant="secondary" size="sm" className="mt-2" onClick={() => list.refetch()}>
            Try again
          </Button>
        </Alert>
      )}

      {!list.isPending && !list.isError && items.length === 0 && (
        <EmptyState
          title={unreadOnly ? 'Nothing unread' : 'Nothing yet'}
          description="We will tell you when something happens on your account."
        />
      )}

      <ul className="flex flex-col gap-2">
        {items.map((notification) => {
          const body = (
            <div className="flex items-start gap-3">
              <span
                className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                  notification.read ? 'bg-transparent' : 'bg-brand-600'
                }`}
                aria-hidden="true"
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={notification.read ? 'text-ink' : 'font-semibold text-ink'}
                  >
                    {notification.title}
                  </span>
                  <Badge tone={categoryTone(notification.category)}>
                    {categoryLabel(notification.category)}
                  </Badge>
                </div>
                <p className="mt-1 text-sm text-muted">{notification.body}</p>
                <p className="mt-1 text-xs text-muted">{relativeTime(notification.createdAt)}</p>
              </div>
            </div>
          );

          return (
            <li key={notification.id}>
              <Card className={notification.read ? undefined : 'border-brand-200'}>
                <Card.Body>
                  {/* A server-built relative path, or nothing. See the bell. */}
                  {notification.link ? (
                    <Link
                      to={notification.link}
                      className="block no-underline hover:no-underline"
                      onClick={() =>
                        !notification.read && markRead.mutate({ notificationId: notification.id })
                      }
                    >
                      {body}
                    </Link>
                  ) : (
                    body
                  )}

                  {!notification.read && (
                    <div className="mt-2 flex justify-end">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => markRead.mutate({ notificationId: notification.id })}
                      >
                        Mark read
                      </Button>
                    </div>
                  )}
                </Card.Body>
              </Card>
            </li>
          );
        })}
      </ul>

      {pagination && pagination.totalPages > 1 && (
        <div className="flex items-center justify-between text-sm text-muted">
          <Button
            variant="secondary"
            size="sm"
            disabled={!pagination.hasPrevPage}
            onClick={() => setPage(page - 1)}
          >
            Previous
          </Button>
          <span>
            Page {pagination.page} of {pagination.totalPages}
          </span>
          <Button
            variant="secondary"
            size="sm"
            disabled={!pagination.hasNextPage}
            onClick={() => setPage(page + 1)}
          >
            Next
          </Button>
        </div>
      )}

      <PreferencesCard scope={scope} />
    </Container>
  );
}

export default Notifications;
