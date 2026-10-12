import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView } from 'react-native';
import { Stack } from 'expo-router';
import { useUpdateProfile } from '../../src/features/account/useAccount';
import { useAuth } from '../../src/auth/AuthProvider';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  Divider,
  ErrorState,
  Input,
  PageHeader,
  Row,
  SummaryRow,
  humanise,
  roleLabel,
  colors,
  spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';

/**
 * ==========================================================================
 *  PERSONAL INFORMATION — `pages/account/Profile.jsx`
 * ==========================================================================
 *
 * The account's name and phone, and a summary of what the account is.
 * `PATCH /users/me`.
 *
 * ONLY WHAT CHANGED IS SENT, and only the three fields the server accepts:
 * first name, last name, phone. The email is shown and cannot be edited here,
 * as on the website. The roles and the status are shown and cannot be edited
 * anywhere on this screen — an account does not choose its own role by typing
 * it, and the route would not take the field if it were sent.
 */
export default function ProfileDetailsScreen() {
  const { user } = useAuth();
  const update = useUpdateProfile();

  const [firstName, setFirstName] = useState(user?.firstName ?? '');
  const [lastName, setLastName] = useState(user?.lastName ?? '');
  const [phone, setPhone] = useState(user?.phone ?? '');
  const [saved, setSaved] = useState(false);

  if (!user) return <ErrorState title="You are not signed in" />;

  // Exactly what differs from the account as the server last sent it.
  const changes: { firstName?: string; lastName?: string; phone?: string | null } = {};
  if (firstName.trim() !== user.firstName) changes.firstName = firstName.trim();
  if (lastName.trim() !== user.lastName) changes.lastName = lastName.trim();
  if (phone.trim() !== (user.phone ?? '')) changes.phone = phone.trim() || null;

  const dirty = Object.keys(changes).length > 0;
  const valid = firstName.trim().length > 0 && lastName.trim().length > 0;

  const error = update.error as ApiError | null;
  const serverField = (field: string) =>
    error?.fieldErrors?.find((entry) => entry.field.replace('body.', '') === field)?.message;

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <Stack.Screen options={{ title: 'Personal information' }} />
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }} keyboardShouldPersistTaps="handled">
        <PageHeader title="Personal information" description="How your name appears on orders and receipts." />

        <Card>
          <Input
            label="First name"
            value={firstName}
            onChangeText={(value) => {
              setFirstName(value);
              setSaved(false);
            }}
            textContentType="givenName"
            maxLength={60}
            error={serverField('firstName')}
            testID="profile-firstName"
          />
          <Input
            label="Last name"
            value={lastName}
            onChangeText={(value) => {
              setLastName(value);
              setSaved(false);
            }}
            textContentType="familyName"
            maxLength={60}
            error={serverField('lastName')}
            testID="profile-lastName"
          />
          <Input
            label="Phone"
            value={phone}
            onChangeText={(value) => {
              setPhone(value);
              setSaved(false);
            }}
            keyboardType="phone-pad"
            textContentType="telephoneNumber"
            maxLength={20}
            hint="Optional. Used if a courier needs to reach you."
            error={serverField('phone')}
            testID="profile-phone"
          />
          <Input
            label="Email"
            value={user.email}
            editable={false}
            hint="This field cannot be edited here."
            testID="profile-email"
          />

          {error && !error.fieldErrors?.length ? <Alert tone="danger">{error.message}</Alert> : null}
          {saved ? (
            <Alert tone="success" testID="profile-saved">
              Your details have been saved.
            </Alert>
          ) : null}

          <Button
            title="Save changes"
            onPress={() => update.mutate(changes, { onSuccess: () => setSaved(true) })}
            loading={update.isPending}
            disabled={!dirty || !valid}
            testID="profile-save"
          />
        </Card>

        <Card style={{ gap: spacing.xs }}>
          <AppText variant="heading">Account summary</AppText>
          <Divider />
          <SummaryRow label="Status" value={humanise(user.status)} />
          <SummaryRow
            label="Email verified"
            value={user.emailVerified === undefined ? '—' : user.emailVerified ? 'Yes' : 'Not yet'}
          />
          <SummaryRow label="Email" value={user.email} />
          <AppText variant="small" color={colors.muted} style={{ marginTop: spacing.xs }}>
            Roles
          </AppText>
          <Row gap={spacing.xs} style={{ flexWrap: 'wrap' }}>
            {(user.roles ?? []).map((role) => (
              <Badge key={role} label={roleLabel(role)} tone="brand" />
            ))}
          </Row>
        </Card>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
