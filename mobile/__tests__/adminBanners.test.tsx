import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  HOME BANNERS IN THE ADMIN CONSOLE — the website's Banners page, on a phone
 * ==========================================================================
 *
 * The screen, its hooks, the API client and the query cache are the app's
 * own. The server is a stand-in keeping a list of banners behind the same
 * `/admin/banners` endpoints the website uses, so every create, edit, switch,
 * reorder and delete is checked by what was SENT. Only the image picker is a
 * stand-in (it needs the phone's photo library): it hands over one picked file.
 *
 * Permission is the server's to enforce; the screen only declines to ask for
 * what the account may not do, and says so.
 */
const mockAuth: { user: Record<string, unknown> | null } = { user: null };

jest.mock('expo-router', () => {
  const Stack = Object.assign(() => null, { Screen: () => null });
  return {
    Stack,
    Redirect: () => null,
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
    usePathname: () => '/admin/banners',
  };
});
jest.mock('expo-image', () => {
  const ReactLib = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return { Image: ({ testID }: { testID?: string }) => ReactLib.createElement(View, { testID }) };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({ user: mockAuth.user, isAuthenticated: true, isRestoring: false }),
}));
jest.mock('../src/components/vendor/SellerImagePicker', () => {
  const ReactLib = jest.requireActual('react');
  const { Pressable, Text } = jest.requireActual('react-native');
  return {
    SellerImagePicker: ({ onPicked, testID }: { onPicked: (file: unknown) => void; testID?: string }) =>
      ReactLib.createElement(
        Pressable,
        { testID, onPress: () => onPicked({ uri: 'file:///art/sale.png', name: 'sale.png', type: 'image/png', size: 2048 }) },
        ReactLib.createElement(Text, null, 'Choose artwork'),
      ),
  };
});

/* eslint-disable import/first */
import { setAccessToken } from '../src/api/client';
import AdminBannersScreen from '../app/admin/banners';
/* eslint-enable import/first */

/* ------------------------------------------------------------------ the stand-in server */

type Banner = Record<string, unknown> & { id: string; name: string; isActive: boolean };
type Sent = { method: string; path: string; body: unknown };

const banner = (id: string, name: string, extra: Record<string, unknown> = {}): Banner => ({
  id,
  name,
  altText: `${name} artwork`,
  image: { url: `https://cdn.example/${id}.png`, width: 1500, height: 500 },
  product: null,
  isActive: true,
  position: 0,
  channel: 'B2C',
  startAt: null,
  endAt: null,
  status: 'LIVE',
  ...extra,
});

let server: { sent: Sent[]; banners: Banner[]; failList: boolean; rejectCreate: boolean; listedChannels: (string | null)[] };

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const ok = (data: unknown) => json(200, { success: true, message: 'ok', data });

/**
 * What the screen put into each multipart body, exactly as appended. The test
 * runtime's FormData turns the app's `{ uri, name, type }` file part into a
 * string, as a phone's does not; the values handed to it are what is checked.
 */
const appended = new WeakMap<object, [string, unknown][]>();
const realAppend = FormData.prototype.append;
FormData.prototype.append = function append(this: FormData, name: string, value: unknown, ...rest: unknown[]) {
  appended.set(this, [...(appended.get(this) ?? []), [name, value]]);
  return (realAppend as (...args: unknown[]) => void).call(this, name, value, ...rest);
};
afterAll(() => {
  FormData.prototype.append = realAppend;
});
const formFields = (form: unknown) => Object.fromEntries(appended.get(form as object) ?? []);

const answer = async (url: unknown, init: { method?: string; body?: unknown } = {}) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?')[0];
  const method = init.method ?? 'GET';
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body ? formFields(init.body) : undefined;
  server.sent.push({ method, path, body });

  if (path === '/catalog/search') {
    return json(200, { success: true, message: 'ok', data: [{ id: 'p9', name: 'Booster pump', sku: 'BP-9' }] });
  }
  if (path === '/customer/b2b/products') {
    return json(200, { success: true, message: 'ok', data: [{ id: 'w9', name: 'Pallet of motors', sku: 'PM-9' }] });
  }
  if (path === '/admin/banners' && method === 'GET') {
    if (server.failList) return json(503, { success: false, message: 'The banners are busy.' });
    // The server's own filter: one Home's banners when a channel is asked for.
    const channel = new URL(String(url), 'http://local').searchParams.get('channel');
    server.listedChannels.push(channel);
    return ok({ banners: channel ? server.banners.filter((entry) => (entry.channel ?? 'B2C') === channel) : server.banners });
  }
  if (path === '/admin/banners' && method === 'POST') {
    if (server.rejectCreate) {
      return json(422, { success: false, message: 'Validation failed', errors: [{ field: 'productId', message: 'PRODUCT_NOT_VISIBLE' }] });
    }
    const sentFields = body as Record<string, unknown>;
    const created = banner('b-new', String(sentFields.name), { channel: sentFields.channel ?? 'B2C' });
    server.banners = [...server.banners, created];
    return json(201, { success: true, message: 'ok', data: { banner: created } });
  }
  if (path === '/admin/banners/order' && method === 'PUT') {
    const { bannerIds: ids, channel } = body as { bannerIds: string[]; channel?: string };
    const others = server.banners.filter((entry) => (entry.channel ?? 'B2C') !== (channel ?? 'B2C'));
    server.banners = [...ids.map((id) => server.banners.find((entry) => entry.id === id)!), ...others];
    return ok({ banners: server.banners });
  }
  const match = /^\/admin\/banners\/([^/]+)(\/active|\/image)?$/.exec(path);
  if (match) {
    const [, id, tail] = match;
    const found = server.banners.find((entry) => entry.id === id);
    if (!found) return json(404, { success: false, message: 'Banner not found' });
    if (method === 'DELETE') {
      server.banners = server.banners.filter((entry) => entry.id !== id);
      return ok({ deleted: true });
    }
    if (tail === '/active') Object.assign(found, body, { status: (body as { isActive: boolean }).isActive ? 'LIVE' : 'OFF' });
    else if (!tail) Object.assign(found, body);
    return ok({ banner: found });
  }
  return json(404, { success: false, message: `no route for ${method} ${path}` });
};

const writes = () => server.sent.filter((request) => request.method !== 'GET');

/* ------------------------------------------------------------------ harness */

const signIn = (permissions: string[]) => {
  mockAuth.user = { id: 'u1', firstName: 'Ava', roles: ['ADMIN'], permissions };
};

let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

beforeEach(() => {
  server = {
    sent: [],
    banners: [banner('b1', 'Monsoon sale'), banner('b2', 'Free delivery', { isActive: false, status: 'OFF' })],
    failList: false,
    rejectCreate: false,
    listedChannels: [],
  };
  signIn(['admin:panel:access', 'content:manage']);
  setAccessToken('access-1');
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  global.fetch = jest.fn(answer) as unknown as typeof fetch;
});

afterEach(async () => {
  await view?.unmount();
  view = null;
  client.clear();
  setAccessToken(null);
});

const mount = async () => {
  view = await render(
    <QueryClientProvider client={client}>
      <AdminBannersScreen />
    </QueryClientProvider>,
  );
};
const loaded = async () => {
  await mount();
  await screen.findByTestId('banner-row-b1');
};

describe('two lists: the retail Home (B2C) and the Wholesale Home (B2B)', () => {
  beforeEach(() => {
    server.banners = [
      banner('b1', 'Monsoon sale'),
      banner('b2', 'Free delivery', { isActive: false, status: 'OFF' }),
      banner('w1', 'Bulk motors', { channel: 'B2B' }),
      banner('w2', 'Steel offers', { channel: 'B2B' }),
    ];
  });
  const rows = () => screen.getAllByTestId(/^banner-row-[bw]\d$/).map((row) => row.props.testID as string);

  it('each tab lists only its own banners, asking the server for that one list', async () => {
    await loaded();
    expect(rows()).toEqual(['banner-row-b1', 'banner-row-b2']);
    expect(server.listedChannels).toEqual(['B2C']);
    expect(screen.getByTestId('banner-tabs-B2C').props.accessibilityHint).toBe('Selected');

    await fireEvent.press(screen.getByTestId('banner-tabs-B2B'));
    await screen.findByTestId('banner-row-w1');
    expect(rows()).toEqual(['banner-row-w1', 'banner-row-w2']);
    expect(server.listedChannels).toContain('B2B');
    expect(screen.getByText(/top of the Wholesale Home/)).toBeTruthy();
  });

  it('a banner added on the Wholesale tab is a wholesale banner, linking from the wholesale catalogue', async () => {
    await loaded();
    await fireEvent.press(screen.getByTestId('banner-tabs-B2B'));
    await screen.findByTestId('banner-row-w1');
    await fireEvent.press(screen.getByTestId('banner-add'));
    expect(screen.getByTestId('banner-channel-B2B').props.accessibilityHint).toBe('Selected');
    await fireEvent.press(screen.getByTestId('banner-image-picker'));
    await fireEvent.changeText(screen.getByTestId('banner-name'), 'Wholesale week');
    await fireEvent.changeText(screen.getByTestId('banner-alt'), 'Wholesale week offers');
    await fireEvent.changeText(screen.getByTestId('banner-product-search'), 'motor');
    await fireEvent.press(await screen.findByTestId('banner-product-option-w9', {}, { timeout: 2000 }));
    expect(server.sent.some((request) => request.path === '/customer/b2b/products')).toBe(true);
    expect(server.sent.some((request) => request.path === '/catalog/search')).toBe(false);
    await fireEvent.press(screen.getByTestId('banner-save'));

    await screen.findByTestId('banner-row-b-new');
    const [create] = writes();
    expect(create.body).toMatchObject({ name: 'Wholesale week', channel: 'B2B', productId: 'w9' });
  });

  it('reordering on the Wholesale tab sends that list, named', async () => {
    await loaded();
    await fireEvent.press(screen.getByTestId('banner-tabs-B2B'));
    await screen.findByTestId('banner-row-w1');
    await fireEvent.press(screen.getByTestId('banner-row-w2-up'));
    await waitFor(() => expect(rows()).toEqual(['banner-row-w2', 'banner-row-w1']));
    expect(writes()).toEqual([{ method: 'PUT', path: '/admin/banners/order', body: { channel: 'B2B', bannerIds: ['w2', 'w1'] } }]);
  });

  it('editing can move a banner to the other Home', async () => {
    await loaded();
    await fireEvent.press(screen.getByTestId('banner-row-b1-edit'));
    expect(screen.getByTestId('banner-channel-B2C').props.accessibilityHint).toBe('Selected');
    await fireEvent.press(screen.getByTestId('banner-channel-B2B'));
    await fireEvent.press(screen.getByTestId('banner-save'));
    await waitFor(() => expect(screen.queryByTestId('banner-form')).toBeNull());
    expect(writes()).toEqual([
      expect.objectContaining({ method: 'PATCH', path: '/admin/banners/b1', body: expect.objectContaining({ channel: 'B2B' }) }),
    ]);
  });
});

describe('the Banners screen', () => {
  it('lists the banners in their order, with each one’s status from the server', async () => {
    await loaded();
    expect(server.sent[0]).toEqual({ method: 'GET', path: '/admin/banners', body: undefined });
    const rows = screen.getAllByTestId(/^banner-row-b\d$/).map((row) => row.props.testID);
    expect(rows).toEqual(['banner-row-b1', 'banner-row-b2']);
    expect(within(screen.getByTestId('banner-row-b1-status')).getByText('Live')).toBeTruthy();
    expect(within(screen.getByTestId('banner-row-b2-status')).getByText('Off')).toBeTruthy();
  });

  it('marks a banner whose product left the storefront', async () => {
    server.banners = [
      banner('b1', 'Pump week', {
        status: 'PRODUCT_UNAVAILABLE',
        product: { id: 'p1', name: 'Old pump', sku: 'OP-1', visible: false },
      }),
    ];
    await loaded();
    expect(within(screen.getByTestId('banner-row-b1-status')).getByText('Product unavailable')).toBeTruthy();
    expect(screen.getByText('Links to Old pump — not on the storefront')).toBeTruthy();
  });

  it('adds a banner: the picked image and every field go up as one multipart request', async () => {
    await loaded();
    await fireEvent.press(screen.getByTestId('banner-add'));
    await fireEvent.press(screen.getByTestId('banner-image-picker'));
    expect(screen.getByTestId('banner-preview')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('banner-name'), 'Diwali');
    await fireEvent.changeText(screen.getByTestId('banner-alt'), 'Diwali offers on motors');

    await fireEvent.changeText(screen.getByTestId('banner-product-search'), 'pump');
    await fireEvent.press(await screen.findByTestId('banner-product-option-p9', {}, { timeout: 2000 }));
    expect(screen.getByTestId('banner-product-selected')).toHaveTextContent('Booster pump · BP-9');

    await fireEvent.changeText(screen.getByTestId('banner-start'), '2026-11-01 09:00');
    await fireEvent.press(screen.getByTestId('banner-save'));

    await screen.findByTestId('banner-row-b-new');
    const [create] = writes();
    expect(create.method).toBe('POST');
    expect(create.path).toBe('/admin/banners');
    expect(create.body).toMatchObject({
      file: { uri: 'file:///art/sale.png', name: 'sale.png', type: 'image/png' },
      name: 'Diwali',
      altText: 'Diwali offers on motors',
      channel: 'B2C',
      productId: 'p9',
      isActive: 'true',
      startAt: new Date(2026, 10, 1, 9, 0).toISOString(),
      endAt: '',
    });
    expect(screen.queryByTestId('banner-form')).toBeNull();
  });

  it('will not send a new banner without an image, nor a date it cannot read', async () => {
    await loaded();
    await fireEvent.press(screen.getByTestId('banner-add'));
    await fireEvent.press(screen.getByTestId('banner-save'));
    expect(screen.getByTestId('banner-form-error')).toHaveTextContent('Choose an image for the banner.');

    await fireEvent.press(screen.getByTestId('banner-image-picker'));
    await fireEvent.changeText(screen.getByTestId('banner-end'), 'next friday');
    await fireEvent.press(screen.getByTestId('banner-save'));
    expect(screen.getByTestId('banner-form-error')).toHaveTextContent('Write dates as 2026-11-01 09:00.');
    expect(writes()).toEqual([]);
  });

  it('shows the server’s refusal beside the field it is about', async () => {
    server.rejectCreate = true;
    await loaded();
    await fireEvent.press(screen.getByTestId('banner-add'));
    await fireEvent.press(screen.getByTestId('banner-image-picker'));
    await fireEvent.changeText(screen.getByTestId('banner-alt'), 'Sale');
    await fireEvent.press(screen.getByTestId('banner-save'));
    await screen.findByTestId('banner-form-error');
    expect(screen.getByTestId('banner-form')).toBeTruthy();
    expect(screen.getByText('PRODUCT_NOT_VISIBLE')).toBeTruthy();
  });

  it('edits a banner’s words without touching its image', async () => {
    await loaded();
    await fireEvent.press(screen.getByTestId('banner-row-b1-edit'));
    await fireEvent.changeText(screen.getByTestId('banner-name'), 'Monsoon sale — week 2');
    await fireEvent.press(screen.getByTestId('banner-save'));
    await waitFor(() => expect(screen.queryByTestId('banner-form')).toBeNull());

    expect(writes()).toEqual([
      {
        method: 'PATCH',
        path: '/admin/banners/b1',
        body: { name: 'Monsoon sale — week 2', altText: 'Monsoon sale artwork', channel: 'B2C', productId: null, isActive: true, startAt: null, endAt: null },
      },
    ]);
  });

  it('a new image on an edit goes to the banner’s own image endpoint', async () => {
    await loaded();
    await fireEvent.press(screen.getByTestId('banner-row-b1-edit'));
    await fireEvent.press(screen.getByTestId('banner-image-picker'));
    await fireEvent.press(screen.getByTestId('banner-save'));
    await waitFor(() => expect(screen.queryByTestId('banner-form')).toBeNull());
    expect(writes().map((request) => `${request.method} ${request.path}`)).toEqual([
      'PATCH /admin/banners/b1',
      'PUT /admin/banners/b1/image',
    ]);
    expect(writes()[1].body).toEqual({ file: { uri: 'file:///art/sale.png', name: 'sale.png', type: 'image/png' } });
  });

  it('switches a banner on and off', async () => {
    await loaded();
    await fireEvent.press(screen.getByTestId('banner-row-b2-toggle'));
    await waitFor(() => expect(within(screen.getByTestId('banner-row-b2-status')).getByText('Live')).toBeTruthy());
    expect(writes()).toEqual([{ method: 'PATCH', path: '/admin/banners/b2/active', body: { isActive: true } }]);
  });

  it('moves a banner, sending the whole new order', async () => {
    await loaded();
    expect(screen.getByTestId('banner-row-b1-up').props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId('banner-row-b2-up'));
    await waitFor(() =>
      expect(screen.getAllByTestId(/^banner-row-b\d$/).map((row) => row.props.testID)).toEqual(['banner-row-b2', 'banner-row-b1']),
    );
    expect(writes()).toEqual([{ method: 'PUT', path: '/admin/banners/order', body: { channel: 'B2C', bannerIds: ['b2', 'b1'] } }]);
  });

  it('deletes a banner only after it is confirmed', async () => {
    await loaded();
    await fireEvent.press(screen.getByTestId('banner-row-b1-delete'));
    expect(writes()).toEqual([]);
    await fireEvent.press(screen.getByText('Delete banner'));
    await waitFor(() => expect(screen.queryByTestId('banner-row-b1')).toBeNull());
    expect(writes()).toEqual([{ method: 'DELETE', path: '/admin/banners/b1', body: undefined }]);
  });

  it('says so when the list cannot be loaded', async () => {
    server.failList = true;
    await mount();
    expect(await screen.findByTestId('banner-list-error')).toBeTruthy();
  });

  it('without content:manage the screen asks the server for nothing', async () => {
    signIn(['admin:panel:access', 'product:approve']);
    await mount();
    expect(screen.queryByTestId('admin-banners')).toBeNull();
    expect(server.sent).toEqual([]);
  });
});
