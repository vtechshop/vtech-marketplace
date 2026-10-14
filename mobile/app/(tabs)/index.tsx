import React, { useCallback } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useRouter } from 'expo-router';
import {
  useCategories,
  useFacets,
  useHome,
  useReportAdEvent,
  useSponsored,
  useSponsoredImpressions,
} from '../../src/features/catalog/useCatalog';
import { CategoryStrip } from '../../src/components/CategoryStrip';
import { HomeSearchBar } from '../../src/components/HomeSearchBar';
import { ProductCard } from '../../src/components/ProductCard';
import { ShoppingModeEntry } from '../../src/components/ShoppingModeEntry';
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
import { pickShowcase, shoppableCategories } from '../../src/features/catalog/storefront';
import { ApiError } from '../../src/api/client';
import type { ProductDTO } from '../../src/api/types';

/**
 * ==========================================================================
 *  HOME — the storefront, as the website has it
 * ==========================================================================
 *
 * The same page as `client/src/pages/Home.jsx`, in the same order, from the
 * same four reads — `/catalog/home`, `/catalog/categories/tree`,
 * `/catalog/search/facets` and `/ads/sponsored`:
 *
 *   the opening        what this is, and the way into the whole catalogue
 *   sponsored          paid placements, marked as such, in a block of their own
 *   shop by category   every category with something in it, and how many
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
 * two, its row of category tiles is two to a row, and "View all" leads to the
 * Search tab already sorted or filtered — the catalogue page of this app.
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
      <View style={{ gap: spacing.sm }}>
        <Skeleton width={140} height={12} />
        <Skeleton height={30} />
        <Skeleton width="80%" height={30} />
        <Skeleton height={48} rounded={radius.md} style={{ marginTop: spacing.sm }} />
      </View>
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

  const home = useHome();
  const sponsored = useSponsored();
  const categories = useCategories();
  // No filters: the brands across the whole storefront, with their counts.
  const facets = useFacets();

  // Each ad shown is reported once; a tap on one is reported as a click.
  useSponsoredImpressions(sponsored.data?.sponsored);
  const { mutate: reportAdEvent } = useReportAdEvent();

  const onRefresh = useCallback(() => {
    void home.refetch();
    void sponsored.refetch();
    void categories.refetch();
    void facets.refetch();
  }, [home, sponsored, categories, facets]);

  if (home.isPending) {
    return (
      <ScrollView style={styles.page} keyboardShouldPersistTaps="handled">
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
  // The website's rule, the server's counts: every category with something in
  // it, and one whose count was not sent is kept — "not counted" is not "empty".
  const shelves = shoppableCategories(categories.data?.categories);
  // "On the storefront now": two of the storefront's own products, where a
  // visitor sees them first. The website's selection, from data already loaded.
  const showcase = pickShowcase(deals, arrivals);
  const brands = facets.data?.brands ?? [];

  return (
    <ScrollView
      style={styles.page}
      contentContainerStyle={{ paddingBottom: spacing.xxl }}
      refreshControl={<RefreshControl refreshing={home.isRefetching} onRefresh={onRefresh} tintColor={colors.primary} />}
      testID="home"
    >
      {/* -------------------------------------------------------------- search */}
      {/* The website's header search, first thing under the header. */}
      <HomeSearchBar />

      {/* "Shopping: Retail | Wholesale" — the website's switch, for a signed-in account. */}
      <ShoppingModeEntry />

      {/* ---------------------------------------------------- shop by category */}
      {/*
        The website's phone layout: one row that scrolls sideways, near the top,
        so the shelves are in reach before any scrolling down.
      */}
      {shelves.length > 0 ? (
        <View style={styles.shelves}>
          <SectionHeader
            title="Shop by category"
            description="Every category with something in it right now."
          />
          <CategoryStrip
            categories={shelves}
            onSelect={(category) => toCatalogue({ category: category.id, categoryName: category.name })}
          />
        </View>
      ) : null}

      {/* ------------------------------------------------------------ the opening */}
      {/*
        The website's hero, at a phone's size: the same words, a smaller
        headline, and — as on the website — the storefront's own products
        beside it, so there is something to buy on the first screen.
      */}
      <View style={styles.hero}>
        <Row gap={spacing.sm}>
          <View style={styles.rule} />
          <AppText variant="overline" color={colors.primaryPressed} style={{ textTransform: 'uppercase' }}>
            Shop the storefront
          </AppText>
        </Row>
        <AppText variant="title" accessibilityRole="header">
          Find it, add it to your cart, and it’s on its way
        </AppText>
        <AppText variant="caption" color={colors.inkSoft}>
          Approved listings from sellers on Marketplace, with today’s deals, the newest arrivals and
          every category — and tax and delivery shown before you pay.
        </AppText>
        {total > 0 ? (
          <Button
            title={`Browse all ${total} products  →`}
            size="sm"
            onPress={() => toCatalogue()}
            testID="home-browse-all"
          />
        ) : null}

        {showcase.length > 0 ? (
          <View style={styles.showcase} testID="home-showcase">
            <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }} accessibilityRole="header">
              On the storefront now
            </AppText>
            {products(showcase)}
          </View>
        ) : null}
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
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  // The first of the white shopping area, under the brand's header.
  hero: {
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    padding: PAGE_PADDING,
    paddingTop: spacing.lg,
    paddingBottom: spacing.lg,
    gap: spacing.sm,
  },
  rule: { width: 20, height: 2, backgroundColor: colors.primary },
  sections: { padding: PAGE_PADDING, gap: spacing.xxl },
  section: { gap: spacing.md },
  grid: { flexDirection: 'row', flexWrap: 'wrap', columnGap: GRID_GAP, rowGap: spacing.lg },
  sponsored: {
    backgroundColor: colors.surfaceSunken,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    padding: spacing.md,
    gap: spacing.sm,
  },
  // The category row: white, under the search bar, above the hero.
  shelves: {
    backgroundColor: colors.surface,
    paddingHorizontal: PAGE_PADDING,
    paddingTop: spacing.sm,
    paddingBottom: spacing.lg,
    gap: spacing.md,
    overflow: 'hidden',
  },
  showcase: { gap: spacing.sm, marginTop: spacing.sm },
});
