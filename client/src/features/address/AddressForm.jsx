import { useEffect, useRef, useState } from 'react';
import { Input, Select } from '@/components/ui/Input';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import {
  COUNTRY_NAMES,
  DEFAULT_COUNTRY,
  LIMITS,
  checkAddressLine,
  checkCity,
  checkCountry,
  checkIndianMobile,
  checkPersonName,
  checkPostalCode,
  checkRegion,
  checkText,
  findCountry,
  matchRegion,
  regionsFor,
} from '@/lib/fieldRules';
import { validateForm } from '@/lib/validateForm';
import { toPhoneDigits } from '@/features/vendor/phone';
import { useCurrentLocation } from './useCurrentLocation';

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
  country: DEFAULT_COUNTRY,
  pincode: '',
};

/** The order fields appear in, so a failed save scrolls to the first one. */
const FIELD_ORDER = ['label', 'type', 'recipientName', 'recipientPhone', 'line1', 'line2', 'landmark', 'country', 'city', 'state', 'pincode'];

/** What a field may hold as it is typed or pasted: digits only, and no more than fit. */
const postalLength = (country) => findCountry(country)?.postalLength ?? 10;
const SANITISE = {
  recipientPhone: (value) => toPhoneDigits(value),
  pincode: (value, form) => String(value ?? '').replace(/\D/g, '').slice(0, postalLength(form.country)),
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
  recipientPhone: (value) => checkIndianMobile(value, { label: 'Phone number' }),
  line1: (value) => checkAddressLine(value, { label: 'Address line 1' }),
  line2: (value) => checkAddressLine(value, { label: 'Address line 2', min: 1, required: false }),
  landmark: (value) => checkText(value, { label: 'Landmark', max: LIMITS.landmark.max, required: false }),
  city: (value) => checkCity(value),
  state: (value, form) => checkRegion(value, form.country),
  pincode: (value, form) => checkPostalCode(value, form.country),
  country: (value) => checkCountry(value),
};

/**
 * Only send what the customer actually changed — an empty patch is rejected.
 * A new country is always sent with its state (the server checks them together).
 */
function changedFields(current, original) {
  if (!original) return current;
  const changed = Object.fromEntries(
    Object.entries(current).filter(([key, value]) => value !== (original[key] ?? '')),
  );
  if ('country' in changed) changed.state = current.state;
  return changed;
}

/**
 * A saved address as the form shows it. An older address may hold a phone like
 * "+91 98400 00000" (shown as its 10 digits) or a state typed by hand: one the
 * list knows is shown by its official name, one it does not is left for the
 * customer to choose.
 */
function fromAddress(address) {
  const country = findCountry(address.country)?.name ?? DEFAULT_COUNTRY;
  return {
    label: address.label ?? '',
    type: address.type ?? 'HOME',
    recipientName: address.recipientName ?? '',
    recipientPhone: toPhoneDigits(address.recipientPhone ?? ''),
    line1: address.line1 ?? '',
    line2: address.line2 ?? '',
    landmark: address.landmark ?? '',
    city: address.city ?? '',
    state: matchRegion(address.state, country) ?? '',
    country,
    pincode: address.pincode ?? '',
  };
}

/** The fields a located address may fill. Name, phone, label and type are the customer's. */
const LOCATED_FIELDS = ['line1', 'line2', 'city', 'state', 'pincode', 'country'];

const formatCoordinate = (value) => value.toFixed(5);

/**
 * `allowLocation` adds "Use current location" to a NEW address (never to an
 * edit). `locateOnOpen` starts it straight away — used when the customer
 * pressed "Use current location" on the page, so the permission request still
 * follows their own click.
 */
export function AddressForm({ address, onSubmit, onCancel, isSubmitting, allowLocation = false, locateOnOpen = false }) {
  const isEdit = Boolean(address);
  const offersLocation = allowLocation && !isEdit;
  const geo = useCurrentLocation();
  /** Coordinates the customer kept; sent only with their own "Save address". */
  const [location, setLocation] = useState(null);

  const formRef = useRef(null);
  const [form, setForm] = useState(() => (address ? fromAddress(address) : EMPTY));
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState(null);
  const states = regionsFor(form.country);
  const country = findCountry(form.country);

  /** Shows these errors, and takes the customer to the first of them. */
  const showErrors = (errors) => {
    setFieldErrors(errors);
    const first = FIELD_ORDER.find((name) => errors[name]);
    if (!first) return;
    requestAnimationFrame(() => {
      const element = formRef.current?.querySelector(`[name="${first}"]`);
      element?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
      element?.focus?.({ preventScroll: true });
    });
  };

  const fillFromCurrentLocation = async () => {
    const result = await geo.locate();
    if (!result) return; // a newer press took over
    if (result.status === 'resolved' || result.status === 'partial') setLocation(result.location);
    if (result.status === 'resolved') {
      // Overwrite only the address fields, and only with what was found.
      const found = Object.fromEntries(
        LOCATED_FIELDS.filter((key) => result.address[key]).map((key) => [key, result.address[key]]),
      );
      // Country and state only as the lists name them; anything else is left to the customer.
      const located = findCountry(found.country ?? form.country);
      if (located) found.country = located.name;
      else delete found.country;
      const state = located ? matchRegion(found.state, located.name) : null;
      if (state) found.state = state;
      else delete found.state;
      if (found.pincode) found.pincode = SANITISE.pincode(found.pincode, { country: located?.name ?? form.country });
      setForm((current) => ({ ...current, ...found }));
      setFieldErrors((current) => ({ ...current, ...Object.fromEntries(Object.keys(found).map((key) => [key, undefined])) }));
    }
  };

  const forgetLocation = () => {
    setLocation(null);
    geo.reset();
  };

  // "Use current location" pressed on the page: start once, on open.
  const startedOnOpen = useRef(false);
  useEffect(() => {
    if (!offersLocation || !locateOnOpen || startedOnOpen.current) return;
    startedOnOpen.current = true;
    fillFromCurrentLocation();
    // Runs once on open by design; fillFromCurrentLocation is safe to call once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Digits-only fields never hold more than fit (typed or pasted). A field
   * already marked wrong is checked again on every change, so its message goes
   * the moment the value is right. A new country clears the state.
   */
  const handleChange = (event) => {
    const { name } = event.target;
    const next = { ...form };
    next[name] = SANITISE[name] ? SANITISE[name](event.target.value, form) : event.target.value;
    if (name === 'country' && next.country !== form.country) next.state = '';
    setForm(next);
    setFieldErrors((current) => {
      const updated = { ...current };
      if (current[name]) updated[name] = (CHECKS[name]?.(next[name], next).error) ?? undefined;
      if (name === 'country') updated.state = undefined;
      return updated;
    });
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (isSubmitting) return;
    setFormError(null);
    setFieldErrors({});

    // The location (from "Use current location") is sent as given; the checks
    // below run on the typed fields only.
    const payload = isEdit ? { ...changedFields(form, address) } : { ...form, ...(location && { location }) };

    if (isEdit && Object.keys(payload).length === 0) {
      setFormError('Nothing has changed yet.');
      return;
    }

    const { errors, values } = validateForm(
      Object.fromEntries(
        Object.keys(payload)
          .filter((name) => CHECKS[name])
          .map((name) => [name, CHECKS[name](payload[name], form)]),
      ),
    );
    if (Object.keys(errors).length > 0) {
      showErrors(errors);
      return;
    }
    // Cleaned values: the phone as its 10 digits, blank optional lines as null.
    Object.assign(payload, values);

    try {
      await onSubmit(payload);
    } catch (error) {
      showErrors(error.fieldErrors ?? {});
      setFormError(error.message);
    }
  };

  return (
    <form ref={formRef} onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
      {formError && <Alert tone="danger">{formError}</Alert>}

      {offersLocation && (
        <LocationPanel geo={geo} location={location} onLocate={fillFromCurrentLocation} onForget={forgetLocation} />
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          label="Label"
          name="label"
          value={form.label}
          onChange={handleChange}
          error={fieldErrors.label}
          maxLength={60}
          hint="Optional — e.g. Home, Office"
          placeholder="Optional"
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
          label="Phone number"
          name="recipientPhone"
          type="tel"
          inputMode="numeric"
          autoComplete="tel-national"
          placeholder="10-digit mobile number"
          // No maxLength: it would cut a pasted "+91 98765 43210" before it is
          // read. SANITISE keeps the field to 10 digits instead.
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
          placeholder="Optional"
        />
        <Input
          label="Landmark"
          name="landmark"
          value={form.landmark}
          onChange={handleChange}
          error={fieldErrors.landmark}
          maxLength={LIMITS.landmark.max}
          placeholder="Optional"
        />
      </div>

      <Select
        label="Country"
        name="country"
        autoComplete="country-name"
        value={form.country}
        onChange={handleChange}
        error={fieldErrors.country}
        options={COUNTRY_NAMES.map((name) => ({ value: name, label: name }))}
        hint={COUNTRY_NAMES.length === 1 ? `Addresses in ${COUNTRY_NAMES[0]} only.` : 'Choose the country first: the state list follows it.'}
        required
      />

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
        <Select
          label={country?.regionLabel ?? 'State'}
          name="state"
          autoComplete="address-level1"
          value={form.state}
          onChange={handleChange}
          error={fieldErrors.state}
          disabled={!country}
          options={[
            { value: '', label: country ? `Select ${country.regionLabel.toLowerCase()}` : 'Select a country first' },
            ...states.map((name) => ({ value: name, label: name })),
          ]}
          required
        />
        <Input
          label={country?.postalLabel ?? 'Postal code'}
          name="pincode"
          inputMode="numeric"
          autoComplete="postal-code"
          placeholder={country ? `${country.postalLength} digits` : undefined}
          value={form.pincode}
          onChange={handleChange}
          error={fieldErrors.pincode}
          required
        />
      </div>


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

/**
 * The "Use current location" button and what came of it. Every state leaves
 * the fields below editable; none of them blocks saving a typed address.
 */
function LocationPanel({ geo, location, onLocate, onForget }) {
  const coordinates = location
    ? `${formatCoordinate(location.latitude)}, ${formatCoordinate(location.longitude)}`
    : null;

  return (
    <div className="flex flex-col gap-2" data-testid="location-panel" data-status={geo.status}>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          onClick={onLocate}
          isLoading={geo.isBusy}
          disabled={geo.isBusy}
          data-testid="form-use-current-location"
        >
          {geo.status === 'idle' ? 'Use current location' : 'Use current location again'}
        </Button>
        <span className="text-xs text-muted">Optional — you can always type the address yourself.</span>
      </div>

      <div aria-live="polite" data-testid="location-status">
        {geo.status === 'locating' && (
          <p className="text-sm text-muted">Finding your location… your browser may ask for permission.</p>
        )}
        {geo.status === 'resolving' && <p className="text-sm text-muted">Looking up the address for your location…</p>}
        {geo.status === 'resolved' && (
          <Alert tone="success" title="Address filled in from your location">
            <p>Please check every field — especially the house or flat number — and edit anything that is not right before saving.</p>
          </Alert>
        )}
        {geo.status === 'partial' && (
          <Alert tone="warning" title="We found your location, but not the full address">
            <p>Please type the address below. Your location ({coordinates}) will be saved with it.</p>
          </Alert>
        )}
        {geo.status === 'error' && <Alert tone="warning">{geo.error}</Alert>}
      </div>

      {location && (
        <p className="text-xs text-muted" data-testid="location-coordinates">
          Location attached: {coordinates}{' '}
          <button type="button" className="font-medium text-brand-700 underline" onClick={onForget}>
            Don&apos;t save my location
          </button>
        </p>
      )}
    </div>
  );
}

export default AddressForm;
