import React, { useState } from 'react';
import { View } from 'react-native';
import { Stack } from 'expo-router';
import {
  AdminGate,
  AdminIntro,
  AdminScroll,
  ListStatus,
  Pager,
  errorMessage,
  fieldError,
  formatDate,
} from '../../src/components/admin';
import { useAuth } from '../../src/auth/AuthProvider';
import {
  useAdminUsers,
  useReactivateUser,
  useResolveAccountType,
  useSetUserRoles,
  useSuspendUser,
} from '../../src/features/admin/core/useAdminCore';
import type { AdminUser } from '../../src/features/admin/core/types';
import { PERMISSIONS, useCan } from '../../src/features/admin/permissions';
import { useDebouncedValue } from '../../src/lib/useDebouncedValue';
import { ACCOUNT_TYPE_LABELS, ROLE_CONFLICT_LABEL, accountTypeLabel, hasRoleConflict } from '../../src/lib/accountType';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  Checkbox,
  Chip,
  ConfirmDialog,
  Input,
  Row,
  Select,
  Sheet,
  colors,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  USERS — `pages/admin/AdminUsers.jsx`
 * ==========================================================================
 *
 * THE SCREEN MIRRORS THE SERVER'S RULES; IT DOES NOT ENFORCE THEM. Suspend is
 * not offered on the signed-in administrator's own row, and the role editor is
 * not offered to anybody without `ROLE_MANAGE`. Both are courtesies — the
 * server refuses self-suspension, refuses removing the last administrator and
 * gates role changes on its own permission, whatever this screen renders.
 *
 * WHY THE DESTRUCTIVE ACTIONS ASK FIRST. Suspension ends the person's sessions
 * immediately and a role change takes effect on their next request. Neither is
 * undoable without them noticing, so suspension names the account and requires
 * a reason, and the role editor says what saving will do.
 *
 * ONE ACCOUNT TYPE (`lib/accountType.ts`). Each row shows the account's one
 * type. Vendor and Affiliate cannot be on the same account: the role editor
 * will not tick both, and an older account already holding both is flagged
 * "Needs review" with a Resolve action that asks which it keeps. The server
 * enforces all of it.
 */

const STATUS_FILTERS = [
  { value: '', label: 'All accounts' },
  { value: 'ACTIVE', label: 'Active' },
  { value: 'SUSPENDED', label: 'Suspended' },
  { value: 'PENDING_VERIFICATION', label: 'Unverified' },
];

/** `constants/roles.js` `ROLES` — every role, as the API's `ROLE_VALUES` has them. */
const ROLES = ['CUSTOMER', 'B2B_BUYER', 'VENDOR', 'AFFILIATE', 'ADMIN'];
const roleName = (role: string) => role.replace(/_/g, ' ');

/** Vendor and Affiliate exclude each other. */
const EXCLUSIVE_WITH: Record<string, string> = { VENDOR: 'AFFILIATE', AFFILIATE: 'VENDOR' };
const EXCLUSIVE_HINT = "Vendor and Affiliate can't be on the same account";

const REASON_MIN = 5;
const REASON_MAX = 500;

const ROLE_FILTERS = [
  { value: '', label: 'Any role' },
  ...ROLES.map((role) => ({ value: role, label: roleName(role) })),
];

function statusTone(status: string): 'success' | 'danger' | 'warning' {
  if (status === 'ACTIVE') return 'success';
  if (status === 'SUSPENDED') return 'danger';
  return 'warning';
}

/** The role editor. Takes a COMPLETE set, exactly as the API does. */
function RoleEditor({ user, onClose }: { user: AdminUser; onClose: () => void }) {
  const [roles, setRoles] = useState<string[]>(user.roles);
  const setUserRoles = useSetUserRoles();

  const toggle = (role: string) =>
    setRoles((current) =>
      current.includes(role) ? current.filter((item) => item !== role) : [...current, role],
    );

  const bothExclusive = roles.includes('VENDOR') && roles.includes('AFFILIATE');
  // The other of Vendor / Affiliate cannot be ticked while one is. An older
  // account that already has both keeps both boxes usable, so one can be unticked.
  const blocked = (role: string) => {
    const other = EXCLUSIVE_WITH[role];
    return Boolean(other) && !roles.includes(role) && roles.includes(other);
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title={`Roles for ${user.fullName}`}
      testID="admin-user-roles"
      footer={
        <>
          <Button
            title="Save roles"
            loading={setUserRoles.isPending}
            disabled={roles.length === 0 || bothExclusive}
            onPress={() => setUserRoles.mutate({ userId: user.id, roles }, { onSuccess: onClose })}
            testID="admin-user-roles-save"
          />
          <Button
            title="Cancel"
            variant="secondary"
            disabled={setUserRoles.isPending}
            onPress={onClose}
            testID="admin-user-roles-cancel"
          />
        </>
      }
    >
      <View style={{ gap: spacing.sm }}>
        <AppText variant="small" color={colors.muted}>
          Tick every role this account should have. The list you save replaces what it has now, and
          the change ends the person&apos;s current sessions.
        </AppText>

        {ROLES.map((role) => (
          <Checkbox
            key={role}
            label={roleName(role)}
            description={blocked(role) ? EXCLUSIVE_HINT : undefined}
            checked={roles.includes(role)}
            disabled={blocked(role)}
            onChange={() => toggle(role)}
            testID={`admin-user-role-${role}`}
          />
        ))}

        {bothExclusive ? (
          <Alert tone="warning" title={EXCLUSIVE_HINT} testID="admin-user-roles-exclusive">
            Untick one of them, or close this and use Resolve on the account to choose which it keeps.
          </Alert>
        ) : null}

        {roles.length === 0 ? <Alert tone="warning">Every account keeps at least one role.</Alert> : null}

        {roles.includes('ADMIN') && !user.roles.includes('ADMIN') ? (
          <Alert tone="danger" title="This grants full platform access">
            An administrator can reach every order, every payment and every account on the platform.
          </Alert>
        ) : null}

        {setUserRoles.isError ? (
          <Alert tone="danger" testID="admin-user-roles-error">
            {fieldError(setUserRoles.error, 'roles') ?? errorMessage(setUserRoles.error)}
          </Alert>
        ) : null}
      </View>
    </Sheet>
  );
}

/**
 * Settle an older account that holds both Vendor and Affiliate: which one it
 * keeps, and why. The server does the work and keeps every record; this asks.
 */
function ResolveAccountType({
  user,
  onClose,
  onResolved,
}: {
  user: AdminUser;
  onClose: () => void;
  onResolved: (message: string) => void;
}) {
  const [keep, setKeep] = useState<'VENDOR' | 'AFFILIATE' | null>(null);
  const [reason, setReason] = useState('');
  const resolve = useResolveAccountType();

  const trimmed = reason.trim();
  const serverReasonError = fieldError(resolve.error, 'reason');
  const reasonError =
    trimmed.length > 0 && trimmed.length < REASON_MIN
      ? `Give a reason of at least ${REASON_MIN} characters.`
      : serverReasonError;
  const valid = Boolean(keep) && trimmed.length >= REASON_MIN && trimmed.length <= REASON_MAX;

  const choices: { value: 'VENDOR' | 'AFFILIATE'; label: string; detail: string }[] = [
    { value: 'VENDOR', label: 'Keep as Vendor', detail: 'The affiliate profile is closed and the Affiliate role removed.' },
    { value: 'AFFILIATE', label: 'Keep as Affiliate', detail: 'The seller profile is suspended and the Vendor role removed.' },
  ];

  const submit = () => {
    if (!valid || !keep) return;
    resolve.mutate(
      { userId: user.id, keep, reason: trimmed },
      {
        onSuccess: () => {
          onResolved(`Resolved: ${user.fullName} is kept as ${ACCOUNT_TYPE_LABELS[keep]}.`);
          onClose();
        },
      },
    );
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title={`Resolve account type for ${user.fullName}`}
      testID="admin-user-resolve"
      footer={
        <>
          <Button
            title="Confirm"
            loading={resolve.isPending}
            disabled={!valid}
            onPress={submit}
            testID="admin-user-resolve-confirm"
          />
          <Button
            title="Cancel"
            variant="secondary"
            disabled={resolve.isPending}
            onPress={onClose}
            testID="admin-user-resolve-cancel"
          />
        </>
      }
    >
      <View style={{ gap: spacing.sm }}>
        <AppText variant="small" color={colors.muted}>
          {`${user.email} holds both Vendor and Affiliate, and an account can only be one of them. Choose which it keeps. Keeping Vendor closes the affiliate profile and removes the Affiliate role; keeping Affiliate suspends the seller profile and removes the Vendor role. Earnings and records are kept — nothing is deleted.`}
        </AppText>

        {choices.map((choice) => {
          const selected = keep === choice.value;
          return (
            <Card
              key={choice.value}
              onPress={() => setKeep(choice.value)}
              accessibilityLabel={choice.label}
              accessibilityState={{ selected }}
              style={{
                gap: 2,
                borderWidth: selected ? 2 : 1,
                borderColor: selected ? colors.primary : colors.border,
              }}
              testID={`admin-user-resolve-keep-${choice.value}`}
            >
              <AppText variant="bodyStrong">{choice.label}</AppText>
              <AppText variant="caption" color={colors.muted}>
                {choice.detail}
              </AppText>
            </Card>
          );
        })}

        <Input
          label="Reason"
          placeholder="Why does this account keep this type?"
          value={reason}
          onChangeText={setReason}
          maxLength={REASON_MAX}
          hint={`${REASON_MIN}–${REASON_MAX} characters. Kept in the audit log.`}
          error={reasonError}
          testID="admin-user-resolve-reason"
        />

        {resolve.isError && !serverReasonError ? (
          <Alert tone="danger" testID="admin-user-resolve-error">
            {errorMessage(resolve.error)}
          </Alert>
        ) : null}
      </View>
    </Sheet>
  );
}

/**
 * Suspension requires a reason — the audit row is read months later.
 *
 * The reason is typed in the row itself, where the keyboard cannot cover it;
 * the confirmation that follows names the account and says what will happen.
 */
function SuspendPanel({ user, onClose }: { user: AdminUser; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const [confirming, setConfirming] = useState(false);
  const suspend = useSuspendUser();

  return (
    <View style={{ gap: spacing.sm }} testID="admin-user-suspend">
      <Input
        label="Reason"
        placeholder="Why is this account being suspended?"
        value={reason}
        onChangeText={setReason}
        maxLength={500}
        autoFocus
        error={fieldError(suspend.error, 'reason')}
        testID="admin-user-suspend-reason"
      />
      {suspend.isError && !fieldError(suspend.error, 'reason') ? (
        <Alert tone="danger" testID="admin-user-suspend-error">
          {errorMessage(suspend.error)}
        </Alert>
      ) : null}
      <Row gap={spacing.sm}>
        <View style={{ flex: 1 }}>
          <Button
            title="Cancel"
            variant="secondary"
            size="sm"
            disabled={suspend.isPending}
            onPress={onClose}
            testID="admin-user-suspend-cancel"
          />
        </View>
        <View style={{ flex: 1 }}>
          <Button
            title="Suspend account"
            variant="danger"
            size="sm"
            disabled={!reason.trim()}
            loading={suspend.isPending}
            onPress={() => setConfirming(true)}
            testID="admin-user-suspend-submit"
          />
        </View>
      </Row>

      <ConfirmDialog
        open={confirming}
        title={`Suspend ${user.fullName}?`}
        message={`This signs ${user.email} out everywhere and blocks them until an administrator reactivates the account.`}
        confirmLabel="Suspend account"
        destructive
        loading={suspend.isPending}
        onCancel={() => setConfirming(false)}
        onConfirm={() =>
          suspend.mutate(
            { userId: user.id, reason: reason.trim() },
            { onSuccess: onClose, onSettled: () => setConfirming(false) },
          )
        }
        testID="admin-user-suspend-dialog"
      />
    </View>
  );
}

function Users() {
  const { user: currentUser } = useAuth();
  const canManage = useCan(PERMISSIONS.USER_MANAGE);
  const canManageRoles = useCan(PERMISSIONS.ROLE_MANAGE);

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [role, setRole] = useState('');
  const [needsReview, setNeedsReview] = useState(false);
  const [page, setPage] = useState(1);
  /** The account whose suspension is being written up, by id. */
  const [suspendingId, setSuspendingId] = useState<string | null>(null);
  const [editingRoles, setEditingRoles] = useState<AdminUser | null>(null);
  const [resolving, setResolving] = useState<AdminUser | null>(null);
  const [resolved, setResolved] = useState('');

  // One request per pause in typing, not one per letter.
  const term = useDebouncedValue(search.trim(), 350);

  const query = useAdminUsers({
    page,
    limit: 20,
    ...(term && { search: term }),
    ...(status && { status }),
    ...(role && { role }),
    ...(needsReview && { roleConflict: true }),
  });
  const reactivate = useReactivateUser();

  return (
    <AdminScroll refreshing={query.isRefetching} onRefresh={() => query.refetch()} testID="admin-users">
      <AdminIntro
        title="Users"
        description="Suspending an account ends its sessions immediately. Accounts are never deleted — suspension is reversible and keeps the commercial record intact."
      />

      <View>
        <Input
          label="Search"
          placeholder="Name or email"
          value={search}
          onChangeText={(value) => {
            setSearch(value);
            setPage(1);
          }}
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={120}
          returnKeyType="search"
          testID="admin-users-search"
        />
        <Select
          label="Status"
          value={status}
          options={STATUS_FILTERS}
          onChange={(value) => {
            setStatus(value);
            setPage(1);
          }}
          testID="admin-users-status"
        />
        <Select
          label="Role"
          value={role}
          options={ROLE_FILTERS}
          onChange={(value) => {
            setRole(value);
            setPage(1);
          }}
          testID="admin-users-role"
        />
        {/* Older accounts holding both Vendor and Affiliate, for an administrator to settle. */}
        <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
          <Chip
            label="Needs review"
            selected={needsReview}
            onPress={() => {
              setNeedsReview((current) => !current);
              setPage(1);
            }}
            testID="admin-users-needs-review"
          />
        </Row>
      </View>

      {resolved ? (
        <Alert tone="success" testID="admin-users-resolved">
          {resolved}
        </Alert>
      ) : null}

      <ListStatus
        query={query}
        label="users"
        emptyTitle="No accounts match"
        emptyDescription="Try a different search or filter."
        testID="admin-users"
      />

      {reactivate.isError ? (
        <Alert tone="danger" testID="admin-users-reactivate-error">
          {errorMessage(reactivate.error)}
        </Alert>
      ) : null}

      {query.data?.items.map((user) => {
        const isSelf = user.id === currentUser?.id;
        const offerRoles = canManageRoles && !isSelf;
        const offerSuspend = canManage && !isSelf && user.status !== 'SUSPENDED';
        const suspending = offerSuspend && suspendingId === user.id;
        const offerReactivate = canManage && user.status === 'SUSPENDED';
        const conflict = hasRoleConflict(user);
        const offerResolve = canManageRoles && conflict;

        return (
          <Card key={user.id} style={{ gap: spacing.md }} testID={`admin-user-${user.id}`}>
            <View style={{ gap: spacing.xs }}>
              <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
                <AppText variant="bodyStrong">{user.fullName}</AppText>
                <Badge tone={statusTone(user.status)} label={user.status} testID={`admin-user-${user.id}-status`} />
                <Badge tone="brand" label={accountTypeLabel(user)} testID={`admin-user-${user.id}-account-type`} />
                {conflict ? (
                  <Badge tone="warning" label={ROLE_CONFLICT_LABEL} testID={`admin-user-${user.id}-role-conflict`} />
                ) : null}
                {isSelf ? <Badge tone="brand" label="you" /> : null}
              </Row>
              {/* The whole address, wrapped: truncating it would hide which account a row is. */}
              <AppText variant="caption" color={colors.muted}>
                {user.email}
              </AppText>
              {/* The raw roles stay here for the role editor's sake; the badge above is the account type. */}
              <AppText variant="caption" color={colors.muted}>
                {user.roles.join(', ')} · joined {formatDate(user.createdAt)}
                {user.lastLoginAt ? ` · last seen ${formatDate(user.lastLoginAt)}` : ''}
              </AppText>
            </View>

            {suspending ? <SuspendPanel user={user} onClose={() => setSuspendingId(null)} /> : null}

            {!suspending && offerResolve ? (
              <Button
                title="Resolve"
                size="sm"
                onPress={() => setResolving(user)}
                testID={`admin-user-${user.id}-resolve`}
              />
            ) : null}

            {!suspending && (offerRoles || offerSuspend || offerReactivate) ? (
              <Row gap={spacing.sm}>
                {offerRoles ? (
                  <View style={{ flex: 1 }}>
                    <Button
                      title="Roles"
                      variant="secondary"
                      size="sm"
                      onPress={() => setEditingRoles(user)}
                      testID={`admin-user-${user.id}-roles`}
                    />
                  </View>
                ) : null}
                {offerSuspend ? (
                  <View style={{ flex: 1 }}>
                    <Button
                      title="Suspend"
                      variant="danger"
                      size="sm"
                      onPress={() => setSuspendingId(user.id)}
                      testID={`admin-user-${user.id}-suspend`}
                    />
                  </View>
                ) : null}
                {offerReactivate ? (
                  <View style={{ flex: 1 }}>
                    <Button
                      title="Reactivate"
                      variant="secondary"
                      size="sm"
                      loading={reactivate.isPending && reactivate.variables?.userId === user.id}
                      disabled={reactivate.isPending}
                      onPress={() => reactivate.mutate({ userId: user.id })}
                      testID={`admin-user-${user.id}-reactivate`}
                    />
                  </View>
                ) : null}
              </Row>
            ) : null}
          </Card>
        );
      })}

      <Pager pagination={query.data?.pagination} onPage={setPage} noun="accounts" testID="admin-users-pager" />

      {editingRoles ? <RoleEditor user={editingRoles} onClose={() => setEditingRoles(null)} /> : null}
      {resolving ? (
        <ResolveAccountType user={resolving} onClose={() => setResolving(null)} onResolved={setResolved} />
      ) : null}
    </AdminScroll>
  );
}

export default function AdminUsersScreen() {
  return (
    <>
      <Stack.Screen options={{ title: 'Users' }} />
      <AdminGate permission={PERMISSIONS.USER_READ_ANY}>
        <Users />
      </AdminGate>
    </>
  );
}
