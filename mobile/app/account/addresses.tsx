import React, { useState } from 'react';
import { FlatList, ScrollView, View } from 'react-native';
import { Stack } from 'expo-router';
import {
  useAddresses,
  useCreateAddress,
  useDeleteAddress,
} from '../../src/features/commerce/useCommerce';
import {
  AppText,
  Badge,
  Button,
  Card,
  Divider,
  EmptyState,
  ErrorState,
  Input,
  Loading,
  Row,
  colors,
  spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';

/**
 * Delivery addresses.
 *
 * Under `/account`, which the navigation gate treats as protected — a signed-out
 * visitor is sent to sign in and returned here afterwards.
 *
 * Creation is NOT retried. The server caps a person at 30 addresses, so a
 * silent retry on a timeout would both duplicate an entry and eat into that
 * allowance. Deletion is a SOFT delete on the server: an address referenced by
 * a past order has to survive for that order's history, so it is hidden rather
 * than removed.
 */
const BLANK = {
  label: 'Home',
  type: 'HOME',
  recipientName: '',
  recipientPhone: '',
  line1: '',
  line2: '',
  city: '',
  state: '',
  country: 'India',
  pincode: '',
};

export default function AddressesScreen() {
  const addresses = useAddresses();
  const create = useCreateAddress();
  const remove = useDeleteAddress();

  const [form, setForm] = useState(BLANK);
  const [adding, setAdding] = useState(false);

  const set = (key: keyof typeof BLANK) => (value: string) =>
    setForm((previous) => ({ ...previous, [key]: value }));

  if (addresses.isPending) return <Loading label="Loading your addresses…" />;

  if (addresses.isError) {
    const error = addresses.error as ApiError;
    return (
      <ErrorState
        message={error.message}
        onRetry={error.isRetryable ? () => void addresses.refetch() : undefined}
      />
    );
  }

  const list = addresses.data?.addresses ?? [];
  const maxAllowed = addresses.data?.maxAllowed ?? 30;
  const atLimit = list.length >= maxAllowed;

  const complete =
    form.recipientName && form.recipientPhone && form.line1 && form.city && form.state && form.pincode;

  const error = (create.error ?? remove.error) as ApiError | null;

  if (adding) {
    return (
      <>
        <Stack.Screen options={{ title: 'Add an address' }} />
        <ScrollView
          contentContainerStyle={{ padding: spacing.lg }}
          keyboardShouldPersistTaps="handled"
        >
          <Input label="Recipient name" value={form.recipientName} onChangeText={set('recipientName')} testID="address-name" />
          <Input
            label="Phone"
            value={form.recipientPhone}
            onChangeText={set('recipientPhone')}
            keyboardType="phone-pad"
            testID="address-phone"
          />
          <Input label="Address line 1" value={form.line1} onChangeText={set('line1')} testID="address-line1" />
          <Input label="Address line 2 (optional)" value={form.line2} onChangeText={set('line2')} />
          <Input label="City" value={form.city} onChangeText={set('city')} testID="address-city" />
          <Input label="State" value={form.state} onChangeText={set('state')} testID="address-state" />
          <Input
            label="PIN code"
            value={form.pincode}
            onChangeText={set('pincode')}
            keyboardType="number-pad"
            testID="address-pincode"
          />

          {error ? (
            <AppText variant="caption" color={colors.danger} accessibilityLiveRegion="polite">
              {error.message}
            </AppText>
          ) : null}

          <View style={{ gap: spacing.sm, marginTop: spacing.md }}>
            <Button
              title="Save address"
              disabled={!complete || create.isPending}
              loading={create.isPending}
              onPress={() =>
                create.mutate(form as never, {
                  onSuccess: () => {
                    setForm(BLANK);
                    setAdding(false);
                  },
                })
              }
              testID="save-address"
            />
            <Button title="Cancel" variant="ghost" onPress={() => setAdding(false)} />
          </View>
        </ScrollView>
      </>
    );
  }

  return (
    <>
      <Stack.Screen options={{ title: 'Addresses' }} />
      <FlatList
        data={list}
        keyExtractor={(address) => address.id}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
        ListEmptyComponent={
          <EmptyState
            title="No addresses yet"
            description="Add one so your orders have somewhere to go."
            actionLabel="Add an address"
            onAction={() => setAdding(true)}
          />
        }
        ListFooterComponent={
          list.length > 0 ? (
            <View style={{ marginTop: spacing.md }}>
              {error ? (
                <AppText
                  variant="caption"
                  color={colors.danger}
                  style={{ marginBottom: spacing.sm }}
                >
                  {error.message}
                </AppText>
              ) : null}
              <Button
                title={atLimit ? `Limit of ${maxAllowed} reached` : 'Add another address'}
                variant="secondary"
                disabled={atLimit}
                onPress={() => setAdding(true)}
                testID="add-address"
              />
            </View>
          ) : null
        }
        renderItem={({ item }) => (
          <Card testID={`address-${item.id}`}>
            <Row justify="space-between" align="flex-start">
              <View style={{ flex: 1, paddingRight: spacing.md }}>
                <AppText variant="bodyStrong">{item.recipientName}</AppText>
                <AppText variant="caption" color={colors.muted}>
                  {item.line1}
                  {item.line2 ? `, ${item.line2}` : ''}
                </AppText>
                <AppText variant="caption" color={colors.muted}>
                  {item.city}, {item.state} {item.pincode}
                </AppText>
              </View>
              {item.isDefault ? <Badge label="Default" tone="info" /> : null}
            </Row>

            <Divider />

            <Button
              title="Remove"
              variant="ghost"
              fullWidth={false}
              disabled={remove.isPending}
              onPress={() => remove.mutate(item.id)}
              accessibilityHint={`Remove the address for ${item.recipientName}`}
            />
          </Card>
        )}
      />
    </>
  );
}
