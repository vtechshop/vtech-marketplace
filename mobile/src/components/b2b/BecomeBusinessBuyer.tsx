import React from 'react';
import { View } from 'react-native';
import { Alert, AppText, Button, colors, spacing } from '../../ui';
import { useAuth } from '../../auth/AuthProvider';
import { useBecomeBusinessBuyer } from '../../features/b2b/useB2B';
import { B2B_PERMISSIONS, hasPermission } from '../../features/b2b/display';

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
  const { user } = useAuth();
  const upgrade = useBecomeBusinessBuyer();

  // The role was added, but the app could not re-read the account. Said
  // plainly: it worked, and signing in again shows it.
  if (upgrade.isSuccess && !upgrade.data.refreshed) {
    return (
      <Alert tone="success" title="Business buyer access added" testID="become-buyer-added">
        Sign out and in again to start requesting quotes.
      </Alert>
    );
  }

  if (hasPermission(user, B2B_PERMISSIONS.quoteRequest)) return null;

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
