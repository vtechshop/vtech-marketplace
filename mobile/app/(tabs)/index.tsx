import React, { useCallback } from 'react';
import { Animated, RefreshControl, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useRouter } from 'expo-router';
import {
  useFacets,
  useHome,
  useReportAdEvent,
  useSponsored,
  useSponsoredImpressions,
} from '../../src/features/catalog/useCatalog';
import { HomeSearchBar } from '../../src/components/HomeSearchBar';
import { ProductCard } from '../../src/components/ProductCard';
import { SponsoredSpaceArea } from '../../src/components/SponsoredSpaceArea';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  Chip,
  EmptyState,
  Row,
  SectionHeader,
  Skeleton,
  colors,
  radius,
  spacing,
} from '../../src/ui';
import { HomeBanners } from '../../src/components/HomeBanners';
import { useTabBarClearance } from '../../src/components/floatingTabBar';
import { useHideOnScroll } from '../../src/components/hideOnScroll';
import { useStorefrontBanners } from '../../src/features/banners/useBanners';
import { useFeatureOn } from '../../src/features/platform/usePlatformFeatures';
import { ApiError } from '../../src/api/client';
import type { ProductDTO } from '../../src/api/types';

/**
 * ==========================================================================
 *  HOME — the storefront, as the website has it
 * ==========================================================================
 *
 * The same page as `client/src/pages/Home.jsx`, in the same order, from the
 * same reads — `/catalog/home`, `/catalog/search/facets` and `/ads/sponsored`:
 *
 *   the opening        what this is, and the way into the whole catalogue
 *   sponsored          paid placements, marked as such, in a block of their own
 *   today's deals      below their usual price
 *   new arrivals       the most recently published
 *   shop by brand      brands with products here now, and how many
 *   how it works       the two things the marketplace promises
 *
 * NOTHING HERE IS THE APP'S OPINION. Which products are deals, how many a
 * category holds and which brands exist are the server's answers; an empty
 * category is left out because the server counted nothing in it, exactly as on
 * the website.
 *
 * WHAT IS ADAPTED FOR A PHONE: the wide page's four columns of products are
 * two, and "View all" leads to the Search screen already sorted or filtered —
 * the catalogue page of this app. The search box sits OVER the top of the page:
 * it slides away while scrolling down and comes back on any scroll up. The website's "Shop by category" row is not on
 * this Home, by the owner's choice: categories are on the Search tab, as chips
 * and in its filters.
 *
 * SPONSORED STAYS APART. It has its own request, its own section and its own
 * label, and is never mixed into the deals or the arrivals below it.
 */

const PAGE_PADDING = spacing.lg;
const GRID_GAP = spacing.md;

/** Two to a row; the cards in a row stand as tall as each other. */
function Grid({ children }: { children: React.ReactNode }) {
  return <View style={styles.grid}>{children}</View>;
}

/** The storefront while it loads: its own shape, so nothing jumps when it lands. */
function HomeSkeleton({ cardWidth }: { cardWidth: number }) {
  return (
    <View style={{ padding: PAGE_PADDING, gap: spacing.xl }} accessibilityLabel="Loading the storefront">
      <Skeleton height={Math.round(cardWidth * 0.66)} rounded={radius.lg} />
      <Skeleton width={180} height={24} />
      <Grid>
        {[0, 1, 2, 3].map((key) => (
          <View key={key} style={{ width: cardWidth, gap: spacing.sm }}>
            <Skeleton height={cardWidth} rounded={radius.lg} />
            <Skeleton width="50%" height={12} />
            <Skeleton height={16} />
            <Skeleton width="60%" height={20} />
          </View>
        ))}
      </Grid>
    </View>
  );
}

function Assurance({ title, text }: { title: string; text: string }) {
  return (
    <Card style={{ gap: spacing.xs }}>
      <AppText variant="bodyStrong">{title}</AppText>
      <AppText variant="small" color={colors.muted}>
        {text}
      </AppText>
    </Card>
  );
}

export default function HomeScreen() {
  const router = useRouter();
  // SaaS S4b. The store directory, only while `stores` AND `storeDirectory` are on.
  const storesOn = useFeatureOn('stores');
  const directoryOn = useFeatureOn('storeDirectory');
  const { width } = useWindowDimensions();

  /**
   * Products sit two to a row, as the storefront shows them on a phone.
   *
   * The width is worked out rather than given as a percentage: a percentage
   * cannot account for the gap between the two, and "48%" either leaves a
   * ragged gutter or wraps the second card onto its own row. Floored, so a
   * fractional width can never add up to more than the row.
   */
  const cardWidth = Math.floor((width - PAGE_PADDING * 2 - GRID_GAP) / 2);
  // The page scrolls under the floating tab bar; its foot ends above it.
  const tabBarClearance = useTabBarClearance();
  // The search box over the top of the page: out of the way going down, back going up.
  const searchBar = useHideOnScroll();

  const home = useHome();
  const sponsored = useSponsored();
  // No filters: the brands across the whole storefront, with their counts.
  const facets = useFacets();
  // The administrator's Home banners — the website's list, from the same endpoint.
  const banners = useStorefrontBanners();

  // Each ad shown is reported once; a tap on one is reported as a click.
  useSponsoredImpressions(sponsored.data?.sponsored);
  const { mutate: reportAdEvent } = useReportAdEvent();

  const onRefresh = useCallback(() => {
    void home.refetch();
    void sponsored.refetch();
    void facets.refetch();
    void banners.refetch();
  }, [home, sponsored, facets, banners]);

  if (home.isPending) {
    return (
      <ScrollView
        style={styles.page}
        contentContainerStyle={{ paddingBottom: tabBarClearance }}
        keyboardShouldPersistTaps="handled"
      >
        {/* Searching does not wait for the storefront to load. */}
        <HomeSearchBar />
        <HomeSkeleton cardWidth={cardWidth} />
      </ScrollView>
    );
  }

  // Every press is a new visit: the catalogue shows what THIS button names,
  // whatever was searched or filtered there since the last time.
  const toCatalogue = (params: Record<string, string> = {}) =>
    router.push({ pathname: '/(tabs)/search', params: { ...params, visit: String(Date.now()) } });

  const products = (items: ProductDTO[]) => (
    <Grid>
      {items.map((product) => (
        <View key={product.id} style={{ width: cardWidth }}>
          <ProductCard product={product} />
        </View>
      ))}
    </Grid>
  );

  const error = home.isError ? (home.error as ApiError) : null;
  const total = home.data?.totalPublished ?? 0;
  const deals = home.data?.deals ?? [];
  const arrivals = home.data?.newArrivals ?? [];
  const placements = sponsored.data?.sponsored ?? [];
  const brands = facets.data?.brands ?? [];

  return (
    <View style={styles.frame}>
      <Animated.ScrollView
        style={styles.page}
        // Starts below the search box, which sits over the top of the page.
        contentContainerStyle={{ paddingTop: searchBar.height, paddingBottom: tabBarClearance + spacing.lg }}
        onScroll={searchBar.onScroll}
        scrollEventThrottle={16}
        refreshControl={
          <RefreshControl
            refreshing={home.isRefetching}
            onRefresh={onRefresh}
            tintColor={colors.primary}
            progressViewOffset={searchBar.height}
          />
        }
        testID="home"
      >
        {/* ------------------------------------------------------------ the banners */}
        {/* The administrator's Home banners, as on the website: the artwork first, edge to edge. */}
        <View style={styles.banners}>
          <HomeBanners query={banners} inset={0} />
        </View>

        <View style={styles.sections}>
          {error ? (
            <Alert tone="danger" title="Could not load the storefront" testID="home-error">
              <AppText variant="small" color={colors.inkSoft}>
                {error.message}
              </AppText>
              {error.isRetryable ? (
                <View style={{ marginTop: spacing.sm }}>
                  <Button title="Try again" variant="secondary" fullWidth={false} onPress={() => void home.refetch()} />
                </View>
              ) : null}
            </Alert>
          ) : null}

          {!error && total === 0 && arrivals.length === 0 ? (
            <EmptyState
              title="No products published yet"
              description="Once sellers publish and admins approve their listings, they appear here."
            />
          ) : null}

          {/*
            The Home sponsored space — a seller won this exact space for this
            exact month at auction. It draws nothing at all when the month did not
            sell, and it never touches the sections beneath it.
          */}
          <SponsoredSpaceArea placement="HOME" />

          {/* ---------------------------------------------------------- sponsored */}
          {placements.length > 0 ? (
            <View style={styles.sponsored}>
              <Row justify="space-between">
                <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }}>
                  Sponsored
                </AppText>
                <Badge label="Ad" tone="sponsored" />
              </Row>
              <AppText variant="caption" color={colors.muted}>
                Paid placement by the seller. It does not affect what is shown below.
              </AppText>
              <Grid>
                {placements.map((placement) => (
                  <View key={placement.placement.placementId} style={{ width: cardWidth - spacing.md }}>
                    <ProductCard
                      product={placement.product}
                      sponsored
                      onPress={() => {
                        reportAdEvent({ placement: placement.placement, type: 'CLICK' });
                        router.push(`/product/${placement.product.id}`);
                      }}
                    />
                  </View>
                ))}
              </Grid>
            </View>
          ) : null}

          {/* ------------------------------------------------------- today's deals */}
          {deals.length > 0 ? (
            <View style={styles.section}>
              <SectionHeader
                title="Today's deals"
                description="Everything here is below its usual price."
                actionLabel="View all"
                onAction={() => toCatalogue({ sort: 'discount' })}
                testID="home-deals-all"
              />
              {products(deals)}
            </View>
          ) : null}

          {/* -------------------------------------------------------- new arrivals */}
          {arrivals.length > 0 ? (
            <View style={styles.section}>
              <SectionHeader
                title="New arrivals"
                description="The most recently published products."
                actionLabel="View all"
                onAction={() => toCatalogue({ sort: 'newest' })}
                testID="home-arrivals-all"
              />
              {products(arrivals)}
            </View>
          ) : null}

          {/* ------------------------------------------------- stores (S4b) */}
          {storesOn && directoryOn ? (
            <View style={styles.section}>
              <SectionHeader
                title="Stores"
                description="Shop straight from a seller's own store."
                actionLabel="Browse"
                onAction={() => router.push('/stores' as never)}
                testID="home-stores-all"
              />
            </View>
          ) : null}

          {/* ------------------------------------------------------- shop by brand */}
          {brands.length > 0 ? (
            <View style={styles.section}>
              <SectionHeader
                title="Shop by brand"
                description="Brands with products in the storefront right now."
              />
              <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
                {brands.map((brand) => (
                  <Chip
                    key={brand.name}
                    label={`${brand.name} · ${brand.count}`}
                    accessibilityLabel={`Browse ${brand.name}, ${brand.count} ${brand.count === 1 ? 'product' : 'products'}`}
                    onPress={() => toCatalogue({ brand: brand.name })}
                    testID={`home-brand-${brand.name}`}
                  />
                ))}
              </Row>
            </View>
          ) : null}

          {/* -------------------------------------------------------- how it works */}
          <View style={{ gap: spacing.md }} accessibilityLabel="How this marketplace works">
            <Assurance
              title="Listings are reviewed"
              text="A product appears here only after the platform has approved it."
            />
            <Assurance
              title="The full price, before you pay"
              text="Tax and delivery are itemised on the product page and at checkout."
            />
          </View>
        </View>
      </Animated.ScrollView>

      {/* -------------------------------------------------------------- search */}
      {/*
        The website's header search, at the top of Home — drawn AFTER the page so
        it sits over it. Scrolling down slides it away; scrolling up, from
        anywhere, brings it back (components/hideOnScroll.ts).
      */}
      <Animated.View
        onLayout={searchBar.onLayout}
        style={[styles.searchOverlay, { transform: [{ translateY: searchBar.translateY }] }]}
        testID="home-search-overlay"
      >
        <HomeSearchBar />
      </Animated.View>

    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  // Clips the search box as it slides up, so it goes under the header, not over it.
  frame: { flex: 1, overflow: 'hidden', backgroundColor: colors.background },
  searchOverlay: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 1, elevation: 2 },
  banners: { paddingTop: spacing.md },
  sections: { padding: PAGE_PADDING, gap: spacing.xxl },
  section: { gap: spacing.md },
  grid: { flexDirection: 'row', flexWrap: 'wrap', columnGap: GRID_GAP, rowGap: GRID_GAP },
  sponsored: {
    backgroundColor: colors.surfaceSunken,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    padding: spacing.md,
    gap: spacing.sm,
  },
});
