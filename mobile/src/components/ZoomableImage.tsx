import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Animated, PanResponder, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { Image } from 'expo-image';
import { ZoomSession, type Transform } from '../lib/zoom';

/**
 * ==========================================================================
 *  A PICTURE THAT CAN BE PINCHED LARGER
 * ==========================================================================
 *
 * The full-screen picture of `ProductGallery`. Two fingers enlarge it (up to
 * four times), one finger moves it about while it is enlarged, and pinching
 * back in — or going to another picture, or closing the viewer — puts it as it
 * was. The website gets this from the browser; this is that, for the app.
 *
 * WHOSE TOUCH IT IS. The picture sits in a pager that swipes sideways between
 * pictures. A touch is the picture's only when it is a pinch (two fingers) or
 * the picture is already enlarged; an ordinary one-finger swipe on a picture at
 * its ordinary size is never claimed, and pages as it always did. While a
 * picture is enlarged the gallery stops the pager (`onZoomChange`), so moving
 * the picture about cannot turn the page by accident.
 *
 * Built on React Native's own `PanResponder` and `Animated`: nothing is added
 * to the app for it. The arithmetic is `lib/zoom.ts`.
 */
export function ZoomableImage({
  uri,
  label,
  active,
  onZoomChange,
  testID,
}: {
  uri: string;
  label: string;
  /** Is this the picture being looked at? One that is not goes back to rest. */
  active: boolean;
  /** Told when the picture becomes enlarged, and when it stops being. */
  onZoomChange?: (zoomed: boolean) => void;
  testID?: string;
}) {
  // Made once, and kept for as long as this picture is on screen.
  const [session] = useState(() => new ZoomSession());
  const [scale] = useState(() => new Animated.Value(1));
  const [x] = useState(() => new Animated.Value(0));
  const [y] = useState(() => new Animated.Value(0));

  // Whoever is listening now — the gallery listens only to the picture in view.
  useEffect(() => {
    session.listen(onZoomChange);
  }, [session, onZoomChange]);

  /** Draw the picture where the arithmetic says it is, and say if "enlarged" changed. */
  const apply = useCallback(
    (next: Transform, settle = false) => {
    if (settle) {
      // The fingers are up: ease to where it ends, rather than jump.
      Animated.parallel([
        Animated.spring(scale, { toValue: next.scale, useNativeDriver: true, bounciness: 0 }),
        Animated.spring(x, { toValue: next.x, useNativeDriver: true, bounciness: 0 }),
        Animated.spring(y, { toValue: next.y, useNativeDriver: true, bounciness: 0 }),
      ]).start();
    } else {
      scale.setValue(next.scale);
      x.setValue(next.x);
      y.setValue(next.y);
    }
    session.announce();
    },
    [scale, session, x, y],
  );

  // Another picture is being looked at, or the viewer has closed: back to rest.
  useEffect(() => {
    if (!active) apply(session.reset());
  }, [active, apply, session]);

  const responder = useMemo(
    () =>
      PanResponder.create({
        // Two fingers down at once is a pinch. One finger is not claimed here…
        onStartShouldSetPanResponder: (event) => event.nativeEvent.touches.length >= 2,
        // …but becomes the picture's once it MOVES, if the picture is enlarged
        // or a second finger has joined it.
        onMoveShouldSetPanResponder: (event) => session.claims(event.nativeEvent.touches),
        onPanResponderGrant: (event, gesture) =>
          apply(session.start(event.nativeEvent.touches, { x: gesture.dx, y: gesture.dy })),
        onPanResponderMove: (event, gesture) =>
          apply(session.move(event.nativeEvent.touches, { x: gesture.dx, y: gesture.dy })),
        onPanResponderRelease: () => apply(session.end(), true),
        onPanResponderTerminate: () => apply(session.end(), true),
        // Once it is the picture's, the pager behind does not take it back.
        onPanResponderTerminationRequest: () => false,
        onShouldBlockNativeResponder: () => true,
      }),
    [apply, session],
  );

  const onLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    session.setFrame({ width, height });
  };

  return (
    // Clipped: an enlarged picture stays in its own page, not over its neighbour's.
    <View style={styles.frame} onLayout={onLayout} testID={testID} {...responder.panHandlers}>
      <Animated.View style={[styles.fill, { transform: [{ translateX: x }, { translateY: y }, { scale }] }]}>
        <Image
          source={{ uri }}
          style={styles.fill}
          contentFit="contain"
          cachePolicy="memory-disk"
          accessibilityLabel={label}
          accessibilityHint="Pinch with two fingers to enlarge"
        />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { flex: 1, overflow: 'hidden' },
  fill: { flex: 1 },
});

export default ZoomableImage;
