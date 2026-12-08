import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useDialog } from '@/hooks/useDialog';
import { useAuth } from '@/features/auth/useAuth';
import { ProductImage } from '@/features/catalog/ProductImage';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/cn';
import { legal, whatsappUrl } from '@/config/legal';
import { Button } from '@/components/ui/Button';
import { QUESTION_LIMIT } from './useAssistant';

/**
 * ==========================================================================
 *  THE "ASK AI" PANEL
 * ==========================================================================
 *
 * A side panel on a wide screen and the whole screen on a phone: the
 * conversation, the questions to start with, and the box to ask in. A reply can
 * carry the products and orders it is about, as cards that open them.
 *
 * Every reply is marked as the AI's, and the panel always offers a person —
 * WhatsApp and email, from the operator's published details — because an AI's
 * answer can be wrong.
 */

const statusLabel = (status) =>
  String(status ?? '')
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/^\w/, (letter) => letter.toUpperCase());

function SparkIcon({ className }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className={className}>
      <path
        d="M12 3l1.8 4.9L18.7 9.7l-4.9 1.8L12 16.4l-1.8-4.9L5.3 9.7l4.9-1.8L12 3zM18.5 15l.9 2.4 2.4.9-2.4.9-.9 2.4-.9-2.4-2.4-.9 2.4-.9.9-2.4z"
        fill="currentColor"
      />
    </svg>
  );
}

export { SparkIcon };

function ProductCards({ products, onOpen }) {
  if (!products?.length) return null;
  return (
    <ul className="flex flex-col gap-2" aria-label="Products">
      {products.map((product) => (
        <li key={product.id}>
          <Link
            to={`/products/${product.id}`}
            onClick={onOpen}
            className="flex items-center gap-3 rounded-lg border border-border-subtle bg-surface p-2 transition hover:border-brand-300"
            data-testid="assistant-product"
          >
            <span className="size-12 shrink-0 overflow-hidden rounded-md">
              <ProductImage src={product.image} alt="" compact fit="contain" />
            </span>
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-sm font-semibold text-ink">{product.name}</span>
              {product.price != null && (
                <span className="text-sm text-ink-soft">
                  {formatMoney(product.price)}
                  {product.mrp && product.mrp > product.price && (
                    <span className="ml-1.5 text-xs text-muted line-through">{formatMoney(product.mrp)}</span>
                  )}
                </span>
              )}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function OrderCards({ orders, onOpen }) {
  if (!orders?.length) return null;
  return (
    <ul className="flex flex-col gap-2" aria-label="Orders">
      {orders.map((order) => (
        <li key={order.id}>
          <Link
            to={order.channel === 'B2B' ? `/b2b/orders/${order.id}` : `/orders/${order.id}`}
            onClick={onOpen}
            className="flex items-center justify-between gap-3 rounded-lg border border-border-subtle bg-surface px-3 py-2 transition hover:border-brand-300"
            data-testid="assistant-order"
          >
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-sm font-semibold text-ink">{order.orderNumber}</span>
              <span className="text-xs text-muted">
                {order.itemCount} {order.itemCount === 1 ? 'item' : 'items'}
                {order.grandTotal != null && ` · ${formatMoney(order.grandTotal)}`}
              </span>
            </span>
            <span className="shrink-0 rounded-full bg-surface-muted px-2 py-0.5 text-xs font-semibold text-ink-soft">
              {statusLabel(order.status)}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function Message({ message, onOpenLink }) {
  const mine = message.role === 'user';
  return (
    <li className={cn('flex flex-col gap-2', mine ? 'items-end' : 'items-start')} data-testid={`assistant-message-${message.role}`}>
      <div
        className={cn(
          'max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-4 py-2.5 text-[0.9375rem] leading-relaxed',
          mine ? 'rounded-br-md bg-brand-600 text-white' : 'rounded-bl-md bg-surface-muted text-ink',
        )}
      >
        {!mine && <span className="sr-only">Ask AI: </span>}
        {message.text}
      </div>
      {!mine && (
        <div className="flex w-full max-w-[85%] flex-col gap-2">
          <ProductCards products={message.products} onOpen={onOpenLink} />
          <OrderCards orders={message.orders} onOpen={onOpenLink} />
        </div>
      )}
    </li>
  );
}

function Contacts() {
  const email = legal.supportEmail;
  if (!whatsappUrl && !email) return null;
  return (
    <p className="text-center text-xs text-muted">
      Need a person?{' '}
      {whatsappUrl && (
        <a href={whatsappUrl} target="_blank" rel="noreferrer" className="font-semibold text-brand-700 hover:underline">
          WhatsApp
        </a>
      )}
      {whatsappUrl && email && ' · '}
      {email && (
        <a href={`mailto:${email}`} className="font-semibold text-brand-700 hover:underline">
          Email
        </a>
      )}
    </p>
  );
}

/**
 * @param {object} props
 * @param {() => void} props.onClose
 * @param {ReturnType<import('./useAssistant').useAssistantChat>} props.chat
 * @param {import('@tanstack/react-query').UseQueryResult} props.status
 */
/**
 * The status could not be read — which is NOT the same as "switched off".
 *
 * A 403 means this account may not use it (Ask AI is for shoppers: customers
 * and wholesale buyers). Anything else — no connection, a timeout while the
 * server wakes up, a server error — can pass, so it says so and offers a retry.
 */
function StatusProblem({ error, retrying, onRetry, onClose }) {
  const forbidden = error?.status === 403;
  return (
    <div className="flex flex-col gap-3" data-testid={forbidden ? 'assistant-forbidden' : 'assistant-unreachable'}>
      <p className="text-[0.9375rem] font-semibold text-ink">
        {forbidden ? 'Ask AI is for shopper accounts.' : 'Could not reach Ask AI.'}
      </p>
      <p className="text-[0.9375rem] text-ink-soft">
        {forbidden
          ? 'Sign in with a customer or wholesale buyer account to use it. For anything else, please contact support.'
          : 'Check your connection and try again. The server may take a few seconds to wake up.'}
      </p>
      {!forbidden && (
        <div>
          <Button type="button" onClick={onRetry} disabled={retrying} data-testid="assistant-retry">
            {retrying ? 'Trying again…' : 'Try again'}
          </Button>
        </div>
      )}
      <p className="text-sm">
        <Link to="/contact" onClick={onClose} className="font-semibold text-brand-700 hover:underline">
          Contact Us
        </Link>
      </p>
    </div>
  );
}

export function AssistantPanel({ onClose, chat, status }) {
  const panelRef = useRef(null);
  const listRef = useRef(null);
  const [draft, setDraft] = useState('');
  const { user } = useAuth();
  useDialog(panelRef, onClose);

  const enabled = status.data?.enabled === true;
  const remaining = status.data?.remainingToday ?? null;
  const outOfQuestions = enabled && remaining === 0;
  const canType = enabled && !outOfQuestions && !chat.isAsking;

  // The newest message stays in view.
  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [chat.messages.length, chat.isAsking]);

  const send = (text) => {
    if (!canType) return;
    chat.ask(text);
    setDraft('');
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <button
        type="button"
        aria-label="Close Ask AI"
        tabIndex={-1}
        className="absolute inset-0 hidden cursor-default bg-ink/30 sm:block"
        onClick={onClose}
      />
      <section
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="assistant-title"
        tabIndex={-1}
        className="relative flex size-full flex-col bg-surface shadow-2xl outline-none sm:h-full sm:max-w-md sm:border-l sm:border-border-subtle"
        data-testid="assistant-panel"
      >
        <header className="flex items-center justify-between gap-3 border-b border-border-subtle px-5 py-4">
          <h2 id="assistant-title" className="flex items-center gap-2 text-lg font-bold text-ink">
            <SparkIcon className="size-6 text-brand-600" />
            Ask AI
          </h2>
          <div className="flex items-center gap-1">
            {chat.messages.length > 0 && (
              <button
                type="button"
                onClick={chat.reset}
                className="rounded-full px-3 py-1.5 text-sm font-semibold text-ink-soft hover:bg-surface-muted"
              >
                New chat
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="grid size-10 place-items-center rounded-full text-ink-soft hover:bg-surface-muted"
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        </header>

        <div ref={listRef} className="flex-1 overflow-y-auto px-5 py-5">
          {status.isPending ? (
            <p className="text-sm text-muted">Loading…</p>
          ) : status.isError ? (
            <StatusProblem
              error={status.error}
              retrying={status.isRefetching}
              onRetry={() => status.refetch()}
              onClose={onClose}
            />
          ) : !enabled ? (
            <div className="flex flex-col gap-3" data-testid="assistant-off">
              <p className="text-[0.9375rem] font-semibold text-ink">Ask AI is not switched on yet.</p>
              <p className="text-[0.9375rem] text-ink-soft">
                For help with an order, a refund or anything else, please contact support — or see{' '}
                <Link to="/contact" onClick={onClose} className="font-semibold text-brand-700 hover:underline">
                  Contact Us
                </Link>
                .
              </p>
            </div>
          ) : chat.messages.length === 0 ? (
            <div className="flex flex-col gap-4" data-testid="assistant-welcome">
              <p className="text-lg font-semibold text-ink">
                Hi{user?.firstName ? ` ${user.firstName}` : ''}, how can I help you today?
              </p>
              <p className="text-sm text-ink-soft">
                Ask about products, your orders, delivery, refunds or anything else about shopping here.
              </p>
              <ul className="flex flex-col items-start gap-2">
                {(status.data?.suggestions ?? []).map((suggestion) => (
                  <li key={suggestion}>
                    <button
                      type="button"
                      onClick={() => send(suggestion)}
                      disabled={!canType}
                      className="rounded-full border border-brand-300 px-4 py-2 text-left text-sm font-medium text-brand-800 transition hover:bg-brand-50 disabled:opacity-50"
                    >
                      {suggestion}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <ol className="flex flex-col gap-4" aria-live="polite">
              {chat.messages.map((message) => (
                <Message key={message.id} message={message} onOpenLink={onClose} />
              ))}
              {chat.isAsking && (
                <li className="flex items-start" data-testid="assistant-thinking">
                  <span className="rounded-2xl rounded-bl-md bg-surface-muted px-4 py-2.5 text-sm text-muted">
                    Looking that up…
                  </span>
                </li>
              )}
            </ol>
          )}

          {chat.error && !chat.isAsking && (
            <div role="alert" className="mt-4 flex flex-col items-start gap-2 rounded-lg border border-danger/25 bg-danger/[0.07] px-4 py-3 text-sm text-ink">
              <span>{chat.error.message}</span>
              {chat.error.code !== 'ASSISTANT_DAILY_LIMIT' && chat.error.code !== 'ASSISTANT_OFF' && (
                <button type="button" onClick={chat.retry} className="font-semibold underline">
                  Try again
                </button>
              )}
            </div>
          )}
        </div>

        <footer className="flex flex-col gap-2 border-t border-border-subtle px-5 pb-4 pt-3">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              send(draft);
            }}
            className="flex items-end gap-2"
          >
            <label htmlFor="assistant-input" className="sr-only">
              Ask AI
            </label>
            <textarea
              id="assistant-input"
              rows={1}
              value={draft}
              maxLength={QUESTION_LIMIT}
              disabled={!canType}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  send(draft);
                }
              }}
              placeholder={outOfQuestions ? 'No questions left today' : 'Ask AI'}
              className="max-h-32 min-h-11 flex-1 resize-none rounded-2xl border border-border-strong bg-surface px-4 py-2.5 text-[0.9375rem] text-ink outline-none focus:border-brand-500 disabled:bg-surface-muted"
              data-testid="assistant-input"
            />
            <button
              type="submit"
              disabled={!canType || !draft.trim()}
              aria-label="Send"
              className="grid size-11 shrink-0 place-items-center rounded-full bg-brand-600 text-white transition hover:bg-brand-700 disabled:opacity-40"
              data-testid="assistant-send"
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="currentColor">
                <path d="M3.4 20.4l17.4-7.5c.8-.4.8-1.5 0-1.8L3.4 3.6c-.7-.3-1.4.3-1.2 1l1.7 6.4L13 12l-9.1 1 -1.7 6.4c-.2.7.5 1.3 1.2 1z" />
              </svg>
            </button>
          </form>
          <p className="text-center text-xs text-muted">
            AI-generated answers may not always be correct.
            {enabled && remaining != null && ` ${remaining} ${remaining === 1 ? 'question' : 'questions'} left today.`}
          </p>
          <Contacts />
        </footer>
      </section>
    </div>
  );
}

export default AssistantPanel;
