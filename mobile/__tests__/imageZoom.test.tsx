import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import {
  AT_REST,
  MAX_SCALE,
  ZoomSession,
  clampOffset,
  clampScale,
  isZoomed,
  touchDistance,
} from '../src/lib/zoom';

/**
 * ==========================================================================
 *  THE FULL-SCREEN PICTURE CAN BE PINCHED LARGER  (CUST-62)
 * ==========================================================================
 *
 * On the website the full-screen picture is a plain image and the browser
 * zooms it (`features/catalog/ImageViewer.jsx`: "Pinching is left to the
 * browser"). The app's viewer could not be zoomed at all.
 *
 * WHAT THESE SHOW, AND WHAT THEY DO NOT.
 *
 *   They show the arithmetic — what a pinch of a given size does to a picture,
 *   how far an enlarged picture may be moved, when it snaps back — and that the
 *   gallery opens, steps, closes, holds its pager still while a picture is
 *   enlarged and puts a picture back to rest when it is left.
 *
 *   They do NOT show that two real fingers on a real phone reach that code.
 *   Touches are the operating system's; there are none here. In the gallery
 *   tests below the picture is a stand-in that REPORTS being enlarged. Whether
 *   a pinch works on Android is a question only a device answers.
 */

const FRAME = { width: 300, height: 400 };
const at = (x: number, y: number) => ({ pageX: x, pageY: y });
/** Two fingers, level, this far apart, centred on the frame. */
const pinch = (apart: number) => [at(150 - apart / 2, 200), at(150 + apart / 2, 200)];
const NO_DRAG = { x: 0, y: 0 };

/* ========================================================================== */

describe('the arithmetic of a pinch', () => {
  it('measures how far apart two fingers are', () => {
    expect(touchDistance([at(0, 0), at(30, 40)])).toBe(50);
    expect(touchDistance([at(10, 10)])).toBe(0);
    expect(touchDistance([])).toBe(0);
  });

  it('never smaller than it is shown, never more than four times', () => {
    expect(clampScale(0.4)).toBe(1);
    expect(clampScale(2.5)).toBe(2.5);
    expect(clampScale(9)).toBe(MAX_SCALE);
    expect(MAX_SCALE).toBe(4);
  });

  it('a hair over its ordinary size is not "enlarged"', () => {
    expect(isZoomed(1)).toBe(false);
    expect(isZoomed(1.01)).toBe(false);
    expect(isZoomed(1.5)).toBe(true);
  });

  it('a picture at its ordinary size cannot be moved at all', () => {
    expect(clampOffset({ x: 80, y: -60 }, 1, FRAME)).toEqual({ x: 0, y: 0 });
  });

  it('an enlarged picture moves until its edge meets the frame’s, and no further', () => {
    // Twice the size: half the frame hangs over each side.
    expect(clampOffset({ x: 500, y: 500 }, 2, FRAME)).toEqual({ x: 150, y: 200 });
    expect(clampOffset({ x: -500, y: -500 }, 2, FRAME)).toEqual({ x: -150, y: -200 });
    expect(clampOffset({ x: 40, y: -70 }, 2, FRAME)).toEqual({ x: 40, y: -70 });
  });
});

describe('one touch, from first finger down to last finger up', () => {
  const session = () => {
    const zoom = new ZoomSession();
    zoom.setFrame(FRAME);
    return zoom;
  };

  it('D — starts at rest', () => {
    const zoom = session();
    expect(zoom.current).toEqual(AT_REST);
    expect(zoom.zoomed).toBe(false);
  });

  it('fingers moving apart to twice the distance make it twice the size', () => {
    const zoom = session();
    zoom.start(pinch(100));
    expect(zoom.move(pinch(200), NO_DRAG).scale).toBeCloseTo(2);
    expect(zoom.zoomed).toBe(true);
  });

  it('it stops at four times however far the fingers go', () => {
    const zoom = session();
    zoom.start(pinch(50));
    expect(zoom.move(pinch(900), NO_DRAG).scale).toBe(4);
  });

  it('pinching in below its ordinary size leaves it at its ordinary size', () => {
    const zoom = session();
    zoom.start(pinch(200));
    expect(zoom.move(pinch(40), NO_DRAG).scale).toBe(1);
    expect(zoom.end()).toEqual(AT_REST);
  });

  it('a second pinch carries on from where the first left it', () => {
    const zoom = session();
    zoom.start(pinch(100));
    zoom.move(pinch(200), NO_DRAG);
    zoom.end();

    zoom.start(pinch(100));
    expect(zoom.move(pinch(150), NO_DRAG).scale).toBeCloseTo(3);
  });

  it('pinching back in returns it to rest when the fingers lift', () => {
    const zoom = session();
    zoom.start(pinch(100));
    zoom.move(pinch(200), NO_DRAG);
    zoom.end();
    expect(zoom.zoomed).toBe(true);

    zoom.start(pinch(200));
    zoom.move(pinch(100), NO_DRAG);
    expect(zoom.end()).toEqual(AT_REST);
    expect(zoom.zoomed).toBe(false);
  });

  it('enlarged, one finger moves it — within its edges', () => {
    const zoom = session();
    zoom.start(pinch(100));
    zoom.move(pinch(200), NO_DRAG);
    zoom.end();

    const finger = [at(150, 200)];
    zoom.start(finger);
    expect(zoom.move(finger, { x: 60, y: -40 })).toEqual({ scale: 2, x: 60, y: -40 });
    // Dragged far past the edge: it stops at the edge.
    expect(zoom.move(finger, { x: 900, y: -900 })).toEqual({ scale: 2, x: 150, y: -200 });
  });

  it('a pinch that becomes a one-finger drag carries on without a jump', () => {
    const zoom = session();
    zoom.start(pinch(100));
    const afterPinch = zoom.move(pinch(200), { x: 10, y: 10 });

    // One finger lifts; the touch has already travelled (10, 10).
    const one = [at(150, 200)];
    const first = zoom.move(one, { x: 10, y: 10 });
    expect(first).toEqual(afterPinch);

    // From here, further travel moves the picture by exactly that much.
    const next = zoom.move(one, { x: 40, y: 30 });
    expect(next.x - first.x).toBeCloseTo(30);
    expect(next.y - first.y).toBeCloseTo(20);
    expect(next.scale).toBe(afterPinch.scale);
  });

  it('whose touch it is: two fingers always, one finger only when enlarged', () => {
    const zoom = session();
    expect(zoom.claims([at(1, 1)])).toBe(false); // an ordinary swipe is the pager's
    expect(zoom.claims(pinch(100))).toBe(true);

    zoom.start(pinch(100));
    zoom.move(pinch(200), NO_DRAG);
    zoom.end();
    expect(zoom.claims([at(1, 1)])).toBe(true);
  });

  it('D / E — reset puts it back to rest, whatever it was', () => {
    const zoom = session();
    zoom.start(pinch(100));
    zoom.move(pinch(300), { x: 50, y: 50 });
    expect(zoom.zoomed).toBe(true);

    expect(zoom.reset()).toEqual(AT_REST);
    expect(zoom.zoomed).toBe(false);
    expect(zoom.claims([at(1, 1)])).toBe(false);
  });

  it('says when it becomes enlarged and when it stops — once each, not per movement', () => {
    const zoom = session();
    const heard: boolean[] = [];
    zoom.listen((zoomed) => heard.push(zoomed));

    zoom.start(pinch(100));
    zoom.announce();
    for (const apart of [150, 200, 250, 300]) {
      zoom.move(pinch(apart), NO_DRAG);
      zoom.announce();
    }
    expect(heard).toEqual([true]);

    zoom.reset();
    zoom.announce();
    zoom.announce();
    expect(heard).toEqual([true, false]);
  });

  it('with no frame measured yet, nothing can be moved off-centre', () => {
    const zoom = new ZoomSession();
    zoom.start(pinch(100));
    expect(zoom.move(pinch(200), { x: 80, y: 80 })).toEqual({ scale: 2, x: 0, y: 0 });
  });
});

/* ========================================================================== *
 * The gallery around it. The picture is a stand-in that says when it is
 * enlarged — see the note at the top about what that does and does not show.
 * ========================================================================== */

interface StandIn {
  uri: string;
  active: boolean;
  onZoomChange?: (zoomed: boolean) => void;
}
const mockPictures: Record<string, StandIn> = {};

jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('react-native-safe-area-context', () => {
  const { View } = jest.requireActual('react-native');
  return { SafeAreaView: View };
});
jest.mock('../src/components/ZoomableImage', () => {
  const { Text } = jest.requireActual('react-native');
  return {
    ZoomableImage: (props: StandIn & { testID?: string }) => {
      mockPictures[props.uri] = props;
      return <Text testID={props.testID}>{props.active ? 'active' : 'resting'}</Text>;
    },
  };
});

/* eslint-disable import/first */
import { ProductGallery } from '../src/components/ProductGallery';
/* eslint-enable import/first */

const IMAGES = [
  { url: 'https://img.example/a.jpg', alt: 'Front' },
  { url: 'https://img.example/b.jpg', alt: 'Side' },
  { url: 'https://img.example/c.jpg', alt: 'Back' },
];

const open = async (index = 0) => {
  await render(<ProductGallery images={IMAGES} name="ProDrill" />);
  await fireEvent.press(screen.getByTestId(`product-image-${index}`));
};
const position = () => screen.getByTestId('image-viewer-position').props.children.join('');
const pager = () => screen.getByTestId('image-viewer-pager');
/** The picture being looked at says it has been enlarged (or is no longer). */
const report = async (url: string, zoomed: boolean) => {
  await act(async () => mockPictures[url].onZoomChange?.(zoomed));
};

beforeEach(() => {
  for (const key of Object.keys(mockPictures)) delete mockPictures[key];
});

describe('the viewer', () => {
  it('A — opens on the picture that was tapped, at its ordinary size', async () => {
    await open(1);

    expect(screen.getByTestId('image-viewer')).toBeTruthy();
    expect(position()).toBe('2 / 3');
    expect(screen.getByTestId('image-viewer-image-1').props.children).toBe('active');
    expect(screen.getByTestId('image-viewer-image-0').props.children).toBe('resting');
    expect(pager().props.scrollEnabled).toBe(true);
  });

  it('B — next and previous step through the pictures, wrapping at the ends', async () => {
    await open(0);

    await fireEvent.press(screen.getByTestId('image-viewer-next'));
    expect(position()).toBe('2 / 3');
    await fireEvent.press(screen.getByTestId('image-viewer-previous'));
    await fireEvent.press(screen.getByTestId('image-viewer-previous'));
    expect(position()).toBe('3 / 3');
    await fireEvent.press(screen.getByTestId('image-viewer-next'));
    expect(position()).toBe('1 / 3');
  });

  it('C — close closes it', async () => {
    await open(0);
    expect(screen.getByLabelText('Close full-screen view')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('image-viewer-close'));
    expect(screen.queryByTestId('image-viewer')).toBeNull();
  });

  it('only the picture being looked at is told about — and listens for — zoom', async () => {
    await open(1);

    expect(mockPictures[IMAGES[1].url].active).toBe(true);
    expect(typeof mockPictures[IMAGES[1].url].onZoomChange).toBe('function');
    expect(mockPictures[IMAGES[0].url].active).toBe(false);
    expect(mockPictures[IMAGES[0].url].onZoomChange).toBeUndefined();
  });

  it('while a picture is enlarged the pager holds still; back at rest it swipes again', async () => {
    await open(0);

    await report(IMAGES[0].url, true);
    expect(pager().props.scrollEnabled).toBe(false);

    await report(IMAGES[0].url, false);
    expect(pager().props.scrollEnabled).toBe(true);
  });

  it('E — stepping from an enlarged picture frees the pager and rests the picture left behind', async () => {
    await open(0);
    await report(IMAGES[0].url, true);

    // The arrows still work while a picture is enlarged.
    await fireEvent.press(screen.getByTestId('image-viewer-next'));

    expect(position()).toBe('2 / 3');
    expect(pager().props.scrollEnabled).toBe(true);
    // No longer `active`: `ZoomableImage` puts a picture that is not active back to rest.
    expect(mockPictures[IMAGES[0].url].active).toBe(false);
    expect(mockPictures[IMAGES[1].url].active).toBe(true);
  });

  it('D — closing while enlarged, then opening again, starts at the ordinary size', async () => {
    await open(0);
    await report(IMAGES[0].url, true);

    await fireEvent.press(screen.getByTestId('image-viewer-close'));
    await fireEvent.press(screen.getByTestId('product-image-0'));

    expect(pager().props.scrollEnabled).toBe(true);
    expect(mockPictures[IMAGES[0].url].active).toBe(true);
  });

  it('a product with one picture has no arrows, and can still be opened and closed', async () => {
    await render(<ProductGallery images={[IMAGES[0]]} name="ProDrill" />);
    await fireEvent.press(screen.getByTestId('product-image-0'));

    expect(screen.queryByTestId('image-viewer-next')).toBeNull();
    expect(screen.getByTestId('image-viewer-image-0').props.children).toBe('active');
    await fireEvent.press(screen.getByTestId('image-viewer-close'));
    expect(screen.queryByTestId('image-viewer')).toBeNull();
  });
});

describe('F — nothing was added to the app for it', () => {
  it('the zoom code uses React Native’s own touch and animation, and expo-image', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs') as typeof import('fs');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require('path') as typeof import('path');
    const read = (file: string) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

    const imports = (source: string) =>
      [...source.matchAll(/from '([^'.][^']*)'/g)].map((match) => match[1]).sort();

    expect(imports(read('src/components/ZoomableImage.tsx'))).toEqual(['expo-image', 'react', 'react-native']);
    expect(imports(read('src/lib/zoom.ts'))).toEqual([]);

    const declared = JSON.parse(read('package.json')).dependencies as Record<string, string>;
    expect(declared['expo-image']).toBeDefined();
    expect(declared['react-native']).toBeDefined();
  });
});
