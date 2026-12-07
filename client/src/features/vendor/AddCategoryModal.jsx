import { useEffect, useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { useCreateVendorCategory, useVendorCategoryRequests } from '@/features/catalog/useCatalog';

/**
 * ==========================================================================
 *  ASK FOR A CATEGORY, FROM THE PRODUCT FORM
 * ==========================================================================
 *
 * The seller is mid-way through filing a product and the category they need is
 * not in the list. This sends a REQUEST without leaving the form: the category
 * waits, switched off, until an administrator approves it, and the seller is
 * notified either way. Until then it is not in the list — the draft can be
 * saved under another category and moved later.
 *
 * ONE FIELD, DELIBERATELY
 * -----------------------
 * A name, and nothing else. The server's vendor schema accepts only a name, so
 * a parent, a position or a tax rate could not be sent from here even if this
 * form offered them — and it should not offer what it cannot do.
 *
 * THE SERVER DECIDES WHETHER THE NAME IS NEW
 * ------------------------------------------
 * A name the catalogue already has under another spelling ("Mobiles" for
 * "Mobile", "Moblie" for "Mobile") is refused by the server with a 409 naming
 * it, and its id as the field error `existingCategoryId`. Where that category
 * is one the form can choose, this offers to choose it — which is usually what
 * the seller wanted all along.
 *
 * `isPending` disables the button, so a double click cannot send two requests.
 */
export function AddCategoryModal({ open, onClose, onCreated, categories = [] }) {
  const createCategory = useCreateVendorCategory();
  const requests = useVendorCategoryRequests({ enabled: open });
  const [name, setName] = useState('');
  const [error, setError] = useState(null);
  const [existing, setExisting] = useState(null);
  const [sent, setSent] = useState(null);

  // A reopened dialog starts clean rather than showing the last attempt.
  useEffect(() => {
    if (open) {
      setName('');
      setError(null);
      setExisting(null);
      setSent(null);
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
    setExisting(null);

    try {
      const result = await createCategory.mutateAsync(trimmed);
      setSent(result?.category?.name ?? trimmed);
    } catch (err) {
      // The server's own words — it knows whether the name is taken, waiting,
      // has no letters in it, or was refused for permission.
      setError(err?.fieldErrors?.name ?? err?.message ?? 'Could not send the request.');
      const existingId = err?.fieldErrors?.existingCategoryId;
      setExisting(categories.find((category) => category.id === existingId) ?? null);
    }
  }

  const waiting = requests.data ?? [];

  return (
    <Modal
      open={open}
      onClose={createCategory.isPending ? undefined : onClose}
      title="Request a New Category"
      size="sm"
    >
      {sent ? (
        <div className="flex flex-col gap-4" data-testid="add-category-sent">
          <Alert tone="success" title="Sent for approval">
            <p className="text-sm">
              “{sent}” will appear in the category list once an administrator approves it. You will get a
              notification either way. Meanwhile you can save this product under another category and change it
              later.
            </p>
          </Alert>
          <div className="flex justify-end">
            <Button type="button" onClick={onClose}>
              Done
            </Button>
          </div>
        </div>
      ) : (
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
              setExisting(null);
            }}
            error={error}
            hint="An administrator approves it before it can be used. Names already in the list are refused."
          />

          {existing && (
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                onCreated?.(existing);
                onClose?.();
              }}
              data-testid="add-category-use-existing"
            >
              Use “{existing.name}”
            </Button>
          )}

          {waiting.length > 0 && (
            <div className="rounded-xl border border-border-subtle bg-surface-muted px-4 py-3" data-testid="add-category-waiting">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">Waiting for approval</p>
              <ul className="mt-1 flex flex-col gap-0.5 text-sm text-ink-soft">
                {waiting.map((request) => (
                  <li key={request.id}>{request.name}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Stacks on a narrow screen, side by side from `sm` up. */}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="secondary" onClick={onClose} disabled={createCategory.isPending}>
              Cancel
            </Button>
            <Button type="submit" disabled={createCategory.isPending}>
              {createCategory.isPending ? 'Sending…' : 'Send for Approval'}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

export default AddCategoryModal;
