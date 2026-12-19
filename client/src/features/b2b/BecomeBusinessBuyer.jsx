import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';
import { cn } from '@/lib/cn';
import { Link } from 'react-router-dom';
import { useBecomeBusinessBuyer } from '@/features/b2b/useB2B';
import { useRegistrationOptions } from '@/features/affiliate/useAffiliate';
import { useMyBuyerApplication } from '@/features/b2b/useBusinessBuyerApplication';

/**
 * Phase 3. While business buyer verification is enforced there is no
 * one-click upgrade: the account applies with its PAN and GST certificate
 * and an administrator decides. So instead of the button, this says where the
 * application stands and links to the account page — the one place to apply.
 */
const VERIFICATION_TEXT = {
  NONE: ['Business buyer verification', 'Apply with your PAN card and GST certificate to buy wholesale.', 'Apply on your account page'],
  DRAFT: ['Finish your business buyer application', 'Add your documents and submit it for review.', 'Continue your application'],
  PENDING: ['Your business buyer application is being reviewed', 'Wholesale buying opens once it is approved.', 'View your application'],
  CHANGES_REQUESTED: ['Your business buyer application needs changes', 'Update it and submit it again.', 'Update your application'],
  REJECTED: ['Your business buyer application was not approved', 'See the reason on your account page.', 'View your application'],
  REVOKED: ['Your business buyer access was withdrawn', 'See the reason on your account page.', 'View your application'],
  APPROVED: ['Your business buyer application is approved', 'Reload this page to start requesting quotes.', 'View your application'],
};

function VerificationNotice({ tone, className }) {
  const mine = useMyBuyerApplication();
  const status = mine.data?.application?.status ?? 'NONE';
  const [title, text, action] = VERIFICATION_TEXT[status] ?? VERIFICATION_TEXT.NONE;
  return (
    <div className={cn('flex flex-col gap-2', className)} data-testid="b2b-verification-notice">
      <p className={cn('text-sm font-semibold', tone === 'dark' ? 'text-white' : 'text-ink')}>{title}</p>
      <p className={cn('text-xs leading-relaxed', tone === 'dark' ? 'text-trade-100' : 'text-muted')}>{text}</p>
      <div>
        <Link to="/account/business-buyer">
          <Button type="button" variant={tone === 'dark' ? 'secondary' : 'primary'}>
            {action}
          </Button>
        </Link>
      </div>
    </div>
  );
}

/**
 * The way out of "you need a business buyer account".
 *
 * Every place that told a browse-only account what it could not do stopped
 * there. This is the action that was missing: one button that adds the business
 * buyer role to the account the person is already signed in to — the same
 * account, with its orders, addresses and cart, not a second one.
 *
 * WHAT THIS DECIDES, AND WHAT IT DOES NOT. It is drawn for an account without
 * `b2b:quote:request` and draws nothing for one that has it. That is what to
 * SHOW. Whether the role is granted is the server's decision alone, and what
 * the account can do afterwards is read back from the server, not assumed.
 *
 * Once it succeeds the parent re-renders with the permission and replaces the
 * notice with the real thing — the Request a quote button, the workspace — so
 * the success is the screen changing, not a message about it.
 *
 * @param {'light'|'dark'} tone  'dark' for the wholesale home's dark panel
 */
export function BecomeBusinessBuyer({ tone = 'light', className }) {
  const { hasPermission, isAuthenticated } = useAuth();
  const upgrade = useBecomeBusinessBuyer();
  const options = useRegistrationOptions();
  const canTransact = hasPermission(PERMISSIONS.B2B_QUOTE_REQUEST);
  // An account migration 031 moved to verification gets no one-tap upgrade,
  // even while the switch is still off — the server refuses it too.
  const mine = useMyBuyerApplication({
    enabled: Boolean(isAuthenticated) && !canTransact && options.data?.b2bVerificationRequired === false,
  });

  // The role was added, but this page could not re-read the account. Said
  // plainly: it worked, and a reload shows it.
  if (upgrade.isSuccess && !upgrade.data.refreshed) {
    return (
      <Alert tone="success" title="Business buyer access added" className={className}>
        Reload this page to start requesting quotes.
      </Alert>
    );
  }

  if (canTransact) return null;

  if (options.data?.b2bVerificationRequired || mine.data?.application?.isLegacy) {
    return <VerificationNotice tone={tone} className={className} />;
  }

  return (
    <div className={cn('flex flex-col gap-2', className)}>
      {upgrade.isError && (
        <Alert tone="danger" title="Could not add business buyer access">
          {upgrade.error.message}
        </Alert>
      )}
      <div>
        <Button
          type="button"
          variant={tone === 'dark' ? 'secondary' : 'primary'}
          isLoading={upgrade.isPending}
          disabled={upgrade.isPending}
          onClick={() => upgrade.mutate()}
        >
          Become a business buyer
        </Button>
      </div>
      <p className={cn('text-xs leading-relaxed', tone === 'dark' ? 'text-trade-100' : 'text-muted')}>
        Adds wholesale buying to this account. Your orders, addresses and cart stay as they are.
      </p>
    </div>
  );
}

export default BecomeBusinessBuyer;
