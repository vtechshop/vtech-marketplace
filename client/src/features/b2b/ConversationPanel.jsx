import { useEffect, useRef, useState } from 'react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { useMessages, useSendMessage, useMarkConversationRead } from '@/features/b2b/useB2B';
import { ContactDetailsNotice, ContactDetailsErrors } from '@/features/b2b/ContactDetailsNotice';

/**
 * The procurement thread, shared by both audiences.
 *
 * `scope` picks the URL prefix and nothing else — the server scopes a thread by
 * MEMBERSHIP, so a buyer and a supplier reading the same conversation get the
 * same messages through different prefixes. One component means the two sides
 * cannot drift into rendering the exchange differently, which matters when the
 * exchange is evidence of what was agreed.
 *
 * Marking read fires once per mount rather than on every render: it is a write,
 * and a write in a render loop is a request storm.
 */
export function ConversationPanel({ scope, conversationId }) {
  const { data: messages, isPending, isError, error } = useMessages(scope, conversationId);
  const sendMessage = useSendMessage(scope);
  const markRead = useMarkConversationRead(scope);

  const [draft, setDraft] = useState('');
  const bottomRef = useRef(null);
  const markedRef = useRef(null);

  useEffect(() => {
    if (!conversationId || markedRef.current === conversationId) return;
    markedRef.current = conversationId;
    markRead.mutate({ conversationId });
  }, [conversationId, markRead]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'nearest' });
  }, [messages?.length]);

  const submit = async (event) => {
    event.preventDefault();
    const body = draft.trim();
    if (!body) return;

    // Cleared BEFORE the await so a second Enter cannot resend the same text
    // while the first request is still open.
    setDraft('');
    try {
      await sendMessage.mutateAsync({ conversationId, body });
    } catch {
      // Put it back rather than losing what they typed.
      setDraft(body);
    }
  };

  return (
    <Card>
      <Card.Header
        title="Conversation"
        description="Only you and the other party can see this thread."
      />
      <Card.Body className="flex flex-col gap-3">
        {isPending && (
          <div className="flex items-center gap-2 py-4 text-sm text-muted">
            <Spinner size="sm" /> Loading messages…
          </div>
        )}

        {isError && <Alert tone="danger">{error.message}</Alert>}

        {!isPending && !isError && messages.length === 0 && (
          <p className="py-4 text-center text-sm text-muted">
            No messages yet. Ask a question to get started.
          </p>
        )}

        {!isPending && messages?.length > 0 && (
          <ul className="flex max-h-96 flex-col gap-2 overflow-y-auto pr-1">
            {messages.map((message) => (
              <li
                key={message.id}
                className={
                  message.senderType === 'SYSTEM'
                    ? 'self-center'
                    : message.mine
                      ? 'self-end'
                      : 'self-start'
                }
              >
                {message.senderType === 'SYSTEM' ? (
                  <p className="rounded-full border border-border-subtle bg-surface px-3 py-1 text-xs text-muted">
                    {message.body}
                  </p>
                ) : (
                  <div
                    className={`max-w-md rounded-2xl px-3.5 py-2.5 text-sm ${
                      message.mine
                        ? 'rounded-br-md bg-brand-600 text-white'
                        : 'rounded-bl-md bg-surface-sunken text-ink'
                    }`}
                  >
                    {message.body && <p className="whitespace-pre-line">{message.body}</p>}
                    {message.attachments.length > 0 && (
                      <ul className="mt-1 flex flex-col gap-0.5">
                        {message.attachments.map((attachment) => (
                          <li key={attachment.id} className="text-xs underline">
                            {attachment.filename ?? 'Attachment'}
                          </li>
                        ))}
                      </ul>
                    )}
                    <p className={`mt-1 text-[11px] ${message.mine ? 'text-brand-100' : 'text-muted'}`}>
                      {new Date(message.createdAt).toLocaleString()}
                    </p>
                  </div>
                )}
              </li>
            ))}
            <li ref={bottomRef} />
          </ul>
        )}

        {sendMessage.isError && (
          <Alert tone="danger">
            {sendMessage.error.message}
            <ContactDetailsErrors error={sendMessage.error} />
          </Alert>
        )}
        {scope === 'customer' && <ContactDetailsNotice />}
      </Card.Body>

      <Card.Footer>
        <form onSubmit={submit} className="flex w-full items-end gap-2">
          <Input
            label="Message"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            containerClassName="flex-1"
            placeholder="Ask about lead time, packaging, certification…"
          />
          <Button type="submit" isLoading={sendMessage.isPending} disabled={!draft.trim()}>
            Send
          </Button>
        </form>
      </Card.Footer>
    </Card>
  );
}

export default ConversationPanel;
