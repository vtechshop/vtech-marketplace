import { useAuth } from '@/features/auth/useAuth';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { EmptyState } from '@/components/feedback/EmptyState';
import { ROLE_LABELS } from '@/constants/roles';

/**
 * Post-login landing page.
 *
 * Deliberately shows the SESSION rather than any business data: it is how you
 * confirm that authentication and the role/permission resolution are wired
 * correctly end to end. Each business module will replace a slot here with its
 * own role-aware panel.
 */
export function Dashboard() {
  useDocumentTitle('Dashboard');
  const { user, roles, permissions } = useAuth();

  return (
    <Container className="flex flex-col gap-6">
      <section className="relative overflow-hidden rounded-card border border-brand-100 bg-brand-50/80 px-6 py-7 sm:px-8">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -right-10 -top-16 size-48 rounded-full bg-accent-100/80 blur-2xl"
        />
        <h1 className="relative text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">
          Welcome, {user.firstName}
        </h1>
        <p className="relative mt-1.5 text-sm text-ink-soft">
          Your session is active. Business modules are not built yet.
        </p>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <Card.Header title="Account" description="Resolved from your access token on the server." />
          <Card.Body>
            <dl className="grid gap-3 sm:grid-cols-2">
              <Field label="Name" value={user.fullName} />
              <Field label="Email" value={user.email} />
              <Field label="Status" value={user.status} />
              <Field label="Email verified" value={user.emailVerified ? 'Yes' : 'No'} />
            </dl>

            <div className="mt-4">
              <p className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">Roles</p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {roles.map((role) => (
                  <Badge key={role} tone="brand">
                    {ROLE_LABELS[role] ?? role}
                  </Badge>
                ))}
              </div>
            </div>
          </Card.Body>
        </Card>

        <Card>
          <Card.Header
            title="Permissions"
            description="Granted by the server's role matrix, and re-checked on every request."
          />
          <Card.Body>
            <ul className="flex flex-wrap gap-1.5">
              {permissions.map((permission) => (
                <li key={permission}>
                  <Badge>{permission}</Badge>
                </li>
              ))}
            </ul>
          </Card.Body>
        </Card>
      </div>

      <EmptyState
        title="No modules yet"
        description="Customer, B2B, vendor, affiliate, sponsorship and admin features will appear here as they are built."
      />
    </Container>
  );
}

function Field({ label, value }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">{label}</dt>
      {/* `wrap-anywhere`: an email address is one unbreakable word, and a long
          one pushed the Account card 26px past a 320px screen. `anywhere`
          rather than `break-word`, because only `anywhere` also lets the grid
          cell shrink to fit. */}
      <dd className="mt-1 text-sm font-medium text-ink wrap-anywhere">{value}</dd>
    </div>
  );
}

export default Dashboard;
