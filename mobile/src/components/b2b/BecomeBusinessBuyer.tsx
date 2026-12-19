import React from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { Alert, AppText, Button, colors, spacing } from '../../ui';
import { useAuth } from '../../auth/AuthProvider';
import { useBecomeBusinessBuyer } from '../../features/b2b/useB2B';
import { B2B_PERMISSIONS, hasPermission } from '../../features/b2b/display';
import { useRegistrationOptions } from '../../features/affiliate/useAffiliate';
import { useMyBuyerApplication } from '../../features/b2b/useBusinessBuyerApplication';
import { VERIFICATION_TEXT } from '../../features/b2b/businessBuyerDisplay';

/**
 * Phase 3. While business buyer verification is enforced there is no
 * one-tap upgrade: the account applies with its PAN and GST certificate and an
 * administrator decides. So this says where the application stands and opens
 * the account screen — the one place to apply. (Website: the same component.)
 */
function VerificationNotice() {
  const router = useRouter();
  const mine = useMyBuyerApplication();
  const status = mine.data?.application?.status ?? 'NONE';
  const copy = VERIFICATION_TEXT[status] ?? VERIFICATION_TEXT.NONE;
  return (
    <View style={{ gap: spacing.sm }} testID="b2b-verification-notice">
      <AppText variant="smallStrong">{copy.title}</AppText>
      <AppText variant="caption" color={colors.muted}>
        {copy.text}
      </AppText>
      <Button
        title={copy.action}
        onPress={() => router.push('/account/business-buyer' as never)}
        testID="b2b-verification-open"
      />
    </View>
  );
}

/**
 * The way out of "you need a business buyer account".
 *
 * One button that adds the business buyer role to the account the person is
 * already signed in to — the same account, with its orders, addresses and cart,
 * not a second one.
 *
 * WHAT THIS DECIDES, AND WHAT IT DOES NOT. It is drawn for an account without
 * `b2b:quote:request` and draws nothing for one that has it. That is what to
 * SHOW. Whether the role is granted is the server's decision alone, and what
 * the account can do afterwards is read back from the server, not assumed.
 *
 * Once it succeeds the parent re-renders with the permission and replaces the
 * notice with the real thing — the Request a quote button, the workspace — so
 * the success is the screen changing, not a message about it.
 */
export function BecomeBusinessBuyer() {
  const { user, isAuthenticated } = useAuth();
  const upgrade = useBecomeBusinessBuyer();
  const options = useRegistrationOptions();
  const canTransact = hasPermission(user, B2B_PERMISSIONS.quoteRequest);
  // An account migration 031 moved to verification gets no one-tap upgrade,
  // even while the switch is still off — the server refuses it too.
  const mine = useMyBuyerApplication({
    enabled: Boolean(isAuthenticated) && !canTransact && options.data?.b2bVerificationRequired === false,
  });

  // The role was added, but the app could not re-read the account. Said
  // plainly: it worked, and signing in again shows it.
  if (upgrade.isSuccess && !upgrade.data.refreshed) {
    return (
      <Alert tone="success" title="Business buyer access added" testID="become-buyer-added">
        Sign out and in again to start requesting quotes.
      </Alert>
    );
  }

  if (canTransact) return null;

  if (options.data?.b2bVerificationRequired || mine.data?.application?.isLegacy) return <VerificationNotice />;

  return (
    <View style={{ gap: spacing.sm }}>
      {upgrade.isError ? (
        <Alert tone="danger" title="Could not add business buyer access">
          {upgrade.error.message}
        </Alert>
      ) : null}
      <Button
        title="Become a business buyer"
        onPress={() => upgrade.mutate()}
        loading={upgrade.isPending}
        testID="become-business-buyer"
      />
      <AppText variant="caption" color={colors.muted}>
        Adds wholesale buying to this account. Your orders, addresses and cart stay as they are.
      </AppText>
    </View>
  );
}

export default BecomeBusinessBuyer;
