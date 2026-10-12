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
  useSetUserRoles,
  useSuspendUser,
} from '../../src/features/admin/core/useAdminCore';
import type { AdminUser } from '../../src/features/admin/core/types';
import { PERMISSIONS, useCan } from '../../src/features/admin/permissions';
import { useDebouncedValue } from '../../src/lib/useDebouncedValue';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  Checkbox,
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
            disabled={roles.length === 0}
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
            checked={roles.includes(role)}
            onChange={() => toggle(role)}
            testID={`admin-user-role-${role}`}
          />
        ))}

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
  const [page, setPage] = useState(1);
  /** The account whose suspension is being written up, by id. */
  const [suspendingId, setSuspendingId] = useState<string | null>(null);
  const [editingRoles, setEditingRoles] = useState<AdminUser | null>(null);

  // One request per pause in typing, not one per letter.
  const term = useDebouncedValue(search.trim(), 350);

  const query = useAdminUsers({
    page,
    limit: 20,
    ...(term && { search: term }),
    ...(status && { status }),
    ...(role && { role }),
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
      </View>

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

        return (
          <Card key={user.id} style={{ gap: spacing.md }} testID={`admin-user-${user.id}`}>
            <View style={{ gap: spacing.xs }}>
              <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
                <AppText variant="bodyStrong">{user.fullName}</AppText>
                <Badge tone={statusTone(user.status)} label={user.status} testID={`admin-user-${user.id}-status`} />
                {isSelf ? <Badge tone="brand" label="you" /> : null}
              </Row>
              {/* The whole address, wrapped: truncating it would hide which account a row is. */}
              <AppText variant="caption" color={colors.muted}>
                {user.email}
              </AppText>
              <AppText variant="caption" color={colors.muted}>
                {user.roles.join(', ')} · joined {formatDate(user.createdAt)}
                {user.lastLoginAt ? ` · last seen ${formatDate(user.lastLoginAt)}` : ''}
              </AppText>
            </View>

            {suspending ? <SuspendPanel user={user} onClose={() => setSuspendingId(null)} /> : null}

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
