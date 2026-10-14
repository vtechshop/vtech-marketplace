import React from 'react';
import { FlatList, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useConversations } from '../../src/features/b2b/useB2B';
import { dateTime } from '../../src/features/b2b/display';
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
import type { ApiError } from '../../src/api/client';

/**
 * ==========================================================================
 *  SUPPLIER CONVERSATIONS
 * ==========================================================================
 *
 * The threads attached to this buyer's requests. The server scopes every read
 * by the authenticated participant, so another buyer's thread answers 404
 * rather than 403 — nothing here needs to enforce that, which is the point.
 *
 * A conversation is opened against a request, and is read and answered ON the
 * request — beside the negotiation it is about — so a row leads there.
 *
 * Messages are text. The server accepts no attachment (there is no upload route
 * for chat), on the website or here.
 */
export default function B2BConversations() {
  const router = useRouter();
  const conversations = useConversations();

  if (conversations.isPending) return <Loading label="Loading your messages…" />;

  if (conversations.isError) {
    const error = conversations.error as ApiError;
    return (
      <ErrorState
        error={error}
        message={error.message}
        onRetry={error.isRetryable ? () => void conversations.refetch() : undefined}
      />
    );
  }

  const list = conversations.data.pages.flatMap((page) => page.items);

  return (
    <FlatList
      data={list}
      keyExtractor={(conversation) => conversation.id}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
      refreshing={conversations.isRefetching && !conversations.isFetchingNextPage}
      onRefresh={() => void conversations.refetch()}
      initialNumToRender={10}
      windowSize={7}
      onEndReachedThreshold={0.6}
      onEndReached={() => {
        if (conversations.hasNextPage && !conversations.isFetchingNextPage) {
          void conversations.fetchNextPage();
        }
      }}
      ListEmptyComponent={
        <EmptyState
          title="No messages"
          description="Threads with your suppliers appear here once an RFQ is in play."
        />
      }
      ListFooterComponent={conversations.isFetchingNextPage ? <Loading label="Loading more…" /> : null}
      renderItem={({ item }) => {
        const body = (
          <>
            <Row justify="space-between" align="flex-start">
              <View style={{ flex: 1, paddingRight: spacing.md }}>
                <AppText variant="bodyStrong" numberOfLines={1}>
                  {item.subject ?? 'Conversation'}
                </AppText>
                <AppText variant="caption" color={colors.muted} numberOfLines={2}>
                  {item.lastMessagePreview ?? 'No messages yet'}
                </AppText>
              </View>
              {item.unreadCount > 0 ? <Badge label={String(item.unreadCount)} tone="brand" /> : null}
            </Row>

            <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.sm }}>
              {item.lastMessageAt ? dateTime(item.lastMessageAt) : ''}
            </AppText>
          </>
        );

        // A thread with no request behind it has nowhere to open.
        return item.rfqId ? (
          <Card
            onPress={() => router.push(`/b2b/rfq/${item.rfqId}`)}
            accessibilityLabel={`${item.subject ?? 'Conversation'}${
              item.unreadCount > 0 ? `, ${item.unreadCount} unread` : ''
            }`}
            testID={`conversation-${item.id}`}
          >
            {body}
          </Card>
        ) : (
          <Card testID={`conversation-${item.id}`}>{body}</Card>
        );
      }}
    />
  );
}
