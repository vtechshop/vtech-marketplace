import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useAuth } from '../../src/auth/AuthProvider';
import { ApiError } from '../../src/api/client';
import { AppText, Button, Input, Row, colors, spacing } from '../../src/ui';

/**
 * ==========================================================================
 *  SIGN IN  (Phase P4, P13)
 * ==========================================================================
 *
 * `next` carries the destination a deep link was heading for, so somebody who
 * taps a product link while signed out lands on that product after signing in
 * rather than on the home screen (Phase P13).
 *
 * It is a PATH ONLY. No token, no id-bearing secret, nothing that grants
 * access — and the destination screen re-authorises against the server anyway,
 * so a hand-crafted `next` reaches nothing its owner could not already reach.
 */
export default function LoginScreen() {
  const router = useRouter();
  const { next } = useLocalSearchParams<{ next?: string }>();
  const { signIn } = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  const onSubmit = async () => {
    setError(null);
    setFieldErrors({});
    setSubmitting(true);

    try {
      await signIn(email.trim(), password);

      // Only ever an in-app path. An absolute URL here would be an open
      // redirect with a session attached.
      const destination = typeof next === 'string' && next.startsWith('/') ? next : '/(tabs)';
      router.replace(destination as never);
    } catch (caught) {
      const apiError = caught as ApiError;

      if (apiError.isValidation && apiError.fieldErrors.length > 0) {
        setFieldErrors(
          Object.fromEntries(
            apiError.fieldErrors.map((f) => [f.field.replace('body.', ''), f.message]),
          ),
        );
      }

      // The server says "email or password is incorrect" without revealing
      // which. The app repeats that rather than guessing at something friendlier
      // — telling a stranger the email exists is account enumeration.
      setError(apiError.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      // iOS pushes content above the keyboard; Android resizes the window.
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        contentContainerStyle={{ padding: spacing.xl, gap: spacing.md, flexGrow: 1 }}
        keyboardShouldPersistTaps="handled"
      >
        <View style={{ marginBottom: spacing.lg }}>
          <AppText variant="display">Welcome back</AppText>
          <AppText variant="body" color={colors.muted}>
            Sign in to your marketplace account.
          </AppText>
        </View>

        <Input
          label="Email"
          value={email}
          onChangeText={setEmail}
          error={fieldErrors.email}
          autoCapitalize="none"
          autoComplete="email"
          keyboardType="email-address"
          textContentType="emailAddress"
          testID="login-email"
        />

        <Input
          label="Password"
          value={password}
          onChangeText={setPassword}
          error={fieldErrors.password}
          secureTextEntry
          autoCapitalize="none"
          autoComplete="current-password"
          textContentType="password"
          testID="login-password"
        />

        {error ? (
          <AppText variant="caption" color={colors.danger} accessibilityLiveRegion="polite">
            {error}
          </AppText>
        ) : null}

        <View style={{ marginTop: spacing.sm }}>
          <Button
            title="Sign in"
            onPress={() => void onSubmit()}
            loading={submitting}
            disabled={!email || !password}
            testID="login-submit"
          />
        </View>

        <Row justify="center" gap={spacing.xs} style={{ marginTop: spacing.lg }}>
          <AppText variant="caption" color={colors.muted}>
            New here?
          </AppText>
          <Button
            title="Create an account"
            variant="ghost"
            fullWidth={false}
            onPress={() => router.push('/(auth)/register')}
          />
        </Row>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
