import React from 'react';
import { Linking } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { AssistantMessage } from '../src/features/assistant/useAssistant';

/**
 * ==========================================================================
 *  ASK AI — the screen, the button on Home and the card on Contact
 * ==========================================================================
 *
 * The website's "Ask AI" (`features/assistant/`), on the phone: for signed-in
 * shoppers only; it starts from the questions the server suggests; an answer
 * can carry the products and orders it is about, each opening its own screen;
 * the AI's answers are marked as such; and a person is always offered.
 */
const mockPush = jest.fn();
const mockAsk = jest.fn();
const mockRetry = jest.fn();

let mockCanAsk = true;
let mockStatus: {
  isPending: boolean;
  isError?: boolean;
  error?: unknown;
  isRefetching?: boolean;
  refetch?: () => void;
  data?: { enabled: boolean; remainingToday: number | null; suggestions: string[] };
};
let mockChat: { messages: AssistantMessage[]; isAsking: boolean; error: unknown };

jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush, back: jest.fn() }) }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('../src/components/floatingTabBar', () => ({
  ...jest.requireActual('../src/components/floatingTabBar'),
  useTabBarClearance: () => 96,
}));
jest.mock('../src/auth/AuthProvider', () => ({ useAuth: () => ({ user: { id: 'u1', firstName: 'Priya' } }) }));
jest.mock('../src/features/legal/config', () => ({
  legal: { supportEmail: 'help@example.test' },
  whatsappUrl: 'https://wa.me/910000000000',
}));
jest.mock('../src/features/assistant/useAssistant', () => ({
  QUESTION_LIMIT: 1000,
  useCanAskAssistant: () => mockCanAsk,
  useAssistantStatus: () => mockStatus,
}));
jest.mock('../src/features/assistant/AssistantChatProvider', () => ({
  useAssistantConversation: () => ({ ...mockChat, ask: mockAsk, retry: mockRetry, reset: jest.fn() }),
}));

/* eslint-disable import/first */
import AssistantScreen from '../app/assistant';
import { ApiError } from '../src/api/client';
import { AskAiButton, AskAiCallout } from '../src/features/assistant/AskAiButton';
/* eslint-enable import/first */

const SUGGESTIONS = ['Where is my order?', 'How do refunds work?'];

beforeEach(() => {
  mockPush.mockClear();
  mockAsk.mockClear();
  mockRetry.mockClear();
  mockCanAsk = true;
  mockStatus = { isPending: false, data: { enabled: true, remainingToday: 30, suggestions: SUGGESTIONS } };
  mockChat = { messages: [], isAsking: false, error: null };
});

describe('the Ask AI screen', () => {
  it('greets the shopper by name and starts from the suggested questions', async () => {
    await render(<AssistantScreen />);

    expect(screen.getByTestId('assistant-welcome')).toBeTruthy();
    expect(screen.getByText('Hi Priya, how can I help you today?')).toBeTruthy();
    await fireEvent.press(screen.getByText('How do refunds work?'));
    expect(mockAsk).toHaveBeenCalledWith('How do refunds work?');
  });

  it('asks what was typed, and empties the box', async () => {
    await render(<AssistantScreen />);

    await fireEvent.changeText(screen.getByTestId('assistant-input'), 'Do you sell drills?');
    await fireEvent.press(screen.getByTestId('assistant-send'));
    expect(mockAsk).toHaveBeenCalledWith('Do you sell drills?');
    expect(screen.getByTestId('assistant-input').props.value).toBe('');
  });

  it('sends nothing blank', async () => {
    await render(<AssistantScreen />);

    await fireEvent.changeText(screen.getByTestId('assistant-input'), '   ');
    await fireEvent.press(screen.getByTestId('assistant-send'));
    expect(mockAsk).not.toHaveBeenCalled();
  });

  it('marks the answers as the AI’s, says how many questions are left, and offers a person', async () => {
    await render(<AssistantScreen />);

    expect(screen.getByText(/AI-generated answers may not always be correct\./)).toBeTruthy();
    expect(screen.getByText(/30 questions left today\./)).toBeTruthy();

    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    await fireEvent.press(screen.getByTestId('assistant-whatsapp'));
    expect(openURL).toHaveBeenCalledWith('https://wa.me/910000000000');
    await fireEvent.press(screen.getByTestId('assistant-email'));
    expect(openURL).toHaveBeenCalledWith('mailto:help@example.test');
    openURL.mockRestore();
  });

  it('shows the conversation, and a product or order card opens it', async () => {
    mockChat.messages = [
      { id: 'u-1', role: 'user', text: 'Show me my orders' },
      {
        id: 'a-1',
        role: 'assistant',
        text: 'Here they are.',
        products: [{ id: 'p1', name: 'Cordless Drill', brand: null, image: null, price: 249900, mrp: 299900, currency: 'INR' }],
        orders: [
          { id: 'o1', orderNumber: 'ORD-1', channel: 'B2C', status: 'shipped', placedAt: '2026-12-01', grandTotal: 1000, currency: 'INR', itemCount: 1 },
          { id: 'o2', orderNumber: 'ORD-2', channel: 'B2B', status: 'pending', placedAt: '2026-12-02', grandTotal: 2000, currency: 'INR', itemCount: 3 },
        ],
      },
    ] as AssistantMessage[];
    await render(<AssistantScreen />);

    expect(screen.getByText('Show me my orders')).toBeTruthy();
    expect(screen.getByText('Here they are.')).toBeTruthy();
    expect(screen.queryByTestId('assistant-welcome')).toBeNull();

    await fireEvent.press(screen.getByTestId('assistant-product-p1'));
    expect(mockPush).toHaveBeenLastCalledWith('/product/p1');
    await fireEvent.press(screen.getByTestId('assistant-order-o1'));
    expect(mockPush).toHaveBeenLastCalledWith('/order/o1');
    // A wholesale order opens in the wholesale screens.
    await fireEvent.press(screen.getByTestId('assistant-order-o2'));
    expect(mockPush).toHaveBeenLastCalledWith('/b2b/order/o2');
  });

  it('after a failure, offers to ask again', async () => {
    mockChat.messages = [{ id: 'u-1', role: 'user', text: 'Hello' }];
    mockChat.error = Object.assign(new Error('Ask AI is busy right now.'), { code: 'ASSISTANT_UNAVAILABLE' });
    await render(<AssistantScreen />);

    expect(screen.getByText('Ask AI is busy right now.')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('assistant-retry'));
    expect(mockRetry).toHaveBeenCalledTimes(1);
  });

  it('with no questions left today, the box is closed and asking again is not offered', async () => {
    mockStatus.data!.remainingToday = 0;
    mockChat.messages = [{ id: 'u-1', role: 'user', text: 'Hello' }];
    mockChat.error = Object.assign(new Error('That is all for today.'), { code: 'ASSISTANT_DAILY_LIMIT' });
    await render(<AssistantScreen />);

    expect(screen.getByTestId('assistant-input').props.editable).toBe(false);
    expect(screen.queryByTestId('assistant-retry')).toBeNull();
    await fireEvent.press(screen.getByTestId('assistant-send'));
    expect(mockAsk).not.toHaveBeenCalled();
  });

  it('when it is not switched on, says so and points to support', async () => {
    mockStatus = { isPending: false, data: { enabled: false, remainingToday: null, suggestions: [] } };
    await render(<AssistantScreen />);

    expect(screen.getByTestId('assistant-off')).toBeTruthy();
    expect(screen.queryByTestId('assistant-welcome')).toBeNull();
    expect(screen.getByTestId('assistant-input').props.editable).toBe(false);
    await fireEvent.press(screen.getByText('Contact Us'));
    expect(mockPush).toHaveBeenCalledWith('/contact');
  });

  it('when the status cannot be read, it does not claim to be switched off — it offers a retry', async () => {
    const refetch = jest.fn();
    mockStatus = {
      isPending: false,
      isError: true,
      error: new ApiError({ message: 'No connection. Check your network and try again.', status: 0, code: 'NETWORK_ERROR', isNetworkError: true }),
      refetch,
    };
    await render(<AssistantScreen />);

    expect(screen.getByTestId('assistant-unreachable')).toBeTruthy();
    expect(screen.queryByTestId('assistant-off')).toBeNull();
    expect(screen.queryByText('Ask AI is not switched on yet.')).toBeNull();
    expect(screen.getByTestId('assistant-input').props.editable).toBe(false);
    await fireEvent.press(screen.getByTestId('assistant-retry'));
    expect(refetch).toHaveBeenCalled();
  });

  it('an account that may not use it is told so, not that it is switched off', async () => {
    mockStatus = {
      isPending: false,
      isError: true,
      error: new ApiError({ message: 'You do not have permission.', status: 403, code: 'FORBIDDEN' }),
      refetch: jest.fn(),
    };
    await render(<AssistantScreen />);

    expect(screen.getByTestId('assistant-forbidden')).toBeTruthy();
    expect(screen.getByText('Ask AI is for shopper accounts.')).toBeTruthy();
    expect(screen.queryByTestId('assistant-retry')).toBeNull();
    expect(screen.queryByTestId('assistant-off')).toBeNull();
  });
});

describe('the way in', () => {
  it('Home’s floating button opens Ask AI', async () => {
    await render(<AskAiButton />);
    await fireEvent.press(screen.getByTestId('assistant-open'));
    expect(mockPush).toHaveBeenCalledWith('/assistant');
  });

  it('Contact’s card opens Ask AI', async () => {
    await render(<AskAiCallout />);
    expect(screen.getByText(/AI answers may not always be correct/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('contact-ask-ai'));
    expect(mockPush).toHaveBeenCalledWith('/assistant');
  });

  it('neither is shown to someone who cannot ask', async () => {
    mockCanAsk = false;
    await render(<AskAiButton />);
    expect(screen.queryByTestId('assistant-open')).toBeNull();
    await render(<AskAiCallout />);
    expect(screen.queryByTestId('contact-ask-ai')).toBeNull();
  });
});
