import React from 'react';
import { ScrollView, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useAuth } from '../../src/auth/AuthProvider';
import { useUnreadCount } from '../../src/features/notifications/useNotifications';
import {
  AppText,
  Badge,
  Button,
  Card,
  Divider,
  EmptyState,
  Row,
  colors,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  PROFILE  (Phase P7, P9, P10)
 * ==========================================================================
 *
 * Also the doorway to the role-specific surfaces.
 *
 * A vendor, a B2B buyer and an affiliate are all shoppers most of the time, so
 * their consoles live behind an entry here rather than competing for a bottom
 * tab. The entries are shown based on `user.roles` — which is PRESENTATION.
 * Every one of those screens calls endpoints the server guards with
 * `authorize(PERMISSIONS.…)`, so hiding a row is a convenience and the real
 * boundary is on the backend (Phase P3).
 */

const ROLE_ENTRIES: { role: string; label: string; description: string; href: string }[] = [
  {
    role: 'VENDOR',
    label: 'Seller console',
    description: 'Products, inventory, orders and settlements',
    href: '/vendor',
  },
  {
    role: 'B2B_BUYER',
    label: 'Wholesale',
    description: 'RFQs, quotations and B2B orders',
    href: '/b2b',
  },
  {
    role: 'AFFILIATE',
    label: 'Affiliate',
    description: 'Referral link, commissions and payouts',
    href: '/affiliate',
  },
];

export default function ProfileScreen() {
  const router = useRouter();
  const { user, isAuthenticated, signOut } = useAuth();
  const unread = useUnreadCount();

  if (!isAuthenticated || !user) {
    return (
      <EmptyState
        title="You are not signed in"
        description="Sign in to see your orders, addresses and saved items."
        actionLabel="Sign in"
        onAction={() => router.push('/(auth)/login')}
      />
    );
  }

  const roleEntries = ROLE_ENTRIES.filter((entry) => user.roles?.includes(entry.role));

  return (
    <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
      <Card>
        <AppText variant="title">
          {user.firstName} {user.lastName}
        </AppText>
        <AppText variant="caption" color={colors.muted}>
          {user.email}
        </AppText>
        <Row gap={spacing.xs} style={{ marginTop: spacing.sm, flexWrap: 'wrap' }}>
          {(user.roles ?? []).map((role) => (
            <Badge key={role} label={role.replace(/_/g, ' ')} />
          ))}
        </Row>
      </Card>

      <Card
        onPress={() => router.push('/notifications')}
        accessibilityLabel={`Notifications${unread > 0 ? `, ${unread} unread` : ''}`}
      >
        <Row justify="space-between">
          <AppText variant="bodyStrong">Notifications</AppText>
          {unread > 0 ? <Badge label={String(unread)} tone="info" /> : null}
        </Row>
      </Card>

      <Card onPress={() => router.push('/account/addresses')} accessibilityLabel="Addresses">
        <AppText variant="bodyStrong">Addresses</AppText>
        <AppText variant="caption" color={colors.muted}>
          Where your orders are delivered
        </AppText>
      </Card>

      {roleEntries.length > 0 ? (
        <View style={{ gap: spacing.sm }}>
          <AppText variant="heading">Your accounts</AppText>
          {roleEntries.map((entry) => (
            <Card
              key={entry.role}
              onPress={() => router.push(entry.href as never)}
              accessibilityLabel={entry.label}
            >
              <AppText variant="bodyStrong">{entry.label}</AppText>
              <AppText variant="caption" color={colors.muted}>
                {entry.description}
              </AppText>
            </Card>
          ))}
        </View>
      ) : null}

      <Divider />

      <Button
        title="Sign out"
        variant="secondary"
        onPress={() => void signOut()}
        testID="sign-out"
        accessibilityHint="Ends your session on this device"
      />
    </ScrollView>
  );
}
