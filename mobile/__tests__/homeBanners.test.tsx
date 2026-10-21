import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  THE HOME BANNERS — what a shopper sees at the top of the retail Home
 * ==========================================================================
 *
 * The component, its hook, the API client and the query cache are the app's
 * own; the server is a stand-in answering `GET /catalog/banners` — the same
 * endpoint and the same list the website draws. What the server leaves out
 * (switched off, out of its dates, product unavailable) the app never shows:
 * it has no rules of its own to get wrong. It draws the list, in its order.
 */
const mockPush = jest.fn();
jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('expo-image', () => ({ Image: () => null }));

/* eslint-disable import/first */
import { HomeBanners } from '../src/components/HomeBanners';
import { useStorefrontBanners, type StorefrontBanner } from '../src/features/banners/useBanners';
/* eslint-enable import/first */

const BANNERS: StorefrontBanner[] = [
  { id: 'b1', imageUrl: 'https://cdn.example/b1.png', width: 1500, height: 500, altText: 'Monsoon sale on pumps', productId: 'p1' },
  { id: 'b2', imageUrl: 'https://cdn.example/b2.png', width: 1200, height: 600, altText: 'Free delivery this week', productId: null },
  { id: 'b3', imageUrl: 'https://cdn.example/b3.png', width: 1500, height: 500, altText: 'New motors', productId: 'p3' },
];

let server: { requests: string[]; banners: StorefrontBanner[]; fail: boolean };

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const answer = async (url: unknown) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?')[0];
  server.requests.push(path);
  if (path !== '/catalog/banners') return json(404, { success: false, message: `no route for ${path}` });
  if (server.fail) return json(503, { success: false, message: 'Busy.' });
  return json(200, { success: true, message: 'ok', data: { banners: server.banners } });
};

function Harness() {
  const query = useStorefrontBanners();
  return <HomeBanners query={query} inset={16} />;
}

let client: QueryClient;
beforeEach(() => {
  mockPush.mockClear();
  server = { requests: [], banners: BANNERS, fail: false };
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  global.fetch = jest.fn(answer) as unknown as typeof fetch;
});
afterEach(() => client.clear());

const mount = () =>
  render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>,
  );

const slides = () => screen.getAllByTestId(/^home-banner-b\d$/).map((node) => node.props.testID as string);

describe('the Home banners', () => {
  it('asks the storefront endpoint the website asks, and draws its list in the server’s order', async () => {
    await mount();
    await screen.findByTestId('home-banners');
    expect(server.requests).toEqual(['/catalog/banners']);
    expect(slides()).toEqual(['home-banner-b1', 'home-banner-b2', 'home-banner-b3']);
  });

  it('describes each banner by its own words, and says where it is among them', async () => {
    await mount();
    await screen.findByTestId('home-banners');
    expect(screen.getByLabelText('Monsoon sale on pumps, banner 1 of 3')).toBeTruthy();
    expect(screen.getByLabelText('Free delivery this week, banner 2 of 3')).toBeTruthy();
  });

  it('a banner with a product opens it; one without is a picture, not a link', async () => {
    await mount();
    await screen.findByTestId('home-banners');
    await fireEvent.press(screen.getByTestId('home-banner-b1-link'));
    expect(mockPush).toHaveBeenCalledWith('/product/p1');
    expect(screen.queryByTestId('home-banner-b2-link')).toBeNull();
    expect(screen.getByLabelText('Free delivery this week, banner 2 of 3').props.accessibilityRole).toBe('image');
  });

  it('swiping a page along moves the dots with it; a dot shows its banner', async () => {
    await mount();
    await screen.findByTestId('home-banners');
    const selected = () =>
      [0, 1, 2].filter((dot) => screen.getByTestId(`home-banner-dot-${dot}`).props.accessibilityState?.selected);
    expect(selected()).toEqual([0]);

    const list = screen.getByTestId('home-banners-list');
    const width = list.props.getItemLayout(null, 1).offset;
    await fireEvent(list, 'momentumScrollEnd', { nativeEvent: { contentOffset: { x: width * 2, y: 0 } } });
    expect(selected()).toEqual([2]);

    await fireEvent.press(screen.getByTestId('home-banner-dot-1'));
    expect(selected()).toEqual([1]);
  });

  it('pages a whole banner at a time, and never moves on its own', async () => {
    await mount();
    await screen.findByTestId('home-banners');
    const list = screen.getByTestId('home-banners-list');
    expect(list.props.horizontal).toBe(true);
    expect(list.props.pagingEnabled).toBe(true);
    expect(list.props.snapToInterval).toBe(list.props.getItemLayout(null, 1).offset);
    expect(list.props.autoplay).toBeUndefined();
  });

  it('a single banner has no dots', async () => {
    server.banners = [BANNERS[0]];
    await mount();
    await screen.findByTestId('home-banners');
    expect(screen.queryByTestId('home-banners-dots')).toBeNull();
    expect(screen.getByLabelText('Monsoon sale on pumps')).toBeTruthy();
  });

  it('no banners: nothing is drawn at all', async () => {
    server.banners = [];
    await mount();
    await waitFor(() => expect(server.requests).toHaveLength(1));
    await waitFor(() => expect(screen.toJSON()).toBeNull());
  });

  it('the banners cannot be loaded: nothing is drawn, and Home is left to stand on its own', async () => {
    server.fail = true;
    await mount();
    await waitFor(() => expect(server.requests).toHaveLength(1));
    await waitFor(() => expect(screen.toJSON()).toBeNull());
  });
});
