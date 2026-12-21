import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { ProductImage } from '@/features/catalog/ProductImage';
import { TextAreaField } from './ReplacementFields';
import { useCreateReplacement, useUploadReplacementPhotos } from './useReplacements';
import {
  LIMITS,
  PHOTOS_UNAVAILABLE_MESSAGE,
  REASON_OPTIONS,
  fieldErrorsOf,
  formatIndianDate,
} from './replacementDisplay';

const PHOTO_TYPES = 'image/jpeg,image/png,image/webp,image/avif,image/gif';

/**
 * Ask the seller to replace ONE delivered order line.
 *
 * Mounted per line (keyed by the line's id), so every open starts clean. The
 * server checks everything again — window, quantity, reason, description,
 * photo ownership — and its 409/422 answers are shown at the field they are
 * about. Nothing here decides eligibility; the page only offers this form when
 * the order detail's `replacement.items[i].canRequest` says so.
 */
export function RequestReplacementModal({ orderId, item, replacement, onClose, onSent }) {
  const formId = useId();
  const create = useCreateReplacement(orderId);
  const upload = useUploadReplacementPhotos();

  const maxPhotos = replacement?.photoUpload?.maxPhotos ?? LIMITS.MAX_PHOTOS;
  const [photosAvailable, setPhotosAvailable] = useState(
    Boolean(replacement?.photoUpload?.available),
  );

  const [quantity, setQuantity] = useState(1);
  const [reason, setReason] = useState('');
  const [description, setDescription] = useState('');
  const [photos, setPhotos] = useState([]);
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState(null);

  const busy = create.isPending || upload.isPending;
  const close = busy ? undefined : onClose;

  const addPhotos = async (event) => {
    const chosen = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (chosen.length === 0) return;

    const room = maxPhotos - photos.length;
    if (chosen.length > room) {
      setErrors((current) => ({ ...current, evidence: `You can attach at most ${maxPhotos} photos` }));
      return;
    }
    setErrors((current) => ({ ...current, evidence: undefined }));

    try {
      const uploaded = await upload.mutateAsync(chosen);
      setPhotos((current) => [...current, ...uploaded].slice(0, maxPhotos));
    } catch (error) {
      if (error.code === 'MEDIA_STORAGE_UNAVAILABLE') {
        // Storage is off on this deployment: say so and carry on without photos.
        setPhotosAvailable(false);
        setPhotos([]);
        return;
      }
      setErrors((current) => ({
        ...current,
        evidence: fieldErrorsOf(error).photos ?? error.message,
      }));
    }
  };

  const validate = () => {
    const next = {};
    if (!reason) next.reason = 'Choose a reason';
    const text = description.trim();
    if (!text) next.description = 'Description is required';
    else if (text.length < LIMITS.DESCRIPTION_MIN) {
      next.description = `Description must be at least ${LIMITS.DESCRIPTION_MIN} characters`;
    } else if (text.length > LIMITS.DESCRIPTION_MAX) {
      next.description = `Description must be at most ${LIMITS.DESCRIPTION_MAX} characters`;
    }
    return next;
  };

  const submit = async (event) => {
    event.preventDefault();
    setFormError(null);
    const found = validate();
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    try {
      const result = await create.mutateAsync({
        itemId: item.id,
        quantity: Number(quantity),
        reason,
        description: description.trim(),
        evidence: photos.map((photo) => photo.publicId),
      });
      onSent?.(result.replacement);
    } catch (error) {
      if (error.status === 422) {
        const fields = fieldErrorsOf(error);
        setErrors({
          quantity: fields.quantity,
          reason: fields.reason,
          description: fields.description,
          evidence: fields.evidence,
        });
        // A field this form does not show (the item itself) is said at the top.
        if (fields.itemId) setFormError(fields.itemId);
        else if (!fields.quantity && !fields.reason && !fields.description && !fields.evidence) {
          setFormError(error.message);
        }
        return;
      }
      // 409: the order or this line can no longer be requested. Said at the item.
      setFormError(error.message);
    }
  };

  const quantityOptions = Array.from({ length: item.quantity }, (_, i) => ({
    value: String(i + 1),
    label: String(i + 1),
  }));

  return (
    <Modal
      open
      onClose={close}
      closeOnBackdrop={!busy}
      title="Request replacement"
      description={
        replacement?.windowEndsAt
          ? `Replacement available until ${formatIndianDate(replacement.windowEndsAt)}`
          : undefined
      }
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form={formId} isLoading={create.isPending} disabled={upload.isPending}>
            Send request
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="flex flex-col gap-5">
        <div className="flex flex-col gap-1.5">
          <p className="text-sm font-semibold text-ink">Item</p>
          <div className="flex items-center gap-3 rounded-xl border border-border-subtle bg-surface-muted px-3 py-2.5">
            <div className="size-12 shrink-0 overflow-hidden rounded-lg bg-surface-sunken ring-1 ring-ink/5">
              <ProductImage src={item.image} alt={item.name} compact />
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-ink" data-testid="replacement-item-name">
                {item.name}
              </p>
              <p className="text-xs text-muted">
                SKU {item.sku} · {item.quantity} ordered
              </p>
            </div>
          </div>
          {formError && (
            <p role="alert" className="text-xs text-danger" data-testid="replacement-form-error">
              {formError}
            </p>
          )}
        </div>

        {item.quantity > 1 && (
          <Select
            label="Quantity"
            value={String(quantity)}
            onChange={(event) => setQuantity(Number(event.target.value))}
            options={quantityOptions}
            error={errors.quantity}
            required
          />
        )}

        <Select
          label="Reason"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          options={[{ value: '', label: 'Choose a reason' }, ...REASON_OPTIONS]}
          error={errors.reason}
          required
        />

        <TextAreaField
          label="Description"
          value={description}
          onChange={setDescription}
          rows={5}
          maxLength={LIMITS.DESCRIPTION_MAX}
          hint={`Tell the seller what is wrong. At least ${LIMITS.DESCRIPTION_MIN} characters.`}
          error={errors.description}
          showCount
          required
        />

        <div className="flex flex-col gap-1.5">
          <p className="text-sm font-semibold text-ink">Photos</p>
          {photosAvailable ? (
            <>
              <p className="text-xs text-muted">
                Optional. Up to {maxPhotos} photos of the problem (JPEG, PNG, WebP, AVIF or GIF).
              </p>
              {photos.length > 0 && (
                <ul className="flex flex-wrap gap-2" aria-label="Attached photos">
                  {photos.map((photo, index) => (
                    <li key={photo.publicId} className="relative">
                      <div className="size-16 overflow-hidden rounded-lg bg-surface-sunken ring-1 ring-ink/10">
                        {photo.url ? (
                          <img src={photo.url} alt={`Photo ${index + 1}`} className="size-full object-cover" />
                        ) : (
                          <span className="grid size-full place-items-center text-xs text-muted">
                            Photo {index + 1}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        className="mt-1 text-xs font-semibold text-danger"
                        onClick={() =>
                          setPhotos((current) => current.filter((p) => p.publicId !== photo.publicId))
                        }
                        disabled={busy}
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {photos.length < maxPhotos && (
                <label className="inline-flex w-fit cursor-pointer items-center gap-2 rounded-xl border border-border-strong px-3.5 py-2 text-sm font-semibold text-ink hover:bg-surface-muted">
                  {upload.isPending ? 'Uploading…' : 'Add photos'}
                  <input
                    type="file"
                    accept={PHOTO_TYPES}
                    multiple
                    className="sr-only"
                    onChange={addPhotos}
                    disabled={busy}
                  />
                </label>
              )}
              {errors.evidence && (
                <p role="alert" className="text-xs text-danger">
                  {errors.evidence}
                </p>
              )}
            </>
          ) : (
            <Alert tone="info">
              <p data-testid="replacement-photos-unavailable">{PHOTOS_UNAVAILABLE_MESSAGE}</p>
            </Alert>
          )}
        </div>

        <p className="text-sm text-muted">
          <Link to="/return-replacement-policy" target="_blank" rel="noopener noreferrer" className="font-semibold">
            Return &amp; Replacement Policy
          </Link>
        </p>
      </form>
    </Modal>
  );
}

export default RequestReplacementModal;
