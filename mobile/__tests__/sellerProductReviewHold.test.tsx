import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  A PRODUCT WAITING FOR REVIEW, FROM THE SELLER'S SIDE — the website's editor
 * ==========================================================================
 *
 * The same API and wording as `pages/vendor/VendorProductEditor.jsx`: while the
 * automatic check runs the seller is told so; once it has held the product for
 * an administrator, the seller sees the server's plain reasons and how to fix
 * them. The reasons are the server's words, shown as given.
 */
jest.mock('expo-router', () => {
  const Stack = Object.assign(() => null, { Screen: () => null });
  return {
    Stack,
    Redirect: () => null,
    Link: ({ children }: { children: React.ReactNode }) => children,
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
    usePathname: () => '/vendor/product/p1',
    useLocalSearchParams: () => ({}),
  };
});
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/components/vendor/SellerImagePicker', () => ({ SellerImagePicker: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({
    user: { id: 'u1', firstName: 'Sam', roles: ['VENDOR'], permissions: ['catalog:manage'] },
    isAuthenticated: true,
    isRestoring: false,
  }),
}));

/* eslint-disable import/first */
import { setAccessToken } from '../src/api/client';
import { ProductEditor } from '../src/components/vendor/ProductEditor';
/* eslint-enable import/first */

type Hold = { status: string; reasons: { code: string; label: string }[]; checkedAt: string | null } | null;
let hold: Hold;

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const found = {
  id: 'p1',
  name: 'Steel Kettle',
  sku: 'SKU-p1',
  brand: 'Voltix',
  category: 'c1',
  description: 'A long enough description for the listing.',
  shortDescription: 'Short',
  warranty: null,
  media: [],
  channels: ['B2C'],
  b2c: { mrp: 29900, retailPrice: 24900, offerPrice: 22900, taxRateBasisPoints: 1800, minimumOrderQuantity: 1, deliveryChargeMinor: 4000, returnWindowDays: 7 },
  b2b: null,
  status: 'PENDING_REVIEW',
  updatedAt: '2027-01-02T10:00:00.000Z',
};

const answer = async (url: unknown) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?')[0];
  if (path === '/catalog/categories') {
    return json(200, { success: true, data: { categories: [{ id: 'c1', name: 'Kitchen', depth: 0 }] } });
  }
  if (path === '/vendor/products/p1') {
    return json(200, { success: true, data: { product: found, readiness: [], suspension: null, reviewHold: hold } });
  }
  return json(404, { success: false, message: `no route for ${path}` });
};

let client: QueryClient;
beforeEach(() => {
  setAccessToken('access-1');
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  global.fetch = jest.fn(answer) as unknown as typeof fetch;
});
afterEach(() => {
  client.clear();
  setAccessToken(null);
});

const mountEditor = () =>
  render(
    <QueryClientProvider client={client}>
      <ProductEditor productId="p1" />
    </QueryClientProvider>,
  );

describe('the editor, for a product waiting for review', () => {
  it('while the automatic check runs, says it is being checked', async () => {
    hold = { status: 'CHECKING', reasons: [], checkedAt: null };
    await mountEditor();
    const notice = await screen.findByTestId('product-locked', {}, { timeout: 5000 });
    expect(notice).toHaveTextContent('Being checked', { exact: false });
    expect(notice).toHaveTextContent('being checked automatically', { exact: false });
    expect(screen.queryByTestId('product-review-hold-reasons')).toBeNull();
  });

  it('held for an admin, lists the server\'s reasons and how to fix them', async () => {
    hold = {
      status: 'WAITING_FOR_ADMIN',
      reasons: [
        { code: 'IMAGE_CONTACT_DETAILS', label: 'A photo shows a phone number or other contact details.' },
        { code: 'PRICE_ANOMALY', label: 'The price looks unusual for this product.' },
      ],
      checkedAt: '2027-01-02T10:01:00.000Z',
    };
    await mountEditor();
    const notice = await screen.findByTestId('product-locked', {}, { timeout: 5000 });
    expect(notice).toHaveTextContent('Waiting for an admin check', { exact: false });
    const reasons = screen.getByTestId('product-review-hold-reasons');
    expect(reasons).toHaveTextContent('What the check noticed:', { exact: false });
    expect(reasons).toHaveTextContent('A photo shows a phone number or other contact details.', { exact: false });
    expect(reasons).toHaveTextContent('The price looks unusual for this product.', { exact: false });
    expect(notice).toHaveTextContent('withdraw it to draft, correct it and submit it again', { exact: false });
    expect(screen.getByTestId('product-withdraw')).toBeTruthy();
  });

  it('waiting with nothing specific noticed, shows no reason list', async () => {
    hold = { status: 'WAITING_FOR_ADMIN', reasons: [], checkedAt: null };
    await mountEditor();
    const notice = await screen.findByTestId('product-locked', {}, { timeout: 5000 });
    expect(notice).toHaveTextContent('Waiting for an admin check', { exact: false });
    expect(screen.queryByTestId('product-review-hold-reasons')).toBeNull();
  });
});
