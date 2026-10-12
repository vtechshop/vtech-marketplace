import React, { useCallback, useState } from 'react';
import { BackHandler, KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useAuth } from '../../src/auth/AuthProvider';
import { ApiError } from '../../src/api/client';
import { Alert, AppText, Button, Input, Row, colors, spacing } from '../../src/ui';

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
 *
 * `email` and `notice` come from the change-password screen: the server ends
 * every session when a password changes, so that screen hands over here with
 * the address filled in and a line saying why. Neither is trusted for anything
 * — the address is only typed for the person, and the notice only picks a
 * sentence.
 */
export default function LoginScreen() {
  const router = useRouter();
  const { next, email: givenEmail, notice } = useLocalSearchParams<{
    next?: string;
    email?: string;
    notice?: string;
  }>();
  const { signIn } = useAuth();

  // THE WAY OUT. Somebody sent here from a screen that needs an account has
  // that screen behind them — so going "back" lands on it, and it sends them
  // straight here again. Without this a visitor who decides not to sign in
  // could not leave. Back, from a sign-in that was asked for by a protected
  // screen, goes to the store instead.
  const toStore = useCallback(() => router.replace('/(tabs)'), [router]);
  useFocusEffect(
    useCallback(() => {
      if (typeof next !== 'string') return undefined;
      const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
        toStore();
        return true;
      });
      return () => subscription.remove();
    }, [next, toStore]),
  );

  const [email, setEmail] = useState(typeof givenEmail === 'string' ? givenEmail : '');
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
            Use the email address you registered with.
          </AppText>
        </View>

        {notice === 'password-changed' ? (
          <Alert tone="success" title="Password changed" testID="login-notice">
            You have been signed out on every device. Sign in with your new password.
          </Alert>
        ) : null}

        <Input
          label="Email"
          value={email}
          onChangeText={setEmail}
          error={fieldErrors.email}
          placeholder="you@example.com"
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

        {/* In the page, as the website's sign-in does, and announced as it appears. */}
        {error ? (
          <Alert tone="danger" testID="login-error">
            {error}
          </Alert>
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

        <Button
          title="Forgot your password?"
          variant="ghost"
          onPress={() => router.push('/(auth)/forgot-password')}
          testID="login-forgot"
        />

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

        {/* The store is open to everybody; nobody has to sign in to go back to it. */}
        <Button title="Continue browsing" variant="ghost" onPress={toStore} testID="login-browse" />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
