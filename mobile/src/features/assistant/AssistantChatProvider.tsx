import React, { createContext, useContext } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { useAssistantChat, type AssistantChat } from './useAssistant';

/**
 * Holds the "Ask AI" conversation above every screen, so closing the Ask AI
 * screen and coming back finds it where it was — as the website's panel does.
 * Nothing of it is saved, on the phone or on the server; it ends with the app.
 *
 * It belongs to the signed-in account: a different person signing in sees
 * none of it (`useAssistantChat`).
 */
const AssistantChatContext = createContext<AssistantChat | null>(null);

export function AssistantChatProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const chat = useAssistantChat(user?.id ?? null);
  return <AssistantChatContext.Provider value={chat}>{children}</AssistantChatContext.Provider>;
}

/** The conversation, from inside `AssistantChatProvider`. */
export function useAssistantConversation(): AssistantChat {
  const chat = useContext(AssistantChatContext);
  if (!chat) throw new Error('useAssistantConversation must be used inside <AssistantChatProvider>');
  return chat;
}
