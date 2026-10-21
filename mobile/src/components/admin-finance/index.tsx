import React from 'react';
import { Platform, RefreshControl, ScrollView, View } from 'react-native';
import { Redirect, Stack } from 'expo-router';
import { useAuth } from '../../auth/AuthProvider';
import { useCan } from '../../features/admin/finance/access';
import { canRetry, messageOf, type Pagination } from '../../features/admin/finance/shared';
import { AccessDenied, AppText, Button, ErrorState, Loading, colors, spacing, KeyboardScreen } from '../../ui';

/**
 * ==========================================================================
 *  The pieces the finance, affiliate, advertising and notification consoles
 *  share: the gate, the scrolling page, the pager and a labelled value.
 * ==========================================================================
 */

/**
 * "Access denied" — `pages/Forbidden.jsx`, word for word.
 *
 * What an account sees when it holds no permission for the screen it opened.
 * It is the website's page, not a blank one: somebody who followed a link here
 * should learn why, and who to ask.
 */
export function Forbidden() {
  return <AccessDenied testID="admin-forbidden" />;
}

/**
 * The website's `RoleRoute`, for one screen.
 *
 * Signed out: to sign-in. Signed in without the permission: "Access denied".
 * Otherwise the screen — and ONLY then, so a screen an account may not see
 * never fires the requests the server would refuse.
 *
 * A COURTESY, NOT A CONTROL. The permission named here is the one the screen's
 * first request needs, so the gate says what the API will enforce; the API
 * enforces it whatever this drew.
 */
export function AdminGate({
  title,
  permission,
  children,
}: {
  title: string;
  permission: string;
  children: React.ReactNode;
}) {
  const { isRestoring, isAuthenticated } = useAuth();
  const allowed = useCan(permission);

  if (isRestoring) {
    return (
      <>
        <Stack.Screen options={{ title }} />
        <Loading label="Checking your access…" />
      </>
    );
  }

  if (!isAuthenticated) return <Redirect href="/(auth)/login" />;

  return (
    <>
      <Stack.Screen options={{ title: allowed ? title : 'Access denied' }} />
      {allowed ? children : <Forbidden />}
    </>
  );
}

/**
 * A console page: scrolls, pulls to refresh, and keeps a field above the
 * keyboard.
 */
export function AdminScroll({
  children,
  refreshing = false,
  onRefresh,
  testID,
}: {
  children: React.ReactNode;
  refreshing?: boolean;
  onRefresh?: () => void;
  testID?: string;
}) {
  return (
    <KeyboardScreen style={{ flex: 1 }}>
      <ScrollView
        testID={testID}
        style={{ flex: 1, backgroundColor: colors.background }}
        contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxxl, gap: spacing.lg }}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          onRefresh ? (
            <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />
          ) : undefined
        }
      >
        {children}
      </ScrollView>
    </KeyboardScreen>
  );
}

/** "Previous · Page 2 of 7 · Next" — the website's pager, for a server-paged list. */
export function Pager({
  pagination,
  onPage,
  testID = 'pager',
}: {
  pagination: Pagination | null | undefined;
  onPage: (page: number) => void;
  testID?: string;
}) {
  if (!pagination || pagination.totalPages <= 1) return null;

  return (
    <View
      testID={testID}
      style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm }}
    >
      <Button
        title="Previous"
        variant="secondary"
        size="sm"
        fullWidth={false}
        disabled={pagination.page <= 1}
        onPress={() => onPage(pagination.page - 1)}
        testID={`${testID}-previous`}
      />
      <AppText variant="small" color={colors.muted} style={{ fontVariant: ['tabular-nums'] }}>
        Page {pagination.page} of {pagination.totalPages}
      </AppText>
      <Button
        title="Next"
        variant="secondary"
        size="sm"
        fullWidth={false}
        disabled={pagination.page >= pagination.totalPages}
        onPress={() => onPage(pagination.page + 1)}
        testID={`${testID}-next`}
      />
    </View>
  );
}

/** One labelled value: a small caption above what it is. */
export function Field({
  label,
  value,
  tone,
  testID,
}: {
  label: string;
  value: string | number | null | undefined;
  tone?: 'danger';
  testID?: string;
}) {
  const shown = value === null || value === undefined || value === '' ? '—' : String(value);

  return (
    <View style={{ flexBasis: '47%', flexGrow: 1, minWidth: 0 }}>
      <AppText variant="caption" color={colors.muted}>
        {label}
      </AppText>
      <AppText
        variant="smallStrong"
        color={tone === 'danger' ? colors.danger : colors.ink}
        testID={testID}
        style={{ fontVariant: ['tabular-nums'] }}
      >
        {shown}
      </AppText>
    </View>
  );
}

/** Two columns of `Field`s that wrap. */
export function FieldGrid({ children }: { children: React.ReactNode }) {
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md }}>{children}</View>;
}

/** An id, a key, a reference: something read character by character. */
export function Mono({ children, testID }: { children: React.ReactNode; testID?: string }) {
  return (
    <AppText
      variant="caption"
      color={colors.muted}
      selectable
      testID={testID}
      style={{ fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }) }}
    >
      {children}
    </AppText>
  );
}

/**
 * A read that failed.
 *
 * "Could not load" is not "there is nothing", so this stands where the list
 * would have. Try again is offered only where trying again could help — never
 * for a refusal.
 */
export function QueryError({
  title,
  error,
  onRetry,
  testID,
}: {
  title: string;
  error: unknown;
  onRetry: () => void;
  testID?: string;
}) {
  return (
    <ErrorState
      testID={testID}
      title={title}
      message={messageOf(error)}
      onRetry={canRetry(error) ? onRetry : undefined}
    />
  );
}
