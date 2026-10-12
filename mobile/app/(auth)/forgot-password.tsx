import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useForgotPassword } from '../../src/features/account/useAccount';
import { Alert, AppText, Button, Input, colors, spacing } from '../../src/ui';
import { ApiError } from '../../src/api/client';

/**
 * ==========================================================================
 *  FORGOT PASSWORD — `pages/ForgotPassword.jsx`
 * ==========================================================================
 *
 * Ask for a reset link by email. `POST /auth/forgot-password`.
 *
 * THE ANSWER NEVER SAYS WHETHER THE ADDRESS HAS AN ACCOUNT. The server answers
 * the same way either way — "If that email address has an account, a reset link
 * is on its way." — and this screen repeats exactly that. Saying "no such
 * account" would let anybody find out who is registered by trying addresses.
 *
 * The link in the email opens the website's reset page. Somebody who would
 * rather finish on the phone can paste that link into the next screen.
 */
export default function ForgotPasswordScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ email?: string }>();
  const forgot = useForgotPassword();

  const [email, setEmail] = useState(params.email ?? '');
  const [sentTo, setSentTo] = useState<string | null>(null);

  const error = forgot.error as ApiError | null;
  const fieldError = error?.fieldErrors?.find((entry) => entry.field.replace('body.', '') === 'email')?.message;

  const submit = () => {
    const address = email.trim();
    forgot.mutate(address, { onSuccess: () => setSentTo(address) });
  };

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
            Reset your password
          </AppText>
          <AppText variant="small" color={colors.muted}>
            Enter the email address you signed up with and we will send you a link to choose a new
            password.
          </AppText>
        </View>

        {sentTo ? (
          <>
            <Alert tone="success" title="Check your email" testID="forgot-sent">
              If {sentTo} has an account, a reset link is on its way. It can take a few minutes, and
              may be in your spam folder.
            </Alert>
            <Button
              title="I have the link"
              onPress={() => router.push('/(auth)/reset-password')}
              testID="forgot-have-link"
            />
            <Button
              title="Try a different address"
              variant="secondary"
              onPress={() => {
                setSentTo(null);
                forgot.reset();
              }}
            />
          </>
        ) : (
          <>
            <Input
              label="Email"
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              textContentType="emailAddress"
              autoComplete="email"
              error={fieldError}
              testID="forgot-email"
            />

            {error && !fieldError ? <Alert tone="danger">{error.message}</Alert> : null}

            <Button
              title="Send reset link"
              onPress={submit}
              loading={forgot.isPending}
              disabled={!email.trim()}
              testID="forgot-submit"
            />
          </>
        )}

        <Button title="Back to sign in" variant="ghost" onPress={() => router.replace('/(auth)/login')} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
