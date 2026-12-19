import React, { useState } from 'react';
import { FlatList, ScrollView, View } from 'react-native';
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
  LIMITS,
  checkAddressLine,
  checkCity,
  checkIndianMobile,
  checkPersonName,
  checkPincode,
  checkState,
  checkText,
} from '../../src/lib/fieldRules';
import { validateForm } from '../../src/lib/validateForm';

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
 * existed is not questioned until it is edited.
 */
const CHECKS: Record<string, (value: string) => { value: unknown; error: string | null }> = {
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
  country: 'India',
  pincode: '',
};

type FormState = typeof BLANK;
type FormKey = keyof FormState;

/** Fields the server lets a form clear by sending nothing in them. */
const OPTIONAL: FormKey[] = ['label', 'line2', 'landmark'];

const toForm = (address: AddressDTO): FormState => ({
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

  const original = editing ? toForm(editing) : BLANK;
  const [form, setForm] = useState<FormState>(original);
  const [makeDefault, setMakeDefault] = useState(false);

  // Problems found before sending, keyed like the server's field errors.
  const [problems, setProblems] = useState<Record<string, string>>({});

  const set = (key: FormKey) => (value: string) => {
    setForm((previous) => ({ ...previous, [key]: value }));
    setProblems(({ [key]: _cleared, ...rest }) => rest);
  };

  const mutation = editing ? update : create;
  const error = mutation.error as ApiError | null;
  const serverField = (field: string) =>
    problems[field] ?? error?.fieldErrors?.find((entry) => entry.field.replace('body.', '') === field)?.message;

  // Said as typed, because these two are the ones people get wrong.
  const phoneProblem = form.recipientPhone.trim() ? CHECKS.recipientPhone(form.recipientPhone).error ?? undefined : undefined;
  const pinProblem = form.pincode.trim() ? CHECKS.pincode(form.pincode).error ?? undefined : undefined;

  // Everything required is filled in, phone and PIN valid; the rest is checked on save, with messages.
  const complete =
    form.recipientName.trim() &&
    form.recipientPhone.trim() &&
    !phoneProblem &&
    form.line1.trim() &&
    form.city.trim() &&
    form.state.trim() &&
    form.country.trim() &&
    form.pincode.trim() &&
    !pinProblem;

  // Exactly what differs from the address as the server last sent it.
  const changes: Partial<AddressDTO> = {};
  if (editing) {
    (Object.keys(form) as FormKey[]).forEach((key) => {
      const value = form[key].trim();
      if (value === original[key]) return;
      (changes as Record<string, string | null>)[key] = OPTIONAL.includes(key) && value === '' ? null : value;
    });
  }
  const dirty = !editing || Object.keys(changes).length > 0;

  /** Check what is about to be sent; returns the cleaned values, or null after showing the problems. */
  const checked = (fields: Record<string, unknown>) => {
    const { errors, values } = validateForm(
      Object.fromEntries(
        Object.keys(fields)
          .filter((key) => CHECKS[key])
          .map((key) => [key, CHECKS[key](String(fields[key] ?? ''))]),
      ),
    );
    setProblems(errors);
    return Object.keys(errors).length > 0 ? null : values;
  };

  const submit = () => {
    if (mutation.isPending) return;
    if (editing) {
      const values = checked(changes as Record<string, unknown>);
      if (!values) return;
      update.mutate({ addressId: editing.id, changes: { ...changes, ...values } }, { onSuccess: onDone });
      return;
    }
    const input: Record<string, string | boolean> = { isDefault: makeDefault };
    (Object.keys(form) as FormKey[]).forEach((key) => {
      const value = form[key].trim();
      // An optional field left empty is simply not sent.
      if (value !== '') input[key] = value;
    });
    const values = checked(input);
    if (!values) return;
    create.mutate({ ...input, ...values } as Partial<AddressDTO>, { onSuccess: onDone });
  };

  return (
    <KeyboardScreen
      style={{ flex: 1, backgroundColor: colors.background }}
    >
      <Stack.Screen options={{ title: editing ? 'Edit address' : 'Add an address' }} />
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }} keyboardShouldPersistTaps="handled">
        <Card>
          <Input
            label="Label (optional)"
            value={form.label}
            onChangeText={set('label')}
            maxLength={60}
            hint="A name for this address, such as Home or Office."
            error={serverField('label')}
            testID="address-label"
          />
          <Select label="Address type" value={form.type} options={TYPES} onChange={set('type')} testID="address-type" />
          <Input
            label="Recipient name"
            value={form.recipientName}
            onChangeText={set('recipientName')}
            textContentType="name"
            maxLength={LIMITS.fullName.max}
            error={serverField('recipientName')}
            testID="address-name"
          />
          <Input
            label="Mobile number"
            value={form.recipientPhone}
            onChangeText={set('recipientPhone')}
            keyboardType="phone-pad"
            textContentType="telephoneNumber"
            maxLength={20}
            error={serverField('recipientPhone') ?? phoneProblem}
            testID="address-phone"
          />
          <Input
            label="Address line 1"
            value={form.line1}
            onChangeText={set('line1')}
            textContentType="streetAddressLine1"
            maxLength={200}
            error={serverField('line1')}
            testID="address-line1"
          />
          <Input
            label="Address line 2 (optional)"
            value={form.line2}
            onChangeText={set('line2')}
            textContentType="streetAddressLine2"
            maxLength={200}
            error={serverField('line2')}
            testID="address-line2"
          />
          <Input
            label="Landmark (optional)"
            value={form.landmark}
            onChangeText={set('landmark')}
            maxLength={120}
            error={serverField('landmark')}
            testID="address-landmark"
          />
          <Input
            label="City"
            value={form.city}
            onChangeText={set('city')}
            textContentType="addressCity"
            maxLength={LIMITS.city.max}
            error={serverField('city')}
            testID="address-city"
          />
          <Input
            label="State"
            value={form.state}
            onChangeText={set('state')}
            textContentType="addressState"
            maxLength={LIMITS.state.max}
            error={serverField('state')}
            testID="address-state"
          />
          <Input
            label="PIN code"
            value={form.pincode}
            onChangeText={set('pincode')}
            keyboardType="number-pad"
            textContentType="postalCode"
            maxLength={6}
            error={serverField('pincode') ?? pinProblem}
            testID="address-pincode"
          />
          <Input
            label="Country"
            value={form.country}
            onChangeText={set('country')}
            textContentType="countryName"
            maxLength={100}
            error={serverField('country')}
            testID="address-country"
          />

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
              disabled={!complete || !dirty || mutation.isPending}
              loading={mutation.isPending}
              onPress={submit}
              testID="save-address"
            />
            <Button title="Cancel" variant="ghost" onPress={onDone} testID="cancel-address" />
          </View>
        </Card>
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
