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
import { ACCOUNT_TYPE_LABELS, ROLE_CONFLICT_LABEL, accountTypeLabel, hasRoleConflict } from '@/lib/accountType';
import {
  useAdminUsers,
  useSuspendUser,
  useReactivateUser,
  useSetUserRoles,
  useResolveAccountType,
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
 *
 * ONE ACCOUNT TYPE
 * ----------------
 * Each row shows the account's ONE type (`lib/accountType.js`). Vendor and
 * Affiliate cannot be on the same account: the role editor will not tick both,
 * and an older account that already holds both is flagged "Needs review" with a
 * Resolve action that asks which it keeps. The server enforces all of it.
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

/** Vendor and Affiliate exclude each other. */
const EXCLUSIVE_WITH = Object.freeze({ [ROLES.VENDOR]: ROLES.AFFILIATE, [ROLES.AFFILIATE]: ROLES.VENDOR });
const EXCLUSIVE_HINT = "Vendor and Affiliate can't be on the same account";

const REASON_MIN = 5;
const REASON_MAX = 500;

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

  const bothExclusive = roles.includes(ROLES.VENDOR) && roles.includes(ROLES.AFFILIATE);
  // The other of Vendor / Affiliate cannot be ticked while one is. An older
  // account that already has both keeps both boxes usable, so one can be unticked.
  const blockedBy = (role) => {
    const other = EXCLUSIVE_WITH[role];
    return other && !roles.includes(role) && roles.includes(other) ? other : null;
  };
  const serverError = setUserRoles.isError
    ? (setUserRoles.error.fieldErrors?.roles ?? setUserRoles.error.message)
    : null;

  const submit = async () => {
    try {
      await setUserRoles.mutateAsync({ userId: user.id, roles });
    } catch {
      return; // Shown below, in the server's words (a 422 names `roles`).
    }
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
            disabled={roles.length === 0 || bothExclusive}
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
            description={blockedBy(role) ? EXCLUSIVE_HINT : undefined}
            checked={roles.includes(role)}
            disabled={Boolean(blockedBy(role))}
            onChange={() => toggle(role)}
          />
        ))}

        {bothExclusive && (
          <Alert tone="warning" title={EXCLUSIVE_HINT}>
            Untick one of them, or close this and use Resolve on the account to choose which it keeps.
          </Alert>
        )}

        {roles.length === 0 && (
          <Alert tone="warning">Every account keeps at least one role.</Alert>
        )}

        {roles.includes(ROLES.ADMIN) && !user.roles.includes(ROLES.ADMIN) && (
          <Alert tone="danger" title="This grants full platform access">
            An administrator can reach every order, every payment and every account on the
            platform.
          </Alert>
        )}

        {serverError && <Alert tone="danger">{serverError}</Alert>}
      </div>
    </Modal>
  );
}

/**
 * Settle an older account that holds both Vendor and Affiliate: which one it
 * keeps, and why. The server does the work and keeps every record; this asks.
 */
function ResolveAccountType({ user, onClose, onResolved }) {
  const [keep, setKeep] = useState('');
  const [reason, setReason] = useState('');
  const resolve = useResolveAccountType();

  const trimmed = reason.trim();
  const reasonError =
    trimmed.length > 0 && trimmed.length < REASON_MIN
      ? `Give a reason of at least ${REASON_MIN} characters.`
      : (resolve.error?.fieldErrors?.reason ?? undefined);
  const valid = Boolean(keep) && trimmed.length >= REASON_MIN && trimmed.length <= REASON_MAX;
  const serverError = resolve.isError && !resolve.error.fieldErrors?.reason ? resolve.error.message : null;

  const submit = async () => {
    if (!valid) return;
    try {
      await resolve.mutateAsync({ userId: user.id, keep, reason: trimmed });
    } catch {
      return; // Shown below, in the server's words.
    }
    onResolved(`Resolved: ${user.fullName} is kept as ${ACCOUNT_TYPE_LABELS[keep]}.`);
    onClose();
  };

  const choices = [
    { value: ROLES.VENDOR, label: 'Keep as Vendor', detail: 'The affiliate profile is closed and the Affiliate role removed.' },
    { value: ROLES.AFFILIATE, label: 'Keep as Affiliate', detail: 'The seller profile is suspended and the Vendor role removed.' },
  ];

  return (
    <Modal
      open
      onClose={onClose}
      title={`Resolve account type for ${user.fullName}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} isLoading={resolve.isPending} disabled={!valid}>
            Confirm
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3" data-testid="admin-user-resolve">
        <p className="text-sm text-muted">
          {user.email} holds both Vendor and Affiliate, and an account can only be one of them.
          Choose which it keeps. Keeping Vendor closes the affiliate profile and removes the
          Affiliate role; keeping Affiliate suspends the seller profile and removes the Vendor
          role. Earnings and records are kept — nothing is deleted.
        </p>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-semibold text-ink">Keep this account as</legend>
          {choices.map((choice) => (
            <label
              key={choice.value}
              className="flex cursor-pointer items-start gap-3 rounded-xl border border-border-subtle p-3 has-[:checked]:border-brand-600 has-[:checked]:bg-brand-50"
            >
              <input
                type="radio"
                name="keep-account-type"
                value={choice.value}
                checked={keep === choice.value}
                onChange={() => setKeep(choice.value)}
                className="mt-0.5 size-4 accent-brand-600"
              />
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-ink">{choice.label}</span>
                <span className="block text-xs text-muted">{choice.detail}</span>
              </span>
            </label>
          ))}
        </fieldset>

        <Input
          label="Reason"
          required
          placeholder="Why does this account keep this type?"
          value={reason}
          maxLength={REASON_MAX}
          hint={`${REASON_MIN}–${REASON_MAX} characters. Kept in the audit log.`}
          error={reasonError}
          onChange={(event) => setReason(event.target.value)}
        />

        {serverError && (
          <Alert tone="danger" data-testid="admin-user-resolve-error">
            {serverError}
          </Alert>
        )}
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
  const [needsReview, setNeedsReview] = useState(false);
  const [page, setPage] = useState(1);

  const [suspending, setSuspending] = useState(null);
  const [reason, setReason] = useState('');
  const [editingRoles, setEditingRoles] = useState(null);
  const [resolving, setResolving] = useState(null);
  const [resolved, setResolved] = useState('');

  const params = {
    page,
    limit: 20,
    ...(search.trim() && { search: search.trim() }),
    ...(status && { status }),
    ...(role && { role }),
    ...(needsReview && { roleConflict: true }),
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

      <div className="flex flex-wrap items-center gap-2">
        {/* Older accounts holding both Vendor and Affiliate, for an administrator to settle. */}
        <Button
          variant={needsReview ? 'primary' : 'secondary'}
          size="sm"
          aria-pressed={needsReview}
          data-testid="admin-users-needs-review"
          onClick={() => {
            setNeedsReview((current) => !current);
            setPage(1);
          }}
        >
          Needs review
        </Button>
        {needsReview && (
          <span className="text-xs text-muted">Showing only accounts that hold both Vendor and Affiliate.</span>
        )}
      </div>

      {resolved && (
        <Alert tone="success" data-testid="admin-users-resolved">
          {resolved}
        </Alert>
      )}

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
        const conflict = hasRoleConflict(user);

        return (
          <Card key={user.id} data-testid={`admin-user-${user.id}`}>
            <Card.Body className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-ink">{user.fullName}</span>
                  <Badge tone={statusTone(user.status)}>{user.status.replace(/_/g, ' ')}</Badge>
                  <Badge tone="brand" data-testid="account-type">
                    {accountTypeLabel(user)}
                  </Badge>
                  {conflict && (
                    <Badge tone="warning" data-testid="role-conflict">
                      {ROLE_CONFLICT_LABEL}
                    </Badge>
                  )}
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
                {/* The raw roles stay here for the role editor's sake; the badge above is the account type. */}
                <p className="text-xs text-muted">
                  {user.roles.join(', ')} · joined{' '}
                  {new Date(user.createdAt).toLocaleDateString()}
                  {user.lastLoginAt &&
                    ` · last seen ${new Date(user.lastLoginAt).toLocaleDateString()}`}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {canManageRoles && conflict && (
                  <Button size="sm" onClick={() => setResolving(user)}>
                    Resolve
                  </Button>
                )}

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

      {resolving && (
        <ResolveAccountType user={resolving} onClose={() => setResolving(null)} onResolved={setResolved} />
      )}
    </Container>
  );
}

export default AdminUsers;
