import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import apiClient from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Input } from '@/components/ui/Input';
import { Checkbox } from '@/components/ui/Checkbox';
import { Alert } from '@/components/ui/Alert';
import { ConfirmDialog } from '@/components/ui/Modal';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { search as searchCatalog } from '@/features/catalog/catalog.api';
import {
  useAdminBanners,
  useCreateBanner,
  useUpdateBanner,
  useReplaceBannerImage,
  useSetBannerActive,
  useReorderBanners,
  useDeleteBanner,
} from '@/features/admin/useAdminBanners';

/**
 * ==========================================================================
 *  HOME BANNERS — the storefront's first view, managed here
 * ==========================================================================
 *
 * Two lists, one per Home: Retail (B2C — the website and the app) and
 * Wholesale (B2B). Each banner is in exactly one; each list has its own order.
 * A banner is shown when it is switched on, inside its dates (if any), and —
 * when it links a product — while that product is visible in its channel. The
 * server decides all of it; the status beside each banner is the server's own
 * reading.
 *
 * The image is the banner. It is shown whole at its own proportions, so wide
 * artwork (about 3:1) fills the space best.
 */

const ACCEPT = 'image/jpeg,image/png,image/webp,image/avif,image/gif';

const CHANNELS = {
  B2C: {
    tab: 'Retail (B2C)',
    home: 'Retail Home',
    description:
      'The artwork at the top of the retail Home, on the website and the app. A banner is shown while it is switched on and inside its dates, and only while the product it links is on the storefront.',
    empty: 'Add one, and it appears at the top of the retail Home on the website and the app.',
    deleted: 'from the retail Home on the website and the app',
  },
  B2B: {
    tab: 'Wholesale (B2B)',
    home: 'Wholesale Home',
    description:
      'The artwork at the top of the Wholesale Home. A banner is shown while it is switched on and inside its dates, and only while the product it links is in the wholesale catalogue.',
    empty: 'Add one, and it appears at the top of the Wholesale Home.',
    deleted: 'from the Wholesale Home',
  },
};
const channelFrom = (value) => (value === 'B2B' ? 'B2B' : 'B2C');

/** Products a banner of `channel` may link: the retail storefront's, or the wholesale catalogue's. */
async function searchProducts(channel, term) {
  if (channel === 'B2B') {
    const response = await apiClient.get(ENDPOINTS.customer.b2b.products, { params: { q: term, limit: 8 } });
    return { items: response.data?.data ?? [] };
  }
  return searchCatalog({ q: term, limit: 8 });
}

const STATUS = {
  LIVE: { label: 'Live', tone: 'success' },
  OFF: { label: 'Off', tone: 'neutral' },
  SCHEDULED: { label: 'Scheduled', tone: 'brand' },
  EXPIRED: { label: 'Ended', tone: 'neutral' },
  PRODUCT_UNAVAILABLE: { label: 'Product unavailable', tone: 'warning' },
};

/** `<input type="datetime-local">` wants local time without a zone. */
function toLocalInput(value) {
  if (!value) return '';
  const date = new Date(value);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}
const fromLocalInput = (value) => (value ? new Date(value).toISOString() : null);

function when(value) {
  return value ? new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : null;
}

function scheduleText(banner) {
  const start = when(banner.startAt);
  const end = when(banner.endAt);
  if (start && end) return `${start} – ${end}`;
  if (start) return `From ${start}`;
  if (end) return `Until ${end}`;
  return 'No dates — shown while switched on';
}

/* ------------------------------------------------------------ product picker */

/** Only what the storefront itself would show can be linked. */
function ProductPicker({ value, onChange, error, channel = 'B2C' }) {
  const [query, setQuery] = useState('');
  const [term, setTerm] = useState('');

  useEffect(() => {
    const timer = setTimeout(() => setTerm(query.trim()), 300);
    return () => clearTimeout(timer);
  }, [query]);

  const results = useQuery({
    queryKey: ['admin', 'banner-product-search', channel, term],
    queryFn: () => searchProducts(channel, term),
    enabled: term.length >= 2,
  });

  if (value) {
    return (
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium text-ink">Linked product</span>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border px-3 py-2">
          <span className="min-w-0 text-sm text-ink" data-testid="banner-product-selected">
            {value.name ?? 'A product'}
            {value.sku ? <span className="text-muted"> · {value.sku}</span> : null}
          </span>
          <Button size="sm" variant="ghost" onClick={() => onChange(null)}>
            Remove link
          </Button>
        </div>
        {error && <p className="text-sm text-danger">{error}</p>}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <Input
        label="Link a product (optional)"
        hint={
          channel === 'B2B'
            ? 'Search the wholesale catalogue. Only products business buyers can see are offered.'
            : 'Search the storefront. Only products shoppers can see are offered.'
        }
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        error={error}
        data-testid="banner-product-search"
      />
      {term.length >= 2 && (
        <ul className="flex flex-col divide-y divide-border rounded-xl border border-border" aria-label="Matching products">
          {results.isPending && <li className="px-3 py-2 text-sm text-muted">Searching…</li>}
          {results.isError && <li className="px-3 py-2 text-sm text-danger">{results.error.message}</li>}
          {results.data?.items?.length === 0 && <li className="px-3 py-2 text-sm text-muted">No products match.</li>}
          {results.data?.items?.map((product) => (
            <li key={product.id}>
              <button
                type="button"
                className="w-full px-3 py-2 text-left text-sm hover:bg-surface-muted"
                onClick={() => onChange({ id: product.id, name: product.name, sku: product.sku })}
              >
                {product.name}
                {product.sku ? <span className="text-muted"> · {product.sku}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------- form */

function BannerForm({ banner, channel: listChannel = 'B2C', onDone }) {
  const editing = Boolean(banner);
  const create = useCreateBanner();
  const update = useUpdateBanner();
  const replaceImage = useReplaceBannerImage();

  const [file, setFile] = useState(null);
  const [name, setName] = useState(banner?.name ?? '');
  const [altText, setAltText] = useState(banner?.altText ?? '');
  const [product, setProduct] = useState(banner?.product ?? null);
  const [channel, setChannel] = useState(banner?.channel ?? listChannel);
  const [isActive, setIsActive] = useState(banner?.isActive ?? true);
  const [startAt, setStartAt] = useState(toLocalInput(banner?.startAt));
  const [endAt, setEndAt] = useState(toLocalInput(banner?.endAt));
  const [localError, setLocalError] = useState(null);

  // A preview of the chosen file before anything is uploaded.
  const preview = useMemo(() => (file ? URL.createObjectURL(file) : null), [file]);
  useEffect(() => () => preview && URL.revokeObjectURL(preview), [preview]);

  const failure = create.error ?? update.error ?? replaceImage.error;
  const fieldErrors = failure?.fieldErrors ?? {};
  const busy = create.isPending || update.isPending || replaceImage.isPending;

  const submit = async (event) => {
    event.preventDefault();
    setLocalError(null);
    if (!editing && !file) {
      setLocalError('Choose an image for the banner.');
      return;
    }
    const fields = {
      name: name.trim(),
      altText: altText.trim(),
      channel,
      productId: product?.id ?? null,
      isActive,
      startAt: fromLocalInput(startAt),
      endAt: fromLocalInput(endAt),
    };
    try {
      if (editing) {
        await update.mutateAsync({ bannerId: banner.id, patch: fields });
        if (file) await replaceImage.mutateAsync({ bannerId: banner.id, file });
      } else {
        await create.mutateAsync({ file, fields });
      }
      onDone();
    } catch {
      // The error is the mutation's, shown below.
    }
  };

  const imageUrl = preview ?? banner?.image?.url;

  return (
    <Card data-testid="banner-form">
      <Card.Header title={editing ? `Edit “${banner.name}”` : 'Add a banner'} />
      <Card.Body>
        <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
          <div className="flex flex-col gap-2">
            <label htmlFor="banner-image" className="text-sm font-medium text-ink">
              {editing ? 'Replace the image (optional)' : 'Banner image'}
            </label>
            <input
              id="banner-image"
              type="file"
              accept={ACCEPT}
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
              className="text-sm file:mr-3 file:rounded-full file:border-0 file:bg-brand-50 file:px-4 file:py-2 file:font-semibold file:text-brand-700"
              data-testid="banner-image-input"
            />
            <p className="text-xs text-muted">
              Wide artwork works best — about 3:1, for example 1500 × 500 pixels. It is shown whole on the website and
              the app. JPEG, PNG, WebP, AVIF or GIF, up to 5 MB.
            </p>
            {imageUrl && (
              <div className="overflow-hidden rounded-xl border border-border bg-surface-muted">
                <img src={imageUrl} alt="Banner preview" className="mx-auto max-h-56 w-full object-contain" data-testid="banner-preview" />
              </div>
            )}
          </div>

          <Input
            label="Name (only administrators see this)"
            value={name}
            onChange={(event) => setName(event.target.value)}
            error={fieldErrors.name}
            required
            data-testid="banner-name"
          />
          <Input
            label="Image description"
            hint="What the banner says, for shoppers using a screen reader."
            value={altText}
            onChange={(event) => setAltText(event.target.value)}
            error={fieldErrors.altText}
            required
            data-testid="banner-alt"
          />
          <div className="flex flex-col gap-1.5">
            <label htmlFor="banner-channel" className="text-sm font-medium text-ink">
              Shows on
            </label>
            <select
              id="banner-channel"
              value={channel}
              onChange={(event) => setChannel(channelFrom(event.target.value))}
              className="h-11 rounded-xl border border-border bg-surface px-3 text-sm text-ink"
              data-testid="banner-channel"
            >
              <option value="B2C">{CHANNELS.B2C.home} (B2C)</option>
              <option value="B2B">{CHANNELS.B2B.home} (B2B)</option>
            </select>
            {fieldErrors.channel && <p className="text-sm text-danger">{fieldErrors.channel}</p>}
          </div>
          <ProductPicker value={product} onChange={setProduct} error={fieldErrors.productId} channel={channel} />

          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label="Starts (optional)"
              type="datetime-local"
              value={startAt}
              onChange={(event) => setStartAt(event.target.value)}
              error={fieldErrors.startAt}
            />
            <Input
              label="Ends (optional)"
              type="datetime-local"
              value={endAt}
              onChange={(event) => setEndAt(event.target.value)}
              error={fieldErrors.endAt}
            />
          </div>
          <Checkbox label="Switched on" checked={isActive} onChange={(event) => setIsActive(event.target.checked)} />

          {(localError || failure) && <Alert tone="danger">{localError ?? failure.message}</Alert>}

          <div className="flex flex-wrap gap-2">
            <Button type="submit" isLoading={busy} data-testid="banner-save">
              {editing ? 'Save changes' : 'Add banner'}
            </Button>
            <Button type="button" variant="secondary" onClick={onDone} disabled={busy}>
              Cancel
            </Button>
          </div>
        </form>
      </Card.Body>
    </Card>
  );
}

/* ------------------------------------------------------------------- page */

export function AdminBanners() {
  useDocumentTitle('Home banners');
  // The list on screen, kept in the address so a reload or a link stays on it.
  const [params, setParams] = useSearchParams();
  const channel = channelFrom(params.get('channel'));
  const copy = CHANNELS[channel];
  const query = useAdminBanners(channel);
  const setActive = useSetBannerActive();
  const reorder = useReorderBanners();
  const remove = useDeleteBanner();

  const [editing, setEditing] = useState(null); // a banner, 'new', or null
  const [deleting, setDeleting] = useState(null);

  const banners = query.data ?? [];
  const actionError = setActive.error ?? reorder.error ?? remove.error;

  const move = (index, step) => {
    const ids = banners.map((banner) => banner.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(index + step, 0, moved);
    reorder.mutate({ channel, bannerIds: ids });
  };

  const showChannel = (next) => {
    setEditing(null);
    setParams(next === 'B2C' ? {} : { channel: next }, { replace: true });
  };

  return (
    <Container className="flex flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-ink">Home banners</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted">{copy.description}</p>
        </div>
        {editing === null && (
          <Button onClick={() => setEditing('new')} data-testid="banner-add">
            Add banner
          </Button>
        )}
      </header>

      <div role="tablist" aria-label="Which Home" className="flex flex-wrap gap-2" data-testid="banner-channel-tabs">
        {['B2C', 'B2B'].map((each) => (
          <button
            key={each}
            type="button"
            role="tab"
            aria-selected={channel === each}
            onClick={() => showChannel(each)}
            className={
              channel === each
                ? 'rounded-full bg-brand-600 px-4 py-2 text-sm font-semibold text-white'
                : 'rounded-full border border-border bg-surface px-4 py-2 text-sm font-semibold text-ink hover:bg-surface-muted'
            }
          >
            {CHANNELS[each].tab}
          </button>
        ))}
      </div>

      {editing && (
        <BannerForm
          key={editing === 'new' ? `new-${channel}` : editing.id}
          banner={editing === 'new' ? null : editing}
          channel={channel}
          onDone={() => setEditing(null)}
        />
      )}

      {actionError && <Alert tone="danger">{actionError.message}</Alert>}

      {query.isPending && <SkeletonRows rows={3} label="Loading banners…" />}
      {query.isError && (
        <Alert tone="danger" title="Could not load the banners">
          {query.error.message}
        </Alert>
      )}
      {query.isSuccess && banners.length === 0 && (
        <EmptyState
          title="No banners yet"
          description={copy.empty}
        />
      )}

      {banners.length > 0 && (
        <ol className="flex flex-col gap-3" aria-label="Banners, in the order shoppers see them" data-testid="banner-list">
          {banners.map((banner, index) => {
            const status = STATUS[banner.status] ?? STATUS.OFF;
            return (
              <li key={banner.id} data-testid={`banner-row-${banner.id}`}>
                <Card>
                  <Card.Body className="flex flex-col gap-4 sm:flex-row sm:items-center">
                    <div className="w-full shrink-0 overflow-hidden rounded-xl bg-surface-muted sm:w-56">
                      <img src={banner.image.url} alt={banner.altText} className="mx-auto max-h-28 w-full object-contain" />
                    </div>
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-muted">#{index + 1}</span>
                        <span className="font-semibold text-ink">{banner.name}</span>
                        <Badge tone={status.tone}>{status.label}</Badge>
                      </div>
                      <p className="text-sm text-muted">
                        {banner.product
                          ? `Links to ${banner.product.name ?? 'a product'}${banner.product.visible ? '' : ' — not on the storefront'}`
                          : 'No product link'}
                      </p>
                      <p className="text-xs text-muted">{scheduleText(banner)}</p>
                    </div>
                    <div className="flex flex-wrap gap-2 sm:flex-col sm:items-end">
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={index === 0 || reorder.isPending}
                          onClick={() => move(index, -1)}
                          aria-label={`Move ${banner.name} up`}
                        >
                          ↑
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={index === banners.length - 1 || reorder.isPending}
                          onClick={() => move(index, 1)}
                          aria-label={`Move ${banner.name} down`}
                        >
                          ↓
                        </Button>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={setActive.isPending}
                          onClick={() => setActive.mutate({ bannerId: banner.id, isActive: !banner.isActive })}
                        >
                          {banner.isActive ? 'Switch off' : 'Switch on'}
                        </Button>
                        <Button size="sm" variant="secondary" onClick={() => setEditing(banner)}>
                          Edit
                        </Button>
                        <Button size="sm" variant="danger" onClick={() => setDeleting(banner)}>
                          Delete
                        </Button>
                      </div>
                    </div>
                  </Card.Body>
                </Card>
              </li>
            );
          })}
        </ol>
      )}

      <ConfirmDialog
        open={Boolean(deleting)}
        title="Delete this banner?"
        description={deleting ? `“${deleting.name}” and its image are removed for good, ${copy.deleted}.` : ''}
        confirmLabel="Delete banner"
        isLoading={remove.isPending}
        onCancel={() => setDeleting(null)}
        onConfirm={() => remove.mutate(deleting.id, { onSettled: () => setDeleting(null) })}
      />
    </Container>
  );
}

export default AdminBanners;
