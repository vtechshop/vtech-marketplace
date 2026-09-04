import React from 'react';
import { FlatList, View } from 'react-native';
import { useConversations } from '../../src/features/b2b/useB2B';
import {
  AppText,
  Badge,
  Card,
  EmptyState,
  ErrorState,
  Loading,
  Row,
  colors,
  spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';

/**
 * ==========================================================================
 *  SUPPLIER CONVERSATIONS  (Phase P C3)
 * ==========================================================================
 *
 * Clarification threads attached to an RFQ or a quotation. The server scopes
 * every read by the authenticated participant, so another buyer's thread
 * answers 404 rather than 403 — nothing here needs to enforce that, which is
 * the point.
 *
 * ---------------------------------------------------------------------------
 * ATTACHMENTS ARE NOT SHOWN, DELIBERATELY
 * ---------------------------------------------------------------------------
 * Chat attachments live in Cloudinary's PRIVATE authenticated delivery: no URL
 * is ever stored, and access is a short-lived signed link minted per request
 * after an ownership check (Phase N §5). Rendering them on mobile means adding
 * an image loader that carries a signed URL — a URL that, if cached or logged
 * by the platform image layer, outlives the check that produced it.
 *
 * That is a real design question, not an oversight, and it belongs with the
 * people who set the private-media boundary rather than being decided by a
 * screen. Text is shown; attachments say so and are opened in the web console.
 */
export default function B2BConversations() {
  const conversations = useConversations();

  if (conversations.isPending) return <Loading label="Loading your messages…" />;

  if (conversations.isError) {
    const error = conversations.error as ApiError;
    return (
      <ErrorState
        message={error.message}
        onRetry={error.isRetryable ? () => void conversations.refetch() : undefined}
      />
    );
  }

  const list = (conversations.data?.data ?? []) as Record<string, unknown>[];

  return (
    <FlatList
      data={list}
      keyExtractor={(conversation) => String(conversation.id)}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
      refreshing={conversations.isRefetching}
      onRefresh={() => void conversations.refetch()}
      initialNumToRender={10}
      windowSize={7}
      removeClippedSubviews
      ListEmptyComponent={
        <EmptyState
          title="No messages"
          description="Threads with your suppliers appear here once an RFQ is in play."
        />
      }
      renderItem={({ item }) => {
        const unread = Number(item.unreadCount ?? 0);

        return (
          <Card testID={`conversation-${item.id}`}>
            <Row justify="space-between" align="flex-start">
              <View style={{ flex: 1, paddingRight: spacing.md }}>
                <AppText variant="bodyStrong" numberOfLines={1}>
                  {String(item.subject ?? item.rfqNumber ?? 'Conversation')}
                </AppText>
                <AppText variant="caption" color={colors.muted} numberOfLines={2}>
                  {String(item.lastMessagePreview ?? 'No messages yet')}
                </AppText>
              </View>
              {unread > 0 ? <Badge label={String(unread)} tone="info" /> : null}
            </Row>

            <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.sm }}>
              {item.lastMessageAt
                ? new Date(String(item.lastMessageAt)).toLocaleString()
                : ''}
            </AppText>
          </Card>
        );
      }}
    />
  );
}
