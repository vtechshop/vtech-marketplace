import { Link } from 'react-router-dom';
import { Alert } from '@/components/ui/Alert';
import { formatMoney } from '@/lib/money';
import { useMySeller } from '@/features/vendor/useVendor';
import { feeDate } from '@/features/vendor/usePlatformFee';

/**
 * The selling-access banner: what the annual platform fee means for this
 * seller right now. Reads `platformFee` from `GET /vendor/me` (shared cache, no
 * extra request). Renders nothing while the fee does not apply, is paid well
 * ahead, or is waived.
 *
 * It only TELLS. Whether a listing can be saved is the server's decision,
 * made on every request; this banner saves the seller a refused form.
 */
export function PlatformFeeBanner({ className }) {
  const { data } = useMySeller();
  const fee = data?.platformFee;
  if (!fee?.enabled) return null;

  const link = (
    <Link to="/vendor/platform-fee" className="font-semibold underline">
      Pay the annual platform fee
    </Link>
  );

  if (fee.state === 'LAPSED') {
    return (
      <Alert tone="danger" title="Selling is paused" className={className} data-platform-fee-banner="LAPSED">
        Your annual platform fee of {formatMoney(fee.amount)} is unpaid, so you cannot add or change
        listings, stock, your store, ads or quotations, and buyers cannot place new orders with you.
        Your existing orders, refunds and payouts are not affected. {link} to restore selling straight
        away.
      </Alert>
    );
  }
  if (fee.state === 'GRACE') {
    return (
      <Alert tone="warning" title="Annual platform fee overdue" className={className} data-platform-fee-banner="GRACE">
        Your fee of {formatMoney(fee.amount)} was due on {feeDate(fee.dueAt)}. You can keep selling
        until {feeDate(fee.graceEndsAt)}. {link}.
      </Alert>
    );
  }
  if (fee.state === 'RENEWAL_DUE' || (fee.state === 'DUE' && fee.dueAt)) {
    return (
      <Alert tone="info" title="Annual platform fee due" className={className} data-platform-fee-banner={fee.state}>
        Your fee of {formatMoney(fee.amount)} is due on {feeDate(fee.dueAt)}. {link}.
      </Alert>
    );
  }
  return null;
}

export default PlatformFeeBanner;
