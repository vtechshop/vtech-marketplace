import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { setAccessToken, setSessionLostHandler } from '../src/api/client';
import { INDIAN_STATES, INDIAN_UNION_TERRITORIES } from '../src/lib/fieldRules';

/**
 * ==========================================================================
 *  ADDRESS FORM — the website's features/address/AddressForm.jsx
 * ==========================================================================
 *
 *   - Phone: digits only, never more than 10 (typed or pasted, "+91 …" kept
 *     as its 10 digits); exactly 10 to save — "Phone number must be exactly 10 digits".
 *   - Country and state are lists; India lists its states and union
 *     territories; a new country clears the state.
 *   - PIN code: digits only, never more than 6.
 *   - Save names every empty required field (nothing is sent), and each
 *     message goes as soon as the field is right. Label, line 2 and landmark
 *     may stay empty.
 *
 * The screen, hooks, API client and query cache are the app's own. The
 * server is the stand-in.
 */
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({}),
  Stack: { Screen: () => null },
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));

/* eslint-disable import/first */
import AddressesScreen from '../app/account/addresses';
/* eslint-enable import/first */

// The first render loads the whole screen; a cold run can take several seconds.
jest.setTimeout(30000);

let requests: { method: string; path: string; body: Record<string, unknown> | null }[];

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const ok = (data: unknown, status = 200) => json(status, { success: true, message: 'ok', data });

const answer = async (url: unknown, init?: { method?: string; body?: unknown }) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?')[0];
  const method = init?.method ?? 'GET';
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
  requests.push({ method, path, body });
  if (path === '/customer/addresses' && method === 'GET') return ok({ addresses: [], count: 0, max: 30 });
  if (path === '/customer/addresses' && method === 'POST') {
    return ok({ address: { id: 'a1', ...body, isDefault: true, singleLine: '' } }, 201);
  }
  return json(404, { success: false, message: `no route for ${path}` });
};

let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

beforeEach(() => {
  requests = [];
  setAccessToken('access-123');
  setSessionLostHandler(null);
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } },
  });
  global.fetch = jest.fn(answer) as unknown as typeof fetch;
});

afterEach(async () => {
  await view?.unmount();
  view = null;
  client.clear();
  setAccessToken(null);
});

const openNewAddress = async () => {
  view = await render(
    <QueryClientProvider client={client}>
      <AddressesScreen />
    </QueryClientProvider>,
  );
  await fireEvent.press(await screen.findByText('Add an address'));
  await screen.findByTestId('address-phone');
};
const type = (id: string, value: string) => fireEvent.changeText(screen.getByTestId(id), value);
const valueOf = (id: string) => screen.getByTestId(id).props.value;
const posts = () => requests.filter((r) => r.method === 'POST' && r.path === '/customer/addresses');

const chooseState = async (name: string) => {
  await fireEvent.press(screen.getByTestId('address-state'));
  await fireEvent.press(await screen.findByTestId(`address-state-option-${name}`));
};

const fillValid = async () => {
  await type('address-name', 'Asha Kumar');
  await type('address-phone', '9876543210');
  await type('address-line1', '12 Market Road');
  await type('address-city', 'Chennai');
  await chooseState('Tamil Nadu');
  await type('address-pincode', '600001');
};

describe('phone number', () => {
  it('keeps digits only, and never more than 10 — typed or pasted', async () => {
    await openNewAddress();
    await type('address-phone', '98765abc!@');
    expect(valueOf('address-phone')).toBe('98765');
    await type('address-phone', '98765432101234');
    expect(valueOf('address-phone')).toBe('9876543210');
    await type('address-phone', '+91 98765 43210');
    expect(valueOf('address-phone')).toBe('9876543210');
  });

  it('refuses 9 digits on save, with the message, and sends nothing', async () => {
    await openNewAddress();
    await fillValid();
    await type('address-phone', '987654321');
    await fireEvent.press(screen.getByTestId('save-address'));
    expect(await screen.findByText('Phone number must be exactly 10 digits')).toBeTruthy();
    expect(posts()).toHaveLength(0);

    // Right again: the message goes as it is typed.
    await type('address-phone', '9876543210');
    await waitFor(() => expect(screen.queryByText('Phone number must be exactly 10 digits')).toBeNull());
  });
});

describe('country and state', () => {
  it('lists India’s states and union territories, and saves the one chosen', async () => {
    await openNewAddress();
    expect(screen.getByTestId('address-country').props.accessibilityLabel).toBe('Country: India');
    await fireEvent.press(screen.getByTestId('address-state'));
    for (const name of [...INDIAN_STATES, ...INDIAN_UNION_TERRITORIES]) {
      expect(screen.getByTestId(`address-state-option-${name}`)).toBeTruthy();
    }
    expect(screen.queryByTestId('address-state-option-California')).toBeNull();
    await fireEvent.press(screen.getByTestId('address-state-option-Puducherry'));
    expect(screen.getByTestId('address-state').props.accessibilityLabel).toBe('State: Puducherry');
  });

  it('keeps the PIN code to 6 digits', async () => {
    await openNewAddress();
    await type('address-pincode', '60a0-0123');
    expect(valueOf('address-pincode')).toBe('600012');
  });
});

describe('required and optional fields', () => {
  it('names every empty required field on save, and sends nothing', async () => {
    await openNewAddress();
    await fireEvent.press(screen.getByTestId('save-address'));
    for (const message of [
      'Recipient name is required',
      'Phone number is required',
      'Address line 1 is required',
      'City is required',
      'State is required',
      'PIN code is required',
    ]) {
      expect(await screen.findByText(message)).toBeTruthy();
    }
    expect(posts()).toHaveLength(0);
  });

  it('saves with label, line 2 and landmark left empty, sending the cleaned values', async () => {
    await openNewAddress();
    await fillValid();
    await fireEvent.press(screen.getByTestId('save-address'));
    await waitFor(() => expect(posts()).toHaveLength(1));
    const body = posts()[0].body!;
    expect(body).toMatchObject({
      recipientName: 'Asha Kumar',
      recipientPhone: '9876543210',
      line1: '12 Market Road',
      city: 'Chennai',
      state: 'Tamil Nadu',
      country: 'India',
      pincode: '600001',
      type: 'HOME',
    });
    expect(body).not.toHaveProperty('label');
    expect(body).not.toHaveProperty('line2');
    expect(body).not.toHaveProperty('landmark');
  });
});
