import { useMemo, useState } from 'react';
import { Animated, type LayoutChangeEvent } from 'react-native';

/**
 * How far up the bar is moved, from 0 (all of it shown) to `-height` (all of
 * it hidden), for a page scrolled by `scrollY`.
 */
export function hideOnScrollOffset(scrollY: Animated.Value, height: number) {
  // iOS lets the page be pulled past its top; that is not scrolling down.
  const scrolled = scrollY.interpolate({
    inputRange: [0, 1],
    outputRange: [0, 1],
    extrapolateLeft: 'clamp',
  });
  // Until the bar has been measured, there is nothing to hide.
  const range = Math.max(height, 1);
  return Animated.diffClamp(scrolled, 0, range).interpolate({
    inputRange: [0, range],
    outputRange: [0, -height],
    extrapolate: 'clamp',
  });
}

/**
 * ==========================================================================
 *  A BAR THAT STEPS ASIDE WHILE YOU SCROLL DOWN — and comes back on the way up
 * ==========================================================================
 *
 * Home's search box sits over the top of the page. Scrolling down slides it
 * up out of sight, so the products get the whole screen; the moment the page
 * is scrolled back up — by any amount, from anywhere — it slides back in,
 * without having to return to the top first. It moves with the finger, not
 * on a timer.
 *
 * Only the most recent movement counts: `diffClamp` keeps a running total of
 * the scroll held between 0 (shown) and the bar's own height (hidden). The
 * scroll is read on the native side, so the bar follows the finger even
 * while JavaScript is busy.
 *
 * The page underneath starts `height` lower (pass it as the page's top
 * padding) so nothing is covered while the bar is shown at the top.
 */
export function useHideOnScroll() {
  // One value for the life of the screen, made once.
  const [scrollY] = useState(() => new Animated.Value(0));
  const [height, setHeight] = useState(0);

  const translateY = useMemo(() => hideOnScrollOffset(scrollY, height), [scrollY, height]);

  const onScroll = useMemo(
    () => Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], { useNativeDriver: true }),
    [scrollY],
  );

  const onLayout = (event: LayoutChangeEvent) => {
    const measured = Math.round(event.nativeEvent.layout.height);
    if (measured !== height) setHeight(measured);
  };

  return { height, translateY, onScroll, onLayout };
}
