import { useMemo, useState } from 'react';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Input, Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import {
  useAdminCategories,
  useCreateCategory,
  useUpdateCategory,
} from '@/features/admin/useAdminCategories';

/**
 * Category administration — the tree every product is filed in.
 *
 * Sellers choose a category; they never create one. So until an administrator
 * builds the tree, nothing can be listed — and the endpoints for building it
 * existed with no screen in front of them.
 *
 * WHAT THIS SCREEN DOES, AND WHAT IT DOES NOT
 * -------------------------------------------
 * It lists every category (switched-off ones included), adds one, and edits
 * one. It does not delete: the server has no delete, deliberately — a category
 * with products under it cannot simply vanish. A category that should stop
 * being offered is switched OFF, and can be switched back on.
 *
 * The fields are the server's own and no others: name, parent, description,
 * position, default tax rate, and whether it is active. The slug and the path
 * are derived by the server and only shown here.
 *
 * TAX IS TYPED AS A PERCENTAGE AND SENT AS BASIS POINTS
 * -----------------------------------------------------
 * 18% is 1800 on the wire. Rounded here because the schema takes an integer,
 * and a rate silently floored further down would be a wrong tax on every
 * product filed under the category.
 */

const EMPTY_FORM = { name: '', parentId: '', description: '', position: '', taxPercent: '' };

/** Basis points as the percentage a person would type: 1800 -> "18", 550 -> "5.5". */
const toPercent = (basisPoints) =>
  basisPoints === null || basisPoints === undefined ? '' : String(basisPoints / 100);

function formFor(category) {
  return {
    name: category.name ?? '',
    parentId: category.parentId ?? '',
    description: category.description ?? '',
    position: category.position === null || category.position === undefined ? '' : String(category.position),
    taxPercent: toPercent(category.defaultTaxRateBasisPoints),
  };
}

/** What the form says, in the shape the endpoint takes. Blank optional fields are left out. */
function payloadFrom(form, { isEdit }) {
  const payload = { name: form.name.trim() };

  // On an edit the parent is always stated, so "top level" can be chosen.
  if (isEdit || form.parentId) payload.parentId = form.parentId || null;
  if (form.description.trim() || isEdit) payload.description = form.description.trim();
  if (form.position !== '') payload.position = Number(form.position);
  if (form.taxPercent !== '') payload.defaultTaxRateBasisPoints = Math.round(Number(form.taxPercent) * 100);

  return payload;
}

/** Caught here so a slip is not a round trip. The server checks the same things again. */
function validate(form) {
  const errors = {};
  if (!form.name.trim()) errors.name = 'Category name is required';
  if (form.position !== '' && (!Number.isInteger(Number(form.position)) || Number(form.position) < 0)) {
    errors.position = 'Position must be a whole number, 0 or more';
  }
  if (form.taxPercent !== '') {
    const rate = Number(form.taxPercent);
    if (Number.isNaN(rate) || rate < 0 || rate > 100) errors.taxPercent = 'Tax rate must be between 0 and 100';
  }
  return errors;
}

export function AdminCategories() {
  useDocumentTitle('Categories');

  const { data, isPending, isError, error, refetch, isFetching } = useAdminCategories();
  const createCategory = useCreateCategory();
  const updateCategory = useUpdateCategory();

  const [form, setForm] = useState(EMPTY_FORM);
  /** The category being edited, or null while the form adds a new one. */
  const [editingId, setEditingId] = useState(null);
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState(null);
  const [saved, setSaved] = useState(null);
  /** A failed switch on or off, named by the row it belongs to. */
  const [toggleError, setToggleError] = useState(null);

  // Tree order: the server's `path` puts a child directly under its parent.
  const categories = useMemo(
    () => [...(data ?? [])].sort((a, b) => String(a.path ?? '').localeCompare(String(b.path ?? ''))),
    [data],
  );
  const editing = categories.find((category) => category.id === editingId) ?? null;
  const saving = createCategory.isPending || updateCategory.isPending;

  /**
   * A category cannot sit under itself or under anything inside it. The server
   * refuses that; not offering it is the courtesy.
   */
  const parentOptions = [
    { value: '', label: 'Top level (no parent)' },
    ...categories
      .filter(
        (category) =>
          !editing ||
          (category.id !== editing.id &&
            !(category.ancestors ?? []).some((ancestor) => ancestor.id === editing.id)),
      )
      .map((category) => ({ value: category.id, label: '— '.repeat(category.depth ?? 0) + category.name })),
  ];

  const handleChange = (event) => {
    const { name, value } = event.target;
    setForm((current) => ({ ...current, [name]: value }));
    setFieldErrors((current) => ({ ...current, [name]: undefined }));
  };

  const reset = () => {
    setForm(EMPTY_FORM);
    setEditingId(null);
    setFieldErrors({});
    setFormError(null);
  };

  const startEditing = (category) => {
    setEditingId(category.id);
    setForm(formFor(category));
    setFieldErrors({});
    setFormError(null);
    setSaved(null);
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (saving) return;
    setFormError(null);
    setSaved(null);

    const problems = validate(form);
    setFieldErrors(problems);
    if (Object.keys(problems).length > 0) return;

    try {
      if (editing) {
        const result = await updateCategory.mutateAsync({
          categoryId: editing.id,
          patch: payloadFrom(form, { isEdit: true }),
        });
        setSaved(`“${result.category.name}” was updated.`);
      } else {
        const result = await createCategory.mutateAsync(payloadFrom(form, { isEdit: false }));
        setSaved(`“${result.category.name}” was added.`);
      }
      reset();
    } catch (err) {
      // The server's refusal, as it gave it. Nothing was saved.
      setFieldErrors(err.fieldErrors ?? {});
      setFormError(err.message);
    }
  };

  const setActive = (category, isActive) => {
    setToggleError(null);
    updateCategory.mutate(
      { categoryId: category.id, patch: { isActive } },
      { onError: (err) => setToggleError({ id: category.id, message: err.message }) },
    );
  };

  return (
    <Container className="flex flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold text-ink">Categories</h1>
        <p className="mt-1 text-sm text-muted">
          The tree every product is filed in. Sellers choose from it; only an administrator changes it.
        </p>
      </header>

      {/* ------------------------------------------------- add / edit */}
      <Card>
        <Card.Header>
          <h2 className="text-lg font-medium text-ink">
            {editing ? `Edit “${editing.name}”` : 'Add a category'}
          </h2>
        </Card.Header>
        <Card.Body>
          <form className="flex flex-col gap-4" onSubmit={handleSubmit} noValidate aria-label="Category">
            {formError && <Alert tone="danger">{formError}</Alert>}
            {saved && <Alert tone="success">{saved}</Alert>}

            <div className="grid gap-4 sm:grid-cols-2">
              <Input
                label="Name"
                name="name"
                value={form.name}
                onChange={handleChange}
                error={fieldErrors.name}
                required
              />
              <Select
                label="Parent category"
                name="parentId"
                value={form.parentId}
                onChange={handleChange}
                error={fieldErrors.parentId}
                options={parentOptions}
              />
            </div>

            <Input
              label="Description"
              name="description"
              value={form.description}
              onChange={handleChange}
              error={fieldErrors.description}
              hint="Optional."
            />

            <div className="grid gap-4 sm:grid-cols-2">
              <Input
                label="Position"
                name="position"
                inputMode="numeric"
                value={form.position}
                onChange={handleChange}
                error={fieldErrors.position}
                hint="Optional. Lower numbers are listed first among siblings."
              />
              <Input
                label="Default tax rate (%)"
                name="taxPercent"
                inputMode="decimal"
                value={form.taxPercent}
                onChange={handleChange}
                error={fieldErrors.taxPercent ?? fieldErrors.defaultTaxRateBasisPoints}
                hint="Optional. For example 18 for 18%."
              />
            </div>

            <div className="flex justify-end gap-2">
              {editing && (
                <Button type="button" variant="secondary" onClick={reset} disabled={saving}>
                  Cancel
                </Button>
              )}
              <Button type="submit" isLoading={saving} disabled={saving || !form.name.trim()}>
                {editing ? 'Save changes' : 'Add category'}
              </Button>
            </div>
          </form>
        </Card.Body>
      </Card>

      {/* ------------------------------------------------------- list */}
      <Card>
        <Card.Header>
          <h2 className="text-lg font-medium text-ink">All categories</h2>
        </Card.Header>
        <Card.Body>
          {isPending && (
            <div className="flex items-center gap-2 py-6 text-sm text-muted">
              <Spinner size="sm" /> Loading…
            </div>
          )}

          {/* Guarded before anything reads `data`: a failed read is not an empty tree. */}
          {!isPending && isError && (
            <Alert tone="danger" title="Could not load the categories">
              <p className="text-sm">{error?.message}</p>
              <Button variant="secondary" className="mt-3" isLoading={isFetching} onClick={() => refetch()}>
                Try again
              </Button>
            </Alert>
          )}

          {!isPending && !isError && categories.length === 0 && (
            <EmptyState
              title="No categories yet"
              description="Add the first one above. Sellers cannot list a product until there is a category to file it in."
            />
          )}

          {!isPending && !isError && categories.length > 0 && (
            <ul className="divide-y divide-border" aria-label="Categories">
              {categories.map((category) => (
                <li key={category.id} className="py-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <div
                      className="min-w-0 flex-1"
                      style={{ paddingInlineStart: `${Math.min(category.depth ?? 0, 6) * 1.25}rem` }}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-ink">{category.name}</span>
                        <Badge tone={category.isActive ? 'success' : 'neutral'}>
                          {category.isActive ? 'Active' : 'Switched off'}
                        </Badge>
                        {category.defaultTaxRateBasisPoints !== null &&
                          category.defaultTaxRateBasisPoints !== undefined && (
                            <Badge tone="neutral">Tax {toPercent(category.defaultTaxRateBasisPoints)}%</Badge>
                          )}
                      </div>
                      <p className="mt-0.5 font-mono text-xs text-muted wrap-anywhere">{category.path ?? category.slug}</p>
                      {category.description && (
                        <p className="mt-1 text-sm text-muted">{category.description}</p>
                      )}
                    </div>

                    <Button variant="secondary" size="sm" onClick={() => startEditing(category)}>
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={updateCategory.isPending}
                      onClick={() => setActive(category, !category.isActive)}
                    >
                      {category.isActive ? 'Switch off' : 'Switch on'}
                    </Button>
                  </div>

                  {toggleError?.id === category.id && (
                    <Alert tone="danger" className="mt-2">
                      {toggleError.message}
                    </Alert>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card.Body>
      </Card>
    </Container>
  );
}

export default AdminCategories;
