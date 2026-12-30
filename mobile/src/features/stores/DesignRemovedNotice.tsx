import React from 'react';
import { Alert, AppText } from '../../ui';
import type { StoreDesign } from './useStoreDesign';

/**
 * SaaS S6d. The website's DesignRemovedNotice.jsx: shown to the seller on
 * their design screens while an administrator's removal of their published
 * design stands — why, and that publishing again brings it back.
 */
export function DesignRemovedNotice({ design }: { design: StoreDesign | null | undefined }) {
  const removal = design?.removal;
  if (!removal) return null;
  const day = new Date(removal.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  return (
    <Alert tone="warning" title={`The marketplace removed your published design on ${day}`} testID="design-removed-notice">
      <AppText variant="small">
        <AppText variant="smallStrong" testID="design-removed-reason">
          {removal.reason}
        </AppText>{' '}
        Shoppers see the standard store look. Your draft is kept: fix what was asked, then publish again.
      </AppText>
    </Alert>
  );
}

export default DesignRemovedNotice;
