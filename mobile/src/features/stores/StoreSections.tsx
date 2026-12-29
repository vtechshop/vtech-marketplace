import React, { createContext, useContext, useState } from 'react';
import { Linking, Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { useRouter } from 'expo-router';
import { ProductCard } from '../../components/ProductCard';
import { SizedImage } from '../../components/SizedImage';
import type { ProductDTO } from '../../api/types';
import { AppText, colors, spacing } from '../../ui';
import { brandButton, useStoreLook } from './storeTheme';
import { inlineParts, parseBlocks, trustBadgeText, type ResolvedLink } from './sectionCatalog';
import type { RenderedSection } from './usePublicStore';

/**
 * ==========================================================================
 *  A STORE'S HOME PAGE SECTIONS (SaaS S6b) — the website's StoreSections.jsx
 * ==========================================================================
 *
 * Draws the sections the server sent (`store.sections`, already checked and
 * resolved: products on sale only, links to the store's own pages, pictures
 * from its own records, trust badges worded from real data). Nothing here
 * decides what to show; it only draws.
 *
 * Text is text: a "Text" section's bold, italic and lists are parsed the
 * website's way (`parseBlocks`, `inlineParts`) and drawn as Text — nothing is
 * ever interpreted as markup or a link.
 *
 * Inside a store screen, so in the store's theme (`useStoreLook`); product
 * cards are the shared ProductCard, which takes the same theme.
 *
 * `preview` (the owner's draft preview): links do nothing, and product cards
 * open the marketplace's product page, since the store may not be open yet.
 */

const PreviewContext = createContext(false);
const GAP = spacing.md;

export function StoreSections({
  sections,
  slug,
  onQuickView,
  preview = false,
  width,
}: {
  sections: RenderedSection[] | null | undefined;
  slug: string;
  onQuickView?: (product: ProductDTO, handle?: string) => void;
  preview?: boolean;
  /** The width the sections are drawn in (the screen less its padding). */
  width: number;
}) {
  if (!sections?.length) return null;
  return (
    <PreviewContext.Provider value={preview}>
      <View style={{ gap: spacing.xl }} testID="store-sections">
        {sections.map((section) => (
          <View key={section.id} testID={`store-section-${section.type}`}>
            <Section section={section} slug={slug} onQuickView={onQuickView} width={width} />
          </View>
        ))}
      </View>
    </PreviewContext.Provider>
  );
}

type SectionProps = {
  section: RenderedSection;
  slug: string;
  onQuickView?: (product: ProductDTO, handle?: string) => void;
  width: number;
};

function Section({ section, slug, onQuickView, width }: SectionProps) {
  switch (section.type) {
    case 'hero':
      return <Hero section={section} />;
    case 'featuredCollection':
      return (
        <ProductsSection
          title={section.title}
          description={section.description}
          products={section.products}
          handles={section.handles}
          carousel={section.layout === 'carousel'}
          slug={slug}
          onQuickView={onQuickView}
          width={width}
          viewAll={section.collection ?? null}
        />
      );
    case 'productGrid':
      return (
        <ProductsSection
          title={section.title}
          products={section.products}
          handles={section.handles}
          slug={slug}
          onQuickView={onQuickView}
          width={width}
        />
      );
    case 'imageWithText':
      return (
        <View style={{ gap: spacing.md }}>
          <Picture image={section.image} aspectRatio={4 / 3} />
          <SectionTitle>{section.heading}</SectionTitle>
          {section.body ? (
            <AppText variant="body" color={colors.inkSoft}>
              {section.body}
            </AppText>
          ) : null}
        </View>
      );
    case 'richText':
      return (
        <View>
          {section.heading ? <SectionTitle>{section.heading}</SectionTitle> : null}
          <RichText text={section.body} />
        </View>
      );
    case 'banner':
      return (
        <StoreLink link={section.link} testID="store-section-banner-link">
          <Picture image={section.image} aspectRatio={3} />
        </StoreLink>
      );
    case 'testimonials':
      return <Testimonials section={section} />;
    case 'faq':
      return <Faq section={section} />;
    case 'contact':
      return <Contact section={section} />;
    case 'trustBadges':
      return <TrustBadges section={section} />;
    default:
      return null;
  }
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  const look = useStoreLook();
  return (
    <AppText variant="heading" accessibilityRole="header" style={{ fontFamily: look.headingFont, marginBottom: spacing.sm }}>
      {children}
    </AppText>
  );
}

/** A link the server resolved to one of the store's own pages (the app has the same routes). */
function StoreLink({
  link,
  children,
  testID,
  label,
}: {
  link: ResolvedLink | null | undefined;
  children: React.ReactNode;
  testID?: string;
  label?: string;
}) {
  const preview = useContext(PreviewContext);
  const router = useRouter();
  if (!link?.href || preview) return <View testID={testID}>{children}</View>;
  return (
    <Pressable onPress={() => router.push(link.href as never)} accessibilityRole="link" accessibilityLabel={label} testID={testID}>
      {children}
    </Pressable>
  );
}

function Picture({ image, aspectRatio }: { image: { url: string; alt: string | null } | null; aspectRatio: number }) {
  const look = useStoreLook();
  if (!image?.url) return null;
  return (
    <SizedImage
      uri={image.url}
      screenFraction={1}
      style={{ width: '100%', aspectRatio, borderRadius: look.radius.card, backgroundColor: colors.surfaceSunken }}
      contentFit="cover"
      accessibilityLabel={image.alt ?? undefined}
    />
  );
}

function Hero({ section }: { section: Extract<RenderedSection, { type: 'hero' }> }) {
  const look = useStoreLook();
  const centered = section.align === 'center';
  const button = brandButton(look);
  const tint = button.tint ?? { bg: colors.primary, fg: colors.onPrimary };
  return (
    <View
      style={{
        overflow: 'hidden',
        borderRadius: look.radius.panel,
        borderWidth: 1,
        borderColor: look.brandBorder,
        backgroundColor: look.brandSurface,
      }}
    >
      {section.image ? <Picture image={section.image} aspectRatio={16 / 9} /> : null}
      <View style={{ padding: spacing.lg, gap: spacing.sm, alignItems: centered ? 'center' : 'flex-start' }}>
        <AppText
          variant="title"
          color={look.brandDeep}
          style={{ fontFamily: look.headingFont, textAlign: centered ? 'center' : 'left' }}
        >
          {section.heading}
        </AppText>
        {section.subheading ? (
          <AppText variant="body" color={look.brandDeep} style={{ textAlign: centered ? 'center' : 'left' }}>
            {section.subheading}
          </AppText>
        ) : null}
        {section.cta ? (
          <StoreLink link={section.cta.link} testID="store-section-hero-cta" label={section.cta.label}>
            <View
              style={{
                marginTop: spacing.xs,
                backgroundColor: tint.bg,
                borderRadius: button.rounded ?? 12,
                paddingHorizontal: spacing.lg,
                paddingVertical: spacing.sm + 2,
              }}
            >
              <AppText variant="bodyStrong" color={tint.fg}>
                {section.cta.label}
              </AppText>
            </View>
          </StoreLink>
        ) : null}
      </View>
    </View>
  );
}

function ProductsSection({
  title,
  description,
  products,
  handles,
  carousel = false,
  slug,
  onQuickView,
  width,
  viewAll = null,
}: {
  title: string | null;
  description?: string | null;
  products: ProductDTO[];
  handles: Record<string, string>;
  carousel?: boolean;
  slug: string;
  onQuickView?: (product: ProductDTO, handle?: string) => void;
  width: number;
  /** S6c. A featured collection leads to its own page. */
  viewAll?: { ref: string; href: string } | null;
}) {
  const look = useStoreLook();
  const preview = useContext(PreviewContext);
  const router = useRouter();
  const { width: screen } = useWindowDimensions();
  const cardWidth = Math.floor((width - GAP) / 2);
  const open = (product: ProductDTO) =>
    router.push(
      (preview
        ? `/product/${product.id}`
        : `/store/${encodeURIComponent(slug)}/products/${encodeURIComponent(handles[product.id] ?? product.id)}`) as never,
    );
  const cards = products.map((product) => (
    <View key={product.id} style={{ width: carousel ? Math.min(cardWidth, screen * 0.44) : cardWidth }}>
      <ProductCard
        product={product}
        onPress={() => open(product)}
        onQuickView={onQuickView ? (picked) => onQuickView(picked, handles[picked.id]) : undefined}
      />
    </View>
  ));
  return (
    <View testID="store-section-products">
      {title ? <SectionTitle>{title}</SectionTitle> : null}
      {viewAll ? (
        <StoreLink link={{ kind: 'collection', href: viewAll.href, ref: viewAll.ref }} testID="store-section-view-all" label="View all">
          <AppText variant="smallStrong" color={look.brand} style={{ marginBottom: spacing.sm }}>
            View all →
          </AppText>
        </StoreLink>
      ) : null}
      {description ? (
        <AppText variant="small" color={colors.muted} style={{ marginBottom: spacing.sm }}>
          {description}
        </AppText>
      ) : null}
      {carousel ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: GAP }}>
          {cards}
        </ScrollView>
      ) : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: GAP }}>{cards}</View>
      )}
    </View>
  );
}

/** A "Text" section: paragraphs and lists, bold and italic. Never markup. */
export function RichText({ text }: { text: string }) {
  const line = (value: string, key: string) => (
    <Text key={key}>
      {inlineParts(value).map((part, index) => (
        <Text
          key={index}
          style={[part.bold && { fontWeight: '700' }, part.italic && { fontStyle: 'italic' }]}
        >
          {part.text}
        </Text>
      ))}
    </Text>
  );
  return (
    <View style={{ gap: spacing.sm }} testID="store-rich-text">
      {parseBlocks(text).map((block, index) => {
        if (block.kind === 'paragraph') {
          return (
            <AppText key={index} variant="body" color={colors.inkSoft}>
              {block.lines.map((value, at) => (
                <React.Fragment key={at}>
                  {at > 0 ? ' ' : null}
                  {line(value, `l${at}`)}
                </React.Fragment>
              ))}
            </AppText>
          );
        }
        return (
          <View key={index} style={{ gap: 4 }}>
            {block.items.map((item, at) => (
              <View key={at} style={{ flexDirection: 'row', gap: spacing.sm }}>
                <AppText variant="body" color={colors.inkSoft}>
                  {block.kind === 'bullets' ? '•' : `${at + 1}.`}
                </AppText>
                <AppText variant="body" color={colors.inkSoft} style={{ flex: 1 }}>
                  {line(item, `i${at}`)}
                </AppText>
              </View>
            ))}
          </View>
        );
      })}
    </View>
  );
}

function Testimonials({ section }: { section: Extract<RenderedSection, { type: 'testimonials' }> }) {
  const look = useStoreLook();
  return (
    <View>
      {section.title ? <SectionTitle>{section.title}</SectionTitle> : null}
      <View style={{ gap: spacing.sm }}>
        {section.items.map((item, index) => (
          <View
            key={index}
            style={{
              gap: spacing.sm,
              padding: spacing.md,
              borderRadius: look.radius.card,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.surface,
            }}
          >
            <AppText variant="body">“{item.quote}”</AppText>
            <AppText variant="smallStrong" color={look.brand}>
              {item.name}
            </AppText>
          </View>
        ))}
      </View>
      {/* The seller wrote these; the marketplace did not check them. Said plainly. */}
      <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.sm }}>
        Shared by the store.
      </AppText>
    </View>
  );
}

function Faq({ section }: { section: Extract<RenderedSection, { type: 'faq' }> }) {
  const look = useStoreLook();
  const [open, setOpen] = useState<number | null>(null);
  return (
    <View>
      <SectionTitle>{section.title ?? 'Questions and answers'}</SectionTitle>
      <View style={{ borderRadius: look.radius.card, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface }}>
        {section.items.map((item, index) => (
          <View key={index} style={index > 0 ? { borderTopWidth: 1, borderTopColor: colors.border } : null}>
            <Pressable
              onPress={() => setOpen(open === index ? null : index)}
              accessibilityRole="button"
              accessibilityState={{ expanded: open === index }}
              style={{ flexDirection: 'row', gap: spacing.sm, padding: spacing.md, alignItems: 'center' }}
              testID={`store-faq-${index}`}
            >
              <AppText variant="bodyStrong" style={{ flex: 1 }}>
                {item.question}
              </AppText>
              <AppText variant="bodyStrong" color={look.brand}>
                {open === index ? '−' : '+'}
              </AppText>
            </Pressable>
            {open === index ? (
              <AppText variant="small" color={colors.inkSoft} style={{ paddingHorizontal: spacing.md, paddingBottom: spacing.md }}>
                {item.answer}
              </AppText>
            ) : null}
          </View>
        ))}
      </View>
    </View>
  );
}

function Contact({ section }: { section: Extract<RenderedSection, { type: 'contact' }> }) {
  const look = useStoreLook();
  return (
    <View style={{ padding: spacing.md, borderRadius: look.radius.card, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface }}>
      <SectionTitle>{section.title ?? 'Get in touch'}</SectionTitle>
      <View style={{ gap: spacing.xs }}>
        {section.phone ? (
          <AppText variant="small" color={colors.inkSoft}>
            Phone:{' '}
            <AppText variant="smallStrong" color={look.brand} accessibilityRole="link" onPress={() => void Linking.openURL(`tel:${section.phone}`)}>
              {section.phone}
            </AppText>
          </AppText>
        ) : null}
        {section.email ? (
          <AppText variant="small" color={colors.inkSoft}>
            Email:{' '}
            <AppText variant="smallStrong" color={look.brand} accessibilityRole="link" onPress={() => void Linking.openURL(`mailto:${section.email}`)}>
              {section.email}
            </AppText>
          </AppText>
        ) : null}
        {section.address ? (
          <AppText variant="small" color={colors.inkSoft}>
            Address: {section.address}
          </AppText>
        ) : null}
      </View>
    </View>
  );
}

function TrustBadges({ section }: { section: Extract<RenderedSection, { type: 'trustBadges' }> }) {
  const look = useStoreLook();
  return (
    <View>
      {section.title ? <SectionTitle>{section.title}</SectionTitle> : null}
      <View style={{ gap: spacing.sm }}>
        {section.badges.map((badge) => (
          <View
            key={badge.key}
            style={{
              flexDirection: 'row',
              gap: spacing.sm,
              alignItems: 'flex-start',
              padding: spacing.md,
              borderRadius: look.radius.card,
              borderWidth: 1,
              borderColor: look.brandBorder,
              backgroundColor: look.brandSurface,
            }}
            testID={`store-trust-${badge.key}`}
          >
            <AppText variant="smallStrong" color={look.brand} accessibilityElementsHidden importantForAccessibility="no">
              ✓
            </AppText>
            <AppText variant="smallStrong" color={look.brandDeep} style={{ flex: 1 }}>
              {trustBadgeText(badge)}
            </AppText>
          </View>
        ))}
      </View>
    </View>
  );
}

export default StoreSections;
