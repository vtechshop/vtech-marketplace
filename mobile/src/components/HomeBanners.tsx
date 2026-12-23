import React, { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  FlatList,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { SizedImage } from './SizedImage';
import { useRouter } from 'expo-router';
import type { UseQueryResult } from '@tanstack/react-query';
import { Skeleton, colors, radius, spacing } from '../ui';
import type { BannerChannel, StorefrontBanner } from '../features/banners/useBanners';

/**
 * ==========================================================================
 *  THE HOME BANNERS — the administrator's artwork, first on a Home
 * ==========================================================================
 *
 * The website's `HomeBanners`, for a phone, from the same lists: the retail
 * Home's (B2C) or the Wholesale Home's (B2B), never both. The image is the
 * banner: edge to edge (the Homes pass no inset), whole, at its own proportions — `contain`, never
 * stretched or cut to a frame — and the carousel is as tall as the banner on
 * screen, so a shorter banner leaves no empty space under it.
 *
 * Several banners move on by themselves every AUTO_ADVANCE_MS, looping back to
 * the first, for as long as the carousel is on screen — the website's rule. A
 * swipe (a page at a time) or a dot moves it at once and starts the interval
 * again from there; it holds still while a finger is dragging it, and never
 * moves by itself for someone who has asked the phone to reduce motion. One
 * banner never moves. A banner that links a product opens it — the retail
 * product page, or the wholesale one from the Wholesale Home.
 *
 * No banners, or none could be loaded: nothing at all. The rest of the Home is
 * complete without them and reports its own errors.
 */

/** No banner is drawn taller than it is wide, however the artwork is shaped. */
const TALLEST = 1;

/** How long each banner stays before the carousel moves on — the website's interval. */
export const AUTO_ADVANCE_MS = 5000;

export function HomeBanners({
  query,
  inset,
  channel = 'B2C',
}: {
  query: UseQueryResult<StorefrontBanner[]>;
  inset: number;
  channel?: BannerChannel;
}) {
  const router = useRouter();
  const { width: screenWidth } = useWindowDimensions();
  const list = useRef<FlatList<StorefrontBanner>>(null);
  const [current, setCurrent] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [restarts, setRestarts] = useState(0);
  const [reduceMotion, setReduceMotion] = useState(false);

  const width = screenWidth - inset * 2;
  const banners = query.data ?? [];
  const count = banners.length;
  // A shorter list (the administrator removed one) never leaves the dots past the end.
  const index = Math.min(current, Math.max(count - 1, 0));

  // The phone's "reduce motion" setting, followed while the carousel is on screen.
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled?.()
      .then((enabled) => alive && setReduceMotion(Boolean(enabled)))
      .catch(() => {});
    const subscription = AccessibilityInfo.addEventListener?.('reduceMotionChanged', (enabled) =>
      setReduceMotion(Boolean(enabled)),
    );
    return () => {
      alive = false;
      subscription?.remove?.();
    };
  }, []);

  /**
   * AUTO-ROTATION — one timer at a time, for the banner on screen. Keyed to the
   * banner and to every manual move (`restarts`), so a swipe or a dot always
   * leaves a full interval before the next automatic step; cleared on every
   * change and when the carousel goes away.
   */
  const rotates = count > 1 && !reduceMotion && !query.isError;
  useEffect(() => {
    if (!rotates || dragging) return undefined;
    const timer = setTimeout(() => {
      const next = index >= count - 1 ? 0 : index + 1;
      list.current?.scrollToOffset({ offset: next * width, animated: true });
      setCurrent(next);
    }, AUTO_ADVANCE_MS);
    return () => clearTimeout(timer);
  }, [rotates, dragging, index, count, width, restarts]);

  if (query.isPending) {
    return (
      <View style={{ paddingHorizontal: inset }}>
        <Skeleton height={Math.round(width / 3)} rounded={radius.lg} />
      </View>
    );
  }
  if (query.isError || count === 0) return null;

  // Each banner's own height at this width; the carousel takes the one on screen.
  const heights = banners.map((banner) => {
    const ratio = banner.width && banner.height ? banner.height / banner.width : 1 / 3;
    return Math.round(width * Math.min(ratio, TALLEST));
  });
  const height = heights[index] ?? heights[0];

  /** A person moved it: there, and the next automatic step waits a full interval. */
  const onSettle = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    setDragging(false);
    setCurrent(Math.round(event.nativeEvent.contentOffset.x / width));
    setRestarts((n) => n + 1);
  };

  const show = (to: number) => {
    list.current?.scrollToOffset({ offset: to * width, animated: true });
    setCurrent(to);
    setRestarts((n) => n + 1);
  };

  const productPath = (id: string) => (channel === 'B2B' ? `/b2b/product/${id}` : `/product/${id}`);

  return (
    <View style={{ gap: spacing.sm }} testID="home-banners" accessibilityLabel="Featured on the storefront">
      <FlatList
        ref={list}
        data={banners}
        keyExtractor={(banner) => banner.id}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onScrollBeginDrag={() => setDragging(true)}
        onScrollEndDrag={() => setDragging(false)}
        onMomentumScrollEnd={onSettle}
        snapToInterval={width}
        decelerationRate="fast"
        style={{ marginHorizontal: inset, height }}
        contentContainerStyle={styles.track}
        getItemLayout={(_, at) => ({ length: width, offset: width * at, index: at })}
        testID="home-banners-list"
        renderItem={({ item: banner, index: at }) => {
          const own = heights[at];
          const image = (
            <SizedImage
              uri={banner.imageUrl}
              displayWidth={width}
              style={{ width, height: own }}
              contentFit="contain"
              transition={150}
              cachePolicy="memory-disk"
              accessible={false}
            />
          );
          const label = count > 1 ? `${banner.altText}, banner ${at + 1} of ${count}` : banner.altText;
          return (
            <View style={[styles.slide, { width, height: own }]} testID={`home-banner-${banner.id}`}>
              {banner.productId ? (
                <Pressable
                  onPress={() => router.push(productPath(banner.productId as string) as never)}
                  accessibilityRole="link"
                  accessibilityLabel={label}
                  accessibilityHint="Opens the product"
                  testID={`home-banner-${banner.id}-link`}
                >
                  {image}
                </Pressable>
              ) : (
                <View accessible accessibilityRole="image" accessibilityLabel={label}>
                  {image}
                </View>
              )}
            </View>
          );
        }}
      />

      {count > 1 ? (
        <View style={styles.dots} testID="home-banners-dots">
          {banners.map((banner, dot) => (
            <Pressable
              key={banner.id}
              onPress={() => show(dot)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={`Show banner ${dot + 1} of ${count}`}
              accessibilityState={{ selected: dot === index }}
              style={[styles.dot, dot === index && styles.dotCurrent]}
              testID={`home-banner-dot-${dot}`}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // Each slide keeps its own height; the list is as tall as the one on screen.
  track: { alignItems: 'flex-start' },
  // Square edges: the banner runs edge to edge, as on the website.
  slide: {
    overflow: 'hidden',
    backgroundColor: colors.surfaceSunken,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dots: { flexDirection: 'row', justifyContent: 'center', gap: spacing.sm },
  dot: { width: 8, height: 8, borderRadius: radius.pill, backgroundColor: colors.borderStrong },
  dotCurrent: { width: 24, backgroundColor: colors.primary },
});
