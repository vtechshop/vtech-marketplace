import React, { useState } from 'react';
import { ScrollView } from 'react-native';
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
  colors,
  spacing,
  KeyboardScreen,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';
import { LIMITS, checkFirstName, checkIndianMobile, checkLastName } from '../../src/lib/fieldRules';
import { validateForm } from '../../src/lib/validateForm';
import { accountTypeLabel } from '../../src/lib/accountType';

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
  // Problems found before sending, with the server's own rules (src/lib/fieldRules.js).
  const [problems, setProblems] = useState<Record<string, string>>({});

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
    problems[field] ?? error?.fieldErrors?.find((entry) => entry.field.replace('body.', '') === field)?.message;

  /**
   * Only the fields being changed are checked, so a value saved before these
   * rules existed is left alone until it is edited. A cleared phone is null.
   */
  const save = () => {
    if (update.isPending) return;
    const { errors, values } = validateForm({
      ...(changes.firstName !== undefined ? { firstName: checkFirstName(changes.firstName) } : {}),
      ...(changes.lastName !== undefined ? { lastName: checkLastName(changes.lastName) } : {}),
      ...(changes.phone !== undefined ? { phone: checkIndianMobile(changes.phone ?? '', { required: false }) } : {}),
    });
    setProblems(errors);
    if (Object.keys(errors).length > 0) return;
    update.mutate(
      { ...changes, ...values },
      {
        onSuccess: () => {
          // Show what was SAVED: "+91 98765 43210" is stored as "9876543210".
          if (typeof values.phone === 'string') setPhone(values.phone);
          if (typeof values.firstName === 'string') setFirstName(values.firstName);
          if (typeof values.lastName === 'string') setLastName(values.lastName);
          setSaved(true);
        },
      },
    );
  };

  return (
    <KeyboardScreen
      style={{ flex: 1, backgroundColor: colors.background }}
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
              setProblems(({ firstName: _cleared, ...rest }) => rest);
              setSaved(false);
            }}
            textContentType="givenName"
            maxLength={LIMITS.firstName.max}
            error={serverField('firstName')}
            testID="profile-firstName"
          />
          <Input
            label="Last name"
            value={lastName}
            onChangeText={(value) => {
              setLastName(value);
              setProblems(({ lastName: _cleared, ...rest }) => rest);
              setSaved(false);
            }}
            textContentType="familyName"
            maxLength={LIMITS.lastName.max}
            error={serverField('lastName')}
            testID="profile-lastName"
          />
          <Input
            label="Mobile number"
            value={phone}
            onChangeText={(value) => {
              setPhone(value);
              setProblems(({ phone: _cleared, ...rest }) => rest);
              setSaved(false);
            }}
            keyboardType="phone-pad"
            textContentType="telephoneNumber"
            maxLength={LIMITS.phone.max}
            placeholder="10-digit mobile number"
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
            onPress={save}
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
            Account type
          </AppText>
          <Row gap={spacing.xs} style={{ flexWrap: 'wrap' }}>
            <Badge label={accountTypeLabel(user)} tone="brand" testID="account-type" />
          </Row>
        </Card>
      </ScrollView>
    </KeyboardScreen>
  );
}
