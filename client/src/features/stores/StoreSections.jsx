import { createContext, useContext, useState } from 'react';
import { Link } from 'react-router-dom';
import { ProductCard } from '@/features/catalog/ProductCard';
import { LISTING_GRID as GRID } from '@/features/catalog/listing';
import { storeProductPath } from '@/features/stores/usePublicStore';
import { RichText } from '@/features/stores/RichText';
import { trustBadgeText } from '@/features/stores/sectionCatalog';
import { sizedImageProps } from '@/lib/imageSize';
import { cn } from '@/lib/cn';

/**
 * ==========================================================================
 *  A STORE'S HOME PAGE SECTIONS (SaaS S6b), as shoppers see them
 * ==========================================================================
 *
 * Draws the sections the server sent (`store.sections`), in order: the
 * published ones on the store page, the draft in the owner's preview. The
 * server has already resolved everything: links are the store's own paths,
 * pictures are the store's uploads, products follow the usual visibility
 * rules, trust badges come from real data, and sections with nothing to show
 * are left out. This only draws.
 *
 * Every piece of seller text is drawn as text (RichText parses its few marks
 * into elements, never HTML). Colours, typeface and corners come from the
 * store's theme through the wrapper's CSS variables (StoreThemeProvider).
 */

/**
 * `preview`: the owner's draft preview. Links are drawn but do not go
 * anywhere (a store that is not open answers "not found"), and product cards
 * open the marketplace's product page instead.
 */
const PreviewContext = createContext(false);

export function StoreSections({ sections, slug, onQuickView, preview = false }) {
  if (!sections?.length) return null;
  return (
    <PreviewContext.Provider value={preview}>
      <div className="flex flex-col gap-10" data-testid="store-sections">
        {sections.map((section) => (
          <section key={section.id} data-testid={`store-section-${section.type}`} data-section-id={section.id}>
            <Section section={section} slug={slug} onQuickView={onQuickView} />
          </section>
        ))}
      </div>
    </PreviewContext.Provider>
  );
}

function Section({ section, slug, onQuickView }) {
  switch (section.type) {
    case 'hero':
      return <Hero section={section} />;
    case 'featuredCollection':
      return <ProductsSection section={section} slug={slug} onQuickView={onQuickView} carousel={section.layout === 'carousel'} />;
    case 'productGrid':
      return <ProductsSection section={section} slug={slug} onQuickView={onQuickView} />;
    case 'imageWithText':
      return <ImageWithText section={section} />;
    case 'richText':
      return (
        <div className="max-w-3xl">
          {section.heading && <SectionTitle>{section.heading}</SectionTitle>}
          <RichText text={section.body} className="flex flex-col gap-3 text-[0.9375rem] leading-relaxed text-ink-soft" />
        </div>
      );
    case 'banner':
      return <Banner section={section} />;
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

function SectionTitle({ children, className }) {
  return (
    <h2 className={cn('mb-4 font-display text-xl font-semibold tracking-tight text-ink sm:text-2xl', className)}>
      {children}
    </h2>
  );
}

/** A link the server resolved to one of the store's own paths. */
function StoreLink({ link, className, children, ...rest }) {
  const preview = useContext(PreviewContext);
  if (!link?.href || preview) {
    return (
      <span className={className} title={preview && link?.href ? 'Links work once your design is published' : undefined} {...rest}>
        {children}
      </span>
    );
  }
  return (
    <Link to={link.href} className={className} {...rest}>
      {children}
    </Link>
  );
}

function Picture({ image, className, sizes = '100vw', fallbackWidth = 1280 }) {
  const [failed, setFailed] = useState(false);
  if (!image?.url || failed) return null;
  return (
    <img
      {...sizedImageProps(image.url, { sizes, fallbackWidth })}
      alt={image.alt ?? ''}
      onError={() => setFailed(true)}
      className={className}
      loading="lazy"
    />
  );
}

function Hero({ section }) {
  const centered = section.align === 'center';
  return (
    <div
      className={cn(
        'relative overflow-hidden rounded-3xl border border-brand-100 bg-brand-50',
        section.image ? 'grid gap-0 md:grid-cols-2' : '',
      )}
    >
      <div
        className={cn(
          'flex flex-col justify-center gap-3 px-6 py-10 sm:px-10',
          centered && !section.image && 'items-center text-center',
        )}
      >
        <h2 className="font-display text-3xl font-semibold leading-tight tracking-tight text-brand-900 sm:text-4xl">
          {section.heading}
        </h2>
        {section.subheading && <p className="max-w-xl text-base text-brand-800">{section.subheading}</p>}
        {section.cta && (
          <StoreLink
            link={section.cta.link}
            className="mt-2 inline-flex w-fit items-center justify-center rounded-xl bg-brand-600 px-5 py-3 text-sm font-semibold text-white no-underline hover:bg-brand-700 hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
            data-testid="store-section-hero-cta"
          >
            {section.cta.label}
          </StoreLink>
        )}
      </div>
      {section.image && (
        <Picture image={section.image} sizes="(min-width: 768px) 50vw, 100vw" className="h-full max-h-96 w-full object-cover" />
      )}
    </div>
  );
}

function ProductsSection({ section, slug, onQuickView, carousel = false }) {
  const handles = section.handles ?? {};
  const preview = useContext(PreviewContext);
  return (
    <div>
      {(section.title || section.collection?.href) && (
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          {section.title ? <SectionTitle>{section.title}</SectionTitle> : <span />}
          {/* S6c. A featured collection leads to its own page. */}
          {section.collection?.href && (
            <StoreLink
              link={section.collection}
              className="mb-4 text-sm font-semibold text-brand-700 hover:text-brand-800"
              data-testid="store-section-view-all"
            >
              View all <span aria-hidden="true">→</span>
            </StoreLink>
          )}
        </div>
      )}
      {section.description && <p className="-mt-2 mb-4 max-w-2xl text-sm text-muted">{section.description}</p>}
      <ul
        className={
          carousel
            ? 'flex snap-x snap-mandatory gap-3 overflow-x-auto pb-2 sm:gap-4 [&>li]:w-[46%] [&>li]:shrink-0 [&>li]:snap-start sm:[&>li]:w-[30%] lg:[&>li]:w-[23%]'
            : GRID
        }
        data-testid="store-section-products"
      >
        {section.products.map((product) => (
          <li key={product.id}>
            <ProductCard
              product={product}
              layout="commerce"
              onQuickView={onQuickView ? (picked) => onQuickView(picked, handles[picked.id]) : undefined}
              href={preview ? `/products/${product.id}` : storeProductPath(slug, handles[product.id] ?? product.id)}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

function ImageWithText({ section }) {
  return (
    <div className={cn('grid items-center gap-6 md:grid-cols-2', section.imageSide === 'right' && 'md:[&>*:first-child]:order-2')}>
      <Picture image={section.image} sizes="(min-width: 768px) 50vw, 100vw" className="aspect-[4/3] w-full rounded-2xl object-cover" />
      <div className="flex flex-col gap-3">
        <h2 className="font-display text-2xl font-semibold tracking-tight text-ink">{section.heading}</h2>
        {section.body && <p className="whitespace-pre-line text-[0.9375rem] leading-relaxed text-ink-soft">{section.body}</p>}
      </div>
    </div>
  );
}

function Banner({ section }) {
  return (
    <StoreLink link={section.link} className="block overflow-hidden rounded-2xl border border-border-subtle" data-testid="store-section-banner-link">
      <Picture image={section.image} className="aspect-[4/1] w-full object-cover" />
    </StoreLink>
  );
}

function Testimonials({ section }) {
  return (
    <div>
      {section.title && <SectionTitle>{section.title}</SectionTitle>}
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {section.items.map((item, index) => (
          <li key={index} className="flex flex-col gap-3 rounded-2xl border border-border-subtle bg-surface p-5 shadow-soft">
            <blockquote className="whitespace-pre-line text-[0.9375rem] leading-relaxed text-ink">“{item.quote}”</blockquote>
            <p className="text-sm font-semibold text-brand-700">{item.name}</p>
          </li>
        ))}
      </ul>
      {/* The seller wrote these; the marketplace did not check them. Said plainly. */}
      <p className="mt-3 text-xs text-muted">Shared by the store.</p>
    </div>
  );
}

function Faq({ section }) {
  return (
    <div className="max-w-3xl">
      <SectionTitle>{section.title ?? 'Questions and answers'}</SectionTitle>
      <div className="divide-y divide-border-subtle rounded-2xl border border-border-subtle bg-surface">
        {section.items.map((item, index) => (
          <details key={index} className="group px-5 py-4">
            <summary className="cursor-pointer list-none font-semibold text-ink marker:hidden">
              <span className="flex items-center justify-between gap-3">
                {item.question}
                <span aria-hidden="true" className="text-brand-600 transition-transform group-open:rotate-45">+</span>
              </span>
            </summary>
            <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-ink-soft">{item.answer}</p>
          </details>
        ))}
      </div>
    </div>
  );
}

function Contact({ section }) {
  return (
    <div className="rounded-2xl border border-border-subtle bg-surface p-6">
      <SectionTitle>{section.title ?? 'Get in touch'}</SectionTitle>
      <ul className="flex flex-col gap-2 text-sm text-ink-soft">
        {section.phone && (
          <li>
            Phone:{' '}
            <a href={`tel:${section.phone}`} className="font-semibold text-brand-700">
              {section.phone}
            </a>
          </li>
        )}
        {section.email && (
          <li>
            Email:{' '}
            <a href={`mailto:${section.email}`} className="font-semibold text-brand-700">
              {section.email}
            </a>
          </li>
        )}
        {section.address && <li>Address: {section.address}</li>}
      </ul>
    </div>
  );
}

function TrustBadges({ section }) {
  return (
    <div>
      {section.title && <SectionTitle>{section.title}</SectionTitle>}
      <ul className="grid gap-3 sm:grid-cols-3">
        {section.badges.map((badge) => (
          <li
            key={badge.key}
            className="flex items-start gap-3 rounded-2xl border border-brand-100 bg-brand-50 p-4 text-sm font-medium text-brand-900"
            data-testid={`store-trust-${badge.key}`}
          >
            <span aria-hidden="true" className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-brand-600 text-xs text-white">
              ✓
            </span>
            {trustBadgeText(badge)}
          </li>
        ))}
      </ul>
    </div>
  );
}

export default StoreSections;
