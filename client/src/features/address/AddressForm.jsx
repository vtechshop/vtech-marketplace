import { useState } from 'react';
import { Input, Select } from '@/components/ui/Input';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import {
  LIMITS,
  checkAddressLine,
  checkCity,
  checkIndianMobile,
  checkPersonName,
  checkPincode,
  checkState,
  checkText,
} from '@/lib/fieldRules';
import { validateForm } from '@/lib/validateForm';

/**
 * Create / edit form for one address.
 *
 * Follows the reference pattern from Login.jsx: local state, one submit
 * handler, and server-side field errors mapped straight onto inputs via
 * `ApiRequestError.fieldErrors`.
 *
 * Client-side checks here exist to save a round trip, never to decide anything.
 * The server validates the same fields again and its answer is the one that
 * counts (master spec rule 11) — the `fieldErrors` mapping below is what
 * surfaces that answer on the right input.
 */

const ADDRESS_TYPES = [
  { value: 'HOME', label: 'Home' },
  { value: 'WORK', label: 'Work' },
  { value: 'OTHER', label: 'Other' },
];

const EMPTY = {
  label: '',
  type: 'HOME',
  recipientName: '',
  recipientPhone: '',
  line1: '',
  line2: '',
  landmark: '',
  city: '',
  state: '',
  country: 'India',
  pincode: '',
};

/**
 * The server's rule for each field (lib/fieldRules.js is a copy of the
 * server's). Applied to the fields being SENT: a new address sends them all,
 * an edit sends only what changed, so a value saved before these rules existed
 * is not questioned until somebody edits it.
 */
const CHECKS = {
  label: (value) => checkText(value, { label: 'Label', max: 60, required: false }),
  recipientName: (value) => checkPersonName(value, { label: 'Recipient name' }),
  recipientPhone: (value) => checkIndianMobile(value),
  line1: (value) => checkAddressLine(value, { label: 'Address line 1' }),
  line2: (value) => checkAddressLine(value, { label: 'Address line 2', min: 1, required: false }),
  landmark: (value) => checkText(value, { label: 'Landmark', max: LIMITS.landmark.max, required: false }),
  city: (value) => checkCity(value),
  state: (value) => checkState(value),
  pincode: (value) => checkPincode(value),
};

/** Only send what the customer actually changed — an empty patch is rejected. */
function changedFields(current, original) {
  if (!original) return current;
  return Object.fromEntries(
    Object.entries(current).filter(([key, value]) => value !== (original[key] ?? '')),
  );
}

export function AddressForm({ address, onSubmit, onCancel, isSubmitting }) {
  const isEdit = Boolean(address);

  const [form, setForm] = useState(() =>
    address
      ? {
          label: address.label ?? '',
          type: address.type ?? 'HOME',
          recipientName: address.recipientName ?? '',
          recipientPhone: address.recipientPhone ?? '',
          line1: address.line1 ?? '',
          line2: address.line2 ?? '',
          landmark: address.landmark ?? '',
          city: address.city ?? '',
          state: address.state ?? '',
          country: address.country ?? 'India',
          pincode: address.pincode ?? '',
        }
      : EMPTY,
  );
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState(null);

  const handleChange = (event) => {
    const { name, value } = event.target;
    setForm((current) => ({ ...current, [name]: value }));
    setFieldErrors((current) => ({ ...current, [name]: undefined }));
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (isSubmitting) return;
    setFormError(null);
    setFieldErrors({});

    const payload = { ...(isEdit ? changedFields(form, address) : form) };

    if (isEdit && Object.keys(payload).length === 0) {
      setFormError('Nothing has changed yet.');
      return;
    }

    const { errors, values } = validateForm(
      Object.fromEntries(
        Object.keys(payload)
          .filter((name) => CHECKS[name])
          .map((name) => [name, CHECKS[name](payload[name])]),
      ),
    );
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }
    // Cleaned values: the phone as its 10 digits, blank optional lines as null.
    Object.assign(payload, values);

    try {
      await onSubmit(payload);
    } catch (error) {
      setFieldErrors(error.fieldErrors ?? {});
      setFormError(error.message);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
      {formError && <Alert tone="danger">{formError}</Alert>}

      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          label="Label"
          name="label"
          value={form.label}
          onChange={handleChange}
          error={fieldErrors.label}
          maxLength={60}
          hint="Optional — e.g. Home, Office"
        />
        <Select
          label="Address type"
          name="type"
          value={form.type}
          onChange={handleChange}
          error={fieldErrors.type}
          options={ADDRESS_TYPES}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          label="Recipient name"
          name="recipientName"
          autoComplete="name"
          value={form.recipientName}
          onChange={handleChange}
          error={fieldErrors.recipientName}
          maxLength={LIMITS.fullName.max}
          required
        />
        <Input
          label="Mobile number"
          name="recipientPhone"
          type="tel"
          inputMode="numeric"
          autoComplete="tel-national"
          placeholder="10-digit mobile number"
          maxLength={16}
          value={form.recipientPhone}
          onChange={handleChange}
          error={fieldErrors.recipientPhone}
          hint="The courier calls this number"
          required
        />
      </div>

      <Input
        label="Address line 1"
        name="line1"
        autoComplete="address-line1"
        value={form.line1}
        onChange={handleChange}
        error={fieldErrors.line1}
        maxLength={LIMITS.addressLine.max}
        required
      />

      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          label="Address line 2"
          name="line2"
          autoComplete="address-line2"
          value={form.line2}
          onChange={handleChange}
          error={fieldErrors.line2}
          maxLength={LIMITS.addressLine.max}
        />
        <Input
          label="Landmark"
          name="landmark"
          value={form.landmark}
          onChange={handleChange}
          error={fieldErrors.landmark}
          maxLength={LIMITS.landmark.max}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <Input
          label="City"
          name="city"
          autoComplete="address-level2"
          value={form.city}
          onChange={handleChange}
          error={fieldErrors.city}
          maxLength={LIMITS.city.max}
          required
        />
        <Input
          label="State"
          name="state"
          autoComplete="address-level1"
          value={form.state}
          onChange={handleChange}
          error={fieldErrors.state}
          maxLength={LIMITS.state.max}
          required
        />
        <Input
          label="PIN code"
          name="pincode"
          inputMode="numeric"
          autoComplete="postal-code"
          maxLength={6}
          value={form.pincode}
          onChange={handleChange}
          error={fieldErrors.pincode}
          required
        />
      </div>

      <Input
        label="Country"
        name="country"
        autoComplete="country-name"
        value={form.country}
        onChange={handleChange}
        error={fieldErrors.country}
      />

      <div className="flex justify-end gap-2 pt-1">
        <Button variant="secondary" onClick={onCancel} disabled={isSubmitting}>
          Cancel
        </Button>
        <Button type="submit" isLoading={isSubmitting}>
          {isEdit ? 'Save changes' : 'Save address'}
        </Button>
      </div>
    </form>
  );
}

export default AddressForm;
