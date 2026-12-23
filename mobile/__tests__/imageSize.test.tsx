import React from 'react';
import { act, render } from '@testing-library/react-native';
import { Dimensions, PixelRatio } from 'react-native';

/**
 * ==========================================================================
 *  PICTURES AT THE SIZE THEY ARE SHOWN
 * ==========================================================================
 *
 * A card asks Cloudinary for its picture at the card's size, not the
 * seller's original upload. Only a plain Cloudinary image URL is changed, and
 * only by the delivery request: the same picture, smaller. If the smaller copy
 * cannot be loaded, the original is shown instead.
 */
const mockImages: { uri?: string; onError?: (event: unknown) => void }[] = [];

jest.mock('expo-image', () => ({
  Image: (props: { source?: { uri?: string } | null; onError?: (event: unknown) => void }) => {
    mockImages.push({ uri: props.source?.uri, onError: props.onError });
    return null;
  },
}));

/* eslint-disable import/first */
import { IMAGE_WIDTH_BUCKETS, bucketWidth, sizedImageUrl } from '../src/lib/imageSize';
import { SizedImage } from '../src/components/SizedImage';
/* eslint-enable import/first */

const PHOTO = 'https://res.cloudinary.com/f9p0cdjx/image/upload/v1792821057/marketplace/products/drill.png';
const sized = (width: number, rest = 'v1792821057/marketplace/products/drill.png') =>
  `https://res.cloudinary.com/f9p0cdjx/image/upload/c_limit,w_${width},f_auto,q_auto/${rest}`;

describe('sizedImageUrl', () => {
  it('asks Cloudinary for the picture at the bucket at least as wide as wanted', () => {
    expect(sizedImageUrl(PHOTO, 538)).toBe(sized(640));
    expect(sizedImageUrl(PHOTO, 640)).toBe(sized(640));
    expect(sizedImageUrl(PHOTO, 100)).toBe(sized(128));
  });

  it('a picture with no version in its URL is resized the same way', () => {
    const url = 'https://res.cloudinary.com/demo/image/upload/marketplace/products/helmet.jpg';
    expect(sizedImageUrl(url, 300)).toBe(
      'https://res.cloudinary.com/demo/image/upload/c_limit,w_384,f_auto,q_auto/marketplace/products/helmet.jpg',
    );
  });

  it.each([
    ['another host', 'https://example.com/image/upload/v1/drill.png'],
    ['a relative path the server sent', '/products/aud-a-helm-01.svg'],
    ['a video', 'https://res.cloudinary.com/demo/video/upload/v1/products/drill.mp4'],
    ['a URL that is already transformed', 'https://res.cloudinary.com/demo/image/upload/c_fill,w_200/v1/drill.png'],
    ['a URL with one plain transformation', 'https://res.cloudinary.com/demo/image/upload/f_auto/v1/drill.png'],
    ['a signed URL', 'https://res.cloudinary.com/demo/image/upload/s--AbC123xy--/v1/drill.png'],
    ['a URL with a query string', 'https://res.cloudinary.com/demo/image/upload/v1/drill.png?x=1'],
    ['plain http', 'http://res.cloudinary.com/demo/image/upload/v1/drill.png'],
  ])('%s is left exactly as it came', (_name, url) => {
    expect(sizedImageUrl(url, 400)).toBe(url);
  });

  it('nothing in, nothing out', () => {
    expect(sizedImageUrl(null, 400)).toBeNull();
    expect(sizedImageUrl(undefined, 400)).toBeUndefined();
    expect(sizedImageUrl('', 400)).toBe('');
  });
});

describe('bucketWidth', () => {
  it('rounds up to a fixed size, and never past the largest', () => {
    expect(bucketWidth(1)).toBe(128);
    expect(bucketWidth(513)).toBe(640);
    expect(bucketWidth(1600)).toBe(1600);
    expect(bucketWidth(5000)).toBe(IMAGE_WIDTH_BUCKETS[IMAGE_WIDTH_BUCKETS.length - 1]);
  });

  it('a width that is not a number asks for the smallest', () => {
    expect(bucketWidth(Number.NaN)).toBe(128);
    expect(bucketWidth(0)).toBe(128);
    expect(bucketWidth(-5)).toBe(128);
  });
});

describe('SizedImage', () => {
  beforeEach(() => {
    mockImages.length = 0;
    jest.spyOn(PixelRatio, 'get').mockReturnValue(3);
  });
  afterEach(() => jest.restoreAllMocks());

  const last = () => mockImages[mockImages.length - 1];

  it('draws the picture at its drawn width times the pixel density', async () => {
    await render(<SizedImage uri={PHOTO} displayWidth={64} />);
    // 64 points at 3x is 192 pixels: the 256 bucket.
    expect(last().uri).toBe(sized(256));
  });

  it('a share of the screen is measured against the screen', async () => {
    await render(<SizedImage uri={PHOTO} screenFraction={0.5} />);
    const expected = bucketWidth(PixelRatio.get() * (Dimensions.get('window').width / 2));
    expect(last().uri).toBe(sized(expected));
  });

  it('when the smaller copy cannot be loaded, the original is shown — once, with no loop', async () => {
    const onError = jest.fn();
    await render(<SizedImage uri={PHOTO} displayWidth={64} onError={onError} />);
    expect(last().uri).toBe(sized(256));

    await act(async () => last().onError?.({ error: 'refused' }));
    expect(last().uri).toBe(PHOTO);
    expect(onError).toHaveBeenCalledTimes(1);

    // The original failing as well is reported, and nothing else is tried.
    const renders = mockImages.length;
    await act(async () => last().onError?.({ error: 'gone' }));
    expect(last().uri).toBe(PHOTO);
    expect(onError).toHaveBeenCalledTimes(2);
    expect(mockImages.length).toBe(renders);
  });

  it('a picture this cannot resize is drawn from its own URL', async () => {
    await render(<SizedImage uri="/products/helmet.svg" displayWidth={64} />);
    expect(last().uri).toBe('/products/helmet.svg');
  });

  it('no picture draws nothing to load', async () => {
    await render(<SizedImage uri={null} displayWidth={64} />);
    expect(last().uri).toBeUndefined();
  });
});
