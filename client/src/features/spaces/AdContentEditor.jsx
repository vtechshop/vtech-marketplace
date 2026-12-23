import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Input } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { ProductPicker } from '@/features/vendor/ProductPicker';
import { useBookingContent, useSaveContent, useSubmitContent } from '@/features/spaces/useSpaces';

/**
 * The creative for one won, paid placement.
 *
 * ONLY RENDERED FOR A PAID BOOKING, AND THAT IS NOT THE CONTROL.
 *
 * The caller checks `booking.canAssignContent` before mounting this, which is a
 * courtesy — every route behind it refuses an unpaid booking server-side, and
 * would do so whatever this component rendered.
 *
 * THE DRAFT AND WHAT IS RUNNING ARE SHOWN SEPARATELY
 * --------------------------------------------------
 * `approvedContent` is the snapshot that will actually serve. Editing changes
 * only the draft and sends it back for review; the approved version keeps
 * running until a moderator says yes to the new one. Showing both is what makes
 * that legible — otherwise a vendor who edits an approved ad would reasonably
 * believe they had just changed what shoppers see.
 */

const APPROVAL_TONES = {
  DRAFT: 'neutral',
  SUBMITTED: 'info',
  APPROVED: 'success',
  REJECTED: 'danger',
};

const APPROVAL_LABELS = {
  DRAFT: 'Draft',
  SUBMITTED: 'In review',
  APPROVED: 'Approved',
  REJECTED: 'Changes requested',
};

const EMPTY = { productId: '', headline: '', subtext: '', imageUrl: '', ctaUrl: '' };

export function AdContentEditor({ booking }) {
  const { data, isPending, isError, error } = useBookingContent(booking.id);
  const save = useSaveContent();
  const submit = useSubmitContent();

  /**
   * The edits made in this session, or null while none have been.
   *
   * DERIVED DURING RENDER rather than copied into state by an effect. The
   * server owns these values; seeding them with `useEffect` would mean an extra
   * render on every load and a second source of truth that can lag behind a
   * refetch. Null here simply means "nothing typed yet, show what the server
   * has".
   */
  const [draft, setDraft] = useState(null);
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState(null);

  if (isPending) {
    return (
      <div className="flex items-center gap-2 py-3 text-sm text-muted">
        <Spinner size="sm" /> Loading…
      </div>
    );
  }

  if (isError) {
    return <Alert tone="danger">{error?.message}</Alert>;
  }

  const approval = data.booking.approvalStatus;
  const busy = save.isPending || submit.isPending;

  const form = draft ?? {
    ...EMPTY,
    productId: data.content?.product ?? '',
    headline: data.content?.headline ?? '',
    subtext: data.content?.subtext ?? '',
    imageUrl: data.content?.imageUrl ?? '',
    ctaUrl: data.content?.ctaUrl ?? '',
  };

  const handleChange = (event) => {
    const { name, value } = event.target;
    setDraft({ ...form, [name]: value });
    setFieldErrors((current) => ({ ...current, [name]: undefined }));
  };

  const payload = () => ({
    bookingId: booking.id,
    productId: form.productId || null,
    headline: form.headline.trim() || null,
    subtext: form.subtext.trim() || null,
    imageUrl: form.imageUrl.trim() || null,
    ctaUrl: form.ctaUrl.trim() || null,
  });

  const run = async (action) => {
    setFormError(null);
    setFieldErrors({});
    try {
      await action();
    } catch (err) {
      setFieldErrors(err.fieldErrors ?? {});
      setFormError(err.message);
    }
  };

  return (
    <div className="mt-3 flex flex-col gap-4 rounded-lg bg-surface-muted p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-ink">Ad creative</span>
        <Badge tone={APPROVAL_TONES[approval] ?? 'neutral'}>
          {APPROVAL_LABELS[approval] ?? approval}
        </Badge>
      </div>

      {formError && <Alert tone="danger">{formError}</Alert>}

      {approval === 'REJECTED' && data.booking.rejectionReason && (
        <Alert tone="warning" title="Changes requested">
          <p className="text-sm">{data.booking.rejectionReason}</p>
        </Alert>
      )}

      {approval === 'SUBMITTED' && data.approvedContent && (
        <Alert tone="info" title="Your change is being reviewed">
          <p className="text-sm">
            The previously approved version is still running until this one is approved.
          </p>
        </Alert>
      )}

      {approval === 'SUBMITTED' && !data.approvedContent && (
        <Alert tone="info">This creative is with a moderator. Nothing runs until it is approved.</Alert>
      )}

      <ProductPicker
        label="Product to advertise"
        value={form.productId}
        onChange={(productId) => setDraft({ ...form, productId: productId ?? '' })}
        channel="B2C"
        sellableOnly
        error={fieldErrors.product}
        hint="Only your own published retail products can be advertised."
      />

      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          label="Headline"
          name="headline"
          value={form.headline}
          onChange={handleChange}
          error={fieldErrors.headline}
        />
        <Input
          label="Supporting line"
          name="subtext"
          value={form.subtext}
          onChange={handleChange}
          error={fieldErrors.subtext}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          label="Image URL"
          name="imageUrl"
          value={form.imageUrl}
          onChange={handleChange}
          error={fieldErrors.imageUrl}
          hint="Must be an https address."
        />
        <Input
          label="Link"
          name="ctaUrl"
          value={form.ctaUrl}
          onChange={handleChange}
          error={fieldErrors.ctaUrl}
          hint="Optional. A page on this website, for example /products/… — links to other websites are not allowed."
        />
      </div>

      <div className="flex flex-wrap justify-end gap-2">
        <Button
          variant="secondary"
          disabled={busy}
          isLoading={save.isPending}
          onClick={() => run(() => save.mutateAsync(payload()))}
        >
          Save draft
        </Button>
        <Button
          disabled={busy || approval === 'SUBMITTED'}
          isLoading={submit.isPending}
          onClick={() =>
            run(async () => {
              await save.mutateAsync(payload());
              await submit.mutateAsync({ bookingId: booking.id });
            })
          }
        >
          {approval === 'REJECTED' ? 'Resubmit for review' : 'Submit for review'}
        </Button>
      </div>

      {data.approvedContent && (
        <div className="rounded-lg border border-border-subtle p-3">
          <p className="text-xs uppercase tracking-wide text-muted">Currently approved</p>
          <p className="mt-1 text-sm text-ink">
            {data.approvedContent.headline ?? 'No headline'}
          </p>
          {data.approvedContent.subtext && (
            <p className="text-sm text-muted">{data.approvedContent.subtext}</p>
          )}
        </div>
      )}
    </div>
  );
}

export default AdContentEditor;
