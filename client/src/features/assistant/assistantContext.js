import { createContext, useContext } from 'react';

/** `{ canAsk, open }`, from `AssistantProvider` in the shell. */
export const AssistantContext = createContext(null);

/** For a page that offers "Ask AI" itself, like Contact. */
export function useAssistantLauncher() {
  return useContext(AssistantContext) ?? { canAsk: false, open: () => {} };
}
