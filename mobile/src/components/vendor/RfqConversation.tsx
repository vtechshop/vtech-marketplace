import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Alert, AppText, Button, Card, Input, Loading, colors, radius, spacing } from '../../ui';
import type { ApiError } from '../../api/client';
import { dateTime } from '../../features/vendor/sellerFormat';
import {
  useMarkSellerConversationRead,
  useSellerMessages,
  useSendSellerMessage,
} from '../../features/vendor/sellerQuotations';
import { useRefetchOnScreenFocus } from '../../lib/appFocus';

/**
 * ==========================================================================
 *  THE PROCUREMENT THREAD — `features/b2b/ConversationPanel.jsx`
 * ==========================================================================
 *
 * The messages between this supplier and the buyer on one request. The server
 * scopes a thread by MEMBERSHIP, so both sides read the same messages — which
 * matters when the exchange is evidence of what was agreed.
 *
 * TEXT ONLY. The server accepts no attachment on a message (there is no upload
 * route for chat), so there is no way to add one here either. A message that
 * already carries an attachment shows its filename, as the website does.
 *
 * Marking read fires once per thread, not on every render: it is a write, and
 * a write in a render loop is a request storm.
 */
export function RfqConversation({ conversationId }: { conversationId: string }) {
  const messages = useSellerMessages(conversationId);
  // Coming back to this screen from another one reads the thread again — the
  // website's page, drawn afresh, does the same.
  useRefetchOnScreenFocus(messages);
  const send = useSendSellerMessage();
  const { mutate: markRead } = useMarkSellerConversationRead();

  const [draft, setDraft] = useState('');
  const marked = useRef<string | null>(null);

  useEffect(() => {
    if (marked.current === conversationId) return;
    marked.current = conversationId;
    markRead({ conversationId });
  }, [conversationId, markRead]);

  // The server pages from the start of the thread; the newest are on the last page.
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = messages;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const list = messages.data?.pages.flatMap((page) => page.items) ?? [];
  const loadError = messages.error as ApiError | null;
  const sendError = send.error as ApiError | null;

  const submit = () => {
    const body = draft.trim();
    if (!body || send.isPending) return;

    // Cleared before the request so a second tap cannot resend the same text.
    setDraft('');
    send.mutate(
      { conversationId, body },
      // Put it back rather than losing what they typed.
      { onError: () => setDraft(body) },
    );
  };

  return (
    <Card testID="rfq-conversation" style={{ gap: spacing.md }}>
      <View>
        <AppText variant="heading" accessibilityRole="header">
          Conversation
        </AppText>
        <AppText variant="caption" color={colors.muted}>
          Only you and the other party can see this thread.
        </AppText>
      </View>

      {messages.isPending ? <Loading label="Loading messages…" /> : null}

      {loadError ? (
        <Alert tone="danger">
          <AppText variant="small" color={colors.inkSoft}>
            {loadError.message}
          </AppText>
          {loadError.isRetryable ? (
            <View style={{ marginTop: spacing.sm }}>
              <Button
                title="Try again"
                variant="secondary"
                size="sm"
                fullWidth={false}
                onPress={() => void messages.refetch()}
              />
            </View>
          ) : null}
        </Alert>
      ) : null}

      {!messages.isPending && !loadError && list.length === 0 ? (
        <AppText variant="small" color={colors.muted} style={{ textAlign: 'center', paddingVertical: spacing.md }}>
          No messages yet. Ask a question to get started.
        </AppText>
      ) : null}

      {list.length > 0 ? (
        <View style={{ gap: spacing.sm }}>
          {list.map((message) =>
            message.senderType === 'SYSTEM' ? (
              <View key={message.id} style={styles.system}>
                <AppText variant="caption" color={colors.muted}>
                  {message.body}
                </AppText>
              </View>
            ) : (
              <View
                key={message.id}
                testID={`rfq-message-${message.id}`}
                style={[styles.bubble, message.mine ? styles.mine : styles.theirs]}
              >
                {message.body ? (
                  <AppText variant="small" color={message.mine ? colors.onPrimary : colors.ink}>
                    {message.body}
                  </AppText>
                ) : null}
                {message.attachments.map((attachment) => (
                  <AppText
                    key={attachment.id}
                    variant="caption"
                    color={message.mine ? colors.onPrimary : colors.inkSoft}
                    style={{ textDecorationLine: 'underline' }}
                  >
                    {attachment.filename ?? 'Attachment'}
                  </AppText>
                ))}
                <AppText
                  variant="caption"
                  color={message.mine ? colors.brandSurfaceStrong : colors.muted}
                  style={{ marginTop: 2 }}
                >
                  {dateTime(message.createdAt)}
                </AppText>
              </View>
            ),
          )}
        </View>
      ) : null}

      {sendError ? <Alert tone="danger">{sendError.message}</Alert> : null}

      <View>
        <Input
          label="Message"
          value={draft}
          onChangeText={setDraft}
          placeholder="Ask about lead time, packaging, certification…"
          multiline
          maxLength={4000}
          testID="rfq-message-input"
        />
        <Button
          title="Send"
          onPress={submit}
          disabled={!draft.trim()}
          loading={send.isPending}
          testID="rfq-message-send"
        />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  system: {
    alignSelf: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  bubble: {
    maxWidth: '86%',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.xl,
  },
  mine: { alignSelf: 'flex-end', backgroundColor: colors.primary, borderBottomRightRadius: radius.sm },
  theirs: { alignSelf: 'flex-start', backgroundColor: colors.surfaceSunken, borderBottomLeftRadius: radius.sm },
});
