import { formatMoney } from '../../lib/money';

/**
 * SaaS S6b. The home page's sections — the website's
 * `features/stores/sectionCatalog.js`, for the app.
 *
 * The server is the authority (server/src/constants/storeSections.js and
 * services/storeSections.js): it checks every setting and refuses anything
 * else. These are the same names and limits, so the editor can guide the
 * seller before saving.
 */

export type SectionType =
  | 'hero'
  | 'featuredCollection'
  | 'productGrid'
  | 'imageWithText'
  | 'richText'
  | 'banner'
  | 'testimonials'
  | 'faq'
  | 'contact'
  | 'trustBadges';

export type TrustBadgeKey = 'freeDelivery' | 'replacement' | 'cashOnDelivery';
export type GridSource = 'newest' | 'category' | 'manual';

/** A link as the seller sets it (by id), and as shoppers get it (resolved). */
export type StorePageKey = 'about' | 'contact';
export type SectionLink =
  | { kind: 'storeHome' }
  | { kind: 'catalog' }
  | { kind: 'product'; productId: string }
  | { kind: 'storeSearch'; q: string }
  | { kind: 'collection'; collectionId: string }
  | { kind: 'page'; page: StorePageKey };
export interface ResolvedLink {
  kind: SectionLink['kind'];
  href: string;
  /** product or collection: its store handle (or id). */
  ref?: string;
  /** storeSearch: the words. */
  q?: string;
  /** page: which one. */
  page?: StorePageKey;
}

export interface SectionImage {
  publicId: string;
  url?: string;
  alt?: string | null;
}

/** A section in the seller's draft. `settings` is per type; the server checks it. */
export interface DraftSection {
  id?: string;
  type: SectionType;
  settings: Record<string, any>;
}

export const SECTIONS_MAX = 20;

export const SECTION_LIMITS = {
  titleMax: 60,
  headingMax: 80,
  subheadingMax: 160,
  ctaLabelMax: 24,
  imageAltMax: 120,
  imageWithTextBodyMax: 600,
  richTextBodyMax: 2000,
  searchTermMax: 80,
  manualProductsMax: 24,
  testimonialsMax: 6,
  testimonialQuoteMax: 240,
  testimonialNameMax: 40,
  faqMax: 12,
  faqQuestionMax: 120,
  faqAnswerMax: 600,
} as const;

export const COLLECTION_LIMITS = { titleMin: 2, titleMax: 60, descriptionMax: 300, productsMax: 50, perStore: 20, handleMax: 60 } as const;

/** S6c. What a collection holds: products the seller picks, or a whole category. */
export type CollectionKind = 'MANUAL' | 'CATEGORY';
export const COLLECTION_KINDS: { value: CollectionKind; label: string }[] = [
  { value: 'MANUAL', label: 'Products I pick' },
  { value: 'CATEGORY', label: 'Everything in a category' },
];

/** S6c. A collection's web address: lowercase letters, numbers, single hyphens (the server checks again). */
export const HANDLE_PATTERN = /^[a-z0-9](?:[a-z0-9]|-(?!-)){0,58}[a-z0-9]$|^[a-z0-9]$/;

/** S6c. The header and footer menus, and the About page (the website's NAVIGATION_LIMITS). */
export const NAVIGATION_LIMITS = { headerMax: 8, footerMax: 12, labelMax: 30, aboutHeadingMax: 80, aboutBodyMax: 5000 } as const;

/** S6c. The store's own pages a link can lead to. */
export const PAGE_OPTIONS: { value: StorePageKey; label: string }[] = [
  { value: 'about', label: 'About' },
  { value: 'contact', label: 'Contact' },
];

export const SECTION_TYPES: { type: SectionType; label: string; description: string }[] = [
  { type: 'hero', label: 'Hero', description: 'A big heading, a picture and a button at the top of your page.' },
  { type: 'featuredCollection', label: 'Featured collection', description: 'Products you picked, from one of your collections.' },
  { type: 'productGrid', label: 'Product grid', description: 'Your newest products, a category, or products you choose.' },
  { type: 'imageWithText', label: 'Image with text', description: 'A picture beside a heading and a few lines.' },
  { type: 'richText', label: 'Text', description: 'Paragraphs and lists, with bold and italic.' },
  { type: 'banner', label: 'Banner', description: 'A wide picture, which can link to a product or a search.' },
  { type: 'testimonials', label: 'Testimonials', description: 'Words from your customers, shown as shared by your store.' },
  { type: 'faq', label: 'Questions and answers', description: 'Up to 12 questions shoppers often ask.' },
  { type: 'contact', label: 'Contact', description: 'Your store’s email, phone and (if you show it) address.' },
  { type: 'trustBadges', label: 'Trust badges', description: 'Facts from your products and the marketplace, never typed.' },
];

export const SECTION_LABELS = Object.fromEntries(SECTION_TYPES.map(({ type, label }) => [type, label])) as Record<
  SectionType,
  string
>;

export const TRUST_BADGES: { key: TrustBadgeKey; label: string; hint: string }[] = [
  { key: 'freeDelivery', label: 'Free delivery', hint: 'Shown only when every product that charges for delivery has a free-delivery amount.' },
  { key: 'replacement', label: 'Replacement window', hint: 'The marketplace’s replacement rule for delivered orders.' },
  { key: 'cashOnDelivery', label: 'Cash on delivery', hint: 'Shown only while the marketplace offers cash on delivery.' },
];

export const GRID_SOURCES: { value: GridSource; label: string }[] = [
  { value: 'newest', label: 'Newest products' },
  { value: 'category', label: 'A category' },
  { value: 'manual', label: 'Products I choose' },
];

export const LINK_KINDS: { value: '' | SectionLink['kind']; label: string }[] = [
  { value: '', label: 'No link' },
  { value: 'storeHome', label: 'Store home' },
  { value: 'catalog', label: 'All products' },
  { value: 'product', label: 'A product' },
  { value: 'collection', label: 'A collection' },
  { value: 'page', label: 'About or Contact' },
  { value: 'storeSearch', label: 'A search' },
];

/** S6c. A link of this kind with nothing chosen yet (null for "No link"). The website's `emptyLink`. */
export function emptyLink(kind: '' | SectionLink['kind']): SectionLink | null {
  switch (kind) {
    case 'storeHome':
      return { kind: 'storeHome' };
    case 'catalog':
      return { kind: 'catalog' };
    case 'product':
      return { kind: 'product', productId: '' };
    case 'collection':
      return { kind: 'collection', collectionId: '' };
    case 'page':
      return { kind: 'page', page: 'about' };
    case 'storeSearch':
      return { kind: 'storeSearch', q: '' };
    default:
      return null;
  }
}

/** What a newly added section starts with. */
export function newSettings(type: SectionType): Record<string, any> {
  switch (type) {
    case 'hero':
      return { heading: '', subheading: '', image: null, cta: null, align: 'left' };
    case 'featuredCollection':
      return { collectionId: '', title: '', maxItems: 8, layout: 'grid' };
    case 'productGrid':
      return { title: '', source: 'newest', categoryId: null, productIds: [], maxItems: 8 };
    case 'imageWithText':
      return { image: null, heading: '', body: '', imageSide: 'left' };
    case 'richText':
      return { heading: '', body: '' };
    case 'banner':
      return { image: null, link: null };
    case 'testimonials':
      return { title: '', items: [{ quote: '', name: '' }] };
    case 'faq':
      return { title: '', items: [{ question: '', answer: '' }] };
    case 'contact':
      return { title: '', showEmail: true, showPhone: true, showAddress: false };
    case 'trustBadges':
      return { title: '', badges: ['replacement'] };
    default:
      return {};
  }
}

export interface TrustBadge {
  key: TrustBadgeKey;
  thresholdMinor?: number | null;
  days?: number;
  maxOrderMinor?: number | null;
}

/**
 * The words of a trust badge, from the facts the server sent. Every number is
 * the server's; nothing here is a promise of its own.
 */
export function trustBadgeText(badge: TrustBadge): string {
  switch (badge.key) {
    case 'freeDelivery':
      return badge.thresholdMinor == null
        ? 'Free delivery on every order from this store'
        : `Free delivery when your items from this store add up to ${formatMoney(badge.thresholdMinor)} or more`;
    case 'replacement':
      return `Replacement can be requested within ${badge.days} days of delivery`;
    case 'cashOnDelivery':
      return badge.maxOrderMinor == null
        ? 'Cash on delivery on eligible orders'
        : `Cash on delivery on eligible orders up to ${formatMoney(badge.maxOrderMinor)}`;
    default:
      return '';
  }
}

/** A section's settings as the server takes them: blanks become null, pictures by id. */
export function settingsPayload(type: SectionType, settings: Record<string, any>): Record<string, any> {
  const blank = (value: unknown) => (typeof value === 'string' && value.trim() === '' ? null : value);
  const image = (value: SectionImage | null | undefined) =>
    value?.publicId ? { publicId: value.publicId, alt: blank(value.alt ?? '') } : null;
  switch (type) {
    case 'hero':
      return {
        heading: settings.heading,
        subheading: blank(settings.subheading),
        image: image(settings.image),
        cta: settings.cta ? { label: settings.cta.label, link: settings.cta.link } : null,
        align: settings.align,
      };
    case 'imageWithText':
      return { ...settings, image: image(settings.image) ?? { publicId: '' }, body: blank(settings.body) };
    case 'richText':
      return { heading: blank(settings.heading), body: settings.body };
    case 'banner':
      return { image: image(settings.image) ?? { publicId: '' }, link: settings.link ?? null };
    default:
      return { ...settings, title: blank(settings.title) };
  }
}

/** A "Text" section's blocks — the website's `parseBlocks`, mark for mark. */
export type TextBlock =
  | { kind: 'paragraph'; lines: string[] }
  | { kind: 'bullets'; items: string[] }
  | { kind: 'numbers'; items: string[] };

const BULLET = /^\s*[-*]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;

export function parseBlocks(text: string | null | undefined): TextBlock[] {
  const blocks: TextBlock[] = [];
  // The block being added to, if the last line continues it.
  const last = (): TextBlock | undefined => blocks[blocks.length - 1];
  let open = false;
  for (const raw of String(text ?? '').split('\n')) {
    const bullet = BULLET.exec(raw);
    const numbered = !bullet ? NUMBERED.exec(raw) : null;
    const match = bullet ?? numbered;
    const current = open ? last() : undefined;
    if (match) {
      const kind = bullet ? 'bullets' : 'numbers';
      if (current && current.kind === kind) current.items.push(match[1]);
      else blocks.push({ kind, items: [match[1]] });
      open = true;
    } else if (raw.trim() === '') {
      open = false;
    } else {
      if (current && current.kind === 'paragraph') current.lines.push(raw.trim());
      else blocks.push({ kind: 'paragraph', lines: [raw.trim()] });
      open = true;
    }
  }
  return blocks;
}

/** Bold and italic inside one line: `**bold**`, `*italic*`, `_italic_`. Text only. */
export type InlinePart = { text: string; bold?: boolean; italic?: boolean };
const INLINE = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|_[^_\n]+_)/g;

export function inlineParts(line: string): InlinePart[] {
  return line
    .split(INLINE)
    .filter((part) => part !== '')
    .map((part) => {
      if (/^\*\*[^*\n]+\*\*$/.test(part)) return { text: part.slice(2, -2), bold: true };
      if (/^\*[^*\n]+\*$/.test(part) || /^_[^_\n]+_$/.test(part)) return { text: part.slice(1, -1), italic: true };
      return { text: part };
    });
}
