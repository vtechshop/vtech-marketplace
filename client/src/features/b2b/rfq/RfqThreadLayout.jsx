import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { cn } from '@/lib/cn';
import { relativeTime } from '@/features/notifications/notificationDisplay';
import { ConversationPanel } from '@/features/b2b/ConversationPanel';
import { AttentionBanner, RfqThumb, StageBadge } from './RfqBits';
import { RfqTimeline } from './RfqTimeline';
import { counterpartyLabel, requestTitle, shortDate } from './rfqDisplay';

/**
 * ONE REQUEST, ONE PAGE — for either side of it.
 *
 * Top to bottom, the order of the questions a person arrives with:
 *
 *   1. What is this?            the product, its picture, SKU and RFQ number
 *   2. Where does it stand?     the stage, and who needs to act, in words
 *   3. What is on the table?    the current quotation, with the actions on it
 *   4. How did we get here?     the negotiation, every move in order
 *   5. Anything to say?         the conversation thread
 *
 * From `lg` the current quotation sits beside the negotiation and stays in view
 * while it scrolls. Below that it comes first, straight under the status, and
 * `mobileBar` — the page's one or two primary actions — is pinned to the bottom
 * edge; the page is padded by the bar's height so it never covers the end of
 * the content.
 */
export function RfqThreadLayout({
  audience,
  rfq,
  thread,
  conversationId,
  breadcrumb,
  panel,
  mobileBar,
  notice,
  headerAction,
  renderAfter,
}) {
  const first = rfq.lines[0];
  const scope = audience === 'SELLER' ? 'vendor' : 'customer';

  return (
    <Container className={cn('flex flex-col gap-5', mobileBar && 'pb-28 lg:pb-0')}>
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        {breadcrumb.map((crumb, index) => (
          <span key={crumb.label}>
            {index > 0 && <span aria-hidden="true"> / </span>}
            {crumb.to ? <Link to={crumb.to}>{crumb.label}</Link> : <span className="text-ink">{crumb.label}</span>}
          </span>
        ))}
      </nav>

      <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 gap-3 sm:gap-4">
          <RfqThumb src={first?.image} className="size-16 sm:size-20" />
          <div className="flex min-w-0 flex-col gap-1.5">
            <p className="font-mono text-xs font-semibold text-muted">{rfq.rfqNumber}</p>
            <h1 className="break-words text-xl leading-tight font-semibold tracking-tight text-ink sm:text-2xl">
              {requestTitle(rfq.lines)}
            </h1>
            <p className="flex flex-wrap gap-x-2 gap-y-0.5 text-xs text-muted">
              {first?.sku && (
                <>
                  <span>
                    SKU <span className="font-mono text-ink-soft">{first.sku}</span>
                  </span>
                  <span aria-hidden="true">·</span>
                </>
              )}
              <span>{audience === 'SELLER' ? 'From a business buyer' : `Supplier: ${counterpartyLabel(thread.counterparty, audience)}`}</span>
              <span aria-hidden="true">·</span>
              <span>Created {shortDate(rfq.submittedAt ?? rfq.createdAt)}</span>
              <span aria-hidden="true">·</span>
              <span>Updated {relativeTime(rfq.updatedAt)}</span>
            </p>
            {/* Who needs to act is the banner below, said once. */}
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <StageBadge progress={thread.progress} />
            </div>
          </div>
        </div>
        {headerAction && <div className="flex shrink-0 flex-wrap gap-2">{headerAction}</div>}
      </header>

      <AttentionBanner progress={thread.progress} />

      {notice}

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,24rem)]">
        {panel && <aside aria-label="Current terms and actions" className="flex flex-col gap-4 lg:sticky lg:top-24 lg:order-last">{panel}</aside>}

        <div className="flex min-w-0 flex-col gap-6">
          <RfqTimeline events={thread.events} audience={audience} rfq={rfq} renderAfter={renderAfter} />
          {conversationId && <ConversationPanel scope={scope} conversationId={conversationId} />}
        </div>
      </div>

      {mobileBar && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-border-subtle bg-surface/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-lift backdrop-blur-sm lg:hidden">
          <div className="mx-auto flex max-w-xl gap-2 [&>*]:flex-1">{mobileBar}</div>
        </div>
      )}
    </Container>
  );
}

/** A plain panel for when there are no terms on the table: what happens next, and the actions. */
export function NextStepPanel({ title, children, actions }) {
  return (
    <section className="flex flex-col overflow-hidden rounded-2xl border border-border-subtle bg-surface shadow-soft">
      <header className="border-b border-border-subtle bg-surface-muted px-4 py-3 sm:px-5">
        <p className="text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-trade-700">What happens next</p>
        <h2 className="font-sans text-base font-semibold tracking-normal text-ink">{title}</h2>
      </header>
      {children && <div className="flex flex-col gap-2 px-4 py-4 text-sm text-ink-soft sm:px-5">{children}</div>}
      {actions && <div className="flex flex-col gap-2 border-t border-border-subtle px-4 py-4 sm:px-5">{actions}</div>}
    </section>
  );
}
