import React, { useContext } from 'react';
import { ScrollView } from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { useAuth } from '../auth/AuthProvider';
import { useMySeller } from '../features/vendor/sellerProfile';
import { useAffiliateProfile } from '../features/affiliate/useAffiliate';
import {
  WORKSPACE_GUARD_MESSAGES,
  accountTypeOf,
  workspaceAccess,
  type WorkspaceAccess,
  type WorkspaceGuardKey,
} from '../lib/accountType';
import { Alert, Button, Loading, colors, spacing } from '../ui';

/**
 * ==========================================================================
 *  ONE ACCOUNT, ONE ACCOUNT TYPE — at the screen's address, not only on Profile
 * ==========================================================================
 *
 * The website's `routes/WorkspaceGuard.jsx`. Used by `app/vendor/_layout.tsx`
 * and `app/affiliate/_layout.tsx`, so a deep link or a notification cannot open
 * the other account type's screens:
 *
 *   vendor/*     an Affiliate account, or an affiliate applicant the server
 *                would refuse a seller registration (PENDING, ACTIVE, SUSPENDED)
 *   affiliate/*  a seller account; a legacy Vendor + Affiliate account sees the
 *                review notice instead — no affiliate figures, no actions
 *
 * Who is turned away is `workspaceAccess` (src/lib/accountType.ts), the same
 * rule the Profile uses. It grants nothing and protects no data: the server
 * authorises every request on these screens regardless.
 *
 * Admin, Vendor and Affiliate are decided by the user alone. A Customer or a
 * Business buyer is decided by `GET /vendor/me` and `GET /affiliate/me`, so for
 * them the answer waits for both (`ready`); a FAILED lookup is not a refusal —
 * the screens open and the server answers for itself.
 */
export function useWorkspaceAccess(): { access: WorkspaceAccess; ready: boolean } {
  const { user } = useAuth();
  const type = accountTypeOf(user);
  const needsLookups = type === 'CUSTOMER' || type === 'B2B_BUYER';
  const seller = useMySeller(needsLookups);
  const affiliate = useAffiliateProfile(needsLookups);

  const sellerData = seller.data;
  const affiliateData = affiliate.data;
  const access = workspaceAccess(user, {
    isSeller: Boolean(sellerData?.isSeller ?? sellerData?.seller),
    affiliateRecord: affiliateData?.isRegistered ? affiliateData.affiliate : null,
  });
  const ready = !needsLookups || (!seller.isPending && !affiliate.isPending) || seller.isError || affiliate.isError;
  return { access, ready };
}

/** The refusal, in place of the screen, with the way back to Profile. */
export function WorkspaceGuardNotice({ reason }: { reason: WorkspaceGuardKey }) {
  const router = useRouter();
  const top = useContext(SafeAreaInsetsContext)?.top ?? 0;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={{ padding: spacing.lg, paddingTop: top + spacing.xl, gap: spacing.lg }}
      testID="workspace-guard"
    >
      <Alert tone="info" testID={`workspace-guard-${reason}`}>
        {WORKSPACE_GUARD_MESSAGES[reason]}
      </Alert>
      <Button
        title="Back to Profile"
        variant="secondary"
        onPress={() => router.replace('/(tabs)/profile' as never)}
        testID="workspace-guard-back"
      />
    </ScrollView>
  );
}

/** While a Customer's or Business buyer's lookups are on their way. */
export function WorkspaceGuardLoading() {
  return <Loading label="Checking your account…" />;
}
