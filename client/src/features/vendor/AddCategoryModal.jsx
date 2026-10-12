import { useEffect, useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { useCreateVendorCategory } from '@/features/catalog/useCatalog';

/**
 * ==========================================================================
 *  ADD A CATEGORY, FROM THE PRODUCT FORM
 * ==========================================================================
 *
 * The seller is mid-way through filing a product and the category they need is
 * not in the list. Sending them to an administrator and asking them to come
 * back later loses the draft; this adds the category without leaving the form.
 *
 * ONE FIELD, DELIBERATELY
 * -----------------------
 * A name, and nothing else. The server's vendor schema accepts only a name, so
 * a parent, a position or a tax rate could not be sent from here even if this
 * form offered them — and it should not offer what it cannot do.
 *
 * THE SERVER DECIDES WHETHER THE NAME IS ACCEPTABLE
 * -------------------------------------------------
 * This checks one thing before sending: that the field is not empty, which is
 * a question about the form rather than about the catalogue. Whether the name
 * duplicates an existing category is answered by a unique index on the
 * database and surfaced as a 409 — not re-implemented here, where it would be
 * a second opinion that could disagree with the first.
 *
 * `isPending` disables the button, so a double click cannot send two creates.
 */
export function AddCategoryModal({ open, onClose, onCreated }) {
  const createCategory = useCreateVendorCategory();
  const [name, setName] = useState('');
  const [error, setError] = useState(null);

  // A reopened dialog starts clean rather than showing the last attempt.
  useEffect(() => {
    if (open) {
      setName('');
      setError(null);
      createCategory.reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset on open only
  }, [open]);

  async function submit(event) {
    event.preventDefault();

    const trimmed = name.trim();
    if (!trimmed) {
      setError('Enter a category name.');
      return;
    }

    setError(null);

    try {
      const result = await createCategory.mutateAsync(trimmed);
      const created = result?.category ?? null;

      if (!created?.id) {
        setError('The category was created but could not be read back. Reopen the list.');
        return;
      }

      // The caller selects it in the form; this component does not own that state.
      onCreated?.(created);
      onClose?.();
    } catch (err) {
      // The server's own words — it knows whether this was a duplicate, a name
      // with no letters in it, or a refusal of permission.
      setError(err?.fieldErrors?.name ?? err?.message ?? 'Could not create the category.');
    }
  }

  return (
    <Modal
      open={open}
      onClose={createCategory.isPending ? undefined : onClose}
      title="Add New Category"
      size="sm"
    >
      <form onSubmit={submit} className="flex flex-col gap-4" data-testid="add-category-form">
        <Input
          label="Category Name"
          name="categoryName"
          value={name}
          required
          autoFocus
          maxLength={120}
          placeholder="e.g. Hand Tools"
          onChange={(event) => {
            setName(event.target.value);
            setError(null);
          }}
          error={error}
          hint="It will be added as a new top-level category."
        />

        {createCategory.isPending && (
          <Alert tone="info">
            <p className="text-sm" data-testid="add-category-pending">
              Creating the category…
            </p>
          </Alert>
        )}

        {/* Stacks on a narrow screen, side by side from `sm` up. */}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button
            type="button"
            variant="secondary"
            onClick={onClose}
            disabled={createCategory.isPending}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={createCategory.isPending}>
            {createCategory.isPending ? 'Adding…' : 'Add Category'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export default AddCategoryModal;
