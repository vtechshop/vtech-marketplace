import React from 'react';
import { Dimensions, StyleSheet } from 'react-native';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ReactTestRendererJSON } from 'react-test-renderer';

/**
 * ==========================================================================
 *  WHOLESALE HOME — the products come first
 * ==========================================================================
 *
 * The order of the screen, top to bottom: the ways in (catalogue, request a
 * quote), the wholesale listings, the buyer's procurement (counts and the
 * RFQs, Compare, Quotations, Orders, Messages and Disputes rows) — or, for a
 * browse-only account, how to become a business buyer — then recent requests,
 * how wholesale buying works, and the bulk-purchase note.
 *
 * Every section is still there; only where it sits changed. The data hooks are
 * stand-ins that hand the screen its data: the order it draws is under test.
 */
const mockPush = jest.fn();
/** What the wholesale listings query hands the screen. */
let mockProducts: unknown[] = [];
const mockAuth: { user: { roles: string[]; permissions: string[] } } = {
  user: { roles: ['B2B_BUYER'], permissions: ['b2b:quote:request', 'b2b:catalog:read'] },
};

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
  Stack: { Screen: () => null },
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({ useAuth: () => mockAuth }));
jest.mock('../src/components/b2b/BecomeBusinessBuyer', () => ({
  BecomeBusinessBuyer: () => {
    const { Text } = jest.requireActual('react-native');
    return <Text testID="become-business-buyer">Become a business buyer</Text>;
  },
}));

const query = (data: unknown) => ({
  data,
  isPending: false,
  isError: false,
  isSuccess: true,
  isRefetching: false,
  refetch: jest.fn(),
});
/** The Wholesale Home's banners (the B2B list) — none, unless a test sets some. */
let mockBanners: unknown[] = [];
const mockBannerChannels: string[] = [];
jest.mock('../src/features/banners/useBanners', () => ({
  useStorefrontBanners: (channel: string) => {
    mockBannerChannels.push(channel);
    return query(mockBanners);
  },
}));
jest.mock('../src/features/b2b/useB2B', () => ({
  useRfqSummary: () => query({ action: 1, waiting: 0, negotiating: 0, accepted: 0 }),
  useRfqPage: () => query({ items: [] }),
  useConversations: () => query({ pages: [{ items: [] }] }),
  useDisputes: () => query({ pages: [{ items: [] }] }),
  useWholesaleProducts: () => query({ items: mockProducts, pagination: { totalPages: 1 } }),
  useWholesaleCategories: () => query([]),
}));

/* eslint-disable import/first */
import B2BHome from '../app/b2b/index';
import { WholesaleProductCard } from '../src/components/b2b/WholesaleProductCard';
import { formatMoney } from '../src/lib/money';
/* eslint-enable import/first */

/** Every testID and accessibility label on the screen, in the order it is drawn. */
function drawnInOrder(): string[] {
  const out: string[] = [];
  const walk = (node: ReactTestRendererJSON | ReactTestRendererJSON[] | string | null) => {
    if (!node || typeof node === 'string') return;
    if (Array.isArray(node)) return node.forEach(walk);
    const { testID, accessibilityLabel } = node.props as { testID?: string; accessibilityLabel?: string };
    if (testID) out.push(testID);
    if (accessibilityLabel) out.push(accessibilityLabel);
    (node.children ?? []).forEach((child) => walk(child as ReactTestRendererJSON));
  };
  walk(screen.toJSON() as ReactTestRendererJSON);
  return out;
}

const position = (order: string[], marker: string) => {
  const index = order.indexOf(marker);
  if (index < 0) throw new Error(`not on the screen: ${marker}`);
  return index;
};

beforeEach(() => {
  mockProducts = [];
  mockBanners = [];
  mockBannerChannels.length = 0;
  mockPush.mockClear();
  mockAuth.user = { roles: ['B2B_BUYER'], permissions: ['b2b:quote:request', 'b2b:catalog:read'] };
});

describe('the Wholesale Home banners', () => {
  it('asks for the wholesale (B2B) list only, and shows it first — before the ways in', async () => {
    mockBanners = [
      { id: 'w1', imageUrl: 'https://cdn.example/w1.png', width: 1500, height: 500, altText: 'Bulk motors this week', productId: 'p7' },
      { id: 'w2', imageUrl: 'https://cdn.example/w2.png', width: 1500, height: 500, altText: 'Steel offers', productId: null },
    ];
    await render(<B2BHome />);
    expect(new Set(mockBannerChannels)).toEqual(new Set(['B2B']));
    const banners = screen.getByTestId('b2b-banners');
    expect(within(banners).getByTestId('home-banner-w1')).toBeTruthy();
    // A wholesale banner's product opens the wholesale product page.
    await fireEvent.press(within(banners).getByTestId('home-banner-w1-link'));
    expect(mockPush).toHaveBeenCalledWith('/b2b/product/p7');
    // Edge to edge: each banner is the full screen width, with no side margin.
    const list = within(banners).getByTestId('home-banners-list');
    const style = Object.assign({}, ...[list.props.style].flat(Infinity).filter(Boolean));
    expect(list.props.getItemLayout(null, 1).offset).toBe(Dimensions.get('window').width);
    expect(style.marginHorizontal ?? 0).toBe(0);
    // First on the screen: the banners come before the ways in.
    const order = drawnInOrder();
    expect(position(order, 'b2b-banners')).toBeLessThan(position(order, 'b2b-browse-catalogue'));
  });

  it('no wholesale banners: nothing at the top, and no gap left for them', async () => {
    await render(<B2BHome />);
    expect(screen.queryByTestId('b2b-banners')).toBeNull();
    expect(screen.getByTestId('b2b-browse-catalogue')).toBeTruthy();
  });
});

describe('a business buyer', () => {
  it('sees the ways in, then the products, then procurement, then how wholesale works', async () => {
    await render(<B2BHome />);
    const order = drawnInOrder();

    const sequence = [
      'b2b-browse-catalogue',
      'b2b-request-quote',
      'b2b-all-listings',
      'b2b-procurement',
      'b2b-requests-for-quote',
      'b2b-compare',
      'b2b-quotations',
      'b2b-wholesale-orders',
      'b2b-messages',
      'b2b-disputes',
      'b2b-all-requests',
      'How wholesale buying works',
      'b2b-start-rfq',
    ].map((marker) => position(order, marker));
    expect(sequence).toEqual([...sequence].sort((a, b) => a - b));
  });

  it('nothing was taken away: the counts, the intro and every row are still there', async () => {
    await render(<B2BHome />);
    expect(screen.getByTestId('b2b-count-action')).toBeTruthy();
    expect(screen.getByText('Source in bulk, at prices you negotiate')).toBeTruthy();
    expect(screen.getByText('No wholesale listings yet')).toBeTruthy();
    for (const id of ['b2b-requests-for-quote', 'b2b-compare', 'b2b-quotations', 'b2b-wholesale-orders', 'b2b-messages', 'b2b-disputes']) {
      expect(screen.getByTestId(id)).toBeTruthy();
    }
  });
});

describe('a browse-only account', () => {
  it('sees the catalogue first, then the products, then how to become a business buyer — and no request button', async () => {
    mockAuth.user = { roles: ['CUSTOMER'], permissions: ['b2b:catalog:read'] };
    await render(<B2BHome />);
    const order = drawnInOrder();

    expect(screen.queryByTestId('b2b-request-quote')).toBeNull();
    expect(screen.queryByTestId('b2b-procurement')).toBeNull();
    const sequence = ['b2b-browse-catalogue', 'b2b-all-listings', 'b2b-browse-only', 'How wholesale buying works'].map(
      (marker) => position(order, marker),
    );
    expect(sequence).toEqual([...sequence].sort((a, b) => a - b));
  });
});

/* ==========================================================================
 * THE LISTINGS, TWO TO A ROW — the retail grid's shape, with wholesale terms
 * ========================================================================== */

const terms = (overrides: Record<string, unknown> = {}) => ({
  wholesalePrice: 45000,
  moq: 10,
  maxOrderQuantity: null,
  moqUnit: 'piece',
  tierPrices: [
    { minQuantity: 10, maxQuantity: 49, unitPrice: 45000 },
    { minQuantity: 50, maxQuantity: null, unitPrice: 40000 },
  ],
  taxRateBasisPoints: 1800,
  leadTimeDays: 7,
  readyStock: true,
  madeToOrder: false,
  rfqEnabled: true,
  deliveryLocations: [],
  ...overrides,
});
const listing = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  seller: 's1',
  name: `Drill ${id}`,
  slug: `drill-${id}`,
  brand: 'ProLine',
  sku: `SKU-${id}`,
  category: 'c1',
  media: [],
  channels: ['B2B'],
  b2b: terms(),
  ...overrides,
});

describe('the wholesale listings on Home', () => {
  it('are a two-column grid: each cell half the row, less the gap — the retail grid’s measure', async () => {
    mockProducts = [listing('a'), listing('b'), listing('c')];
    await render(<B2BHome />);
    const { width } = Dimensions.get('window');
    const expected = Math.floor((width - 16 * 2 - 12) / 2);

    expect(screen.getByTestId('b2b-listings-grid')).toBeTruthy();
    for (const id of ['a', 'b', 'c']) {
      expect(StyleSheet.flatten(screen.getByTestId(`b2b-listing-cell-${id}`).props.style).width).toBe(expected);
      expect(screen.getByTestId(`wholesale-product-${id}-grid`)).toBeTruthy();
    }
  });

  it('each card keeps every wholesale detail: availability, brand, name, price and unit, MOQ, lead time, tiers', async () => {
    mockProducts = [listing('a')];
    await render(<B2BHome />);
    const card = within(screen.getByTestId('wholesale-product-a'));

    expect(card.getByText('Ready stock')).toBeTruthy();
    expect(card.getByText('ProLine')).toBeTruthy();
    expect(card.getByText('Drill a')).toBeTruthy();
    expect(card.getByText(formatMoney(45000))).toBeTruthy();
    expect(card.getByText('/ piece')).toBeTruthy();
    expect(card.getByText('MOQ')).toBeTruthy();
    expect(card.getByText('10 pieces')).toBeTruthy();
    expect(card.getByText('Lead time')).toBeTruthy();
    expect(card.getByText('7 days')).toBeTruthy();
    expect(card.getByText(`2 price bands · ${formatMoney(40000)} at 50+`)).toBeTruthy();
  });

  it('a listing that leaves terms out says so, as the full card does', async () => {
    mockProducts = [
      listing('a', {
        b2b: terms({ wholesalePrice: null, moq: null, leadTimeDays: null, tierPrices: [], readyStock: false, madeToOrder: true }),
      }),
    ];
    await render(<B2BHome />);
    const card = within(screen.getByTestId('wholesale-product-a'));
    expect(card.getByText('Price on request')).toBeTruthy();
    expect(card.getAllByText('Not stated')).toHaveLength(2);
    expect(card.getByText('Made to order')).toBeTruthy();
  });

  it('a card opens its listing, as before', async () => {
    mockProducts = [listing('a')];
    await render(<B2BHome />);
    await fireEvent.press(screen.getByTestId('wholesale-product-a'));
    expect(mockPush).toHaveBeenCalledWith('/b2b/product/a');
  });

  it('still the newest six, with "View all listings" for the rest', async () => {
    mockProducts = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id) => listing(id));
    await render(<B2BHome />);
    expect(screen.getAllByTestId(/^b2b-listing-cell-/)).toHaveLength(6);
    expect(screen.queryByTestId('wholesale-product-g')).toBeNull();
    expect(screen.getByTestId('b2b-all-listings')).toBeTruthy();
  });
});

describe('the wholesale catalogue keeps its full-width card', () => {
  it('the card’s default layout is the list one — the grid is only asked for by Home', async () => {
    await render(<WholesaleProductCard product={listing('a') as never} />);
    expect(screen.queryByTestId('wholesale-product-a-grid')).toBeNull();
    expect(screen.getByText('10 pieces')).toBeTruthy();
  });
});
