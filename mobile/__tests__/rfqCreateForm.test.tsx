import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { setAccessToken, setSessionLostHandler } from '../src/api/client';

/**
 * ==========================================================================
 *  REQUEST A QUOTATION — one supplier, and every field checked before sending
 * ==========================================================================
 *
 * The phone's request form, as the website's:
 *   - every item has a product; a second item and "Change product" offer only
 *     the SAME supplier's products (the catalogue is asked with `seller=` and
 *     `rfqEnabled=true`), products already on the request are not offered
 *     twice, and no matches says so — with "a separate request" for another
 *     supplier;
 *   - the quantity is a whole number at or above the product's minimum order;
 *     changing product raises a quantity below the new minimum and keeps notes;
 *   - delivery city, a state from the list and a 6-digit PIN code are required;
 *     the PIN code box takes digits only and never more than six;
 *   - a field's message goes as soon as its value is right, and nothing is
 *     sent while anything is wrong.
 *
 * The screen, its hooks, the API client and the query cache are the app's own;
 * the server is a stand-in answering as `buyerCatalog` and `createRfq` do.
 */
const mockReplace = jest.fn();
const mockPush = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace, back: jest.fn() }),
  useLocalSearchParams: () => ({}),
  Stack: { Screen: () => null },
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({ isAuthenticated: true, user: { roles: ['B2B_BUYER'], permissions: ['b2b:quote:request'] } }),
}));

/* eslint-disable import/first */
import CreateRfq from '../app/b2b/rfq/new';
/* eslint-enable import/first */

const SUPPLIER = 'a'.repeat(24);
const RIVAL = 'b'.repeat(24);

const product = (id: string, name: string, seller: string, moq: number) => ({
  id,
  seller,
  name,
  sku: `SKU-${id}`,
  media: [],
  channels: ['B2B'],
  b2b: {
    wholesalePrice: 10000,
    moq,
    maxOrderQuantity: null,
    moqUnit: 'piece',
    tierPrices: [],
    rfqEnabled: true,
  },
});

const DRILL = product('p1', 'Cordless Drill', SUPPLIER, 50);
const GLOVES = product('p2', 'Welding Gloves', SUPPLIER, 10);
const HAMMER = product('p3', 'Rival Hammer', RIVAL, 5);
const CATALOGUE = [DRILL, GLOVES, HAMMER];

let server: { requests: { method: string; path: string; query: URLSearchParams; body: unknown }[] };

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

const answer = async (url: unknown, init?: { method?: string; body?: string }) => {
  const full = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
  const [path, search = ''] = full.split('?');
  const query = new URLSearchParams(search);
  const method = init?.method ?? 'GET';
  server.requests.push({ method, path, query, body: init?.body ? JSON.parse(init.body) : null });

  if (method === 'GET' && path === '/customer/b2b/products') {
    const q = (query.get('q') ?? '').toLowerCase();
    const items = CATALOGUE.filter(
      (entry) =>
        (!query.get('seller') || entry.seller === query.get('seller')) &&
        (!q || entry.name.toLowerCase().includes(q)),
    );
    return json(200, {
      success: true,
      message: 'ok',
      data: items,
      meta: { pagination: { page: 1, limit: 8, total: items.length } },
    });
  }
  const one = /^\/customer\/b2b\/products\/(\w+)$/.exec(path);
  if (method === 'GET' && one) {
    const found = CATALOGUE.find((entry) => entry.id === one[1]);
    return found
      ? json(200, { success: true, message: 'ok', data: { product: found } })
      : json(404, { success: false, message: 'Product not found' });
  }
  if (method === 'POST' && path === '/customer/b2b/rfqs') {
    return json(201, { success: true, message: 'ok', data: { rfq: { id: 'r1' } } });
  }
  return json(404, { success: false, message: `no route for ${method} ${path}` });
};

let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

const open = async () => {
  view = await render(
    <QueryClientProvider client={client}>
      <CreateRfq />
    </QueryClientProvider>,
  );
};

const catalogueQueries = () =>
  server.requests.filter((request) => request.method === 'GET' && request.path === '/customer/b2b/products');
const posts = () => server.requests.filter((request) => request.method === 'POST');

/** Pick a product for item `index` from its finder. */
const choose = async (index: number, item: { id: string; name: string }) => {
  await fireEvent.press(await screen.findByTestId(`rfq-line-${index}-product-select-${item.id}`));
  await screen.findByTestId(`rfq-line-${index}-product-selected`);
};

const fillDelivery = async () => {
  await fireEvent.changeText(screen.getByTestId('rfq-delivery-city'), 'Chennai');
  await fireEvent.press(screen.getByTestId('rfq-delivery-state'));
  await fireEvent.press(await screen.findByTestId('rfq-delivery-state-option-Tamil Nadu'));
  await fireEvent.changeText(screen.getByTestId('rfq-delivery-pincode'), '600001');
};

beforeEach(() => {
  mockReplace.mockClear();
  mockPush.mockClear();
  setAccessToken('access-123');
  setSessionLostHandler(null);
  server = { requests: [] };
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

describe('nothing invalid is sent', () => {
  it('an empty form names every required field and sends nothing', async () => {
    await open();
    await screen.findByTestId(`rfq-line-0-product-select-${DRILL.id}`);

    await fireEvent.press(screen.getByTestId('rfq-submit'));

    expect(await screen.findByText('Choose a product for this item')).toBeTruthy();
    expect(screen.getByText('Delivery city is required')).toBeTruthy();
    expect(screen.getByText('State is required')).toBeTruthy();
    expect(screen.getByText('PIN code is required')).toBeTruthy();
    expect(posts()).toEqual([]);
  });

  it('a quantity below the minimum order is refused, and the message goes once it is met', async () => {
    await open();
    await choose(0, DRILL);
    await fillDelivery();
    await fireEvent.changeText(screen.getByTestId('rfq-line-0-quantity'), '12');

    await fireEvent.press(screen.getByTestId('rfq-submit'));
    expect(await screen.findByText('Minimum order is 50 pieces')).toBeTruthy();
    expect(posts()).toEqual([]);

    await fireEvent.changeText(screen.getByTestId('rfq-line-0-quantity'), '50');
    expect(screen.queryByText('Minimum order is 50 pieces')).toBeNull();
  });

  it('the PIN code takes digits only and never more than six; a short one is refused', async () => {
    await open();
    const pin = screen.getByTestId('rfq-delivery-pincode');

    await fireEvent.changeText(pin, 'ab60-00 0123');
    expect(screen.getByTestId('rfq-delivery-pincode').props.value).toBe('600001');

    await fireEvent.changeText(pin, '60000');
    await fireEvent.press(screen.getByTestId('rfq-submit'));
    expect(await screen.findByText('Enter a valid 6-digit PIN code')).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('rfq-delivery-pincode'), '600001');
    expect(screen.queryByText('Enter a valid 6-digit PIN code')).toBeNull();
  });
});

describe('one supplier per request', () => {
  it('a second item searches the same supplier only, and does not offer the product twice', async () => {
    await open();
    await choose(0, DRILL);

    await fireEvent.press(screen.getByTestId('rfq-add-line'));
    await screen.findByTestId('rfq-line-1-product-same-supplier');
    await screen.findByTestId(`rfq-line-1-product-select-${GLOVES.id}`);

    // Asked of the server: this supplier, open to quote requests.
    const asked = catalogueQueries().at(-1)!.query;
    expect(asked.get('seller')).toBe(SUPPLIER);
    expect(asked.get('rfqEnabled')).toBe('true');
    expect(screen.queryByTestId(`rfq-line-1-product-select-${HAMMER.id}`)).toBeNull();
    // Already item 1: shown as added, not selectable.
    const drillAgain = screen.getByTestId(`rfq-line-1-product-select-${DRILL.id}`);
    expect(drillAgain.props.accessibilityState?.disabled).toBe(true);

    // A search for another supplier's product finds nothing here, and says why.
    await fireEvent.changeText(screen.getByTestId('rfq-line-1-product-search'), 'Hammer');
    await fireEvent.press(screen.getByTestId('rfq-line-1-product-search-submit'));
    const empty = await screen.findByTestId('rfq-line-1-product-empty');
    expect(empty).toHaveTextContent('No matching wholesale products from this supplier.', { exact: false });
    expect(empty).toHaveTextContent('needs a separate quotation request', { exact: false });

    // Remove item works.
    await fireEvent.press(screen.getByTestId('rfq-line-1-remove'));
    await waitFor(() => expect(screen.queryByTestId('rfq-line-1')).toBeNull());
  });

  it('"Change product" offers the same supplier only, keeps the notes and raises the quantity to the new minimum', async () => {
    await open();
    await choose(0, GLOVES);
    await fireEvent.changeText(screen.getByTestId('rfq-line-0-quantity'), '20');
    await fireEvent.changeText(screen.getByTestId('rfq-line-0-notes'), 'Blue only');

    await fireEvent.press(screen.getByTestId('rfq-line-0-product-change'));
    await screen.findByTestId('rfq-line-0-product-same-supplier');
    await screen.findByTestId(`rfq-line-0-product-select-${DRILL.id}`);
    expect(catalogueQueries().at(-1)!.query.get('seller')).toBe(SUPPLIER);
    expect(screen.queryByTestId(`rfq-line-0-product-select-${HAMMER.id}`)).toBeNull();

    await choose(0, DRILL);
    expect(screen.getByTestId('rfq-line-0-product-selected')).toHaveTextContent('Cordless Drill', { exact: false });
    expect(screen.getByTestId('rfq-line-0-quantity').props.value).toBe('50');
    expect(screen.getByTestId('rfq-line-0-notes').props.value).toBe('Blue only');
  });

  it('a valid request is sent once, with every item and the checked delivery details', async () => {
    await open();
    await choose(0, DRILL);
    await fireEvent.changeText(screen.getByTestId('rfq-line-0-quantity'), '60');
    await fireEvent.press(screen.getByTestId('rfq-add-line'));
    await choose(1, GLOVES);
    await fireEvent.changeText(screen.getByTestId('rfq-line-1-quantity'), '10');
    await fireEvent.changeText(screen.getByTestId('rfq-line-1-target'), '95.50');
    await fillDelivery();

    await act(async () => {
      await fireEvent.press(screen.getByTestId('rfq-submit'));
    });

    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toEqual({
      lines: [
        { productId: DRILL.id, quantity: 60 },
        { productId: GLOVES.id, quantity: 10, targetUnitPrice: 9550 },
      ],
      delivery: { city: 'Chennai', state: 'Tamil Nadu', pincode: '600001', country: 'India' },
      submit: true,
    });
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/b2b/rfq/r1'));
  });
});
