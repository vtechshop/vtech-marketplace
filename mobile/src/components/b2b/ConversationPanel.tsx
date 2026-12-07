import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Alert, AppText, Button, Card, Divider, Input, Loading, colors, radius, spacing } from '../../ui';
import { useMarkConversationRead, useMessages, useSendMessage } from '../../features/b2b/useB2B';
import { dateTime } from '../../features/b2b/display';
import type { ApiError } from '../../api/client';
import { LoadError } from './bits';
import { useRefetchOnScreenFocus } from '../../lib/appFocus';
import { ContactDetailsNotice, ContactDetailsErrors } from './ContactDetailsNotice';

/**
 * The procurement thread on a request — the phone's `ConversationPanel`.
 *
 * The server scopes a thread by MEMBERSHIP, so the buyer and the supplier read
 * the same messages; the exchange is evidence of what was agreed, and is shown
 * as it is stored.
 *
 * TEXT ONLY. The server accepts no attachment on a message (there is no upload
 * route for chat, so `sendMessageSchema` refuses any). An attachment already on
 * a message shows its name, as on the website — the file itself is private.
 *
 * Marking read fires once per thread opened, not on every render: it is a
 * write, and a write in a render loop is a request storm.
 */
export function ConversationPanel({ conversationId }: { conversationId: string }) {
  const messages = useMessages(conversationId);
  // Coming back to this screen from another one reads the thread again — the
  // website's page, drawn afresh, does the same.
  useRefetchOnScreenFocus(messages);
  const send = useSendMessage();
  const markRead = useMarkConversationRead();

  const [draft, setDraft] = useState('');

  const marked = useRef<string | null>(null);
  const { mutate: markThreadRead } = markRead;
  useEffect(() => {
    if (marked.current === conversationId) return;
    marked.current = conversationId;
    markThreadRead(conversationId);
  }, [conversationId, markThreadRead]);

  /**
   * The server pages a thread fifty at a time, oldest first. Every page is
   * fetched, so the newest messages — and the one just sent — are always here,
   * however long the thread has become.
   */
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = messages;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const items = messages.data?.pages.flatMap((page) => page.items) ?? [];

  const submit = () => {
    const body = draft.trim();
    if (!body || send.isPending) return;

    // Cleared BEFORE the request so a second tap cannot resend the same text;
    // put back if it fails, rather than losing what they typed.
    setDraft('');
    send.mutate({ conversationId, body }, { onError: () => setDraft(body) });
  };

  return (
    <Card testID="rfq-conversation">
      <AppText variant="heading" accessibilityRole="header">
        Conversation
      </AppText>
      <AppText variant="caption" color={colors.muted}>
        Only you and the other party can see this thread.
      </AppText>
      <Divider />

      {messages.isPending ? <Loading label="Loading messages…" /> : null}

      {messages.isError ? (
        <LoadError
          title="Could not load the messages"
          error={messages.error as ApiError | null}
          onRetry={() => void messages.refetch()}
        />
      ) : null}

      {messages.isSuccess && items.length === 0 ? (
        <AppText variant="small" color={colors.muted} style={{ textAlign: 'center', paddingVertical: spacing.md }}>
          No messages yet. Ask a question to get started.
        </AppText>
      ) : null}

      <View style={{ gap: spacing.sm }}>
        {items.map((message) =>
          message.senderType === 'SYSTEM' ? (
            <View key={message.id} style={styles.system}>
              <AppText variant="caption" color={colors.muted}>
                {message.body}
              </AppText>
            </View>
          ) : (
            <View
              key={message.id}
              testID={`message-${message.id}`}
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
              <AppText variant="caption" color={message.mine ? colors.brandSurfaceStrong : colors.muted}>
                {message.mine ? 'You' : 'Supplier'} · {dateTime(message.createdAt)}
              </AppText>
            </View>
          ),
        )}
      </View>

      {isFetchingNextPage ? <Loading label="Loading more messages…" /> : null}

      {send.isError ? (
        <View style={{ marginTop: spacing.sm }}>
          <Alert tone="danger">{send.error.message}</Alert>
          <ContactDetailsErrors error={send.error} />
        </View>
      ) : null}

      <View style={{ marginTop: spacing.md }}>
        <ContactDetailsNotice testID="conversation-contact-warning" />
        <Input
          label="Message"
          value={draft}
          onChangeText={setDraft}
          placeholder="Ask about lead time, packaging, certification…"
          multiline
          maxLength={4000}
          testID="conversation-input"
        />
        <Button
          title="Send"
          onPress={submit}
          loading={send.isPending}
          disabled={!draft.trim()}
          testID="conversation-send"
        />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  system: {
    alignSelf: 'center',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: 2,
  },
  bubble: {
    maxWidth: '88%',
    borderRadius: radius.xl,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    gap: 2,
  },
  mine: { alignSelf: 'flex-end', backgroundColor: colors.primary, borderBottomRightRadius: radius.sm },
  theirs: { alignSelf: 'flex-start', backgroundColor: colors.surfaceSunken, borderBottomLeftRadius: radius.sm },
});

export default ConversationPanel;
