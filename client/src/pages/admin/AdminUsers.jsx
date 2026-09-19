import { useState } from 'react';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { Badge } from '@/components/ui/Badge';
import { Input, Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Modal } from '@/components/ui/Modal';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useAuth } from '@/features/auth/useAuth';
import { ROLES, PERMISSIONS } from '@/constants/roles';
import {
  useAdminUsers,
  useSuspendUser,
  useReactivateUser,
  useSetUserRoles,
} from '@/features/admin/useAdmin';

/**
 * User administration.
 *
 * THE UI MIRRORS THE SERVER'S RULES; IT DOES NOT ENFORCE THEM
 * ----------------------------------------------------------
 * The suspend button is hidden on the signed-in administrator's own row, and
 * the role editor is hidden from anybody without `ROLE_MANAGE`. Both are
 * COURTESIES — the server refuses self-suspension, refuses removing the last
 * administrator and gates role changes on its own permission, whatever this
 * page renders. Hiding a control the API would allow is the dangerous mistake;
 * hiding one the API also refuses is just a kinder error message.
 *
 * WHY EVERY DESTRUCTIVE ACTION ASKS TWICE
 * ---------------------------------------
 * Suspension ends the person's sessions immediately and a role change takes
 * effect on their next request. Neither is undoable without them noticing, so
 * each goes through a confirmation naming the account and requiring a reason.
 */

const STATUS_FILTERS = [
  { value: '', label: 'All accounts' },
  { value: 'ACTIVE', label: 'Active' },
  { value: 'SUSPENDED', label: 'Suspended' },
  { value: 'PENDING_VERIFICATION', label: 'Unverified' },
];

const ROLE_FILTERS = [
  { value: '', label: 'Any role' },
  ...Object.values(ROLES).map((role) => ({ value: role, label: role.replace(/_/g, ' ') })),
];

const ASSIGNABLE_ROLES = Object.values(ROLES);

function statusTone(status) {
  if (status === 'ACTIVE') return 'success';
  if (status === 'SUSPENDED') return 'danger';
  return 'warning';
}

/** The role editor. Takes a COMPLETE set, exactly as the API does. */
function RoleEditor({ user, open, onClose }) {
  const [roles, setRoles] = useState(user.roles);
  const setUserRoles = useSetUserRoles();

  const toggle = (role) =>
    setRoles((current) =>
      current.includes(role) ? current.filter((item) => item !== role) : [...current, role],
    );

  const submit = async () => {
    await setUserRoles.mutateAsync({ userId: user.id, roles });
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Roles for ${user.fullName}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={submit}
            isLoading={setUserRoles.isPending}
            disabled={roles.length === 0}
          >
            Save roles
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted">
          Tick every role this account should have. The list you save replaces what it has now, and
          the change ends the person&apos;s current sessions.
        </p>

        {ASSIGNABLE_ROLES.map((role) => (
          <Checkbox
            key={role}
            label={role.replace(/_/g, ' ')}
            checked={roles.includes(role)}
            onChange={() => toggle(role)}
          />
        ))}

        {roles.length === 0 && (
          <Alert tone="warning">Every account keeps at least one role.</Alert>
        )}

        {roles.includes(ROLES.ADMIN) && !user.roles.includes(ROLES.ADMIN) && (
          <Alert tone="danger" title="This grants full platform access">
            An administrator can reach every order, every payment and every account on the
            platform.
          </Alert>
        )}

        {setUserRoles.isError && <Alert tone="danger">{setUserRoles.error.message}</Alert>}
      </div>
    </Modal>
  );
}

export function AdminUsers() {
  useDocumentTitle('Users');

  const { user: currentUser, hasPermission } = useAuth();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [role, setRole] = useState('');
  const [page, setPage] = useState(1);

  const [suspending, setSuspending] = useState(null);
  const [reason, setReason] = useState('');
  const [editingRoles, setEditingRoles] = useState(null);

  const params = {
    page,
    limit: 20,
    ...(search.trim() && { search: search.trim() }),
    ...(status && { status }),
    ...(role && { role }),
  };

  const { data, isPending, isError, error, refetch } = useAdminUsers(params);
  const suspend = useSuspendUser();
  const reactivate = useReactivateUser();

  const canManage = hasPermission(PERMISSIONS.USER_MANAGE);
  const canManageRoles = hasPermission(PERMISSIONS.ROLE_MANAGE);

  const confirmSuspend = async () => {
    await suspend.mutateAsync({ userId: suspending.id, reason });
    setSuspending(null);
    setReason('');
  };

  return (
    <Container className="flex flex-col gap-6">
      <header>
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Users</h1>
        <p className="mt-1 text-sm text-muted">
          Suspending an account ends its sessions immediately. Accounts are never deleted —
          suspension is reversible and keeps the commercial record intact.
        </p>
      </header>

      <div className="grid gap-3 sm:grid-cols-3">
        <Input
          label="Search"
          placeholder="Name or email"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setPage(1);
          }}
        />
        <Select
          label="Status"
          value={status}
          onChange={(event) => {
            setStatus(event.target.value);
            setPage(1);
          }}
          options={STATUS_FILTERS}
        />
        <Select
          label="Role"
          value={role}
          onChange={(event) => {
            setRole(event.target.value);
            setPage(1);
          }}
          options={ROLE_FILTERS}
        />
      </div>

      {isPending && (
        <SkeletonRows rows={5} label="Loading users…" />
      )}

      {isError && (
        <Alert tone="danger" title="Could not load users">
          <p>{error.message}</p>
          <Button variant="secondary" size="sm" className="mt-2" onClick={() => refetch()}>
            Try again
          </Button>
        </Alert>
      )}

      {!isPending && !isError && data.items.length === 0 && (
        <EmptyState title="No accounts match" description="Try a different search or filter." />
      )}

      {data?.items.map((user) => {
        const isSelf = user.id === currentUser?.id;

        return (
          <Card key={user.id}>
            <Card.Body className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-ink">{user.fullName}</span>
                  <Badge tone={statusTone(user.status)}>{user.status.replace(/_/g, ' ')}</Badge>
                  {isSelf && <Badge tone="brand">you</Badge>}
                </div>
                {/*
                  `break-words`: an email address is one unbreakable word. On a
                  320px screen the card shrinks but the address does not, so it
                  painted past the card and scrolled the whole page sideways —
                  invisibly, because the BOX still fitted and only the text ink
                  ran over, which is why the responsive spec could name no
                  culprit element. It showed up on CI, whose Linux font is wider
                  than the one this is usually read in, on the longest address
                  in the list. Breaking the address is the only thing here that
                  can give: truncating it would hide which account a row is.
                */}
                <p className="mt-1 break-words text-xs text-muted">{user.email}</p>
                <p className="text-xs text-muted">
                  {user.roles.join(', ')} · joined{' '}
                  {new Date(user.createdAt).toLocaleDateString()}
                  {user.lastLoginAt &&
                    ` · last seen ${new Date(user.lastLoginAt).toLocaleDateString()}`}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {canManageRoles && !isSelf && (
                  <Button variant="secondary" size="sm" onClick={() => setEditingRoles(user)}>
                    Roles
                  </Button>
                )}

                {canManage && !isSelf && user.status !== 'SUSPENDED' && (
                  <Button variant="danger" size="sm" onClick={() => setSuspending(user)}>
                    Suspend
                  </Button>
                )}

                {canManage && user.status === 'SUSPENDED' && (
                  <Button
                    variant="secondary"
                    size="sm"
                    isLoading={reactivate.isPending}
                    onClick={() => reactivate.mutate({ userId: user.id })}
                  >
                    Reactivate
                  </Button>
                )}
              </div>
            </Card.Body>
          </Card>
        );
      })}

      {data?.pagination && data.pagination.totalPages > 1 && (
        <div className="flex items-center justify-between text-sm text-muted">
          <Button
            variant="secondary"
            size="sm"
            disabled={!data.pagination.hasPrevPage}
            onClick={() => setPage((current) => current - 1)}
          >
            Previous
          </Button>
          <span>
            Page {data.pagination.page} of {data.pagination.totalPages} · {data.pagination.total}{' '}
            accounts
          </span>
          <Button
            variant="secondary"
            size="sm"
            disabled={!data.pagination.hasNextPage}
            onClick={() => setPage((current) => current + 1)}
          >
            Next
          </Button>
        </div>
      )}

      {/* Suspension requires a reason — the audit row is read months later. */}
      <Modal
        open={Boolean(suspending)}
        onClose={() => setSuspending(null)}
        title={suspending ? `Suspend ${suspending.fullName}?` : ''}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setSuspending(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={confirmSuspend}
              isLoading={suspend.isPending}
              disabled={!reason.trim()}
            >
              Suspend account
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p className="text-sm text-muted">
            This signs {suspending?.email} out everywhere and blocks them until an administrator
            reactivates the account.
          </p>
          <Input
            label="Reason"
            placeholder="Why is this account being suspended?"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          {suspend.isError && <Alert tone="danger">{suspend.error.message}</Alert>}
        </div>
      </Modal>

      {editingRoles && (
        <RoleEditor user={editingRoles} open onClose={() => setEditingRoles(null)} />
      )}
    </Container>
  );
}

export default AdminUsers;
