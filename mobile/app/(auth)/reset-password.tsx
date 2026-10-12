import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { passwordProblem, useResetPassword } from '../../src/features/account/useAccount';
import { Alert, AppText, Button, Input, colors, spacing } from '../../src/ui';
import { ApiError } from '../../src/api/client';

/**
 * ==========================================================================
 *  RESET PASSWORD — `pages/ResetPassword.jsx`
 * ==========================================================================
 *
 * Choose a new password with the token from the emailed link.
 * `POST /auth/reset-password`.
 *
 * THE TOKEN IS THE PROOF. Whoever holds it may set the password — that is what
 * a reset link is — so it comes only from the email: opened into this screen
 * with `?token=…`, or pasted. The email's link points at the website, so the
 * box takes either the token on its own or the whole link, and reads the token
 * out of it. A token is 96 hexadecimal characters; anything else is refused by
 * the server as "This reset link is invalid or has expired", and is not sent.
 *
 * Afterwards nobody is signed in: the server ends every session the account
 * had. The screen goes to sign-in, with the new password to be typed.
 */

const TOKEN = /[a-f0-9]{96}/i;

/** The token, from a bare token or from the link that carries it. */
function readToken(pasted: string): string | null {
  const match = pasted.trim().match(TOKEN);
  return match ? match[0] : null;
}

export default function ResetPasswordScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ token?: string }>();
  const reset = useResetPassword();

  const [link, setLink] = useState(params.token ?? '');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [done, setDone] = useState(false);

  const token = readToken(link);
  const problem = password ? passwordProblem(password) : null;
  const mismatch = confirm.length > 0 && confirm !== password;
  const ready = Boolean(token) && !passwordProblem(password) && confirm === password;

  const error = reset.error as ApiError | null;
  const serverField = (field: string) =>
    error?.fieldErrors?.find((entry) => entry.field.replace('body.', '') === field)?.message;

  if (done) {
    return (
      <ScrollView contentContainerStyle={{ padding: spacing.xl, gap: spacing.md, flexGrow: 1, backgroundColor: colors.background }}>
        <Alert tone="success" title="Password changed" testID="reset-done">
          Your password has been changed. Sign in with the new one.
        </Alert>
        <Button title="Sign in" onPress={() => router.replace('/(auth)/login')} testID="reset-sign-in" />
      </ScrollView>
    );
  }

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        contentContainerStyle={{ padding: spacing.xl, gap: spacing.md, flexGrow: 1 }}
        keyboardShouldPersistTaps="handled"
      >
        <View style={{ marginBottom: spacing.md, gap: spacing.xs }}>
          <AppText variant="display" accessibilityRole="header">
            Choose a new password
          </AppText>
          <AppText variant="small" color={colors.muted}>
            Paste the link from the email we sent you, then choose a new password.
          </AppText>
        </View>

        <Input
          label="Reset link"
          value={link}
          onChangeText={setLink}
          autoCapitalize="none"
          autoCorrect={false}
          multiline
          hint="The whole link from the email, or just the code in it."
          error={
            serverField('token') ??
            (link.trim() && !token ? 'This does not look like a reset link. Copy it again from the email.' : undefined)
          }
          testID="reset-link"
        />

        <Input
          label="New password"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoCapitalize="none"
          textContentType="newPassword"
          hint="At least 8 characters, with a letter and a number."
          error={serverField('newPassword') ?? problem ?? undefined}
          testID="reset-password"
        />
        <Input
          label="Confirm new password"
          value={confirm}
          onChangeText={setConfirm}
          secureTextEntry
          autoCapitalize="none"
          textContentType="newPassword"
          error={mismatch ? 'The passwords do not match' : undefined}
          testID="reset-confirm"
        />

        {error && !error.fieldErrors?.length ? <Alert tone="danger">{error.message}</Alert> : null}

        <Button
          title="Change password"
          disabled={!ready}
          loading={reset.isPending}
          onPress={() => {
            if (!token) return;
            reset.mutate({ token, newPassword: password }, { onSuccess: () => setDone(true) });
          }}
          testID="reset-submit"
        />
        <Button
          title="Send me a new link"
          variant="ghost"
          onPress={() => router.replace('/(auth)/forgot-password')}
        />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
