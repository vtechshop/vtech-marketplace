import { formatMoney } from '@/lib/money';

/**
 * SaaS S6b. The home page's sections, as the editor offers them.
 *
 * The server is the authority (server/src/constants/storeSections.js and
 * services/storeSections.js): it checks every setting and refuses anything
 * else. These are the same names and limits, so the editor can guide the
 * seller before saving. The app mirrors this file.
 */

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
  gridItemsMin: 4,
  gridItemsMax: 24,
  featuredItemsMin: 4,
  featuredItemsMax: 12,
  manualProductsMax: 24,
  testimonialsMax: 6,
  testimonialQuoteMax: 240,
  testimonialNameMax: 40,
  faqMax: 12,
  faqQuestionMax: 120,
  faqAnswerMax: 600,
};

export const COLLECTION_LIMITS = { titleMin: 2, titleMax: 60, descriptionMax: 300, productsMax: 50, perStore: 20, handleMax: 60 };

/** S6c. What a collection holds: products the seller picks, or a whole category. */
export const COLLECTION_KINDS = [
  { value: 'MANUAL', label: 'Products I pick' },
  { value: 'CATEGORY', label: 'Everything in a category' },
];

/**
 * S6c. A collection's web address: lowercase letters, numbers and single
 * hyphens (the server checks again, and that no other collection has it).
 */
export const HANDLE_PATTERN = /^[a-z0-9](?:[a-z0-9]|-(?!-)){0,58}[a-z0-9]$|^[a-z0-9]$/;

/** S6c. The header and footer menus, and the About page. */
export const NAVIGATION_LIMITS = { headerMax: 8, footerMax: 12, labelMax: 30, aboutHeadingMax: 80, aboutBodyMax: 5000 };

/** S6c. The store's own pages a link can lead to. */
export const PAGE_OPTIONS = [
  { value: 'about', label: 'About' },
  { value: 'contact', label: 'Contact' },
];

/** The library, in the order the editor lists it. */
export const SECTION_TYPES = [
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

export const SECTION_LABELS = Object.fromEntries(SECTION_TYPES.map(({ type, label }) => [type, label]));

export const TRUST_BADGES = [
  { key: 'freeDelivery', label: 'Free delivery', hint: 'Shown only when every product that charges for delivery has a free-delivery amount.' },
  { key: 'replacement', label: 'Replacement window', hint: 'The marketplace’s replacement rule for delivered orders.' },
  { key: 'cashOnDelivery', label: 'Cash on delivery', hint: 'Shown only while the marketplace offers cash on delivery.' },
];

export const GRID_SOURCES = [
  { value: 'newest', label: 'Newest products' },
  { value: 'category', label: 'A category' },
  { value: 'manual', label: 'Products I choose' },
];

export const LINK_KINDS = [
  { value: '', label: 'No link' },
  { value: 'storeHome', label: 'Your store’s home page' },
  { value: 'catalog', label: 'All your products' },
  { value: 'product', label: 'One of your products' },
  { value: 'collection', label: 'One of your collections' },
  { value: 'page', label: 'Your About or Contact page' },
  { value: 'storeSearch', label: 'A search in your store' },
];

/** S6c. A link of this kind with nothing chosen yet (null for "No link"). */
export function emptyLink(kind) {
  switch (kind) {
    case 'storeHome':
    case 'catalog':
      return { kind };
    case 'product':
      return { kind, productId: '' };
    case 'collection':
      return { kind, collectionId: '' };
    case 'page':
      return { kind, page: 'about' };
    case 'storeSearch':
      return { kind, q: '' };
    default:
      return null;
  }
}

/** What a newly added section starts with. */
export function newSettings(type) {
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

/**
 * The words of a trust badge, from the facts the server sent. Every number is
 * the server's (product delivery settings, the replacement rule, the cash on
 * delivery limit); nothing here is a promise of its own.
 */
export function trustBadgeText(badge) {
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
export function settingsPayload(type, settings) {
  const blank = (value) => (typeof value === 'string' && value.trim() === '' ? null : value);
  const image = (value) => (value?.publicId ? { publicId: value.publicId, alt: blank(value.alt ?? '') } : null);
  switch (type) {
    case 'hero':
      return {
        heading: settings.heading,
        subheading: blank(settings.subheading),
        image: image(settings.image),
        cta: settings.cta ? { label: settings.cta.label, link: settings.cta.link } : null,
        align: settings.align,
      };
    case 'featuredCollection':
      return { ...settings, title: blank(settings.title) };
    case 'productGrid':
      return { ...settings, title: blank(settings.title) };
    case 'imageWithText':
      return { ...settings, image: image(settings.image) ?? { publicId: '' }, body: blank(settings.body) };
    case 'richText':
      return { heading: blank(settings.heading), body: settings.body };
    case 'banner':
      return { image: image(settings.image) ?? { publicId: '' }, link: settings.link ?? null };
    case 'testimonials':
    case 'faq':
    case 'contact':
    case 'trustBadges':
      return { ...settings, title: blank(settings.title) };
    default:
      return settings;
  }
}

const BULLET = /^\s*[-*]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;

/**
 * A "Text" section's blocks: paragraphs and lists (RichText.jsx draws them;
 * the app parses the same marks the same way). Pure: text in, data out.
 */
export function parseBlocks(text) {
  const blocks = [];
  let current = null;
  for (const raw of String(text ?? '').split('\n')) {
    const bullet = BULLET.exec(raw);
    const numbered = !bullet && NUMBERED.exec(raw);
    if (bullet || numbered) {
      const kind = bullet ? 'bullets' : 'numbers';
      if (current?.kind !== kind) {
        current = { kind, items: [] };
        blocks.push(current);
      }
      current.items.push((bullet ?? numbered)[1]);
    } else if (raw.trim() === '') {
      current = null;
    } else {
      if (current?.kind !== 'paragraph') {
        current = { kind: 'paragraph', lines: [] };
        blocks.push(current);
      }
      current.lines.push(raw.trim());
    }
  }
  return blocks;
}
