import { Link } from 'react-router-dom';
import { buttonClassName } from '@/components/ui/buttonStyles';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';
import { cn } from '@/lib/cn';
import { BecomeBusinessBuyer } from '@/features/b2b/BecomeBusinessBuyer';

/**
 * "Request a quote" for one wholesale listing — the wholesale card's and quick
 * view's action, in the place retail has Add to cart.
 *
 * It follows the same two rules as the product page's button:
 *
 *   - WHO. `/b2b/rfqs/new` answers only to `b2b:quote:request`. Every signed-in
 *     account may browse wholesale terms, but offering the link to one without
 *     that right would hand it a link straight to /forbidden. `compact` (the
 *     card) then shows nothing; the quick view says why, as the product page
 *     does.
 *   - WHAT. A listing whose supplier is not taking quotation requests says so
 *     instead of offering a request it would refuse.
 *
 * The link carries the product into the RFQ form exactly as the product page's
 * does. No quantity is guessed for the buyer — the form starts from the MOQ.
 */
export function RequestQuoteAction({ product, compact = false, describedBy, className }) {
  const { hasPermission } = useAuth();
  const canRequestQuote = hasPermission(PERMISSIONS.B2B_QUOTE_REQUEST);
  const b2b = product.b2b ?? {};

  if (!canRequestQuote) {
    if (compact) return null;
    return (
      <div className={cn('flex flex-col gap-3', className)}>
        <p className="rounded-lg bg-trade-50 px-3 py-2.5 text-sm leading-relaxed text-ink-soft">
          You can compare wholesale terms with this account. Requesting a quote needs a business buyer
          account.
        </p>
        <BecomeBusinessBuyer />
      </div>
    );
  }

  if (!b2b.rfqEnabled) {
    return (
      <p className={cn('text-xs leading-5 text-muted', !compact && 'text-sm', className)}>
        Not taking quote requests
      </p>
    );
  }

  return (
    <Link
      to={`/b2b/rfqs/new?productId=${product.id}`}
      aria-describedby={describedBy}
      className={buttonClassName({
        size: compact ? 'sm' : 'lg',
        fullWidth: true,
        className: cn(
          'whitespace-nowrap text-white no-underline hover:text-white hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600',
          className,
        ),
      })}
    >
      Request a quote
    </Link>
  );
}

export default RequestQuoteAction;
