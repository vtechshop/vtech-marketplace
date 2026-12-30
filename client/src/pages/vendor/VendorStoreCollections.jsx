import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Checkbox } from '@/components/ui/Checkbox';
import { Skeleton } from '@/components/ui/Skeleton';
import { ConfirmDialog } from '@/components/ui/Modal';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { ProductPicker } from '@/features/vendor/ProductPicker';
import { useCategories } from '@/features/vendor/useVendorProducts';
import { useMyStore } from '@/features/stores/useMyStore';
import {
  useCreateStoreCollection,
  useDeleteStoreCollection,
  useStoreCollection,
  useStoreCollections,
  useUpdateStoreCollection,
} from '@/features/stores/useStoreDesign';
import { COLLECTION_KINDS, COLLECTION_LIMITS as L, HANDLE_PATTERN } from '@/features/stores/sectionCatalog';

/**
 * ==========================================================================
 *  COLLECTIONS (SaaS S6b) — /vendor/store/collections
 * ==========================================================================
 *
 * A seller's own hand-picked groups of products, shown on their home page
 * with a "Featured collection" section. Only the seller's own products can be
 * added (the server checks each one); shoppers see only those on sale.
 * Changes show at once wherever a published section uses the collection. A
 * collection on the page cannot be deleted until its section is removed.
 *
 * S6c. Every collection has its own page, /store/<slug>/collections/<web
 * address>, and is either hand-picked or a whole platform category (its
 * subcategories included; only the seller's own products show). A hidden one
 * shows nowhere. Menus can link to collections too.
 */
export function VendorStoreCollections() {
  useDocumentTitle('Collections');
  const list = useStoreCollections();
  const disabled = list.isError && list.error?.code === 'FEATURE_DISABLED';
  const [editing, setEditing] = useState(null); // null | 'new' | id

  return (
    <Container className="flex max-w-4xl flex-col gap-6 py-8">
      <header data-testid="collections-page">
        <Link to="/vendor/store/sections" className="text-sm font-semibold text-brand-700">
          ← Home page sections
        </Link>
        <h1 className="mt-2 text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Collections</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          Group your products to feature them on your home page, link them from your menus, and give each its own page. Up to{' '}
          {L.perStore} collections: up to {L.productsMax} picked products each, or everything you sell in a category.
        </p>
      </header>

      {list.isPending && <Skeleton className="h-40 w-full rounded-2xl" />}
      {disabled && (
        <Alert tone="info" title="Store design is not switched on yet">
          Collections arrive with store design.
        </Alert>
      )}
      {list.isError && !disabled && (
        <Alert tone="danger" title="Could not load your collections">
          {list.error.message}
        </Alert>
      )}

      {list.isSuccess && (
        <>
          {editing ? (
            <CollectionEditor id={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />
          ) : (
            <Button
              className="w-fit"
              onClick={() => setEditing('new')}
              disabled={list.data.length >= L.perStore}
              data-testid="collections-new"
            >
              New collection
            </Button>
          )}
          <ul className="flex flex-col gap-3" data-testid="collections-list">
            {list.data.length === 0 && <li className="text-sm text-muted">No collections yet.</li>}
            {list.data.map((collection) => (
              <CollectionRow key={collection.id} collection={collection} onEdit={() => setEditing(collection.id)} />
            ))}
          </ul>
        </>
      )}
    </Container>
  );
}

function CollectionRow({ collection, onEdit }) {
  const remove = useDeleteStoreCollection();
  const [confirming, setConfirming] = useState(false);
  const store = useMyStore();
  const live = store.data?.status === 'PUBLISHED';
  const path = store.data?.slug ? `/store/${store.data.slug}/collections/${collection.ref}` : null;
  return (
    <li data-testid="collections-item" data-kind={collection.kind} data-visible={String(collection.visible)}>
      <Card>
        <Card.Body className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-2 font-semibold text-ink">
              {collection.title}
              {!collection.visible && <Badge tone="warning">Hidden</Badge>}
            </p>
            <p className="text-xs text-muted">
              {collection.kind === 'CATEGORY'
                ? `Everything in ${collection.category?.name ?? 'a category'}`
                : `${collection.productCount} ${collection.productCount === 1 ? 'product' : 'products'}`}
              {path && (
                <>
                  {' · '}
                  {live && collection.visible ? (
                    <Link to={path} className="font-medium text-brand-700" data-testid="collections-view">
                      {path}
                    </Link>
                  ) : (
                    <span data-testid="collections-path">{path}</span>
                  )}
                </>
              )}
            </p>
          </div>
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={onEdit} data-testid="collections-edit">
              Edit
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setConfirming(true)} data-testid="collections-delete">
              Delete
            </Button>
          </div>
          {remove.isError && (
            <p className="w-full text-sm text-danger" data-testid="collections-delete-error">
              {remove.error.message}
            </p>
          )}
        </Card.Body>
      </Card>
      <ConfirmDialog
        open={confirming}
        title={`Delete “${collection.title}”?`}
        description="The products stay; only this grouping, and its page, are deleted."
        confirmLabel="Delete"
        isLoading={remove.isPending}
        onCancel={() => setConfirming(false)}
        onConfirm={() => remove.mutate(collection.id, { onSettled: () => setConfirming(false) })}
      />
    </li>
  );
}

function CollectionEditor({ id, onDone }) {
  const existing = useStoreCollection(id);
  if (id && existing.isPending) return <Skeleton className="h-48 w-full rounded-2xl" />;
  if (id && existing.isError) {
    return (
      <Alert tone="danger" title="Could not load this collection">
        {existing.error.message}
      </Alert>
    );
  }
  return <CollectionForm collection={id ? existing.data : null} onDone={onDone} />;
}

function CollectionForm({ collection, onDone }) {
  const create = useCreateStoreCollection();
  const update = useUpdateStoreCollection();
  const write = collection ? update : create;
  const descriptionId = useId();
  const categories = useCategories();
  const [title, setTitle] = useState(collection?.title ?? '');
  const [description, setDescription] = useState(collection?.description ?? '');
  const [kind, setKind] = useState(collection?.kind ?? 'MANUAL');
  const [categoryId, setCategoryId] = useState(collection?.category?.id ?? '');
  const [handle, setHandle] = useState(collection?.handle ?? '');
  const [visible, setVisible] = useState(collection?.visible ?? true);
  const handleProblem = handle && !HANDLE_PATTERN.test(handle) ? 'Use lowercase letters, numbers and single hyphens.' : null;
  const [products, setProducts] = useState(
    () => collection?.products?.map((product) => ({ id: product.id, name: product.name })) ?? [],
  );
  const [pickerKey, setPickerKey] = useState(0);

  const submit = (event) => {
    event.preventDefault();
    const body = {
      title,
      description,
      kind,
      visible,
      ...(handle.trim() && { handle: handle.trim() }),
      ...(kind === 'CATEGORY'
        ? { productIds: [], ...(categoryId && { categoryId }) }
        : { productIds: products.map((product) => product.id) }),
    };
    write.mutate(collection ? { id: collection.id, ...body } : body, { onSuccess: onDone });
  };

  return (
    <Card>
      <form onSubmit={submit} data-testid="collections-form">
        <Card.Header title={collection ? 'Edit collection' : 'New collection'} />
        <Card.Body className="flex flex-col gap-4">
          <Input
            label="Name"
            value={title}
            maxLength={L.titleMax}
            onChange={(event) => setTitle(event.target.value)}
            data-testid="collections-title"
          />
          <div className="flex flex-col gap-1.5">
            <label htmlFor={descriptionId} className="text-sm font-medium text-ink">
              Description (optional)
            </label>
            <textarea
              id={descriptionId}
              value={description}
              rows={2}
              maxLength={L.descriptionMax}
              onChange={(event) => setDescription(event.target.value)}
              className="w-full rounded-xl border border-border-strong bg-surface px-3.5 py-2.5 text-sm text-ink focus:border-brand-600 focus:outline-none focus:ring-4 focus:ring-brand-600/15"
            />
          </div>
          <Input
            label="Web address (optional)"
            value={handle}
            maxLength={L.handleMax}
            onChange={(event) => setHandle(event.target.value.toLowerCase())}
            error={handleProblem}
            hint={collection ? 'Changing it breaks links people have saved.' : 'Left empty, it is made from the name.'}
            data-testid="collections-handle"
          />
          <Select
            label="What it shows"
            value={kind}
            onChange={(event) => setKind(event.target.value)}
            options={COLLECTION_KINDS}
            data-testid="collections-kind"
          />
          {kind === 'CATEGORY' && (
            <Select
              label="Category"
              value={categoryId}
              onChange={(event) => setCategoryId(event.target.value)}
              options={[
                { value: '', label: 'Choose a category' },
                ...(categories.data ?? []).map((category) => ({ value: category.id, label: category.name })),
              ]}
              hint="Everything you sell in this category and its subcategories, newest first."
              data-testid="collections-category"
            />
          )}
          <Checkbox
            label="Show this collection"
            description="A hidden collection is kept, but shows nowhere: not on your page, your menus or its own page."
            checked={visible}
            onChange={(event) => setVisible(event.target.checked)}
            data-testid="collections-visible"
          />
          {kind === 'MANUAL' && (
            <div className="flex flex-col gap-2">
              <span className="text-sm font-medium text-ink">Products</span>
              <ul className="flex flex-col gap-1.5" data-testid="collections-products">
                {products.length === 0 && <li className="text-sm text-muted">No products yet.</li>}
                {products.map((product) => (
                  <li key={product.id} className="flex items-center justify-between gap-2 rounded-xl border border-border-subtle px-3 py-2 text-sm">
                    <span className="min-w-0 truncate">{product.name ?? product.id}</span>
                    <Button variant="ghost" size="sm" onClick={() => setProducts((list) => list.filter((other) => other.id !== product.id))}>
                      Remove
                    </Button>
                  </li>
                ))}
              </ul>
              {products.length < L.productsMax && (
                <ProductPicker
                  key={pickerKey}
                  label="Add a product"
                  channel="B2C"
                  onChange={(productId, product) => {
                    if (!productId) return;
                    setProducts((list) => (list.some((other) => other.id === productId) ? list : [...list, { id: productId, name: product?.name }]));
                    setPickerKey((n) => n + 1);
                  }}
                />
              )}
            </div>
          )}
          {write.isError && (
            <div data-testid="collections-error">
              <Alert tone="danger" title="Could not save this collection">
                {write.error.message}
                {write.error.errors?.length > 0 && (
                  <ul className="mt-1 list-disc pl-5">
                    {write.error.errors.map((item, index) => (
                      <li key={index}>{item.message}</li>
                    ))}
                  </ul>
                )}
              </Alert>
            </div>
          )}
        </Card.Body>
        <Card.Footer className="flex gap-3">
          <Button type="submit" isLoading={write.isPending} disabled={Boolean(handleProblem)} data-testid="collections-save">
            Save collection
          </Button>
          <Button variant="secondary" onClick={onDone}>
            Cancel
          </Button>
        </Card.Footer>
      </form>
    </Card>
  );
}

export default VendorStoreCollections;
