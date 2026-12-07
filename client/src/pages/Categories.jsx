import { Link, useSearchParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { PageHeader } from '@/components/ui/PageHeader';
import { Alert, Button, Skeleton, SkeletonProductGrid } from '@/components/ui';
import { EmptyState } from '@/components/feedback/EmptyState';
import { ProductImage } from '@/features/catalog/ProductImage';
import { ProductCard } from '@/features/catalog/ProductCard';
import { useBrowseCategories, useSearch } from '@/features/catalog/useCatalog';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { cn } from '@/lib/cn';

/**
 * ==========================================================================
 *  ALL CATEGORIES
 * ==========================================================================
 *
 * The top-level categories down the left, each with its picture; the chosen
 * one on the right: its picture and count, "View all", then the categories
 * inside it as picture tiles — or, where it has none, its products.
 *
 * Everything comes from `GET /catalog/categories/browse`: only categories with
 * something to buy, counted with everything beneath them, and each picture is
 * the category's own or a real photo from its shelf. Nothing here is the page's
 * opinion. The app's Categories tab is the same page, from the same endpoint.
 *
 * The chosen category is in the address (`?c=`), so it survives a reload and
 * can be shared.
 */

const productsIn = (category) => `/products?category=${category.id}`;
const countLabel = (count) => `${count} ${count === 1 ? 'product' : 'products'}`;

function Picture({ category, className, compact = false }) {
  return (
    <span className={cn('block overflow-hidden bg-surface-muted', className)}>
      <ProductImage src={category.picture?.url} alt="" compact={compact} fit="contain" label={category.name} />
    </span>
  );
}

function Rail({ categories, selectedId, onSelect }) {
  return (
    <nav aria-label="Categories" className="md:sticky md:top-24 md:self-start">
      <ul className="flex flex-col gap-1">
        {categories.map((category) => {
          const selected = category.id === selectedId;
          return (
            <li key={category.id}>
              <button
                type="button"
                onClick={() => onSelect(category.id)}
                aria-current={selected ? 'true' : undefined}
                className={cn(
                  'flex w-full flex-col items-center gap-1.5 rounded-xl border-l-4 px-2 py-3 text-center transition md:flex-row md:gap-3 md:text-left',
                  selected
                    ? 'border-brand-600 bg-brand-50 font-semibold text-brand-800'
                    : 'border-transparent text-ink-soft hover:bg-surface-muted',
                )}
                data-testid={`category-rail-${category.slug}`}
              >
                <Picture category={category} className="size-12 shrink-0 rounded-lg" compact />
                <span className="line-clamp-2 text-xs md:text-sm">{category.name}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function Tile({ category }) {
  return (
    <li>
      <Link
        to={productsIn(category)}
        className="group flex flex-col items-center gap-2 text-center"
        data-testid={`category-tile-${category.slug}`}
      >
        <Picture
          category={category}
          className="aspect-square w-full rounded-2xl border border-border-subtle transition group-hover:border-brand-300"
        />
        <span className="line-clamp-2 text-sm font-medium text-ink">{category.name}</span>
        <span className="text-xs text-muted">{countLabel(category.productCount)}</span>
      </Link>
    </li>
  );
}

/** A category with nothing inside it: its own products, the first page of them. */
function CategoryProducts({ category }) {
  const { data, isPending, isError } = useSearch({ category: category.id, limit: 12, sort: 'relevance' });
  if (isPending) return <SkeletonProductGrid items={6} />;
  if (isError) return <Alert tone="danger">Could not load the products in {category.name}.</Alert>;
  const items = data?.items ?? [];
  return (
    <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3" aria-label={`Products in ${category.name}`}>
      {items.map((product) => (
        <li key={product.id}>
          <ProductCard product={product} />
        </li>
      ))}
    </ul>
  );
}

function Selected({ category }) {
  return (
    <section aria-labelledby="selected-category" className="flex min-w-0 flex-col gap-6" data-testid="category-selected">
      <div className="flex items-center gap-4 rounded-2xl border border-border-subtle bg-surface p-4">
        <Picture category={category} className="size-20 shrink-0 rounded-xl sm:size-24" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 id="selected-category" className="text-xl font-bold text-ink">
            {category.name}
          </h2>
          <p className="text-sm text-muted">{countLabel(category.productCount)}</p>
        </div>
        <Link
          to={productsIn(category)}
          className="shrink-0 rounded-full bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700"
          data-testid="category-view-all"
        >
          View all
        </Link>
      </div>

      {category.children.length > 0 ? (
        <div className="flex flex-col gap-3">
          <h3 className="text-base font-semibold text-ink">Shop by category</h3>
          <ul className="grid grid-cols-3 gap-4 sm:grid-cols-4 lg:grid-cols-5">
            {category.children.map((child) => (
              <Tile key={child.id} category={child} />
            ))}
          </ul>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <h3 className="text-base font-semibold text-ink">Products in {category.name}</h3>
          <CategoryProducts category={category} />
        </div>
      )}
    </section>
  );
}

export function Categories() {
  useDocumentTitle('All Categories');
  const [searchParams, setSearchParams] = useSearchParams();
  const { data: categories, isPending, isError, refetch } = useBrowseCategories();

  const list = categories ?? [];
  const selected = list.find((category) => category.id === searchParams.get('c')) ?? list[0] ?? null;

  return (
    <Container>
      <div className="flex flex-col gap-6">
        <PageHeader title="All Categories" description="Everything on the shelves, by category." />

        {isPending ? (
          <div className="grid grid-cols-[6rem_1fr] gap-4 md:grid-cols-[14rem_1fr] md:gap-8">
            <div className="flex flex-col gap-2">
              {[0, 1, 2, 3].map((key) => (
                <Skeleton key={key} className="h-20 rounded-xl" />
              ))}
            </div>
            <Skeleton className="h-64 rounded-2xl" />
          </div>
        ) : isError ? (
          <Alert tone="danger" title="Could not load the categories">
            <Button variant="secondary" size="sm" onClick={() => refetch()}>
              Try again
            </Button>
          </Alert>
        ) : list.length === 0 ? (
          <EmptyState
            title="No categories yet"
            description="Categories appear here once products in them are published."
          />
        ) : (
          <div className="grid grid-cols-[6rem_1fr] gap-4 md:grid-cols-[14rem_1fr] md:gap-8">
            <Rail
              categories={list}
              selectedId={selected?.id}
              onSelect={(id) => setSearchParams({ c: id }, { replace: true })}
            />
            {selected && <Selected key={selected.id} category={selected} />}
          </div>
        )}
      </div>
    </Container>
  );
}

export default Categories;
