import { Link, useLocation, useParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Alert } from '@/components/ui/Alert';
import { PageLoader } from '@/components/feedback/PageLoader';
import { Spinner } from '@/components/ui/Spinner';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { ConversationPanel } from '@/features/b2b/ConversationPanel';
import { ProductImage } from '@/features/catalog/ProductImage';
import { useConversation, useWholesaleProduct } from '@/features/b2b/useB2B';
import { publishedPriceFor, unitLabel } from '@/features/b2b/wholesale';
import { formatMoney } from '@/lib/money';

/**
 * ==========================================================================
 *  ONE BUYER ↔ SUPPLIER THREAD, WITH THE LISTING IT IS ABOUT
 * ==========================================================================
 *
 * The thread itself is `ConversationPanel` — the SAME component the RFQ page
 * renders, scoped by membership on the server, so a product thread and an RFQ
 * thread are read, written and marked-read by one implementation. Nothing about
 * messaging is re-done here; this page supplies only the context card above it
 * and the route that makes a product thread reachable again after the buyer
 * navigates away.
 *
 * WHY A ROUTE RATHER THAN A DIALOG ON THE PRODUCT PAGE
 * ---------------------------------------------------
 * A thread outlives the visit that started it. Opened in a dialog it would be
 * unreachable the moment the buyer left the listing: a product conversation has
 * no RFQ, so the RFQ page cannot show it, and the procurement dashboard lists
 * none. A URL means the buyer can return to it, and the supplier's reply has
 * somewhere to be read.
 *
 * THE CONTEXT IS READ FROM THE THREAD, NOT FROM THE LINK
 * -----------------------------------------------------
 * `productId` comes from the conversation record, not a query parameter, so the
 * card above the messages always describes the listing the thread was actually
 * opened for. A hand-edited URL cannot make it claim a different product.
 */
export function SupplierConversation() {
  const { conversationId } = useParams();
  const { pathname } = useLocation();

  /**
   * The audience is read from the ROUTE, exactly as `NotificationBell` reads
   * its own. One page serves both sides because the server scopes a thread by
   * MEMBERSHIP, not by role: the buyer and the supplier read the same messages
   * through different URL prefixes. Writing a second page for the supplier
   * would be two renderings of an exchange that is evidence of what was agreed.
   */
  const scope = pathname.startsWith('/vendor') ? 'vendor' : 'customer';
  const home = scope === 'vendor' ? '/vendor' : '/b2b';

  const {
    data: conversation,
    isPending,
    isError,
    error,
  } = useConversation(scope, conversationId);

  useDocumentTitle(conversation?.subject ?? 'Conversation');

  if (isPending) return <PageLoader label="Loading the conversation…" />;

  if (isError) {
    return (
      <Container className="py-8">
        <Alert
          tone="danger"
          title={error.status === 404 ? 'Conversation not found' : 'Could not load'}
        >
          {/*
            404 here means "not yours or not there" — the server scopes by
            membership and deliberately does not distinguish the two.
          */}
          <p>{error.message}</p>
          <p className="mt-2">
            <Link to={home} className="font-semibold underline">
              {scope === 'vendor' ? 'Back to your dashboard' : 'Back to procurement'}
            </Link>
          </p>
        </Alert>
      </Container>
    );
  }

  return (
    <Container className="flex flex-col gap-4 py-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold text-ink">{conversation.subject ?? 'Conversation'}</h1>
        <p className="text-sm text-muted">
          {scope === 'vendor'
            ? 'Only you and this buyer can see this thread.'
            : 'Messages go to this supplier only. They can see your name and what you write here.'}
        </p>
      </header>

      {conversation.productId && <ProductContext productId={conversation.productId} />}

      {conversation.rfqId && (
        <Alert tone="info">
          This thread belongs to an RFQ.{' '}
          <Link
            to={
              scope === 'vendor'
                ? `/vendor/b2b/rfqs/${conversation.rfqId}`
                : `/b2b/rfqs/${conversation.rfqId}`
            }
            className="font-semibold underline"
          >
            Open the RFQ
          </Link>
        </Alert>
      )}

      <ConversationPanel scope={scope} conversationId={conversationId} />
    </Container>
  );
}

/**
 * The listing this thread is about.
 *
 * Its own query on purpose: the product read applies the buyer's catalogue
 * visibility, so if the listing is later unpublished or its supplier suspended,
 * this quietly disappears while the thread — which is a record of what was
 * said — stays readable. A thread is not evidence of a live listing.
 */
function ProductContext({ productId }) {
  const { data: product, isPending, isError } = useWholesaleProduct(productId);

  /**
   * The states are DRAWN, not skipped.
   *
   * This read `if (isPending || isError || !product) return null`, which is how
   * a missing product context looked exactly like a product context that was
   * never asked for. A card that renders nothing on every unhappy path cannot
   * tell you it had an unhappy path — the bug this file was fixed for lived
   * behind that line for a whole release.
   */
  if (isPending) {
    return (
      <Card>
        <Card.Body className="flex items-center gap-2 text-sm text-muted">
          <Spinner size="sm" /> Loading the product…
        </Card.Body>
      </Card>
    );
  }

  if (isError || !product) {
    return (
      <Alert tone="info" title="This listing is no longer available">
        The thread stays readable — a conversation is a record of what was said,
        not evidence of a live listing.
      </Alert>
    );
  }

  /**
   * Priced at the supplier's own minimum, which is the figure the listing
   * leads with. `publishedPriceFor` wants the b2b CONFIG and a quantity, and
   * answers `{ unitPrice, tier }` — the MOQ is the only quantity this card can
   * honestly name, since the buyer has not chosen one here.
   */
  const b2b = product.b2b ?? {};
  const moq = b2b.moq ?? 1;
  const { unitPrice } = publishedPriceFor(b2b, moq);

  const image = product.media?.find((asset) => asset.kind === 'IMAGE');

  return (
    <Card>
      <Card.Header title="About this product" />
      <Card.Body className="flex flex-wrap items-center gap-4">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <div className="size-16 shrink-0 overflow-hidden rounded-lg">
            <ProductImage src={image?.url} alt={image?.alt || product.name} compact />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-ink">{product.name}</p>
            {product.sku && (
              <p className="text-xs text-muted">
                SKU <span className="font-medium text-ink-soft">{product.sku}</span>
              </p>
            )}
            {unitPrice != null && (
              <p className="mt-0.5 text-sm text-ink-soft">
                {formatMoney(unitPrice)} / {unitLabel(b2b)}
                {b2b.moq != null && (
                  <span className="text-muted"> · at {b2b.moq} {unitLabel(b2b, b2b.moq)} MOQ</span>
                )}
              </p>
            )}
          </div>
        </div>

        {/* Named explicitly rather than making the whole row a link: a buyer
            reading a thread should be able to tell what is clickable. */}
        <Link
          to={`/b2b/products/${product.id}`}
          className="inline-flex shrink-0 items-center gap-1 text-sm font-semibold hover:underline"
        >
          Open listing <span aria-hidden="true">→</span>
        </Link>
      </Card.Body>
    </Card>
  );
}

export default SupplierConversation;
