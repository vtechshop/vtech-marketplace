import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { passwordProblem, useChangePassword } from '../../src/features/account/useAccount';
import { useAuth } from '../../src/auth/AuthProvider';
import { Alert, AppText, Button, Card, Input, PageHeader, colors, spacing } from '../../src/ui';
import { ApiError } from '../../src/api/client';

/**
 * ==========================================================================
 *  PASSWORD AND SECURITY — `pages/account/Security.jsx`
 * ==========================================================================
 *
 * Change the password, proving it is you with the current one.
 * `PATCH /auth/change-password`.
 *
 * CHANGING IT SIGNS YOU OUT EVERYWHERE. The server ends every session the
 * account has — this phone's included — and issues nothing in its place: its
 * answer is "Password changed. Please sign in again." That is deliberate: if a
 * password is being changed because somebody else has it, they are signed out
 * too. So this screen says so before, and afterwards forgets the session on
 * this device and goes to sign-in.
 *
 * It does NOT sign out through the server afterwards. The session it would be
 * signing out of no longer exists.
 */
export default function SecurityScreen() {
  const router = useRouter();
  const { user, endSessionLocally } = useAuth();
  const change = useChangePassword();

  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');

  const problem = next ? passwordProblem(next) : null;
  const same = next.length > 0 && next === current;
  const mismatch = confirm.length > 0 && confirm !== next;
  const ready = current.length > 0 && !passwordProblem(next) && !same && confirm === next;

  const error = change.error as ApiError | null;
  const serverField = (field: string) =>
    error?.fieldErrors?.find((entry) => entry.field.replace('body.', '') === field)?.message;
  // The server does not say which field a wrong current password belongs to; it does.
  const wrongCurrent = error?.code === 'INVALID_CREDENTIALS' ? error.message : undefined;

  const submit = () => {
    change.mutate(
      { currentPassword: current, newPassword: next },
      {
        onSuccess: async () => {
          const email = user?.email;
          await endSessionLocally();
          router.replace({ pathname: '/(auth)/login', params: email ? { email, notice: 'password-changed' } : { notice: 'password-changed' } });
        },
      },
    );
  };

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <Stack.Screen options={{ title: 'Password and security' }} />
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }} keyboardShouldPersistTaps="handled">
        <PageHeader title="Change password" description="Use a password you do not use anywhere else." />

        <Alert tone="warning" title="You will be signed out everywhere">
          Changing your password signs you out on every device, including this one. You then sign in
          again with the new password.
        </Alert>

        <Card>
          <Input
            label="Current password"
            value={current}
            onChangeText={setCurrent}
            secureTextEntry
            autoCapitalize="none"
            textContentType="password"
            error={serverField('currentPassword') ?? wrongCurrent}
            testID="security-current"
          />
          <Input
            label="New password"
            value={next}
            onChangeText={setNext}
            secureTextEntry
            autoCapitalize="none"
            textContentType="newPassword"
            hint="At least 8 characters, with a letter and a number."
            error={
              serverField('newPassword') ??
              problem ??
              (same ? 'New password must be different from the current password' : undefined)
            }
            testID="security-new"
          />
          <Input
            label="Confirm new password"
            value={confirm}
            onChangeText={setConfirm}
            secureTextEntry
            autoCapitalize="none"
            textContentType="newPassword"
            error={mismatch ? 'The passwords do not match' : undefined}
            testID="security-confirm"
          />

          {error && !error.fieldErrors?.length && !wrongCurrent ? (
            <AppText variant="caption" color={colors.danger} accessibilityLiveRegion="polite">
              {error.message}
            </AppText>
          ) : null}

          <Button
            title="Change password"
            onPress={submit}
            loading={change.isPending}
            disabled={!ready}
            testID="security-submit"
          />
        </Card>

        <AppText variant="small" color={colors.muted}>
          Forgotten your current password? Sign out, then choose “Forgot your password?” on the
          sign-in screen and we will email you a link to set a new one.
        </AppText>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
