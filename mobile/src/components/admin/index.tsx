import React from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { Redirect, usePathname, useRouter } from 'expo-router';
import { ApiError } from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { can } from '../../features/admin/permissions';
import {
  AppText,
  Button,
  EmptyState,
  ErrorState,
  Loading,
  Row,
  Skeleton,
  colors,
  radius,
  spacing,
} from '../../ui';

/**
 * ==========================================================================
 *  THE CONSOLE'S SHARED PIECES
 * ==========================================================================
 *
 * What every console screen needs and the design system does not already
 * have: the permission gate with the website's "Access denied" page, the
 * scrolling page with pull-to-refresh, the load / error / empty triple, the
 * pager for a server-paginated list, and a labelled value.
 *
 * Imported by every admin screen, including ones built elsewhere — so the
 * names and props here are a contract. Add to it; do not rename.
 */

/* ========================================================================== *
 * Access — `pages/Forbidden.jsx` and `RoleRoute`
 * ========================================================================== */

/** The website's 403 page, word for word. */
export function Forbidden() {
  const router = useRouter();

  return (
    <View style={styles.forbidden} testID="admin-forbidden">
      <AppText variant="display" color={colors.primary} style={styles.forbiddenCode}>
        403
      </AppText>
      <AppText variant="title" accessibilityRole="header" style={{ textAlign: 'center' }}>
        Access denied
      </AppText>
      <AppText variant="small" color={colors.muted} style={{ textAlign: 'center' }}>
        Your account does not have permission to view this page. If you think that is wrong, contact
        an administrator.
      </AppText>
      <Button
        title="Back to dashboard"
        variant="secondary"
        fullWidth={false}
        onPress={() => router.replace('/(tabs)/profile')}
        testID="admin-forbidden-back"
      />
    </View>
  );
}

/**
 * Show a console screen only to an account that holds its permission.
 *
 * The website's `RoleRoute`: signed out goes to sign in (and comes back),
 * signed in without the permission sees "Access denied". The children are not
 * MOUNTED until the check passes, so a screen behind this never sends the
 * request that would be refused.
 *
 * A courtesy. The server checks the same permission on every request this
 * screen makes, whatever the phone rendered.
 */
export function AdminGate({
  permission,
  children,
}: {
  /** One permission, or several that must ALL be held. */
  permission: string | string[];
  children: React.ReactNode;
}) {
  const { user, isAuthenticated, isRestoring } = useAuth();
  const pathname = usePathname();

  if (isRestoring) return <Loading />;

  if (!isAuthenticated) {
    return <Redirect href={{ pathname: '/(auth)/login', params: { next: pathname } }} />;
  }

  const wanted = Array.isArray(permission) ? permission : [permission];
  if (!can(user, ...wanted)) return <Forbidden />;

  return <>{children}</>;
}

/* ========================================================================== *
 * The page
 * ========================================================================== */

/**
 * A console page: scrolls, refreshes when pulled, and keeps a field above the
 * keyboard while it is being typed in.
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
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        testID={testID}
        contentContainerStyle={styles.page}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          onRefresh ? (
            <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />
          ) : undefined
        }
      >
        {children}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/** The top of a console page — the website's `<h1>` and the line under it. */
export function AdminIntro({ title, description }: { title: string; description?: string }) {
  return (
    <View style={{ gap: spacing.xs }}>
      <AppText variant="title" accessibilityRole="header">
        {title}
      </AppText>
      {description ? (
        <AppText variant="small" color={colors.muted}>
          {description}
        </AppText>
      ) : null}
    </View>
  );
}

/* ========================================================================== *
 * A list's three states
 * ========================================================================== */

/** What a list query has to tell this component. Any TanStack query result fits. */
interface ListQuery {
  isPending: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => unknown;
  data?: { items: unknown[] } | undefined;
}

/** Rows of grey where the list will be. */
export function SkeletonRows({ rows = 5, label = 'Loading…' }: { rows?: number; label?: string }) {
  return (
    <View style={{ gap: spacing.md }} accessibilityRole="progressbar" accessibilityLabel={label}>
      {Array.from({ length: rows }, (_, row) => (
        <View key={row} style={styles.skeletonRow}>
          <Skeleton width="55%" height={16} />
          <Skeleton width="85%" height={12} />
        </View>
      ))}
    </View>
  );
}

/**
 * Loading, failed or empty — or nothing, when there are rows to show.
 *
 * "Try again" is offered only where trying again could help. A 403 is the
 * server saying no, and it will say no again.
 */
export function ListStatus({
  query,
  label,
  emptyTitle,
  emptyDescription,
  testID,
}: {
  query: ListQuery;
  /** What could not be loaded: "orders", "the audit log". */
  label: string;
  emptyTitle: string;
  emptyDescription?: string;
  testID?: string;
}) {
  if (query.isPending) return <SkeletonRows label={`Loading ${label}…`} />;

  if (query.isError) {
    return (
      <QueryError
        title={`Could not load ${label}`}
        error={query.error}
        onRetry={() => query.refetch()}
        testID={testID ? `${testID}-error` : undefined}
      />
    );
  }

  if ((query.data?.items.length ?? 0) === 0) {
    return <EmptyState title={emptyTitle} description={emptyDescription} />;
  }

  return null;
}

/** A failed read, with the server's own message and a retry where one could help. */
export function QueryError({
  title,
  error,
  onRetry,
  testID,
}: {
  title: string;
  error: unknown;
  onRetry?: () => void;
  testID?: string;
}) {
  const retryable = error instanceof ApiError ? error.isRetryable : true;

  return (
    <ErrorState
      testID={testID}
      title={title}
      message={errorMessage(error)}
      onRetry={retryable ? onRetry : undefined}
    />
  );
}

/* ========================================================================== *
 * Pagination — the website's Previous / Next
 * ========================================================================== */

export interface PagerInfo {
  page: number;
  totalPages: number;
  total: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
}

/** Shown only when there is more than one page, as on the website. */
export function Pager({
  pagination,
  onPage,
  noun,
  testID = 'admin-pager',
}: {
  pagination: PagerInfo | null | undefined;
  onPage: (page: number) => void;
  /** What is being counted: "orders", "accounts". */
  noun: string;
  testID?: string;
}) {
  if (!pagination || pagination.totalPages <= 1) return null;

  return (
    <View style={{ gap: spacing.sm }}>
      <AppText variant="caption" color={colors.muted} style={{ textAlign: 'center' }} testID={`${testID}-summary`}>
        Page {pagination.page} of {pagination.totalPages} · {pagination.total} {noun}
      </AppText>
      <Row gap={spacing.sm}>
        <View style={{ flex: 1 }}>
          <Button
            title="Previous"
            variant="secondary"
            size="sm"
            disabled={!pagination.hasPrevPage}
            onPress={() => onPage(pagination.page - 1)}
            testID={`${testID}-previous`}
          />
        </View>
        <View style={{ flex: 1 }}>
          <Button
            title="Next"
            variant="secondary"
            size="sm"
            disabled={!pagination.hasNextPage}
            onPress={() => onPage(pagination.page + 1)}
            testID={`${testID}-next`}
          />
        </View>
      </Row>
    </View>
  );
}

/* ========================================================================== *
 * Small pieces
 * ========================================================================== */

/** A labelled value — the website's `<dt>` over `<dd>`. */
export function Field({ label, value, testID }: { label: string; value: React.ReactNode; testID?: string }) {
  return (
    <View style={styles.field}>
      <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }}>
        {label}
      </AppText>
      {typeof value === 'string' || typeof value === 'number' ? (
        <AppText variant="small" testID={testID}>
          {String(value)}
        </AppText>
      ) : (
        value
      )}
    </View>
  );
}

/** Fields two to a row, as the website lays them out on a narrow screen. */
export function FieldGrid({ children }: { children: React.ReactNode }) {
  return <View style={styles.fieldGrid}>{children}</View>;
}

/* ========================================================================== *
 * Helpers
 * ========================================================================== */

/** The server's message for a failure, or a plain one when there is none. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return 'That request could not be completed.';
}

/**
 * The server's complaint about one field, if it made one.
 *
 * Validation errors name their field as `body.reason` or plain `reason`,
 * depending on where the schema sat; both are looked for.
 */
export function fieldError(error: unknown, ...names: string[]): string | undefined {
  if (!(error instanceof ApiError)) return undefined;
  const wanted = names.flatMap((name) => [name, `body.${name}`]);
  return error.fieldErrors.find((entry) => wanted.includes(entry.field))?.message;
}

/** 12 Oct 2026 */
export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  } catch {
    return date.toDateString();
  }
}

/** 12 Oct 2026, 4:05 pm */
export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    return date.toLocaleString('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return date.toString();
  }
}

/** `DAMAGED_ITEM` -> "damaged item": the website's lower-case reading of a server value. */
export function lowerWords(value: string | null | undefined): string {
  return String(value ?? '')
    .replace(/_/g, ' ')
    .toLowerCase();
}

const styles = StyleSheet.create({
  page: { padding: spacing.lg, paddingBottom: spacing.xxxl, gap: spacing.lg },
  forbidden: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    padding: spacing.xl,
    backgroundColor: colors.background,
  },
  forbiddenCode: { fontSize: 64, lineHeight: 72, fontWeight: '700' },
  skeletonRow: {
    gap: spacing.sm,
    padding: spacing.lg,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  field: { flexBasis: '46%', flexGrow: 1, gap: 2 },
  fieldGrid: { flexDirection: 'row', flexWrap: 'wrap', columnGap: spacing.lg, rowGap: spacing.md },
});
