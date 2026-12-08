import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ApiError, setAccessToken, setSessionLostHandler } from '../src/api/client';

/**
 * ==========================================================================
 *  SECURITY FIX 5 — NO BUYER CONTACT DETAILS IN NEGOTIATION TEXT (mobile)
 * ==========================================================================
 *
 * The server refuses an email address or phone number in a buyer's
 * negotiation text with 422 `CONTACT_DETAILS_NOT_ALLOWED`. The app, like the
 * website, warns above the text box and, when the server says no, shows its
 * message and the exact text it matched — and keeps what the buyer typed.
 *
 * Real panel, real hooks, real API client; the server is a stand-in.
 */

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({}),
  Stack: { Screen: () => null },
  useFocusEffect: () => undefined,
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));

/* eslint-disable import/first */
import { ConversationPanel } from '../src/components/b2b/ConversationPanel';
import { ReasonForm } from '../src/components/b2b/RfqForms';
import {
  CONTACT_DETAILS_CODE,
  CONTACT_DETAILS_WARNING,
  ContactDetailsErrors,
} from '../src/components/b2b/ContactDetailsNotice';
/* eslint-enable import/first */

const REFUSAL = {
  success: false,
  message:
    "Personal contact details can't be shared during RFQ negotiation. Remove the email address or phone number and try again. You can share delivery contact details once the order is confirmed.",
  code: CONTACT_DETAILS_CODE,
  errors: [
    {
      field: 'body.body',
      message: 'Remove "98765 43210": this looks like a phone number. Contact details can\'t be shared before an order is confirmed.',
      code: CONTACT_DETAILS_CODE,
    },
  ],
};

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
let posted: string[] = [];

const answer = async (url: unknown, init?: { method?: string; body?: string }) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?')[0];
  const method = init?.method ?? 'GET';
  const messages = '/customer/b2b/conversations/c1/messages';
  if (method === 'GET' && path === messages) {
    return json(200, { success: true, message: 'ok', data: [], meta: { pagination: { page: 1, total: 0, hasNextPage: false } } });
  }
  if (method === 'POST' && path === messages) {
    const body = (JSON.parse(init?.body ?? '{}') as { body: string }).body;
    posted.push(body);
    if (/\d{5} \d{5}/.test(body)) return json(422, REFUSAL);
    return json(201, { success: true, message: 'ok', data: {} });
  }
  if (method === 'POST' && path === '/customer/b2b/conversations/c1/read') return json(200, { success: true, message: 'ok', data: {} });
  return json(404, { success: false, message: `no route for ${method} ${path}` });
};

let client: QueryClient;

beforeEach(() => {
  setAccessToken('access-123');
  setSessionLostHandler(null);
  posted = [];
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  global.fetch = jest.fn(answer) as unknown as typeof fetch;
});

afterEach(() => {
  client.clear();
  setAccessToken(null);
  jest.restoreAllMocks();
});

const wrap = (node: React.ReactElement) => <QueryClientProvider client={client}>{node}</QueryClientProvider>;

describe('the buyer’s conversation', () => {
  it('warns above the message box, and on refusal shows the server’s reason and keeps the draft', async () => {
    await render(wrap(<ConversationPanel conversationId="c1" />));
    expect(await screen.findByTestId('conversation-contact-warning')).toBeTruthy();
    expect(screen.getByText(CONTACT_DETAILS_WARNING)).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('conversation-input'), 'Call 98765 43210');
    await fireEvent.press(screen.getByTestId('conversation-send'));

    await waitFor(() => expect(screen.getByText(REFUSAL.message)).toBeTruthy());
    expect(screen.getByTestId('contact-details-errors')).toBeTruthy();
    expect(screen.getByText(`• ${REFUSAL.errors[0].message}`)).toBeTruthy();
    expect(screen.getByTestId('conversation-input').props.value).toBe('Call 98765 43210');
    expect(posted).toEqual(['Call 98765 43210']);

    // A legitimate message still goes.
    await fireEvent.changeText(screen.getByTestId('conversation-input'), 'Is 6205-2RS in stock?');
    await fireEvent.press(screen.getByTestId('conversation-send'));
    await waitFor(() => expect(posted).toEqual(['Call 98765 43210', 'Is 6205-2RS in stock?']));
  });
});

describe('a reason the supplier will read', () => {
  const props = {
    title: 'Reject this quotation?',
    confirmLabel: 'Reject quotation',
    onConfirm: jest.fn(),
    onCancel: jest.fn(),
    isPending: false,
    testID: 'reject-quotation-form',
  };

  it('is warned about when the supplier sees it, and not otherwise', async () => {
    const view = await render(wrap(<ReasonForm {...props} error={null} contactWarning />));
    expect(screen.getByTestId('reject-quotation-form-contact-warning')).toBeTruthy();
    await view.unmount();

    await render(wrap(<ReasonForm {...props} title="Withdraw this request?" error={null} />));
    expect(screen.queryByTestId('reject-quotation-form-contact-warning')).toBeNull();
  });

  it('shows the server’s message and the field’s reason together on refusal', async () => {
    const error = new ApiError({
      message: REFUSAL.message,
      status: 422,
      code: CONTACT_DETAILS_CODE,
      fieldErrors: [{ field: 'body.reason', message: 'Remove "a@b.example": this looks like an email address.' }],
    });
    await render(wrap(<ReasonForm {...props} error={error} contactWarning />));
    expect(screen.getByText(REFUSAL.message)).toBeTruthy();
    expect(screen.getByText('Remove "a@b.example": this looks like an email address.')).toBeTruthy();
  });
});

describe('ContactDetailsErrors', () => {
  it('renders only for the contact-details refusal', async () => {
    const other = new ApiError({ message: 'Nope', status: 422, code: 'VALIDATION_ERROR', fieldErrors: [{ field: 'body.x', message: 'bad' }] });
    await render(<ContactDetailsErrors error={other} />);
    expect(screen.queryByTestId('contact-details-errors')).toBeNull();
  });
});
