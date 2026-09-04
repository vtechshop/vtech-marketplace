import React from 'react';
import { ScrollView, View } from 'react-native';
import { useRouter } from 'expo-router';
import {
  useB2BOrders,
  useConversations,
  useDisputes,
  useQuotations,
  useRfqs,
} from '../../src/features/b2b/useB2B';
import { useAuth } from '../../src/auth/AuthProvider';
import { AppText, Badge, Card, EmptyState, Row, colors, spacing } from '../../src/ui';

/**
 * ==========================================================================
 *  WHOLESALE HOME  (Phase P C3)
 * ==========================================================================
 *
 * The buyer's procurement entry point: what is waiting for a decision, and
 * where to go next.
 *
 * Every count is the length of a server-provided page. Nothing is aggregated
 * across pages and nothing is derived — a "3 quotations awaiting you" computed
 * on the client would be wrong the moment a supplier answered.
 */
export default function B2BHome() {
  const router = useRouter();
  const { user } = useAuth();

  const rfqs = useRfqs();
  const quotations = useQuotations();
  const orders = useB2BOrders();
  const conversations = useConversations();
  const disputes = useDisputes();

  const isBuyer = user?.roles?.includes('B2B_BUYER');

  if (!isBuyer) {
    return (
      <EmptyState
        title="Wholesale is not enabled on this account"
        description="A B2B buyer account is requested from the web console, where company details can be supplied."
      />
    );
  }

  const entries = [
    {
      label: 'Requests for quote',
      count: rfqs.data?.pages[0]?.items.length ?? 0,
      href: '/b2b/rfqs',
      hint: 'What you have asked suppliers to price',
    },
    {
      label: 'Quotations',
      count: quotations.data?.data?.length ?? 0,
      href: '/b2b/quotations',
      hint: 'Supplier answers awaiting your decision',
    },
    {
      label: 'Wholesale orders',
      count: orders.data?.pages[0]?.items.length ?? 0,
      href: '/b2b/orders',
      hint: 'Placed, in transit and delivered',
    },
    {
      label: 'Messages',
      count: conversations.data?.data?.length ?? 0,
      href: '/b2b/conversations',
      hint: 'Clarifications with your suppliers',
    },
    {
      label: 'Disputes',
      count: disputes.data?.data?.length ?? 0,
      href: '/b2b/disputes',
      hint: 'Open cases and their state',
    },
  ];

  return (
    <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}>
      <Card>
        <AppText variant="title">Wholesale</AppText>
        <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }}>
          Ask suppliers to quote, compare their answers, and place an order at the price you
          agreed.
        </AppText>
      </Card>

      {entries.map((entry) => (
        <Card
          key={entry.href}
          onPress={() => router.push(entry.href as never)}
          accessibilityLabel={`${entry.label}, ${entry.count}`}
          testID={`b2b-${entry.label.toLowerCase().replace(/\s+/g, '-')}`}
        >
          <Row justify="space-between">
            <View style={{ flex: 1, paddingRight: spacing.md }}>
              <AppText variant="bodyStrong">{entry.label}</AppText>
              <AppText variant="caption" color={colors.muted}>
                {entry.hint}
              </AppText>
            </View>
            <Badge label={String(entry.count)} tone={entry.count > 0 ? 'info' : 'neutral'} />
          </Row>
        </Card>
      ))}
    </ScrollView>
  );
}
