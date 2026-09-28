import { useState } from 'react';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Input, Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import { useCategoryTree } from '@/features/catalog/useCatalog';
import {
  useSponsoredSpaces,
  useCreateSpace,
  useSetSpaceActive,
} from '@/features/spaces/useSpaces';

/**
 * Sponsored space administration — the advertising INVENTORY.
 *
 * Step 1 of the fixed-placement monthly auction system. This screen defines
 * WHERE advertising can be sold. It sells nothing: there is no bidding here, no
 * auction, no payment and no vendor, because none of those exist yet.
 *
 * WHAT A SPACE IS
 * ---------------
 * A location on a page — "the banner above the product grid on Power Tools".
 * It has no advertiser and no product. Those will belong to the monthly booking
 * that references the space, never to the space itself, which is what lets one
 * space be sold again every month with its history intact.
 *
 * THE KEY IS AN ADDRESS, NOT A LABEL
 * ----------------------------------
 * It is what the storefront and every future auction will refer to, so it
 * cannot be changed afterwards. The form says so, and the server refuses it in
 * three places regardless of what this screen renders.
 */

const PLACEMENTS = [
  { value: 'HOME', label: 'Home page' },
  { value: 'CATEGORY', label: 'Category page' },
];

const EMPTY_FORM = {
  key: '',
  name: '',
  placement: 'HOME',
  categoryId: '',
  reservePrice: '',
  description: '',
};

export function AdminSponsoredSpaces() {
  useDocumentTitle('Sponsored spaces');

  const [params, setParams] = useState({ page: 1, limit: 20 });
  const { data, isPending, isError, error, refetch } = useSponsoredSpaces(params);

  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState(null);
  const [fieldErrors, setFieldErrors] = useState({});

  const createSpace = useCreateSpace();
  const setActive = useSetSpaceActive();
  const categories = useCategoryTree();

  const isCategory = form.placement === 'CATEGORY';

  const categoryOptions = [
    { value: '', label: 'Select a category' },
    // The category tree answers `{ categories: [...] }`, like every other
    // caller of `useCategoryTree` unwraps.
    ...(categories.data?.categories ?? []).map((category) => ({
      value: category.id,
      label: category.name,
    })),
  ];

  const handleChange = (event) => {
    const { name, value } = event.target;
    setForm((current) => ({ ...current, [name]: value }));
    setFieldErrors((current) => ({ ...current, [name]: undefined }));
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    setFormError(null);
    setFieldErrors({});

    try {
      await createSpace.mutateAsync({
        key: form.key.trim().toUpperCase(),
        name: form.name.trim(),
        placement: form.placement,
        // Sent only when the placement calls for it — the server refuses a home
        // page space that names a category, and rightly.
        ...(isCategory && form.categoryId ? { categoryId: form.categoryId } : {}),
        /**
         * Rupees in the form, integer paise on the wire. Rounded here because
         * the schema rejects a decimal outright, and a silent floor further
         * down would lose money invisibly.
         */
        reservePrice: Math.round(Number(form.reservePrice || 0) * 100),
        ...(form.description.trim() ? { description: form.description.trim() } : {}),
      });

      setForm(EMPTY_FORM);
    } catch (err) {
      setFieldErrors(err.fieldErrors ?? {});
      setFormError(err.message);
    }
  };

  return (
    <Container className="flex flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold text-ink">Sponsored spaces</h1>
        <p className="mt-1 text-sm text-muted">
          The fixed placements the platform sells. A space is a location only — the advertiser,
          the product and the month belong to the monthly booking that wins it.
        </p>
      </header>

      {/* ---------------------------------------------------------- create */}
      <Card>
        <Card.Header>
          <h2 className="text-lg font-medium text-ink">Add a space</h2>
        </Card.Header>
        <Card.Body>
          <form className="flex flex-col gap-4" onSubmit={handleSubmit} noValidate>
            {formError && <Alert tone="danger">{formError}</Alert>}

            <div className="grid gap-4 sm:grid-cols-2">
              <Input
                label="Key"
                name="key"
                value={form.key}
                onChange={handleChange}
                error={fieldErrors.key}
                hint="Permanent address, e.g. HOME_HERO. Capitals, numbers and underscores. It cannot be changed later."
                required
              />
              <Input
                label="Name"
                name="name"
                value={form.name}
                onChange={handleChange}
                error={fieldErrors.name}
                hint="What a person calls this placement."
                required
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <Select
                label="Placement"
                name="placement"
                value={form.placement}
                onChange={handleChange}
                error={fieldErrors.placement}
                options={PLACEMENTS}
              />

              {/*
                Shown only for a category placement, because a home page space
                must NOT carry a category — the server refuses that pairing, and
                offering the field anyway would invite the error.
              */}
              {isCategory && (
                <Select
                  label="Category"
                  name="categoryId"
                  value={form.categoryId}
                  onChange={handleChange}
                  error={fieldErrors.categoryId}
                  options={categoryOptions}
                  required
                />
              )}
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <Input
                label="Reserve price (₹)"
                name="reservePrice"
                inputMode="decimal"
                value={form.reservePrice}
                onChange={handleChange}
                error={fieldErrors.reservePrice}
                hint="The floor for a monthly bid. Leave at 0 for no floor."
              />
              <Input
                label="Description"
                name="description"
                value={form.description}
                onChange={handleChange}
                error={fieldErrors.description}
                hint="Optional. Where on the page this sits."
              />
            </div>

            <div className="flex justify-end">
              <Button
                type="submit"
                isLoading={createSpace.isPending}
                disabled={
                  createSpace.isPending ||
                  !form.key.trim() ||
                  !form.name.trim() ||
                  (isCategory && !form.categoryId)
                }
              >
                Create space
              </Button>
            </div>
          </form>
        </Card.Body>
      </Card>

      {/* ------------------------------------------------------------ list */}
      <Card>
        <Card.Header>
          <h2 className="text-lg font-medium text-ink">All spaces</h2>
        </Card.Header>
        <Card.Body>
          {isPending && (
            <div className="flex items-center gap-2 py-6 text-sm text-muted">
              <Spinner size="sm" /> Loading…
            </div>
          )}

          {/*
            Guarded before anything reads `data` — `isPending` goes false on an
            error too, so checking it alone would treat a failure as a success
            and destructure undefined.
          */}
          {!isPending && isError && (
            <Alert tone="danger" title="Could not load sponsored spaces">
              <p className="text-sm">{error?.message}</p>
              <Button variant="secondary" className="mt-3" onClick={() => refetch()}>
                Try again
              </Button>
            </Alert>
          )}

          {!isPending && !isError && data.items.length === 0 && (
            <EmptyState
              title="No sponsored spaces yet"
              description="Create one above to start selling a placement."
            />
          )}

          {!isPending && !isError && data.items.length > 0 && (
            <ul className="divide-y divide-border">
              {data.items.map((space) => (
                <li key={space.id} className="flex flex-wrap items-center gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-ink">{space.name}</span>
                      <Badge tone={space.isActive ? 'success' : 'neutral'}>
                        {space.isActive ? 'Active' : 'Retired'}
                      </Badge>
                      <Badge tone="neutral">
                        {space.placement === 'HOME' ? 'Home page' : 'Category page'}
                      </Badge>
                    </div>
                    <p className="mt-0.5 font-mono text-xs text-muted">{space.key}</p>
                    {space.description && (
                      <p className="mt-0.5 text-sm text-muted">{space.description}</p>
                    )}
                  </div>

                  <div className="text-right text-sm">
                    <div className="text-xs uppercase tracking-wide text-muted">Reserve</div>
                    <div className="text-ink">{formatMoney(space.reservePrice)}</div>
                  </div>

                  <Button
                    variant="secondary"
                    disabled={setActive.isPending}
                    onClick={() =>
                      setActive.mutate({ spaceId: space.id, isActive: !space.isActive })
                    }
                  >
                    {space.isActive ? 'Retire' : 'Activate'}
                  </Button>
                </li>
              ))}
            </ul>
          )}

          {setActive.isError && (
            <Alert tone="danger" className="mt-3">
              {setActive.error.message}
            </Alert>
          )}

          {!isPending && !isError && data.pagination && data.pagination.totalPages > 1 && (
            <nav aria-label="Pagination" className="mt-4 flex items-center justify-between gap-3">
              <Button
                variant="secondary"
                disabled={params.page <= 1}
                onClick={() => setParams((p) => ({ ...p, page: p.page - 1 }))}
              >
                Previous
              </Button>
              <span className="text-sm text-muted">
                Page {data.pagination.page} of {data.pagination.totalPages}
              </span>
              <Button
                variant="secondary"
                disabled={params.page >= data.pagination.totalPages}
                onClick={() => setParams((p) => ({ ...p, page: p.page + 1 }))}
              >
                Next
              </Button>
            </nav>
          )}
        </Card.Body>
      </Card>
    </Container>
  );
}

export default AdminSponsoredSpaces;
