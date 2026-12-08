import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { AccessibilityInfo, FlatList } from 'react-native';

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
import { useStorefrontBanners, type BannerChannel, type StorefrontBanner } from '../src/features/banners/useBanners';
import { AUTO_ADVANCE_MS } from '../src/components/HomeBanners';
/* eslint-enable import/first */

const BANNERS: StorefrontBanner[] = [
  { id: 'b1', imageUrl: 'https://cdn.example/b1.png', width: 1500, height: 500, altText: 'Monsoon sale on pumps', productId: 'p1' },
  { id: 'b2', imageUrl: 'https://cdn.example/b2.png', width: 1200, height: 600, altText: 'Free delivery this week', productId: null },
  { id: 'b3', imageUrl: 'https://cdn.example/b3.png', width: 1500, height: 500, altText: 'New motors', productId: 'p3' },
];

let server: { requests: string[]; banners: StorefrontBanner[]; wholesale: StorefrontBanner[]; fail: boolean };

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const answer = async (url: unknown) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?')[0];
  server.requests.push(path);
  if (path !== '/catalog/banners' && path !== '/customer/b2b/banners') {
    return json(404, { success: false, message: `no route for ${path}` });
  }
  if (server.fail) return json(503, { success: false, message: 'Busy.' });
  const banners = path === '/customer/b2b/banners' ? server.wholesale : server.banners;
  return json(200, { success: true, message: 'ok', data: { banners } });
};

function Harness({ channel }: { channel?: BannerChannel }) {
  const query = useStorefrontBanners(channel);
  return <HomeBanners query={query} inset={16} channel={channel} />;
}

let client: QueryClient;
beforeEach(() => {
  mockPush.mockClear();
  server = { requests: [], banners: BANNERS, wholesale: [], fail: false };
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  global.fetch = jest.fn(answer) as unknown as typeof fetch;
});
afterEach(() => client.clear());

const mount = (channel?: BannerChannel) =>
  render(
    <QueryClientProvider client={client}>
      <Harness channel={channel} />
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

  it('pages a whole banner at a time', async () => {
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

/* ========================================================================== *
 * The retail and Wholesale Homes each draw only their own list
 * ========================================================================== */

const WHOLESALE: StorefrontBanner[] = [
  { id: 'w1', imageUrl: 'https://cdn.example/w1.png', width: 1500, height: 500, altText: 'Bulk motors this week', productId: 'p7' },
  { id: 'w2', imageUrl: 'https://cdn.example/w2.png', width: 1500, height: 500, altText: 'Steel offers', productId: null },
];

describe('one list per Home', () => {
  it('the retail Home asks only the retail list, and never draws a wholesale banner', async () => {
    server.wholesale = WHOLESALE;
    await mount();
    await screen.findByTestId('home-banners');
    expect(server.requests).toEqual(['/catalog/banners']);
    expect(slides()).toEqual(['home-banner-b1', 'home-banner-b2', 'home-banner-b3']);
    expect(screen.queryByTestId('home-banner-w1')).toBeNull();
  });

  it('the Wholesale Home asks only the wholesale list — the website’s — and opens the wholesale product page', async () => {
    server.wholesale = WHOLESALE;
    await mount('B2B');
    await screen.findByTestId('home-banner-w1');
    expect(server.requests).toEqual(['/customer/b2b/banners']);
    expect(screen.getAllByTestId(/^home-banner-[bw]\d$/).map((node) => node.props.testID)).toEqual(['home-banner-w1', 'home-banner-w2']);
    expect(screen.queryByTestId('home-banner-b1')).toBeNull();
    await fireEvent.press(screen.getByTestId('home-banner-w1-link'));
    expect(mockPush).toHaveBeenCalledWith('/b2b/product/p7');
  });
});

/* ========================================================================== *
 * Mixed shapes: the carousel is as tall as the banner on screen
 * ========================================================================== */

describe('mixed banner shapes', () => {
  it('the list takes the height of the banner on screen — shorter, taller, shorter — each drawn whole', async () => {
    await mount();
    await screen.findByTestId('home-banners');
    const list = screen.getByTestId('home-banners-list');
    const width = list.props.getItemLayout(null, 1).offset;
    const listHeight = () => {
      const style = [screen.getByTestId('home-banners-list').props.style].flat(Infinity).filter(Boolean);
      return Object.assign({}, ...style).height;
    };
    // b1 is 3:1, b2 is 2:1.
    expect(listHeight()).toBe(Math.round(width / 3));
    await fireEvent(list, 'momentumScrollEnd', { nativeEvent: { contentOffset: { x: width, y: 0 } } });
    expect(listHeight()).toBe(Math.round(width / 2));
    await fireEvent(list, 'momentumScrollEnd', { nativeEvent: { contentOffset: { x: width * 2, y: 0 } } });
    expect(listHeight()).toBe(Math.round(width / 3));
    // Each slide keeps its own shape.
    const slideHeight = (id: string) => Object.assign({}, ...[screen.getByTestId(`home-banner-${id}`).props.style].flat(Infinity).filter(Boolean)).height;
    expect(slideHeight('b2')).toBe(Math.round(width / 2));
    expect(slideHeight('b1')).toBe(Math.round(width / 3));
  });
});

/* ========================================================================== *
 * Auto-rotation: every 5 seconds, looping, the website's rules
 * ========================================================================== */

describe('the banners move on by themselves every 5 seconds', () => {
  let scrolls: jest.SpyInstance;
  beforeEach(() => {
    jest.useFakeTimers();
    scrolls = jest.spyOn(FlatList.prototype, 'scrollToOffset');
  });
  afterEach(() => {
    scrolls.mockRestore();
    jest.useRealTimers();
  });

  const selected = () =>
    [0, 1, 2].filter((dot) => screen.queryByTestId(`home-banner-dot-${dot}`)?.props.accessibilityState?.selected);
  const advance = (ms: number) => act(() => jest.advanceTimersByTime(ms));

  it('is the website’s interval: 5 seconds', () => {
    expect(AUTO_ADVANCE_MS).toBe(5000);
  });

  for (const channel of ['B2C', 'B2B'] as const) {
    it(`${channel === 'B2C' ? 'retail' : 'Wholesale'} Home: 1 → 2 → 3 → back to 1, one step every 5 seconds`, async () => {
      server.wholesale = BANNERS;
      await mount(channel);
      await screen.findByTestId('home-banners');
      await advance(0);
      expect(selected()).toEqual([0]);

      await advance(AUTO_ADVANCE_MS - 100);
      expect(selected()).toEqual([0]);
      await advance(200);
      expect(selected()).toEqual([1]);
      expect(scrolls).toHaveBeenLastCalledWith({ offset: screen.getByTestId('home-banners-list').props.getItemLayout(null, 1).offset, animated: true });

      await advance(AUTO_ADVANCE_MS);
      expect(selected()).toEqual([2]);
      // Loops back to the first.
      await advance(AUTO_ADVANCE_MS);
      expect(selected()).toEqual([0]);
      expect(scrolls).toHaveBeenLastCalledWith({ offset: 0, animated: true });
    });
  }

  it('a swipe moves it at once, and the next automatic step waits a full 5 seconds from there', async () => {
    await mount();
    await screen.findByTestId('home-banners');
    await advance(AUTO_ADVANCE_MS - 1000);
    const list = screen.getByTestId('home-banners-list');
    const width = list.props.getItemLayout(null, 1).offset;
    await fireEvent(list, 'scrollBeginDrag', { nativeEvent: { contentOffset: { x: 0, y: 0 } } });
    await fireEvent(list, 'scrollEndDrag', { nativeEvent: { contentOffset: { x: width * 0.6, y: 0 } } });
    await fireEvent(list, 'momentumScrollEnd', { nativeEvent: { contentOffset: { x: width * 2, y: 0 } } });
    expect(selected()).toEqual([2]);
    await advance(AUTO_ADVANCE_MS - 100);
    expect(selected()).toEqual([2]);
    await advance(200);
    expect(selected()).toEqual([0]);
  });

  it('a dot moves it at once, and restarts the interval too', async () => {
    await mount();
    await screen.findByTestId('home-banners');
    await advance(AUTO_ADVANCE_MS - 1000);
    await fireEvent.press(screen.getByTestId('home-banner-dot-1'));
    expect(selected()).toEqual([1]);
    await advance(AUTO_ADVANCE_MS - 100);
    expect(selected()).toEqual([1]);
    await advance(200);
    expect(selected()).toEqual([2]);
  });

  it('it holds still while a finger is dragging it', async () => {
    await mount();
    await screen.findByTestId('home-banners');
    const list = screen.getByTestId('home-banners-list');
    await fireEvent(list, 'scrollBeginDrag', { nativeEvent: { contentOffset: { x: 0, y: 0 } } });
    await advance(AUTO_ADVANCE_MS * 3);
    expect(selected()).toEqual([0]);
    await fireEvent(list, 'momentumScrollEnd', { nativeEvent: { contentOffset: { x: 0, y: 0 } } });
    await advance(AUTO_ADVANCE_MS + 100);
    expect(selected()).toEqual([1]);
  });

  it('one banner never moves: no timer for it at all', async () => {
    server.banners = [BANNERS[0]];
    await mount();
    await screen.findByTestId('home-banners');
    await advance(AUTO_ADVANCE_MS * 4);
    expect(scrolls).not.toHaveBeenCalled();
    expect(screen.queryByTestId('home-banners-dots')).toBeNull();
  });

  it('leaving the screen stops the timer: nothing moves after unmount', async () => {
    const view = await mount();
    await screen.findByTestId('home-banners');
    await advance(AUTO_ADVANCE_MS + 100);
    expect(scrolls).toHaveBeenCalledTimes(1);
    await view.unmount();
    await advance(AUTO_ADVANCE_MS * 4);
    expect(scrolls).toHaveBeenCalledTimes(1);
  });

  it('with "reduce motion" on, it never moves by itself — the dots still work', async () => {
    const reduce = jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
    try {
      await mount();
      await screen.findByTestId('home-banners');
      await advance(0);
      await advance(AUTO_ADVANCE_MS * 4);
      expect(selected()).toEqual([0]);
      expect(scrolls).not.toHaveBeenCalled();
      await fireEvent.press(screen.getByTestId('home-banner-dot-2'));
      expect(selected()).toEqual([2]);
    } finally {
      reduce.mockRestore();
    }
  });
});
