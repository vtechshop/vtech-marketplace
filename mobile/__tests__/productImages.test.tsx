import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  THE PRODUCT'S OWN PICTURE, ON BOTH SIDES
 * ==========================================================================
 *
 * A product has ONE image set (`server/src/models/Product.js`: `media`), shared
 * by its retail and its wholesale listing. A card shows the first IMAGE in it —
 * the website's rule (`features/catalog/ProductCard.jsx`) — and uses its URL
 * as the server sent it: nothing is made up, and no host is invented. The one
 * change is a Cloudinary delivery size (`lib/imageSize.ts`), so a card does
 * not download the full upload; take that away and the URL is the server's.
 * A product with no image is still shown, on the plain fallback.
 */
const mockImages: { uri?: string }[] = [];
const mockAuth = { isAuthenticated: false, user: null };

jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-image', () => ({
  Image: (props: { source?: { uri?: string } }) => {
    mockImages.push({ uri: props.source?.uri });
    return null;
  },
}));
jest.mock('../src/auth/AuthProvider', () => ({ useAuth: () => mockAuth }));
jest.mock('../src/ui/Toast', () => ({ useToast: () => ({ show: jest.fn() }) }));

/* eslint-disable import/first */
import { ProductCard } from '../src/components/ProductCard';
import { WholesaleProductCard } from '../src/components/b2b/WholesaleProductCard';
/* eslint-enable import/first */

const media = (kind: string, url: string, position = 0) => ({
  url,
  publicId: null,
  kind,
  alt: null,
  position,
  visibility: 'PUBLIC',
});

const product = (id: string, assets: ReturnType<typeof media>[]) =>
  ({
    id,
    name: `Product ${id}`,
    brand: 'ProLine',
    sku: `SKU-${id}`,
    channels: ['B2C', 'B2B'],
    media: assets,
    b2c: { price: 10000, mrp: 12000, offerPrice: null },
    availability: { inStock: true, availabilityBand: null },
    b2b: {
      wholesalePrice: 9000,
      moq: 10,
      moqUnit: 'piece',
      tierPrices: [],
      leadTimeDays: 7,
      readyStock: true,
      madeToOrder: false,
      rfqEnabled: true,
    },
  }) as never;

let client: QueryClient;
const mount = async (ui: React.ReactElement) => {
  await render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
};
const lastImage = () => mockImages[mockImages.length - 1]?.uri;
/** The URL with the delivery size taken out — the server's URL, if nothing else changed. */
const original = (url: string | undefined) => url?.replace(/\/upload\/c_limit,w_\d+,f_auto,q_auto\//, '/upload/');

beforeEach(() => {
  mockImages.length = 0;
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => client.clear());

describe('the retail card', () => {
  it('shows the first IMAGE — not a video or document that comes before it', async () => {
    const photo = 'https://res.cloudinary.com/demo/image/upload/v1/products/drill.jpg';
    await mount(
      <ProductCard
        product={product('a', [
          media('VIDEO', 'https://res.cloudinary.com/demo/video/upload/v1/products/drill.mp4', 0),
          media('IMAGE', photo, 1),
          media('IMAGE', 'https://res.cloudinary.com/demo/image/upload/v1/products/drill-side.jpg', 2),
        ])}
      />,
    );
    expect(lastImage()).not.toBe(photo);
    expect(original(lastImage())).toBe(photo);
  });

  it('a product with no image is still shown, on the plain fallback — no picture is made up', async () => {
    await mount(<ProductCard product={product('b', [])} />);
    expect(screen.getByTestId('product-card-b')).toBeTruthy();
    expect(mockImages).toHaveLength(0);
  });
});

describe('retail and wholesale show the SAME picture of the same product', () => {
  it.each([
    ['an uploaded photo (absolute https)', 'https://res.cloudinary.com/demo/image/upload/v1/products/helmet.jpg'],
    ['a path the server sent as it is (relative)', '/products/aud-a-helm-01.svg'],
  ])('%s: the server\'s picture, on both cards', async (_name, url) => {
    const item = product('c', [media('IMAGE', url)]);

    await mount(<ProductCard product={item} />);
    const retail = lastImage();
    await mount(<WholesaleProductCard product={item} />);
    const wholesaleList = lastImage();
    await mount(<WholesaleProductCard product={item} layout="grid" />);
    const wholesaleGrid = lastImage();

    expect(original(retail)).toBe(url);
    expect(original(wholesaleList)).toBe(url);
    expect(original(wholesaleGrid)).toBe(url);
    // A path that is not a Cloudinary upload is not touched at all.
    if (url.startsWith('/')) expect([retail, wholesaleList, wholesaleGrid]).toEqual([url, url, url]);
  });
});
