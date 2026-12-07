import { useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { AssistantPanel, SparkIcon } from './AssistantPanel';
import { useAuth } from '@/features/auth/useAuth';
import { useAssistantChat, useAssistantStatus, useCanAskAssistant } from './useAssistant';
import { AssistantContext } from './assistantContext';

/**
 * ==========================================================================
 *  "ASK AI" — the button, the panel, and the conversation between them
 * ==========================================================================
 *
 * Mounted once, in the shell, so the conversation outlives closing the panel
 * and moving between pages — until the tab is closed. Nothing of it is saved,
 * in the browser or on the server.
 *
 * For signed-in shoppers only. The floating button sits at the foot of the
 * shopping pages (`SHOWN_ON`); the Contact page opens it too.
 */

/**
 * Where the floating button shows: the shopping pages. Not where a person is
 * paying, filling in a form or typing in another chat (an RFQ thread has its
 * own bar at the foot of the screen), so it never covers a button there.
 */
const SHOWN_ON = [
  /^\/$/,
  /^\/products(\/[^/]+)?$/,
  /^\/categories$/,
  /^\/orders(\/[^/]+)?$/,
  /^\/wishlist$/,
  /^\/contact$/,
];

/**
 * The conversation, for ONE signed-in account. Keyed by the account below, so
 * a different person signing in on the same tab starts with nothing.
 */
function AssistantChat({ open, onOpen, onClose, showButton }) {
  const chat = useAssistantChat();
  const status = useAssistantStatus();

  return (
    <>
      {showButton && !open && (
        <button
          type="button"
          onClick={onOpen}
          className="fixed bottom-5 right-5 z-40 flex items-center gap-2 rounded-full bg-brand-600 py-3 pl-4 pr-5 text-[0.9375rem] font-semibold text-white shadow-lg transition hover:bg-brand-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
          data-testid="assistant-open"
        >
          <SparkIcon className="size-5" />
          Ask AI
        </button>
      )}
      {open && <AssistantPanel onClose={onClose} chat={chat} status={status} />}
    </>
  );
}

export function AssistantProvider({ children }) {
  const canAsk = useCanAskAssistant();
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();

  const value = useMemo(() => ({ canAsk, open: () => setOpen(true) }), [canAsk]);
  const showButton = SHOWN_ON.some((pattern) => pattern.test(pathname));

  return (
    <AssistantContext.Provider value={value}>
      {children}
      {canAsk && (
        <AssistantChat
          key={user?.id ?? 'account'}
          open={open}
          onOpen={() => setOpen(true)}
          onClose={() => setOpen(false)}
          showButton={showButton}
        />
      )}
    </AssistantContext.Provider>
  );
}

export default AssistantProvider;
