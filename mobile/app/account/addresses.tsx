import React, { useRef, useState } from 'react';
import { FlatList, ScrollView, View, type LayoutChangeEvent } from 'react-native';
import { Stack } from 'expo-router';
import {
  useAddresses,
  useCreateAddress,
  useDeleteAddress,
  useMakeDefaultAddress,
  useUpdateAddress,
} from '../../src/features/commerce/useCommerce';
import type { AddressDTO } from '../../src/api/types';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Input,
  Loading,
  PageHeader,
  Row,
  Select,
  humanise,
  colors,
  spacing,
  KeyboardScreen,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';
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
} from '../../src/lib/fieldRules';
import { validateForm } from '../../src/lib/validateForm';
import { PHONE_LENGTH, toDigits, toPhoneDigits } from '../../src/lib/phone';

/**
 * ==========================================================================
 *  DELIVERY ADDRESSES — `pages/account/Addresses.jsx`
 * ==========================================================================
 *
 * The account's address book: add, edit, make default, delete.
 *
 * Under `/account`, which the navigation gate treats as protected — a signed-out
 * visitor is sent to sign in and returned here afterwards.
 *
 * Creation is NOT retried. The server caps a person at 30 addresses, so a
 * silent retry on a timeout would both duplicate an entry and eat into that
 * allowance. Deletion is a SOFT delete on the server: an address referenced by
 * a past order has to survive for that order's history, so it is hidden rather
 * than removed.
 *
 * AN EDIT SENDS ONLY WHAT CHANGED. The server refuses an empty change and
 * re-validates every field it is given, so the form compares itself with the
 * address as the server last sent it.
 *
 * The PIN code and phone checks here are the server's own patterns
 * (`address.validation.js`). They save a round trip; the server still decides.
 */

const TYPES = [
  { value: 'HOME', label: 'Home' },
  { value: 'WORK', label: 'Work' },
  { value: 'OTHER', label: 'Other' },
];

/**
 * The server's rule for each field (src/lib/fieldRules.js is a byte-for-byte
 * copy of the server's). Applied to the fields being SENT: a new address sends
 * them all, an edit only what changed, so a value saved before these rules
 * existed is not questioned until it is edited. State and PIN code follow the
 * chosen country.
 */
const CHECKS: Record<string, (value: string, form: FormState) => { value: unknown; error: string | null }> = {
  label: (value) => checkText(value, { label: 'Label', max: 60, required: false }),
  recipientName: (value) => checkPersonName(value, { label: 'Recipient name' }),
  recipientPhone: (value) => checkIndianMobile(value, { label: 'Phone number' }),
  line1: (value) => checkAddressLine(value, { label: 'Address line 1' }),
  line2: (value) => checkAddressLine(value, { label: 'Address line 2', min: 1, required: false }),
  landmark: (value) => checkText(value, { label: 'Landmark', max: LIMITS.landmark.max, required: false }),
  country: (value) => checkCountry(value),
  city: (value) => checkCity(value),
  state: (value, form) => checkRegion(value, form.country),
  pincode: (value, form) => checkPostalCode(value, form.country),
};

const BLANK = {
  label: '',
  type: 'HOME',
  recipientName: '',
  recipientPhone: '',
  line1: '',
  line2: '',
  landmark: '',
  city: '',
  state: '',
  country: DEFAULT_COUNTRY as string,
  pincode: '',
};

type FormState = typeof BLANK;
type FormKey = keyof FormState;

/** Fields the server lets a form clear by sending nothing in them. */
const OPTIONAL: FormKey[] = ['label', 'line2', 'landmark'];

/** The order the fields appear in, so a failed save scrolls to the first one. */
const FIELD_ORDER: FormKey[] = ['label', 'recipientName', 'recipientPhone', 'line1', 'line2', 'landmark', 'country', 'city', 'state', 'pincode'];

const postalLength = (country: string) => findCountry(country)?.postalLength ?? 10;

/** What a field may hold as it is typed or pasted: digits only, no more than fit. */
const SANITISE: Partial<Record<FormKey, (value: string, form: FormState) => string>> = {
  recipientPhone: (value) => toPhoneDigits(value),
  pincode: (value, form) => toDigits(value, postalLength(form.country)),
};

/**
 * A saved address as the form shows it. An older address may hold a phone like
 * "+91 98400 00000" (shown as its 10 digits) or a state typed by hand: one the
 * list knows is shown by its official name, one it does not is left to choose.
 */
const toForm = (address: AddressDTO): FormState => {
  const country = findCountry(address.country)?.name ?? DEFAULT_COUNTRY;
  return {
    label: address.label ?? '',
    type: address.type,
    recipientName: address.recipientName,
    recipientPhone: toPhoneDigits(address.recipientPhone),
    line1: address.line1,
    line2: address.line2 ?? '',
    landmark: address.landmark ?? '',
    city: address.city,
    state: matchRegion(address.state, country) ?? '',
    country,
    pincode: address.pincode,
  };
};

/** The address exactly as the server last sent it, to tell what an edit changed. */
const asSaved = (address: AddressDTO): FormState => ({
  label: address.label ?? '',
  type: address.type,
  recipientName: address.recipientName,
  recipientPhone: address.recipientPhone,
  line1: address.line1,
  line2: address.line2 ?? '',
  landmark: address.landmark ?? '',
  city: address.city,
  state: address.state,
  country: address.country,
  pincode: address.pincode,
});

function AddressForm({
  editing,
  onDone,
}: {
  /** The address being changed, or null for a new one. */
  editing: AddressDTO | null;
  onDone: () => void;
}) {
  const create = useCreateAddress();
  const update = useUpdateAddress();

  const saved = editing ? asSaved(editing) : BLANK;
  const [form, setForm] = useState<FormState>(() => (editing ? toForm(editing) : BLANK));
  const [makeDefault, setMakeDefault] = useState(false);

  // Problems found before sending, keyed like the server's field errors.
  const [problems, setProblems] = useState<Record<string, string>>({});

  // Where each field sits, so a failed save can scroll to the first problem.
  const scroll = useRef<ScrollView>(null);
  const cardTop = useRef(0);
  const fieldTop = useRef<Partial<Record<FormKey, number>>>({});
  const place = (key: FormKey, event: LayoutChangeEvent) => {
    fieldTop.current[key] = event.nativeEvent.layout.y;
  };

  const country = findCountry(form.country);
  const states = regionsFor(form.country);

  /**
   * Digits-only fields never hold more than fit (typed or pasted). A field
   * already marked wrong is checked again on every change, so its message goes
   * the moment the value is right. A new country clears the state.
   */
  const set = (key: FormKey) => (raw: string) => {
    const sanitise = SANITISE[key];
    const next = { ...form, [key]: sanitise ? sanitise(raw, form) : raw };
    if (key === 'country' && next.country !== form.country) next.state = '';
    setForm(next);
    setProblems((current) => {
      const updated = { ...current };
      if (current[key]) {
        const problem = CHECKS[key]?.(next[key], next).error;
        if (problem) updated[key] = problem;
        else delete updated[key];
      }
      if (key === 'country') delete updated.state;
      return updated;
    });
  };

  const mutation = editing ? update : create;
  const error = mutation.error as ApiError | null;
  const serverField = (field: string) =>
    problems[field] ?? error?.fieldErrors?.find((entry) => entry.field.replace('body.', '') === field)?.message;

  // Exactly what differs from the address as the server last sent it.
  const changes: Partial<AddressDTO> = {};
  if (editing) {
    (Object.keys(form) as FormKey[]).forEach((key) => {
      const value = form[key].trim();
      if (value === saved[key]) return;
      (changes as Record<string, string | null>)[key] = OPTIONAL.includes(key) && value === '' ? null : value;
    });
    // A new country is always sent with its state (the server checks them together).
    if ('country' in changes) (changes as Record<string, string>).state = form.state;
  }
  const dirty = !editing || Object.keys(changes).length > 0;

  /** Shows these problems, and scrolls to the first of them. */
  const show = (errors: Record<string, string>) => {
    setProblems(errors);
    const first = FIELD_ORDER.find((key) => errors[key]);
    const y = first ? fieldTop.current[first] : undefined;
    if (y !== undefined) scroll.current?.scrollTo({ y: Math.max(0, cardTop.current + y - spacing.lg), animated: true });
  };

  /** Check what is about to be sent; returns the cleaned values, or null after showing the problems. */
  const checked = (fields: Record<string, unknown>) => {
    const { errors, values } = validateForm(
      Object.fromEntries(
        Object.keys(fields)
          .filter((key) => CHECKS[key])
          .map((key) => [key, CHECKS[key](String(fields[key] ?? ''), form)]),
      ),
    );
    if (Object.keys(errors).length > 0) {
      show(errors);
      return null;
    }
    setProblems({});
    return values;
  };

  const submit = () => {
    if (mutation.isPending) return;
    if (editing) {
      const values = checked(changes as Record<string, unknown>);
      if (!values) return;
      update.mutate({ addressId: editing.id, changes: { ...changes, ...values } }, { onSuccess: onDone });
      return;
    }
    // Every field is checked — an empty required one is named, not skipped.
    const values = checked(form as unknown as Record<string, unknown>);
    if (!values) return;
    const input: Record<string, unknown> = { isDefault: makeDefault, type: form.type };
    Object.entries({ ...form, ...values }).forEach(([key, value]) => {
      // An optional field left empty is simply not sent.
      if (key !== 'type' && value !== null && value !== '') input[key] = typeof value === 'string' ? value.trim() : value;
    });
    create.mutate(input as Partial<AddressDTO>, { onSuccess: onDone });
  };

  return (
    <KeyboardScreen
      style={{ flex: 1, backgroundColor: colors.background }}
    >
      <Stack.Screen options={{ title: editing ? 'Edit address' : 'Add an address' }} />
      <ScrollView ref={scroll} contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }} keyboardShouldPersistTaps="handled">
        <View onLayout={(event) => (cardTop.current = event.nativeEvent.layout.y)}>
        <Card>
          <AppText variant="caption" color={colors.muted} style={{ marginBottom: spacing.sm }}>
            Fields marked (optional) can be left empty. Everything else is required.
          </AppText>
          <View onLayout={(event) => place('label', event)}>
          <Input
            label="Label (optional)"
            value={form.label}
            onChangeText={set('label')}
            maxLength={60}
            hint="A name for this address, such as Home or Office."
            error={serverField('label')}
            testID="address-label"
          />
          </View>
          <Select label="Address type" value={form.type} options={TYPES} onChange={set('type')} testID="address-type" />
          <View onLayout={(event) => place('recipientName', event)}>
          <Input
            label="Recipient name"
            value={form.recipientName}
            onChangeText={set('recipientName')}
            textContentType="name"
            maxLength={LIMITS.fullName.max}
            error={serverField('recipientName')}
            testID="address-name"
          />
          </View>
          <View onLayout={(event) => place('recipientPhone', event)}>
          <Input
            label="Phone number"
            value={form.recipientPhone}
            onChangeText={set('recipientPhone')}
            keyboardType="number-pad"
            textContentType="telephoneNumber"
            placeholder={`${PHONE_LENGTH}-digit mobile number`}
            hint="The courier calls this number."
            error={serverField('recipientPhone')}
            testID="address-phone"
          />
          </View>
          <View onLayout={(event) => place('line1', event)}>
          <Input
            label="Address line 1"
            value={form.line1}
            onChangeText={set('line1')}
            textContentType="streetAddressLine1"
            maxLength={200}
            error={serverField('line1')}
            testID="address-line1"
          />
          </View>
          <View onLayout={(event) => place('line2', event)}>
          <Input
            label="Address line 2 (optional)"
            value={form.line2}
            onChangeText={set('line2')}
            textContentType="streetAddressLine2"
            maxLength={200}
            error={serverField('line2')}
            testID="address-line2"
          />
          </View>
          <View onLayout={(event) => place('landmark', event)}>
          <Input
            label="Landmark (optional)"
            value={form.landmark}
            onChangeText={set('landmark')}
            maxLength={120}
            error={serverField('landmark')}
            testID="address-landmark"
          />
          </View>
          <View onLayout={(event) => place('country', event)}>
          <Select
            label="Country"
            value={form.country}
            options={COUNTRY_NAMES.map((name) => ({ value: name, label: name }))}
            onChange={set('country')}
            error={serverField('country')}
            hint={COUNTRY_NAMES.length === 1 ? `Addresses in ${COUNTRY_NAMES[0]} only.` : 'Choose the country first: the state list follows it.'}
            testID="address-country"
          />
          </View>
          <View onLayout={(event) => place('city', event)}>
          <Input
            label="City"
            value={form.city}
            onChangeText={set('city')}
            textContentType="addressCity"
            maxLength={LIMITS.city.max}
            error={serverField('city')}
            testID="address-city"
          />
          </View>
          <View onLayout={(event) => place('state', event)}>
          <Select
            label={country?.regionLabel ?? 'State'}
            value={form.state}
            options={states.map((name) => ({ value: name, label: name }))}
            onChange={set('state')}
            placeholder={country ? `Select ${country.regionLabel.toLowerCase()}` : 'Select a country first'}
            disabled={!country}
            error={serverField('state')}
            testID="address-state"
          />
          </View>
          <View onLayout={(event) => place('pincode', event)}>
          <Input
            label={country?.postalLabel ?? 'Postal code'}
            value={form.pincode}
            onChangeText={set('pincode')}
            keyboardType="number-pad"
            textContentType="postalCode"
            placeholder={country ? `${country.postalLength} digits` : undefined}
            error={serverField('pincode')}
            testID="address-pincode"
          />
          </View>

          {editing ? null : (
            <Checkbox
              label="Make this my default address"
              description="The default is preselected at checkout."
              checked={makeDefault}
              onChange={setMakeDefault}
              testID="address-default"
            />
          )}

          {error && !error.fieldErrors?.length ? <Alert tone="danger">{error.message}</Alert> : null}

          <View style={{ gap: spacing.sm, marginTop: spacing.sm }}>
            <Button
              title={editing ? 'Save changes' : 'Save address'}
              disabled={!dirty || mutation.isPending}
              loading={mutation.isPending}
              onPress={submit}
              testID="save-address"
            />
            <Button title="Cancel" variant="ghost" onPress={onDone} testID="cancel-address" />
          </View>
        </Card>
        </View>
      </ScrollView>
    </KeyboardScreen>
  );
}

export default function AddressesScreen() {
  const addresses = useAddresses();
  const remove = useDeleteAddress();
  const makeDefault = useMakeDefaultAddress();

  /** 'new', the address being edited, or null for the list. */
  const [editing, setEditing] = useState<AddressDTO | 'new' | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<AddressDTO | null>(null);

  if (addresses.isPending) {
    return (
      <>
        <Stack.Screen options={{ title: 'Addresses' }} />
        <Loading label="Loading your addresses…" />
      </>
    );
  }

  if (addresses.isError) {
    const error = addresses.error as ApiError;
    return (
      <>
        <Stack.Screen options={{ title: 'Addresses' }} />
        <ErrorState
          error={error}
          title="Could not load your addresses"
          message={error.message}
          onRetry={error.isRetryable ? () => void addresses.refetch() : undefined}
        />
      </>
    );
  }

  if (editing) {
    return (
      <AddressForm
        // A different address is a different form, not the last one's fields.
        key={editing === 'new' ? 'new' : editing.id}
        editing={editing === 'new' ? null : editing}
        onDone={() => setEditing(null)}
      />
    );
  }

  const list = addresses.data?.addresses ?? [];
  const maxAllowed = addresses.data?.maxAllowed ?? 30;
  const atLimit = list.length >= maxAllowed;
  const actionError = (remove.error ?? makeDefault.error) as ApiError | null;
  const busy = remove.isPending || makeDefault.isPending;

  return (
    <>
      <Stack.Screen options={{ title: 'Addresses' }} />
      <FlatList
        data={list}
        keyExtractor={(address) => address.id}
        style={{ backgroundColor: colors.background }}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, flexGrow: 1 }}
        refreshing={addresses.isRefetching}
        onRefresh={() => void addresses.refetch()}
        ListHeaderComponent={
          <View style={{ gap: spacing.md, marginBottom: spacing.xs }}>
            <PageHeader
              title="Delivery addresses"
              description="Where your orders are sent. The default is preselected at checkout."
            />
            {atLimit ? (
              <Alert tone="warning">
                You have reached the limit of {maxAllowed} saved addresses. Delete one to add another.
              </Alert>
            ) : null}
            {actionError ? <Alert tone="danger">{actionError.message}</Alert> : null}
          </View>
        }
        ListEmptyComponent={
          <EmptyState
            title="No addresses yet"
            description="Add one so your orders have somewhere to go."
            actionLabel="Add an address"
            onAction={() => setEditing('new')}
          />
        }
        ListFooterComponent={
          list.length > 0 ? (
            <View style={{ marginTop: spacing.sm }}>
              <Button
                title={atLimit ? `Limit of ${maxAllowed} reached` : 'Add another address'}
                variant="secondary"
                disabled={atLimit}
                onPress={() => setEditing('new')}
                testID="add-address"
              />
            </View>
          ) : null
        }
        renderItem={({ item }) => (
          <Card testID={`address-${item.id}`} style={{ gap: spacing.md }}>
            <View style={{ gap: 2 }}>
              <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
                <AppText variant="bodyStrong">{item.label || item.recipientName}</AppText>
                <Badge label={humanise(item.type)} />
                {item.isDefault ? <Badge label="Default" tone="brand" /> : null}
              </Row>
              {item.label ? <AppText variant="small">{item.recipientName}</AppText> : null}
              <AppText variant="small" color={colors.muted}>
                {item.line1}
                {item.line2 ? `, ${item.line2}` : ''}
              </AppText>
              {item.landmark ? (
                <AppText variant="small" color={colors.muted}>
                  Near {item.landmark}
                </AppText>
              ) : null}
              <AppText variant="small" color={colors.muted}>
                {item.city}, {item.state} {item.pincode}
              </AppText>
              <AppText variant="small" color={colors.muted}>
                {item.country}
              </AppText>
              <AppText variant="small" color={colors.muted}>
                Phone {item.recipientPhone}
              </AppText>
            </View>

            <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
              <Button
                title="Edit"
                size="sm"
                variant="secondary"
                fullWidth={false}
                disabled={busy}
                onPress={() => setEditing(item)}
                testID={`address-edit-${item.id}`}
                accessibilityHint={`Edit the address for ${item.recipientName}`}
              />
              {item.isDefault ? null : (
                <Button
                  title="Make default"
                  size="sm"
                  variant="secondary"
                  fullWidth={false}
                  disabled={busy}
                  loading={makeDefault.isPending && makeDefault.variables === item.id}
                  onPress={() => makeDefault.mutate(item.id)}
                  testID={`address-default-${item.id}`}
                />
              )}
              <Button
                title="Delete"
                size="sm"
                variant="ghost"
                fullWidth={false}
                disabled={busy}
                onPress={() => setConfirmDelete(item)}
                testID={`address-delete-${item.id}`}
                accessibilityHint={`Delete the address for ${item.recipientName}`}
              />
            </Row>
          </Card>
        )}
      />

      <ConfirmDialog
        open={confirmDelete !== null}
        title="Delete this address?"
        message={
          confirmDelete?.isDefault
            ? 'This is your default address. Another one will be made default in its place.'
            : 'It will be removed from your address book. Past orders keep the address they were shipped to.'
        }
        confirmLabel="Delete address"
        destructive
        loading={remove.isPending}
        onCancel={() => setConfirmDelete(null)}
        onConfirm={() => {
          if (!confirmDelete) return;
          // Close either way; a failure is shown above the list.
          remove.mutate(confirmDelete.id, { onSettled: () => setConfirmDelete(null) });
        }}
        testID="address-delete-confirm"
      />
    </>
  );
}
