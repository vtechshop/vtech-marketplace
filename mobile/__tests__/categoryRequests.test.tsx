import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  A SELLER'S NEW CATEGORY WAITS FOR AN ADMINISTRATOR — the website's flow
 * ==========================================================================
 *
 * The seller asks from the product form ("Can't find your category?"); the
 * request is not added to the list and nothing is chosen for them. A name the
 * catalogue already has is refused by the server, and the sheet offers the
 * existing category instead. The administrator's Categories screen lists the
 * requests with who asked, and approves or rejects (with a reason) each.
 *
 * The screens, hooks, API client and cache are the app's own; the server is a
 * stand-in, and every request is checked by what was SENT.
 */
const mockAuth: { user: Record<string, unknown> | null } = { user: null };

jest.mock('expo-router', () => {
  const Stack = Object.assign(() => null, { Screen: () => null });
  return {
    Stack,
    Redirect: () => null,
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
    usePathname: () => '/admin/categories',
  };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({ user: mockAuth.user, isAuthenticated: true, isRestoring: false }),
}));

/* eslint-disable import/first */
import { setAccessToken } from '../src/api/client';
import { RequestCategory } from '../src/components/vendor/RequestCategory';
import AdminCategoriesScreen from '../app/admin/categories';
/* eslint-enable import/first */

type Sent = { method: string; path: string; body: unknown };
let sent: Sent[];
let respond: (method: string, path: string, body: unknown) => { status: number; body: unknown } | undefined;

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const ok = (data: unknown, status = 200) => ({ status, body: { success: true, message: 'ok', data } });

let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

beforeEach(() => {
  sent = [];
  respond = () => undefined;
  setAccessToken('access-1');
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  global.fetch = jest.fn(async (url: unknown, init: { method?: string; body?: unknown } = {}) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?')[0];
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    sent.push({ method, path, body });
    const answer = respond(method, path, body);
    return answer ? json(answer.status, answer.body) : json(404, { success: false, message: 'Not found' });
  }) as unknown as typeof fetch;
});

afterEach(async () => {
  await view?.unmount();
  view = null;
  client.clear();
  setAccessToken(null);
});

const wrap = (node: React.ReactElement) => <QueryClientProvider client={client}>{node}</QueryClientProvider>;

/* ========================================================================== *
 * The seller
 * ========================================================================== */

describe('asking for a category from the product form', () => {
  const HAND_TOOLS = { id: 'c1', name: 'Hand Tools', slug: 'hand-tools', depth: 0 };

  it('sends the name for approval, says so, and chooses nothing', async () => {
    const onChoose = jest.fn();
    respond = (method, path, body) => {
      if (method === 'GET' && path === '/vendor/categories/requests') return ok({ categories: [] });
      if (method === 'POST' && path === '/vendor/categories') {
        return ok({ category: { id: 'n1', name: (body as { name: string }).name, approvalStatus: 'PENDING' } }, 201);
      }
      return undefined;
    };
    view = await render(wrap(<RequestCategory categories={[HAND_TOOLS]} onChoose={onChoose} />));

    await fireEvent.press(screen.getByTestId('request-category'));
    await fireEvent.changeText(screen.getByTestId('request-category-name'), '  Irrigation Pumps ');
    await fireEvent.press(screen.getByTestId('request-category-send'));

    await screen.findByTestId('request-category-sent');
    expect(screen.getByText(/“Irrigation Pumps” will appear in the category list once an administrator approves it/)).toBeTruthy();
    expect(sent).toContainEqual({ method: 'POST', path: '/vendor/categories', body: { name: 'Irrigation Pumps' } });
    expect(onChoose).not.toHaveBeenCalled();
  });

  it('a name the catalogue has is refused in the server’s words — and the existing one is offered', async () => {
    const onChoose = jest.fn();
    respond = (method, path) => {
      if (method === 'GET' && path === '/vendor/categories/requests') return ok({ categories: [] });
      if (method === 'POST' && path === '/vendor/categories') {
        return {
          status: 409,
          body: {
            success: false,
            code: 'CATEGORY_EXISTS',
            message: '“Hand Tools” already exists. Choose it from the category list.',
            errors: [
              { field: 'name', message: '“Hand Tools” already exists. Choose it from the category list.' },
              { field: 'existingCategoryId', message: 'c1' },
            ],
          },
        };
      }
      return undefined;
    };
    view = await render(wrap(<RequestCategory categories={[HAND_TOOLS]} onChoose={onChoose} />));

    await fireEvent.press(screen.getByTestId('request-category'));
    await fireEvent.changeText(screen.getByTestId('request-category-name'), 'hand tool');
    await fireEvent.press(screen.getByTestId('request-category-send'));

    await screen.findByText('“Hand Tools” already exists. Choose it from the category list.');
    await fireEvent.press(screen.getByTestId('request-category-use-existing'));
    expect(onChoose).toHaveBeenCalledWith('c1');
  });

  it('lists the seller’s own requests still waiting', async () => {
    respond = (method, path) =>
      method === 'GET' && path === '/vendor/categories/requests'
        ? ok({ categories: [{ id: 'n1', name: 'Drip Kits', slug: 'drip-kits', depth: 0 }] })
        : undefined;
    view = await render(wrap(<RequestCategory categories={[]} onChoose={jest.fn()} />));

    await fireEvent.press(screen.getByTestId('request-category'));
    await screen.findByTestId('request-category-waiting');
    expect(screen.getByText('Drip Kits')).toBeTruthy();
  });

  it('sends nothing blank', async () => {
    respond = (method, path) =>
      method === 'GET' && path === '/vendor/categories/requests' ? ok({ categories: [] }) : undefined;
    view = await render(wrap(<RequestCategory categories={[]} onChoose={jest.fn()} />));

    await fireEvent.press(screen.getByTestId('request-category'));
    await fireEvent.press(screen.getByTestId('request-category-send'));
    expect(screen.getByText('Enter a category name.')).toBeTruthy();
    expect(sent.filter((entry) => entry.method === 'POST')).toEqual([]);
  });
});

/* ========================================================================== *
 * The administrator
 * ========================================================================== */

describe('the administrator’s Categories screen', () => {
  const category = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
    id,
    name,
    slug: name.toLowerCase().replace(/\s+/g, '-'),
    path: `/${name.toLowerCase().replace(/\s+/g, '-')}/`,
    depth: 0,
    description: null,
    parentId: null,
    ancestors: [],
    isActive: true,
    position: 0,
    defaultTaxRateBasisPoints: 0,
    approvalStatus: 'APPROVED',
    requestedBy: null,
    ...extra,
  });

  let categories: ReturnType<typeof category>[];

  beforeEach(() => {
    mockAuth.user = { id: 'a1', firstName: 'Ava', roles: ['ADMIN'], permissions: ['admin:panel:access', 'category:manage'] };
    categories = [
      category('c1', 'Hand Tools'),
      category('r1', 'Drip Kits', {
        isActive: false,
        approvalStatus: 'PENDING',
        requestedBy: { businessName: 'Green Farm Supplies', at: '2026-12-07T08:00:00.000Z' },
      }),
    ];
    respond = (method, path, body) => {
      if (method === 'GET' && path === '/admin/categories') return ok({ categories });
      if (method === 'POST' && path === '/admin/categories/r1/approve') {
        categories = categories.map((c) => (c.id === 'r1' ? { ...c, isActive: true, approvalStatus: 'APPROVED' } : c));
        return ok({ category: categories.find((c) => c.id === 'r1') });
      }
      if (method === 'POST' && path === '/admin/categories/r1/reject') {
        expect(body).toEqual({ reason: 'Use Hand Tools instead.' });
        categories = categories.filter((c) => c.id !== 'r1');
        return ok({ category: { id: 'r1', name: 'Drip Kits' } });
      }
      return undefined;
    };
  });

  it('lists a request with who asked, marked as waiting, with no "Switch on"', async () => {
    view = await render(wrap(<AdminCategoriesScreen />));

    await screen.findByTestId('admin-category-requests');
    expect(screen.getByText(/Asked by Green Farm Supplies/)).toBeTruthy();
    expect(within(screen.getByTestId('admin-category-r1-status')).getByText('Waiting for approval')).toBeTruthy();
    expect(within(screen.getByTestId('admin-category-c1-status')).getByText('Active')).toBeTruthy();
    expect(screen.queryByTestId('admin-category-r1-toggle')).toBeNull();
    expect(screen.getByTestId('admin-category-c1-toggle')).toBeTruthy();
  });

  it('approves it', async () => {
    view = await render(wrap(<AdminCategoriesScreen />));
    await fireEvent.press(await screen.findByTestId('admin-category-request-r1-approve'));

    await screen.findByText('“Drip Kits” was approved. The seller has been told.');
    expect(sent).toContainEqual({ method: 'POST', path: '/admin/categories/r1/approve', body: undefined });
    await waitFor(() => expect(screen.queryByTestId('admin-category-requests')).toBeNull());
  });

  it('rejects it only with a reason, which is sent', async () => {
    view = await render(wrap(<AdminCategoriesScreen />));
    await fireEvent.press(await screen.findByTestId('admin-category-request-r1-reject'));

    const confirm = screen.getByTestId('admin-category-request-r1-confirm-reject');
    expect(confirm.props.accessibilityState?.disabled).toBe(true);

    await fireEvent.changeText(screen.getByTestId('admin-category-request-r1-reason'), 'Use Hand Tools instead.');
    await fireEvent.press(screen.getByTestId('admin-category-request-r1-confirm-reject'));

    await screen.findByText('“Drip Kits” was rejected. The seller has been told why.');
    expect(sent).toContainEqual({
      method: 'POST',
      path: '/admin/categories/r1/reject',
      body: { reason: 'Use Hand Tools instead.' },
    });
  });
});
