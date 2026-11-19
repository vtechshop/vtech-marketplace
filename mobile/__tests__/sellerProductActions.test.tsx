import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  UNPUBLISH AND DELETE BESIDE EDIT — the website's "Your products"
 * ==========================================================================
 *
 * The same API, rules and words as `pages/vendor/VendorProducts.jsx`: both
 * actions are `PATCH /vendor/products/:id/status` (DRAFT to unpublish,
 * ARCHIVED to delete), each asks first and explains what happens, and the
 * server's answer is what the screen shows: a success notice, or its refusal
 * in its own words with the dialog still open.
 *
 * The screen, hooks, API client and query cache are the app's own; the server
 * is a stand-in that applies the product state machine the way the real one does.
 */
jest.mock('expo-router', () => {
  const Stack = Object.assign(() => null, { Screen: () => null });
  return {
    Stack,
    Redirect: () => null,
    Link: ({ children }: { children: React.ReactNode }) => children,
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
    usePathname: () => '/vendor/products',
    useLocalSearchParams: () => ({}),
  };
});
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));

let mockPermissions: string[] = ['catalog:manage'];
jest.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({
    user: { id: 'u1', firstName: 'Sam', roles: ['VENDOR'], permissions: mockPermissions },
    isAuthenticated: true,
    isRestoring: false,
  }),
}));

/* eslint-disable import/first */
import { setAccessToken } from '../src/api/client';
import SellerProductsScreen from '../app/vendor/products';
/* eslint-enable import/first */

type Product = Record<string, unknown> & { id: string; name: string; sku: string; status: string };

/** The server's seller-side edges for these two actions (product.service.js). */
const ALLOWED: Record<string, string[]> = {
  DRAFT: ['ARCHIVED'],
  APPROVED: ['ARCHIVED'],
  PUBLISHED: ['DRAFT', 'ARCHIVED'],
  REJECTED: ['DRAFT', 'ARCHIVED'],
  SUSPENDED: ['ARCHIVED'],
  PENDING_REVIEW: ['DRAFT'],
  ARCHIVED: [],
};

let server: {
  products: Product[];
  requests: { method: string; path: string; body: unknown }[];
  refuse: { status: number; message: string } | null;
  hold: Promise<void> | null;
};

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

const product = (id: string, name: string, status: string): Product => ({
  id,
  name,
  sku: `SKU-${id.toUpperCase()}`,
  media: [],
  channels: ['B2C'],
  b2c: { mrp: 29900, retailPrice: 24900, taxRateBasisPoints: 1800 },
  b2b: null,
  status,
  updatedAt: '2026-10-29T10:00:00.000Z',
});

const answer = async (url: unknown, init: { method?: string; body?: unknown } = {}) => {
  const full = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
  const [path] = full.split('?');
  const method = init.method ?? 'GET';
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
  server.requests.push({ method, path, body });

  if (method === 'GET' && path === '/vendor/products') {
    return json(200, {
      success: true,
      data: server.products,
      meta: { pagination: { page: 1, limit: 20, total: server.products.length, totalPages: 1, hasNextPage: false, hasPrevPage: false } },
    });
  }
  const status = /^\/vendor\/products\/([^/]+)\/status$/.exec(path);
  if (method === 'PATCH' && status) {
    if (server.hold) await server.hold;
    const found = server.products.find((entry) => entry.id === status[1]);
    if (!found) return json(404, { success: false, message: 'Product not found' });
    if (server.refuse) return json(server.refuse.status, { success: false, message: server.refuse.message, errors: [] });
    const next = (body as { status: string }).status;
    if (!ALLOWED[found.status].includes(next)) {
      return json(400, { success: false, message: `Product: cannot move from ${found.status} to ${next}`, errors: [] });
    }
    found.status = next;
    return json(200, { success: true, message: `Product moved to ${next}`, data: { product: found } });
  }
  return json(404, { success: false, message: `no route for ${method} ${path}` });
};

let client: QueryClient;
beforeEach(() => {
  mockPermissions = ['catalog:manage'];
  server = {
    products: [
      product('pub', 'Cordless Drill', 'PUBLISHED'),
      product('dra', 'Spare Visor', 'DRAFT'),
      product('pen', 'Safety Helmet', 'PENDING_REVIEW'),
      product('sus', 'Welding Gloves', 'SUSPENDED'),
      product('arc', 'Old Gauntlets', 'ARCHIVED'),
      product('rej', 'Knee Pads', 'REJECTED'),
    ],
    requests: [],
    refuse: null,
    hold: null,
  };
  setAccessToken('access-1');
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  global.fetch = jest.fn(answer) as unknown as typeof fetch;
});
afterEach(() => {
  client.clear();
  setAccessToken(null);
});

const mount = async () => {
  await render(
    <QueryClientProvider client={client}>
      <SellerProductsScreen />
    </QueryClientProvider>,
  );
  await screen.findByTestId('vendor-product-actions-pub');
};
const statusPatches = () => server.requests.filter((request) => request.method === 'PATCH');
const has = (testID: string) => screen.queryByTestId(testID) !== null;

describe('which actions sit beside Edit', () => {
  it('follows what the server allows for each status', async () => {
    await mount();

    for (const id of ['pub', 'dra', 'pen', 'sus', 'arc', 'rej']) {
      expect(has(`vendor-product-edit-${id}`)).toBe(true);
    }
    // Unpublish: only what is on sale.
    expect(['pub', 'dra', 'pen', 'sus', 'arc', 'rej'].filter((id) => has(`vendor-product-unpublish-${id}`))).toEqual(['pub']);
    // Delete: everything but under review (withdraw first) and already archived.
    expect(['pub', 'dra', 'pen', 'sus', 'arc', 'rej'].filter((id) => has(`vendor-product-delete-${id}`))).toEqual(['pub', 'dra', 'sus', 'rej']);
  });

  it('in the order Edit, Unpublish, Delete', async () => {
    await mount();
    const row = screen.getByTestId('vendor-product-actions-pub');
    const ids = within(row)
      .getAllByTestId(/^vendor-product-(edit|unpublish|delete)-pub$/)
      .map((node) => node.props.testID);
    expect(ids).toEqual(['vendor-product-edit-pub', 'vendor-product-unpublish-pub', 'vendor-product-delete-pub']);
  });

  it('are not offered to an account without catalogue permission', async () => {
    mockPermissions = [];
    await mount();
    expect(has('vendor-product-edit-pub')).toBe(true);
    expect(has('vendor-product-unpublish-pub')).toBe(false);
    expect(has('vendor-product-delete-pub')).toBe(false);
  });
});

describe('Unpublish', () => {
  it('asks first, and cancelling sends nothing', async () => {
    await mount();
    await fireEvent.press(screen.getByTestId('vendor-product-unpublish-pub'));

    const dialog = await screen.findByTestId('vendor-product-action-dialog');
    expect(dialog).toHaveTextContent('Unpublish this product?', { exact: false });
    await fireEvent.press(screen.getByTestId('vendor-product-action-dialog-cancel'));

    await waitFor(() => expect(screen.queryByTestId('vendor-product-action-dialog')).toBeNull());
    expect(statusPatches()).toHaveLength(0);
  });

  it('explains what happens, sends DRAFT, and shows the result the server answers', async () => {
    await mount();
    await fireEvent.press(screen.getByTestId('vendor-product-unpublish-pub'));

    const dialog = await screen.findByTestId('vendor-product-action-dialog');
    expect(dialog).toHaveTextContent('comes off sale straight away', { exact: false });
    expect(dialog).toHaveTextContent('can no longer buy it', { exact: false });
    expect(dialog).toHaveTextContent('submit it for review', { exact: false });
    expect(dialog).toHaveTextContent('Orders already placed, your stock and the product’s history are kept', { exact: false });

    await fireEvent.press(screen.getByTestId('vendor-product-action-dialog-confirm'));

    await waitFor(() => expect(statusPatches()).toHaveLength(1));
    expect(statusPatches()[0]).toMatchObject({ path: '/vendor/products/pub/status', body: { status: 'DRAFT' } });
    expect(await screen.findByTestId('vendor-product-action-done')).toHaveTextContent('is unpublished and back in Draft', { exact: false });
    await waitFor(() => expect(screen.queryByTestId('vendor-product-action-dialog')).toBeNull());
    // Refreshed from the server: a draft now, so Submit and Delete, no Unpublish.
    await waitFor(() => expect(has('vendor-product-unpublish-pub')).toBe(false));
    expect(has('vendor-product-submit-pub')).toBe(true);
    expect(has('vendor-product-delete-pub')).toBe(true);
  });

  it('while it is being sent, the dialog cannot be dismissed', async () => {
    let release: () => void = () => {};
    server.hold = new Promise((resolve) => {
      release = resolve;
    });
    await mount();
    await fireEvent.press(screen.getByTestId('vendor-product-unpublish-pub'));
    await fireEvent.press(await screen.findByTestId('vendor-product-action-dialog-confirm'));

    await waitFor(() => expect(screen.getByTestId('vendor-product-action-dialog-cancel')).toBeDisabled());
    release();
    expect(await screen.findByTestId('vendor-product-action-done')).toBeTruthy();
  });
});

describe('Delete', () => {
  it('explains it is archived, not erased, sends ARCHIVED, and the product stays listed with no actions', async () => {
    await mount();
    await fireEvent.press(screen.getByTestId('vendor-product-delete-dra'));

    const dialog = await screen.findByTestId('vendor-product-action-dialog');
    expect(dialog).toHaveTextContent('Delete this product?', { exact: false });
    expect(dialog).toHaveTextContent('is archived', { exact: false });
    expect(dialog).toHaveTextContent('This cannot be undone', { exact: false });
    expect(dialog).toHaveTextContent('It is not erased', { exact: false });
    expect(dialog).toHaveTextContent('orders, invoices, payments, stock records and history', { exact: false });
    expect(dialog).toHaveTextContent('SKU-DRA', { exact: false });

    await fireEvent.press(screen.getByTestId('vendor-product-action-dialog-confirm'));

    await waitFor(() => expect(statusPatches()).toHaveLength(1));
    expect(statusPatches()[0]).toMatchObject({ path: '/vendor/products/dra/status', body: { status: 'ARCHIVED' } });
    expect(await screen.findByTestId('vendor-product-action-done')).toHaveTextContent('is deleted. It is archived and kept for your records', { exact: false });
    await waitFor(() => expect(has('vendor-product-delete-dra')).toBe(false));
    expect(has('vendor-product-edit-dra')).toBe(true);
    expect(has('vendor-product-submit-dra')).toBe(false);
  });

  it('on a suspended product, archives it, and offers no way back to sale', async () => {
    await mount();
    await fireEvent.press(screen.getByTestId('vendor-product-delete-sus'));
    await fireEvent.press(await screen.findByTestId('vendor-product-action-dialog-confirm'));

    await waitFor(() => expect(statusPatches()[0]).toMatchObject({ body: { status: 'ARCHIVED' } }));
    await waitFor(() => expect(has('vendor-product-delete-sus')).toBe(false));
    expect(has('vendor-product-unpublish-sus')).toBe(false);
    expect(has('vendor-product-submit-sus')).toBe(false);
  });
});

describe('a refusal from the server', () => {
  it('is shown in the dialog in its own words, the dialog stays open, and nothing is claimed', async () => {
    server.refuse = {
      status: 400,
      message: 'This listing was suspended by the platform team. Edit it to correct the problem.',
    };
    await mount();
    await fireEvent.press(screen.getByTestId('vendor-product-unpublish-pub'));
    await fireEvent.press(await screen.findByTestId('vendor-product-action-dialog-confirm'));

    expect(await screen.findByTestId('vendor-product-action-error')).toHaveTextContent(
      'This listing was suspended by the platform team. Edit it to correct the problem.',
      { exact: false },
    );
    expect(screen.getByTestId('vendor-product-action-dialog')).toBeTruthy();
    expect(screen.queryByTestId('vendor-product-action-done')).toBeNull();
    expect(has('vendor-product-unpublish-pub')).toBe(true);
  });

  it('is cleared when the dialog is closed and opened again', async () => {
    server.refuse = { status: 409, message: 'This product changed while the request was being handled.' };
    await mount();
    await fireEvent.press(screen.getByTestId('vendor-product-unpublish-pub'));
    await fireEvent.press(await screen.findByTestId('vendor-product-action-dialog-confirm'));
    await screen.findByTestId('vendor-product-action-error');

    await fireEvent.press(screen.getByTestId('vendor-product-action-dialog-cancel'));
    await fireEvent.press(screen.getByTestId('vendor-product-delete-pub'));

    await screen.findByTestId('vendor-product-action-dialog');
    expect(screen.queryByTestId('vendor-product-action-error')).toBeNull();
  });
});
