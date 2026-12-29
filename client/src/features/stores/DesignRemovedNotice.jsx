import { Alert } from '@/components/ui/Alert';

/**
 * SaaS S6d. Shown to the seller on their design pages while an
 * administrator's removal of their published design stands: why, and that
 * publishing again brings their design back. Cleared by publishing.
 */
export function DesignRemovedNotice({ design }) {
  const removal = design?.removal;
  if (!removal) return null;
  const day = new Date(removal.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  return (
    <Alert tone="warning" title={`The marketplace removed your published design on ${day}`} data-testid="design-removed-notice">
      <span data-testid="design-removed-reason">{removal.reason}</span> Shoppers see the standard store look. Your draft is
      kept: fix what was asked, then publish again.
    </Alert>
  );
}

export default DesignRemovedNotice;
