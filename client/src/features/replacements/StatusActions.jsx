import { useCallback, useId, useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Alert } from '@/components/ui/Alert';
import { TextAreaField } from './ReplacementFields';
import { useChangeReplacementStatus } from './useReplacements';
import {
  CONCURRENT_CHANGE_MESSAGE,
  LIMITS,
  actionLabel,
  fieldErrorsOf,
  replacementStatusLabel,
} from './replacementDisplay';

/**
 * The seller's or administrator's controls on one request.
 *
 * The buttons are `allowedTransitions` and nothing else: the server says what
 * this caller may do from the current status, and the page draws exactly that.
 *
 * Rejecting needs a reason (server minimum 5). An administrator's change is an
 * override and ALWAYS needs a note (server minimum 5); a seller's note is
 * optional and is shown to the customer.
 */
export function StatusActions({ scope, replacement }) {
  const isAdmin = scope === 'admin';
  const change = useChangeReplacementStatus(scope, replacement.id);
  const formId = useId();

  const [target, setTarget] = useState(null);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState(null);
  const [notice, setNotice] = useState(null);

  const open = (status) => {
    setTarget(status);
    setReason('');
    setNote('');
    setErrors({});
    setFormError(null);
    setNotice(null);
  };
  const close = useCallback(() => setTarget(null), []);

  const validate = () => {
    const next = {};
    if (target === 'REJECTED' && reason.trim().length < LIMITS.REJECTION_REASON_MIN) {
      next.reason = `Give a reason for rejecting (at least ${LIMITS.REJECTION_REASON_MIN} characters)`;
    }
    const text = note.trim();
    if (isAdmin && !text) next.note = 'Note is required';
    else if (isAdmin && text.length < LIMITS.ADMIN_NOTE_MIN) {
      next.note = `Note must be at least ${LIMITS.ADMIN_NOTE_MIN} characters`;
    }
    return next;
  };

  const submit = async (event) => {
    event.preventDefault();
    setFormError(null);
    const found = validate();
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    const status = target;
    try {
      await change.mutateAsync({
        status,
        ...(status === 'REJECTED' && { reason: reason.trim() }),
        ...(note.trim() && { note: note.trim() }),
      });
      setTarget(null);
      setNotice({ tone: 'success', text: `Status changed to ${replacementStatusLabel(status)}.` });
    } catch (error) {
      if (error.code === 'REPLACEMENT_CHANGED_CONCURRENTLY') {
        setTarget(null);
        setNotice({ tone: 'warning', text: CONCURRENT_CHANGE_MESSAGE });
        return;
      }
      if (error.code === 'REPLACEMENT_TRANSITION_NOT_ALLOWED') {
        setTarget(null);
        setNotice({ tone: 'danger', text: error.message });
        return;
      }
      if (error.status === 422) {
        const fields = fieldErrorsOf(error);
        setErrors({ reason: fields.reason, note: fields.note });
        if (!fields.reason && !fields.note) setFormError(fields.status ?? error.message);
        return;
      }
      setFormError(error.message);
    }
  };

  const transitions = replacement.allowedTransitions ?? [];

  return (
    <Card>
      <Card.Header
        title={isAdmin ? 'Override status' : 'Actions'}
        description={
          isAdmin
            ? 'Status changes here are an override and always need a note.'
            : 'Your note is shown to the customer. Use it to say how the product will be collected or replaced.'
        }
      />
      <Card.Body className="flex flex-col gap-3">
        {notice && (
          <Alert tone={notice.tone}>
            <p data-testid="replacement-action-notice">{notice.text}</p>
          </Alert>
        )}

        {transitions.length === 0 ? (
          <p className="text-sm text-muted">No actions are available from this status.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {transitions.map((status) => (
              <Button
                key={status}
                variant={status === 'REJECTED' ? 'danger' : status === transitions[0] ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => open(status)}
              >
                {actionLabel(status)}
              </Button>
            ))}
          </div>
        )}
      </Card.Body>

      <Modal
        open={Boolean(target)}
        onClose={change.isPending ? undefined : close}
        closeOnBackdrop={!change.isPending}
        title={target ? actionLabel(target) : ''}
        description={
          target
            ? `Move ${replacement.requestNumber} to ${replacementStatusLabel(target)}.${isAdmin ? ' This is an admin override.' : ''}`
            : undefined
        }
        footer={
          <>
            <Button variant="secondary" onClick={close} disabled={change.isPending}>
              Cancel
            </Button>
            <Button
              type="submit"
              form={formId}
              variant={target === 'REJECTED' ? 'danger' : 'primary'}
              isLoading={change.isPending}
            >
              {target ? actionLabel(target) : 'Save'}
            </Button>
          </>
        }
      >
        <form id={formId} onSubmit={submit} noValidate className="flex flex-col gap-4">
          {formError && <Alert tone="danger">{formError}</Alert>}
          {target === 'REJECTED' && (
            <TextAreaField
              label="Reason for rejecting"
              value={reason}
              onChange={setReason}
              rows={3}
              maxLength={LIMITS.REJECTION_REASON_MAX}
              hint={`Shown to the customer. At least ${LIMITS.REJECTION_REASON_MIN} characters.`}
              error={errors.reason}
              required
            />
          )}
          <TextAreaField
            label={isAdmin ? 'Override note' : 'Note to the customer (optional)'}
            value={note}
            onChange={setNote}
            rows={3}
            maxLength={LIMITS.NOTE_MAX}
            hint={
              isAdmin
                ? `Required. At least ${LIMITS.ADMIN_NOTE_MIN} characters. Shown to the customer and the seller.`
                : 'For example, how and when the product will be collected.'
            }
            error={errors.note}
            required={isAdmin}
          />
        </form>
      </Modal>
    </Card>
  );
}

export default StatusActions;
