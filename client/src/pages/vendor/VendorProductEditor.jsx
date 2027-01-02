import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Spinner } from '@/components/ui/Spinner';
import { AddCategoryModal } from '@/features/vendor/AddCategoryModal';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { toMinor, fromMinor, formatMoney } from '@/lib/money';
import { ProductImage } from '@/features/catalog/ProductImage';
import {
  useCategories,
  useVendorProduct,
  useCreateProduct,
  useUpdateProduct,
  useConfigureChannel,
  useRemoveChannel,
  useSubmitProduct,
  useUploadProductMedia,
  useDeleteProductMedia,
} from '@/features/vendor/useVendorProducts';
import { useInventory, useAdjustStock } from '@/features/vendor/useInventory';
import { LIMITS, checkProductDescription, checkProductName } from '@/lib/fieldRules';

/**
 * Create and edit one product.
 *
 * ONE PRODUCT, TWO CONFIGURATIONS. The retail and wholesale panels write to
 * separate endpoints, and the backend asserts that saving one never disturbs
 * the other. This page reflects that: they are separate forms with separate
 * save buttons, so a seller cannot accidentally submit wholesale terms while
 * correcting a retail typo.
 *
 * Money is entered in rupees and converted to integer paise exactly once, in
 * `money()` below. Nothing between the input and the API sees a decimal.
 */

/**
 * The two statuses a seller may NOT edit, mirroring `assertEditable` on the
 * server: an archived product is finished with, and one sitting in the review
 * queue must be withdrawn before it changes under the reviewer.
 *
 * Stated as the LOCKED set rather than the editable one because that is how the
 * server states it. The previous allow-list here (`DRAFT`, `REJECTED`) locked
 * the whole editor — every field, both channel forms, and the wholesale Enable
 * button — for a PUBLISHED product, which is the overwhelming majority of a
 * working catalogue. The API accepts those edits: it returns the product to
 * DRAFT for re-review (`demoteIfPublished`), which is the point of the flow.
 */
const LOCKED_STATUSES = ['ARCHIVED', 'PENDING_REVIEW'];

/**
 * Editing one of these returns the product to DRAFT and pulls it from sale
 * until the team approves it again — worth saying before the seller clicks save.
 */
const LIVE_STATUSES = ['PUBLISHED', 'APPROVED'];

/**
 * Who gets the "Submit for review" button.
 *
 * Deliberately UNCHANGED from the statuses that used to gate the whole editor:
 * widening `editable` must not start offering the button on a live product,
 * because the product state machine has no PUBLISHED -> PENDING_REVIEW edge. A
 * live product reaches review by being edited, which demotes it to DRAFT and
 * lands it here on the next render.
 */
const SUBMITTABLE_STATUSES = ['DRAFT', 'REJECTED'];

/** Rupees from a form field -> integer paise, or undefined when blank. */
const money = (value) => {
  const minor = toMinor(value);
  return minor === null ? undefined : minor;
};

export function VendorProductEditor() {
  const { productId } = useParams();
  const isNew = !productId;
  const navigate = useNavigate();

  useDocumentTitle(isNew ? 'New product' : 'Edit product');

  const categoryQuery = useCategories();
  const categories = categoryQuery.data;
  const { data, isPending, isError, error } = useVendorProduct(productId);

  if (!isNew && isPending) {
    return (
      <Container className="flex items-center gap-2 py-16 text-sm text-muted">
        <Spinner size="sm" /> Loading product…
      </Container>
    );
  }

  if (!isNew && isError) {
    return (
      <Container className="py-8">
        <Alert tone="danger" title={error.status === 404 ? 'Product not found' : 'Could not load'}>
          <p>{error.status === 404 ? 'This product does not exist, or it is not yours.' : error.message}</p>
          <Link to="/vendor/products">
            <Button variant="secondary" size="sm" className="mt-2">
              Back to your products
            </Button>
          </Link>
        </Alert>
      </Container>
    );
  }

  return isNew ? (
    <CreateForm
      categories={categories ?? []}
      categoryQuery={categoryQuery}
      onCreated={(id) => navigate(`/vendor/products/${id}`)}
    />
  ) : (
    <EditView
      product={data.product}
      readiness={data.readiness}
      suspension={data.suspension ?? null}
      reviewHold={data.reviewHold ?? null}
      categories={categories ?? []}
      categoryQuery={categoryQuery}
    />
  );
}

/**
 * The sentinel the "add" option carries.
 *
 * A value no ObjectId can collide with, so the change handler can tell "open
 * the dialog" from "the seller picked a real category" without a second piece
 * of state tracking which option is which.
 */
const ADD_CATEGORY_OPTION = '__add_new_category__';

/**
 * The option list both category dropdowns use.
 *
 * Shared rather than written twice: the create form and the edit panel showed
 * the same list before this change and must keep showing the same list after
 * it, including the indentation that conveys depth.
 */
function categoryOptions(categories, { placeholder = true } = {}) {
  return [
    ...(placeholder ? [{ value: '', label: 'Choose a category' }] : []),
    ...categories.map((category) => ({
      value: category.id,
      label: '\u2014 '.repeat(category.depth) + category.name,
    })),
    { value: ADD_CATEGORY_OPTION, label: '+ Request New Category' },
  ];
}

/**
 * Why the category list is empty, when it is.
 *
 * Three different things used to look the same — an empty dropdown: the list
 * still loading, the request having failed, and there genuinely being no
 * categories. Only the last is something the seller cannot fix by waiting or
 * trying again, and none of them was said. No category is ever supplied from
 * here: the list is the server's, or it is empty.
 */
function CategoryNotice({ query }) {
  if (query.isPending) {
    return (
      <p className="flex items-center gap-2 text-xs text-muted">
        <Spinner size="sm" /> Loading categories…
      </p>
    );
  }

  if (query.isError) {
    return (
      <Alert tone="danger" title="Could not load the categories">
        <p className="text-sm">{query.error.message}</p>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="mt-2"
          isLoading={query.isFetching}
          onClick={() => query.refetch()}
        >
          Try again
        </Button>
      </Alert>
    );
  }

  if ((query.data ?? []).length === 0) {
    return (
      <Alert tone="warning" title="No categories have been set up yet">
        <p className="text-sm">An administrator has to add one before a product can be filed under it.</p>
      </Alert>
    );
  }

  return null;
}

/* -------------------------------------------------------------------------- */

function CreateForm({ categories, categoryQuery, onCreated }) {
  const createProduct = useCreateProduct();
  const [form, setForm] = useState({
    name: '',
    sku: '',
    brand: '',
    category: '',
    description: '',
    mrp: '',
    retailPrice: '',
    offerPrice: '',
  });
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState(null);
  const [addingCategory, setAddingCategory] = useState(false);

  const change = (event) => {
    const { name, value } = event.target;

    /**
     * The "add" option is a command, not a value.
     *
     * It must never land in `form.category`, or the form would submit the
     * sentinel as a category id. The dialog opens and the field keeps whatever
     * it already had, so cancelling leaves the form exactly as it was.
     */
    if (name === 'category' && value === ADD_CATEGORY_OPTION) {
      setAddingCategory(true);
      return;
    }

    setForm((current) => ({ ...current, [name]: value }));
    setFieldErrors((current) => ({ ...current, [name]: undefined }));
  };

  /** The category they chose from the dialog (one that already exists) is selected for them. */
  const categoryCreated = (category) => {
    setForm((current) => ({ ...current, category: category.id }));
    setFieldErrors((current) => ({ ...current, category: undefined }));
  };

  const submit = async (event) => {
    event.preventDefault();
    if (createProduct.isPending) return;
    setFormError(null);
    setFieldErrors({});

    // The server's own rules (lib/fieldRules.js), checked before sending.
    const name = checkProductName(form.name);
    const description = checkProductDescription(form.description);
    if (name.error || description.error) {
      setFieldErrors({ name: name.error ?? undefined, description: description.error ?? undefined });
      return;
    }

    try {
      const product = await createProduct.mutateAsync({
        name: name.value,
        sku: form.sku,
        brand: form.brand || undefined,
        category: form.category,
        description: form.description || undefined,
        // Every new product starts retail-only; wholesale is added on the
        // edit page once the basics are saved.
        channels: ['B2C'],
        b2c: {
          mrp: money(form.mrp),
          retailPrice: money(form.retailPrice),
          offerPrice: money(form.offerPrice),
        },
      });
      onCreated(product.product.id);
    } catch (mutationError) {
      setFieldErrors(mutationError.fieldErrors ?? {});
      setFormError(mutationError.message);
    }
  };

  return (
    <Container size="default" className="flex flex-col gap-6">
      <header>
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">New product</h1>
        <p className="mt-1 text-sm text-muted">
          Saves as a draft. You add images, wholesale terms and submit for review next.
        </p>
      </header>

      <Card>
        <Card.Body>
          <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
            {formError && <Alert tone="danger">{formError}</Alert>}

            <div className="grid gap-4 sm:grid-cols-2">
              <Input label="Product name" name="name" value={form.name} onChange={change} error={fieldErrors.name} maxLength={LIMITS.productName.max} required />
              <Input label="SKU" name="sku" value={form.sku} onChange={change} error={fieldErrors.sku} hint="Unique within your catalogue" maxLength={60} required />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <Input label="Brand" name="brand" value={form.brand} onChange={change} error={fieldErrors.brand} maxLength={120} />
              <Select
                label="Category"
                name="category"
                value={form.category}
                onChange={change}
                error={fieldErrors.category}
                options={categoryOptions(categories)}
              />
            </div>
            <CategoryNotice query={categoryQuery} />

            <AddCategoryModal
              open={addingCategory}
              onClose={() => setAddingCategory(false)}
              onCreated={categoryCreated}
              categories={categories}
            />

            <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
              Description
              <textarea
                name="description"
                rows={4}
                maxLength={LIMITS.productDescription.max}
                value={form.description}
                onChange={change}
                className="rounded-xl border border-border-strong bg-surface px-3.5 py-2.5 text-sm text-ink transition-[border-color,box-shadow] hover:border-ink/30 focus:border-brand-600 focus:outline-none focus:ring-4 focus:ring-brand-600/15"
              />
              {fieldErrors.description && (
                <span role="alert" className="text-xs font-normal text-danger">{fieldErrors.description}</span>
              )}
            </label>

            <fieldset className="grid gap-4 sm:grid-cols-3">
              <legend className="mb-2 text-sm font-medium text-ink">Retail pricing (₹)</legend>
              <Input label="MRP" name="mrp" inputMode="decimal" value={form.mrp} onChange={change} error={fieldErrors['b2c.mrp']} required />
              <Input label="Selling price" name="retailPrice" inputMode="decimal" value={form.retailPrice} onChange={change} error={fieldErrors['b2c.retailPrice']} required />
              <Input label="Offer price" name="offerPrice" inputMode="decimal" value={form.offerPrice} onChange={change} error={fieldErrors['b2c.offerPrice']} hint="Optional" />
            </fieldset>

            <div className="flex justify-end gap-2">
              <Link to="/vendor/products">
                <Button variant="secondary">Cancel</Button>
              </Link>
              <Button type="submit" isLoading={createProduct.isPending}>
                Save draft
              </Button>
            </div>
          </form>
        </Card.Body>
      </Card>
    </Container>
  );
}

/* -------------------------------------------------------------------------- */

function EditView({ product, readiness, suspension, reviewHold, categories, categoryQuery }) {
  const submitProduct = useSubmitProduct();
  const editable = !LOCKED_STATUSES.includes(product.status);
  const returnsToReview = LIVE_STATUSES.includes(product.status);
  const submittable = SUBMITTABLE_STATUSES.includes(product.status);

  return (
    <Container className="flex flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link to="/vendor/products" className="text-sm">
            ← Your products
          </Link>
          <h1 className="mt-1 text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">{product.name}</h1>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted">
            SKU {product.sku}
            <Badge tone={product.status === 'PUBLISHED' ? 'success' : 'neutral'}>
              {product.status.replace('_', ' ')}
            </Badge>
          </p>
        </div>

        {submittable && (
          <Button
            onClick={() => submitProduct.mutate(product.id)}
            isLoading={submitProduct.isPending}
            disabled={readiness.length > 0}
          >
            Submit for review
          </Button>
        )}
      </header>

      {!editable && product.status !== 'PENDING_REVIEW' && (
        <Alert tone="info">This product is archived and can no longer be edited.</Alert>
      )}

      {product.status === 'PENDING_REVIEW' && <ReviewHoldNotice hold={reviewHold} />}

      {product.status === 'SUSPENDED' && (
        <div data-testid="product-suspended-notice">
        <Alert tone="danger" title="Suspended by the platform team">
          {suspension?.reason && (
            <p>
              <span className="font-medium">Reason:</span> {suspension.reason}
            </p>
          )}
          <p className="mt-1">
            It is not visible to buyers. To fix it, correct the listing below: saving any change
            moves it to <strong>Draft</strong>. It goes live again only after you submit it for
            review and the team approves it.
          </p>
        </Alert>
        </div>
      )}

      {returnsToReview && (
        <Alert tone="warning" title="This product is live">
          Saving any change here returns it to draft for re-review, and it stops appearing to
          buyers until the team approves it again.
        </Alert>
      )}

      {readiness.length > 0 && submittable && (
        <Alert tone="warning" title="Not ready to submit yet">
          <ul className="mt-1 list-inside list-disc text-sm">
            {readiness.map((issue) => (
              <li key={issue.field}>{issue.message}</li>
            ))}
          </ul>
        </Alert>
      )}

      {submitProduct.isError && <Alert tone="danger">{submitProduct.error.message}</Alert>}

      <MediaPanel product={product} editable={editable} />
      <CommonPanel product={product} categories={categories} categoryQuery={categoryQuery} editable={editable} />
      <ChannelPanel product={product} channel="B2C" editable={editable} />
      <ChannelPanel product={product} channel="B2B" editable={editable} />
    </Container>
  );
}

function MediaPanel({ product, editable }) {
  const upload = useUploadProductMedia();
  const remove = useDeleteProductMedia();
  const [file, setFile] = useState(null);

  return (
    <Card>
      <Card.Header title="Images" description="The first image is used in listings." />
      <Card.Body className="flex flex-col gap-4">
        {upload.isError && <Alert tone="danger">{upload.error.message}</Alert>}

        {product.media.length === 0 ? (
          <p className="text-sm text-muted">No images yet. At least one is required to submit.</p>
        ) : (
          <ul className="flex flex-wrap gap-3">
            {product.media.map((asset) => (
              <li key={asset.publicId} className="relative">
                <span className="block size-24 overflow-hidden rounded-xl border border-border-subtle">
                  <ProductImage src={asset.url} alt={asset.alt ?? product.name} />
                </span>
                {editable && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="mt-1 w-full"
                    onClick={() => remove.mutate({ productId: product.id, publicId: asset.publicId })}
                  >
                    Remove
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}

        {editable && (
          <form
            className="flex flex-wrap items-end gap-3 border-t border-border-subtle pt-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (file) upload.mutate({ productId: product.id, file });
              setFile(null);
              event.currentTarget.reset();
            }}
          >
            <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
              Add an image
              <input
                type="file"
                accept="image/*"
                onChange={(event) => setFile(event.target.files?.[0] ?? null)}
                className="text-sm text-muted file:mr-3 file:cursor-pointer file:rounded-full file:border file:border-solid file:border-border-strong file:bg-surface file:px-4 file:py-1.5 file:text-sm file:font-semibold file:text-ink hover:file:bg-surface-muted"
              />
            </label>
            <Button type="submit" variant="secondary" disabled={!file} isLoading={upload.isPending}>
              Upload
            </Button>
          </form>
        )}
      </Card.Body>
    </Card>
  );
}

function CommonPanel({ product, categories, categoryQuery, editable }) {
  const update = useUpdateProduct();
  const [form, setForm] = useState({
    name: product.name ?? '',
    brand: product.brand ?? '',
    category: product.category ?? '',
    description: product.description ?? '',
    shortDescription: product.shortDescription ?? '',
    warrantyMonths: product.warranty?.months ? String(product.warranty.months) : '',
    warrantyProvider: product.warranty?.provider ?? 'MANUFACTURER',
    warrantyCoverage: product.warranty?.coverage ?? '',
  });
  const [saved, setSaved] = useState(false);
  // A rule the details break, found before sending (lib/fieldRules.js).
  const [nameProblem, setNameProblem] = useState(null);
  const [addingCategory, setAddingCategory] = useState(false);

  /** The details as the API takes them. No months, no warranty: it is removed, not guessed. */
  const toPatch = ({ warrantyMonths, warrantyProvider, warrantyCoverage, ...details }) => ({
    ...details,
    warranty: warrantyMonths.trim()
      ? {
          months: Number(warrantyMonths),
          provider: warrantyProvider,
          ...(warrantyCoverage.trim() ? { coverage: warrantyCoverage.trim() } : {}),
        }
      : null,
  });

  const change = (event) => {
    const { name, value } = event.target;

    // A command, not a value — never let the sentinel reach `form.category`.
    if (name === 'category' && value === ADD_CATEGORY_OPTION) {
      setAddingCategory(true);
      return;
    }

    setForm((current) => ({ ...current, [name]: value }));
    setSaved(false);
  };

  const categoryCreated = (category) => {
    setForm((current) => ({ ...current, category: category.id }));
    setSaved(false);
  };

  return (
    <Card>
      <Card.Header title="Product details" description="Shared by every channel this product sells in." />
      <Card.Body>
        <form
          className="flex flex-col gap-4"
          onSubmit={async (event) => {
            event.preventDefault();
            if (update.isPending) return;
            // The server's own rules (lib/fieldRules.js), checked before sending.
            const problem =
              checkProductName(form.name).error ??
              checkProductDescription(form.shortDescription, {
                label: 'Short description',
                max: LIMITS.productShortDescription.max,
              }).error ??
              checkProductDescription(form.description).error;
            setNameProblem(problem);
            if (problem) return;
            await update.mutateAsync({ productId: product.id, patch: toPatch(form) });
            setSaved(true);
          }}
        >
          {nameProblem && <Alert tone="danger">{nameProblem}</Alert>}
          {update.isError && <Alert tone="danger">{update.error.message}</Alert>}
          {saved && <Alert tone="success">Saved.</Alert>}

          <div className="grid gap-4 sm:grid-cols-2">
            <Input label="Name" name="name" value={form.name} onChange={change} disabled={!editable} maxLength={LIMITS.productName.max} />
            <Input label="Brand" name="brand" value={form.brand} onChange={change} disabled={!editable} maxLength={120} />
          </div>

          <Select
            label="Category"
            name="category"
            value={form.category}
            onChange={change}
            disabled={!editable}
            options={categoryOptions(categories, { placeholder: false })}
          />
          <CategoryNotice query={categoryQuery} />

          <AddCategoryModal
            open={addingCategory}
            onClose={() => setAddingCategory(false)}
            onCreated={categoryCreated}
            categories={categories}
          />

          <Input label="Short description" name="shortDescription" value={form.shortDescription} onChange={change} disabled={!editable} maxLength={LIMITS.productShortDescription.max} />

          <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
            Description
            <textarea
              name="description"
              rows={5}
              maxLength={LIMITS.productDescription.max}
              value={form.description}
              onChange={change}
              disabled={!editable}
              className="rounded-xl border border-border-strong bg-surface px-3.5 py-2.5 text-sm text-ink transition-[border-color,box-shadow] hover:border-ink/30 focus:border-brand-600 focus:outline-none focus:ring-4 focus:ring-brand-600/15 disabled:bg-surface-muted"
            />
          </label>

          <fieldset className="flex flex-col gap-4 rounded-xl border border-border-subtle p-4">
            <legend className="px-1 text-sm font-semibold text-ink">Warranty</legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <Input
                label="Warranty (months)"
                name="warrantyMonths"
                inputMode="numeric"
                value={form.warrantyMonths}
                onChange={change}
                hint="12 = 1 year. Leave empty if there is none."
                error={update.error?.fieldErrors?.['warranty.months']}
                disabled={!editable}
              />
              <Select
                label="Provided by"
                name="warrantyProvider"
                value={form.warrantyProvider}
                onChange={change}
                disabled={!editable || !form.warrantyMonths.trim()}
                options={[
                  { value: 'MANUFACTURER', label: 'Manufacturer' },
                  { value: 'SELLER', label: 'Seller' },
                ]}
              />
            </div>
            <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
              What the warranty covers
              <textarea
                name="warrantyCoverage"
                rows={3}
                maxLength={1000}
                value={form.warrantyCoverage}
                onChange={change}
                disabled={!editable || !form.warrantyMonths.trim()}
                className="rounded-xl border border-border-strong bg-surface px-3.5 py-2.5 text-sm text-ink transition-[border-color,box-shadow] hover:border-ink/30 focus:border-brand-600 focus:outline-none focus:ring-4 focus:ring-brand-600/15 disabled:bg-surface-muted"
              />
            </label>
          </fieldset>

          {editable && (
            <div className="flex justify-end">
              <Button type="submit" isLoading={update.isPending}>
                Save details
              </Button>
            </div>
          )}
        </form>
      </Card.Body>
    </Card>
  );
}

/**
 * One channel's commercial configuration.
 *
 * Saves through its own endpoint. Enabling a channel here does not touch the
 * other one — the backend asserts that, and this form has no way to send the
 * other channel's fields anyway.
 */
/**
 * The stock figure a seller types, or `null` if it is not a usable quantity.
 *
 * Deliberately stricter than `Number()`: that accepts `1.5`, `-2`, `1e3` and
 * `' '`, all of which the server would then refuse. Rejecting them here means
 * a typo never reaches the wire, so a malformed stock value cannot abort a
 * save half-way through — see `save` below.
 *
 * Shape only. Whether the quantity is ALLOWED — whether it would drop on-hand
 * below the units live orders have reserved — is the server's question, and is
 * asked nowhere else.
 */
function parseStockQuantity(raw) {
  const text = String(raw ?? '').trim();
  return /^\d+$/.test(text) ? Number(text) : null;
}

/**
 * Which bucket holds the retail figure.
 *
 * SHARED keeps one pool in `ALL` that both channels draw from; SPLIT keeps a
 * separate `B2C` bucket. `inventory.service.js::adjustStock` resolves the
 * bucket the same way from the same `mode`, so the number shown here is the
 * number a save writes to.
 */
function retailBucket(inventory) {
  if (!inventory) return null;
  return inventory.mode === 'SPLIT'
    ? (inventory.buckets?.B2C ?? null)
    : (inventory.buckets?.ALL ?? null);
}

function ChannelPanel({ product, channel, editable }) {
  const isRetail = channel === 'B2C';
  const config = isRetail ? product.b2c : product.b2b;
  const enabled = product.channels.includes(channel);

  const configure = useConfigureChannel();
  const removeChannel = useRemoveChannel();

  /**
   * STOCK IS NOT PART OF THE CHANNEL CONFIGURATION.
   *
   * Quantities live in the Inventory collection and move only through
   * `POST /vendor/inventory/:productId/adjust` — the same endpoint and the same
   * hooks the inventory page uses. Nothing about stock is added to the
   * `config` payload below, because the channel endpoint neither accepts nor
   * stores it, and a quantity on the product document would be a second
   * version of a number that reservations are counted against.
   *
   * Retail only: this panel also renders for B2B, and a null product id leaves
   * `useInventory` disabled so the wholesale panel issues no request.
   */
  const inventoryQuery = useInventory(isRetail ? product.id : null);
  const adjustStock = useAdjustStock();

  const inventory = inventoryQuery.data?.inventory ?? null;
  const stockOnHand = retailBucket(inventory)?.onHand ?? null;

  /**
   * `null` means "the seller has not touched the field", so it shows whatever
   * the server last said. Holding the edit separately from the fetched value is
   * what lets a refetch — a colleague restocking, an order reserving units —
   * land without overwriting a number being typed, and it is also what makes
   * the field show the SAVED quantity afterwards rather than the typed one:
   * `save` clears this back to `null` and the refetch supplies the figure.
   */
  const [stockEdit, setStockEdit] = useState(null);
  const [stockError, setStockError] = useState(null);

  const stockValue = stockEdit ?? (stockOnHand === null ? '' : String(stockOnHand));

  const changeStock = (event) => {
    setStockEdit(event.target.value);
    setStockError(null);
    setSaved(false);
  };
  const [open, setOpen] = useState(enabled);
  const [saved, setSaved] = useState(false);
  const [formError, setFormError] = useState(null);
  const [fieldErrors, setFieldErrors] = useState({});

  const [form, setForm] = useState(() =>
    isRetail
      ? {
          mrp: fromMinor(config?.mrp ?? null),
          retailPrice: fromMinor(config?.retailPrice ?? null),
          offerPrice: fromMinor(config?.offerPrice ?? null),
          taxRateBasisPoints: String(config?.taxRateBasisPoints ?? 0),
          minimumOrderQuantity: String(config?.minimumOrderQuantity ?? 1),
          deliveryChargeMinor: fromMinor(config?.deliveryChargeMinor ?? 0),
          returnWindowDays: String(config?.returnWindowDays ?? 0),
        }
      : {
          wholesalePrice: fromMinor(config?.wholesalePrice ?? null),
          moq: String(config?.moq ?? 50),
          leadTimeDays: String(config?.leadTimeDays ?? ''),
          paymentTerms: config?.paymentTerms ?? '',
          rfqEnabled: config?.rfqEnabled ?? true,
          chatEnabled: config?.chatEnabled ?? true,
          negotiationEnabled: config?.negotiationEnabled ?? true,
        },
  );

  const [tiers, setTiers] = useState(() =>
    (config?.tierPrices ?? []).map((tier) => ({
      minQuantity: String(tier.minQuantity),
      maxQuantity: tier.maxQuantity == null ? '' : String(tier.maxQuantity),
      unitPrice: fromMinor(tier.unitPrice),
    })),
  );

  const change = (event) => {
    const { name, value, type, checked } = event.target;
    setForm((current) => ({ ...current, [name]: type === 'checkbox' ? checked : value }));
    setSaved(false);
  };

  const save = async (event) => {
    event.preventDefault();
    setFormError(null);
    setFieldErrors({});

    const payload = isRetail
      ? {
          mrp: money(form.mrp),
          retailPrice: money(form.retailPrice),
          offerPrice: money(form.offerPrice),
          taxRateBasisPoints: Number(form.taxRateBasisPoints) || 0,
          minimumOrderQuantity: Number(form.minimumOrderQuantity) || 1,
          deliveryChargeMinor: money(form.deliveryChargeMinor) ?? 0,
          returnWindowDays: Number(form.returnWindowDays) || 0,
        }
      : {
          wholesalePrice: money(form.wholesalePrice),
          moq: Number(form.moq) || 1,
          leadTimeDays: form.leadTimeDays ? Number(form.leadTimeDays) : undefined,
          paymentTerms: form.paymentTerms || undefined,
          rfqEnabled: form.rfqEnabled,
          chatEnabled: form.chatEnabled,
          negotiationEnabled: form.negotiationEnabled,
          tierPrices: tiers
            .filter((tier) => tier.minQuantity && tier.unitPrice)
            .map((tier) => ({
              minQuantity: Number(tier.minQuantity),
              maxQuantity: tier.maxQuantity ? Number(tier.maxQuantity) : null,
              unitPrice: money(tier.unitPrice),
            })),
        };

    /**
     * Read the stock field BEFORE either write, so a malformed quantity stops
     * the save while nothing has been sent. Checking it between the two writes
     * would leave pricing saved and stock not, for a mistake we can see here.
     */
    let nextStock;
    if (isRetail && stockEdit !== null) {
      nextStock = parseStockQuantity(stockEdit);
      if (nextStock === null) {
        setStockError('Enter a whole number — 0 or more.');
        return;
      }
    }

    try {
      await configure.mutateAsync({ productId: product.id, channel, config: payload });
    } catch (mutationError) {
      setFieldErrors(mutationError.fieldErrors ?? {});
      setFormError(mutationError.message);
      return;
    }

    /**
     * Only when it CHANGED. Every adjustment writes an audit record and moves
     * `lastAdjustedAt`, so saving a price would otherwise log a stock-take that
     * never happened and bury the real ones.
     */
    if (nextStock !== undefined && nextStock !== stockOnHand) {
      try {
        await adjustStock.mutateAsync({
          productId: product.id,
          setTo: nextStock,
          channel,
          reason: 'Set from the product editor',
        });
      } catch (stockMutationError) {
        /**
         * Pricing is already saved and cannot be unsaid — there is no
         * transaction spanning two endpoints. Say precisely that, rather than
         * a success alert that would leave the seller believing a quantity the
         * server refused. The commonest refusal here is reducing on-hand below
         * reserved units, and the server's message names the figure.
         */
        setStockError(stockMutationError.message);
        setFormError('Pricing was saved. The stock quantity was not.');
        return;
      }
    }

    // Fall back to the server's figure now that the refetch is in flight.
    setStockEdit(null);
    setSaved(true);
  };

  return (
    <Card>
      <Card.Header
        title={isRetail ? 'Retail (B2C)' : 'Wholesale (B2B)'}
        description={
          isRetail
            ? 'What individual shoppers pay.'
            : 'MOQ, tier pricing and terms for business buyers. Never shown to retail shoppers.'
        }
        action={
          <div className="flex items-center gap-2">
            {enabled ? <Badge tone="success">Enabled</Badge> : <Badge>Not enabled</Badge>}
            {!open && editable && (
              <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
                {enabled ? 'Edit' : 'Enable'}
              </Button>
            )}
          </div>
        }
      />

      {open && (
        <Card.Body>
          <form className="flex flex-col gap-4" onSubmit={save}>
            {formError && <Alert tone="danger">{formError}</Alert>}
            {saved && <Alert tone="success">{channel} configuration saved.</Alert>}

            {isRetail ? (
              <>
                <div className="grid gap-4 sm:grid-cols-3">
                  <Input label="MRP (₹)" name="mrp" inputMode="decimal" value={form.mrp} onChange={change} error={fieldErrors.mrp} disabled={!editable} />
                  <Input label="Selling price (₹)" name="retailPrice" inputMode="decimal" value={form.retailPrice} onChange={change} error={fieldErrors.retailPrice} disabled={!editable} />
                  <Input label="Offer price (₹)" name="offerPrice" inputMode="decimal" value={form.offerPrice} onChange={change} error={fieldErrors.offerPrice} disabled={!editable} />
                </div>
                <div className="grid gap-4 sm:grid-cols-4">
                  <Input label="Tax (basis points)" name="taxRateBasisPoints" inputMode="numeric" value={form.taxRateBasisPoints} onChange={change} hint="1800 = 18%" disabled={!editable} />
                  <Input label="Min quantity" name="minimumOrderQuantity" inputMode="numeric" value={form.minimumOrderQuantity} onChange={change} disabled={!editable} />
                  <Input label="Delivery charge (₹)" name="deliveryChargeMinor" inputMode="decimal" value={form.deliveryChargeMinor} onChange={change} disabled={!editable} />
                  <Input label="Return window (days)" name="returnWindowDays" inputMode="numeric" value={form.returnWindowDays} onChange={change} disabled={!editable} />
                </div>

                <StockField
                  value={stockValue}
                  onChange={changeStock}
                  error={stockError}
                  inventory={inventory}
                  query={inventoryQuery}
                  editable={editable}
                />
              </>
            ) : (
              <>
                <div className="grid gap-4 sm:grid-cols-3">
                  <Input label="Wholesale price (₹)" name="wholesalePrice" inputMode="decimal" value={form.wholesalePrice} onChange={change} error={fieldErrors.wholesalePrice} disabled={!editable} />
                  <Input label="MOQ" name="moq" inputMode="numeric" value={form.moq} onChange={change} error={fieldErrors.moq} disabled={!editable} />
                  <Input label="Lead time (days)" name="leadTimeDays" inputMode="numeric" value={form.leadTimeDays} onChange={change} disabled={!editable} />
                </div>

                <Input label="Payment terms" name="paymentTerms" value={form.paymentTerms} onChange={change} disabled={!editable} />

                <fieldset className="flex flex-col gap-2">
                  <legend className="text-sm font-medium text-ink">Buyer contact options</legend>
                  {[
                    ['rfqEnabled', 'Accept quote requests (RFQ)'],
                    ['negotiationEnabled', 'Allow price negotiation'],
                    ['chatEnabled', 'Allow buyers to message you'],
                  ].map(([key, text]) => (
                    <label key={key} className="flex items-center gap-2 text-sm text-ink">
                      <input type="checkbox" name={key} checked={form[key]} onChange={change} disabled={!editable} />
                      {text}
                    </label>
                  ))}
                </fieldset>

                <TierEditor tiers={tiers} setTiers={setTiers} editable={editable} moq={form.moq} />
              </>
            )}

            {editable && (
              <div className="flex justify-between gap-2">
                {enabled && product.channels.length > 1 && (
                  <Button
                    variant="ghost"
                    onClick={() => removeChannel.mutate({ productId: product.id, channel })}
                  >
                    Remove this channel
                  </Button>
                )}
                {/* Both writes, so the button stays busy across the pair rather
                    than going live again in the gap between them. */}
                <Button
                  type="submit"
                  className="ml-auto"
                  isLoading={configure.isPending || adjustStock.isPending}
                >
                  Save {channel}
                </Button>
              </div>
            )}
          </form>
        </Card.Body>
      )}
    </Card>
  );
}

/**
 * On-hand stock for retail, in the panel the seller is already editing.
 *
 * Set apart from the pricing inputs on purpose: these write to a different
 * record through a different endpoint, and a seller who reads this as one more
 * pricing field would not expect `/vendor/inventory` to change too.
 *
 * The hint carries `reserved` and `available` because without them the server's
 * refusal — "N units are reserved against live orders" — arrives with no
 * warning that the floor existed.
 */
function StockField({ value, onChange, error, inventory, query, editable }) {
  const bucket = retailBucket(inventory);
  const shared = inventory ? inventory.mode !== 'SPLIT' : false;

  let hint;
  if (query.isPending) {
    hint = 'Reading current stock…';
  } else if (query.isError) {
    // No input, so nothing here claims a quantity it could not read.
    hint = 'Current stock could not be read. The inventory page has it.';
  } else {
    hint = `${bucket?.reserved ?? 0} reserved · ${bucket?.available ?? 0} available${
      shared ? '. One pool, shared with wholesale.' : ' for retail.'
    }`;
    if (inventory && inventory.trackInventory === false) {
      hint += ' Stock tracking is off for this product.';
    }
  }

  return (
    <fieldset className="flex flex-col gap-4 rounded-xl border border-border-subtle p-4">
      <legend className="px-1 text-sm font-semibold text-ink">Stock</legend>

      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          label="Stock quantity (on hand)"
          name="stockOnHand"
          inputMode="numeric"
          value={value}
          onChange={onChange}
          error={error}
          hint={hint}
          disabled={!editable || query.isPending || query.isError}
        />
      </div>

      <p className="text-xs text-muted">
        Saved with this panel, to your inventory record. Reserved units belong to live orders
        and cannot be removed here.{' '}
        <Link to="/vendor/inventory" className="font-semibold underline">
          Full inventory
        </Link>
      </p>
    </fieldset>
  );
}

/** Quantity bands. The server rejects overlaps and names the offending band. */
function TierEditor({ tiers, setTiers, editable, moq }) {
  const update = (index, key, value) =>
    setTiers((current) => current.map((tier, i) => (i === index ? { ...tier, [key]: value } : tier)));

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-sm font-medium text-ink">
        Tier pricing <span className="font-normal text-muted">— bands must not overlap</span>
      </legend>

      {tiers.map((tier, index) => (
        <div key={index} className="flex flex-wrap items-end gap-2">
          <Input label="From qty" inputMode="numeric" value={tier.minQuantity} onChange={(e) => update(index, 'minQuantity', e.target.value)} disabled={!editable} containerClassName="w-28" />
          <Input label="To qty" inputMode="numeric" value={tier.maxQuantity} onChange={(e) => update(index, 'maxQuantity', e.target.value)} hint="Blank = and above" disabled={!editable} containerClassName="w-28" />
          <Input label="Unit price (₹)" inputMode="decimal" value={tier.unitPrice} onChange={(e) => update(index, 'unitPrice', e.target.value)} disabled={!editable} containerClassName="w-36" />
          {editable && (
            <Button variant="ghost" size="sm" onClick={() => setTiers((c) => c.filter((_, i) => i !== index))}>
              Remove
            </Button>
          )}
        </div>
      ))}

      {editable && (
        <Button
          variant="secondary"
          size="sm"
          className="self-start"
          onClick={() =>
            setTiers((current) => [
              ...current,
              { minQuantity: current.length === 0 ? String(moq || 1) : '', maxQuantity: '', unitPrice: '' },
            ])
          }
        >
          Add a band
        </Button>
      )}

      {tiers.length > 0 && (
        <p className="text-xs text-muted">
          Example: {tiers[0].minQuantity || '?'}+ at{' '}
          {tiers[0].unitPrice ? formatMoney(toMinor(tiers[0].unitPrice)) : '—'} each.
        </p>
      )}
    </fieldset>
  );
}

export default VendorProductEditor;

/**
 * A product waiting for review: still being checked automatically, or waiting
 * for an administrator — with, in plain words, what the automatic check
 * noticed. The wording comes from the server, the same on the website and app.
 */
function ReviewHoldNotice({ hold }) {
  if (hold?.status === 'CHECKING') {
    return (
      <div data-testid="product-review-hold" data-status="CHECKING">
        <Alert tone="info" title="Being checked">
          This product is being checked automatically. If everything looks right it goes live by
          itself; otherwise an admin checks it. Withdraw it to draft to make changes.
        </Alert>
      </div>
    );
  }
  const reasons = hold?.reasons ?? [];
  return (
    <div data-testid="product-review-hold" data-status="WAITING_FOR_ADMIN">
      <Alert tone={reasons.length > 0 ? 'warning' : 'info'} title="Waiting for an admin check">
        {reasons.length > 0 && (
          <>
            <p className="font-medium">What the check noticed:</p>
            <ul className="mt-1 list-inside list-disc text-sm" data-testid="product-review-hold-reasons">
              {reasons.map((reason) => (
                <li key={reason.code}>{reason.label}</li>
              ))}
            </ul>
          </>
        )}
        <p className={reasons.length > 0 ? 'mt-2' : undefined}>
          An admin will approve it or tell you what to change. To fix something now, withdraw it to
          draft, correct it and submit it again.
        </p>
      </Alert>
    </div>
  );
}
