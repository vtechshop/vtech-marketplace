import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useAuth } from '../../src/auth/AuthProvider';
import { ApiError } from '../../src/api/client';
import { AppText, Button, Input, colors, spacing } from '../../src/ui';

/**
 * Registration.
 *
 * The role is fixed to CUSTOMER. The server keeps a SELF_ASSIGNABLE_ROLES
 * allowlist and ADMIN is absent from it, so a client asking for a role it may
 * not have is refused — this field simply does not offer the choice, because a
 * role picker on a public sign-up form is an invitation to try.
 */
export default function RegisterScreen() {
  const router = useRouter();
  const { signUp } = useAuth();

  const [form, setForm] = useState({ firstName: '', lastName: '', email: '', password: '' });
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  const set = (key: keyof typeof form) => (value: string) =>
    setForm((previous) => ({ ...previous, [key]: value }));

  const onSubmit = async () => {
    setError(null);
    setFieldErrors({});
    setSubmitting(true);

    try {
      await signUp({ ...form, email: form.email.trim(), role: 'CUSTOMER' });
      router.replace('/(tabs)');
    } catch (caught) {
      const apiError = caught as ApiError;
      if (apiError.fieldErrors.length > 0) {
        setFieldErrors(
          Object.fromEntries(
            apiError.fieldErrors.map((f) => [f.field.replace('body.', ''), f.message]),
          ),
        );
      }
      setError(apiError.message);
    } finally {
      setSubmitting(false);
    }
  };

  const complete = form.firstName && form.lastName && form.email && form.password.length >= 8;

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        contentContainerStyle={{ padding: spacing.xl, gap: spacing.md, flexGrow: 1 }}
        keyboardShouldPersistTaps="handled"
      >
        <View style={{ marginBottom: spacing.lg }}>
          <AppText variant="display">Create an account</AppText>
          <AppText variant="body" color={colors.muted}>
            It takes a moment and keeps your orders in one place.
          </AppText>
        </View>

        <Input
          label="First name"
          value={form.firstName}
          onChangeText={set('firstName')}
          error={fieldErrors.firstName}
          autoComplete="given-name"
          testID="register-firstName"
        />
        <Input
          label="Last name"
          value={form.lastName}
          onChangeText={set('lastName')}
          error={fieldErrors.lastName}
          autoComplete="family-name"
          testID="register-lastName"
        />
        <Input
          label="Email"
          value={form.email}
          onChangeText={set('email')}
          error={fieldErrors.email}
          autoCapitalize="none"
          keyboardType="email-address"
          autoComplete="email"
          textContentType="emailAddress"
          testID="register-email"
        />
        <Input
          label="Password"
          value={form.password}
          onChangeText={set('password')}
          error={fieldErrors.password}
          hint="At least 8 characters."
          secureTextEntry
          autoCapitalize="none"
          autoComplete="new-password"
          textContentType="newPassword"
          testID="register-password"
        />

        {error ? (
          <AppText variant="caption" color={colors.danger} accessibilityLiveRegion="polite">
            {error}
          </AppText>
        ) : null}

        <View style={{ marginTop: spacing.sm }}>
          <Button
            title="Create account"
            onPress={() => void onSubmit()}
            loading={submitting}
            disabled={!complete}
            testID="register-submit"
          />
        </View>

        <Button
          title="I already have an account"
          variant="ghost"
          onPress={() => router.replace('/(auth)/login')}
        />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
