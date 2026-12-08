import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';
import { cn } from '@/lib/cn';
import { useBecomeBusinessBuyer } from '@/features/b2b/useB2B';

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
  const { hasPermission } = useAuth();
  const upgrade = useBecomeBusinessBuyer();

  // The role was added, but this page could not re-read the account. Said
  // plainly: it worked, and a reload shows it.
  if (upgrade.isSuccess && !upgrade.data.refreshed) {
    return (
      <Alert tone="success" title="Business buyer access added" className={className}>
        Reload this page to start requesting quotes.
      </Alert>
    );
  }

  if (hasPermission(PERMISSIONS.B2B_QUOTE_REQUEST)) return null;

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
