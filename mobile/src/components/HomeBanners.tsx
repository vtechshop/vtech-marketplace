import React, { useRef, useState } from 'react';
import {
  FlatList,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import type { UseQueryResult } from '@tanstack/react-query';
import { Skeleton, colors, radius, spacing } from '../ui';
import type { StorefrontBanner } from '../features/banners/useBanners';

/**
 * ==========================================================================
 *  THE HOME BANNERS — the administrator's artwork, first on the retail Home
 * ==========================================================================
 *
 * The website's `HomeBanners`, for a phone, from the same list. The image is
 * the banner: full width, whole, at its own proportions — `contain`, never
 * stretched or cut to a frame. Several banners swipe sideways, a page at a
 * time, with dots under them; nothing moves on its own. A banner that links a
 * product opens it; one that does not is a picture.
 *
 * No banners, or none could be loaded: nothing at all. The rest of Home is
 * complete without them and reports its own errors.
 */

/** No banner is drawn taller than it is wide, however the artwork is shaped. */
const TALLEST = 1;

export function HomeBanners({ query, inset }: { query: UseQueryResult<StorefrontBanner[]>; inset: number }) {
  const router = useRouter();
  const { width: screenWidth } = useWindowDimensions();
  const list = useRef<FlatList<StorefrontBanner>>(null);
  const [current, setCurrent] = useState(0);

  const width = screenWidth - inset * 2;
  const banners = query.data ?? [];
  const count = banners.length;
  // A shorter list (the administrator removed one) never leaves the dots past the end.
  const index = Math.min(current, Math.max(count - 1, 0));

  if (query.isPending) {
    return (
      <View style={{ paddingHorizontal: inset }}>
        <Skeleton height={Math.round(width / 3)} rounded={radius.lg} />
      </View>
    );
  }
  if (query.isError || count === 0) return null;

  // One height for the row: the tallest banner's, so every one is shown whole.
  const height = Math.round(
    Math.max(
      ...banners.map((banner) => {
        const ratio = banner.width && banner.height ? banner.height / banner.width : 1 / 3;
        return width * Math.min(ratio, TALLEST);
      }),
    ),
  );

  const onSettle = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    setCurrent(Math.round(event.nativeEvent.contentOffset.x / width));
  };

  const show = (to: number) => {
    list.current?.scrollToOffset({ offset: to * width, animated: true });
    setCurrent(to);
  };

  return (
    <View style={{ gap: spacing.sm }} testID="home-banners" accessibilityLabel="Featured on the storefront">
      <FlatList
        ref={list}
        data={banners}
        keyExtractor={(banner) => banner.id}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onMomentumScrollEnd={onSettle}
        snapToInterval={width}
        decelerationRate="fast"
        style={{ marginHorizontal: inset }}
        getItemLayout={(_, at) => ({ length: width, offset: width * at, index: at })}
        testID="home-banners-list"
        renderItem={({ item: banner, index: at }) => {
          const image = (
            <Image
              source={{ uri: banner.imageUrl }}
              style={{ width, height }}
              contentFit="contain"
              transition={150}
              cachePolicy="memory-disk"
              accessible={false}
            />
          );
          const label = count > 1 ? `${banner.altText}, banner ${at + 1} of ${count}` : banner.altText;
          return (
            <View style={[styles.slide, { width, height }]} testID={`home-banner-${banner.id}`}>
              {banner.productId ? (
                <Pressable
                  onPress={() => router.push(`/product/${banner.productId}`)}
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
  slide: {
    borderRadius: radius.lg,
    overflow: 'hidden',
    backgroundColor: colors.surfaceSunken,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dots: { flexDirection: 'row', justifyContent: 'center', gap: spacing.sm },
  dot: { width: 8, height: 8, borderRadius: radius.pill, backgroundColor: colors.borderStrong },
  dotCurrent: { width: 24, backgroundColor: colors.primary },
});
