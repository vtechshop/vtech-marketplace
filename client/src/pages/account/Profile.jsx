import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { accountTypeLabel, workspaceAccess } from '@/lib/accountType';
import { useMySeller } from '@/features/vendor/useVendor';
import { useAffiliateProfile } from '@/features/affiliate/useAffiliate';
import { affiliateLabel } from '@/features/affiliate/commissionDisplay';
import { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';
import { LIMITS, checkFirstName, checkIndianMobile, checkLastName } from '@/lib/fieldRules';
import { validateForm } from '@/lib/validateForm';

/**
 * Account profile.
 *
 * Uses the existing `/users/me` endpoints rather than adding a customer-only
 * duplicate — one account, one identity (§1). Roles and permissions are shown
 * read-only (as the one account type): they are granted server-side and a customer cannot edit them here
 * or anywhere else.
 *
 * LAYOUT. A header that says whose account this is and where it stands — the
 * avatar initial, the status, the account type, whether the email is verified — then
 * the form beside an account summary and the shortcuts. Everything shown is
 * the signed-in user's own record; there is no photo to upload and none is
 * pretended. The form, its validation and the save call are unchanged.
 */
export function Profile() {
  useDocumentTitle('Your profile');

  const { user, setUser, hasPermission } = useAuth();
  const queryClient = useQueryClient();

  const [form, setForm] = useState({
    firstName: user?.firstName ?? '',
    lastName: user?.lastName ?? '',
    phone: user?.phone ?? '',
  });
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState(null);
  const [saved, setSaved] = useState(false);

  const updateProfile = useMutation({
    mutationFn: (payload) => api.patch(ENDPOINTS.users.me, payload),
    onSuccess: (data) => {
      setUser(data.user);
      setSaved(true);
      queryClient.invalidateQueries({ queryKey: ['users', 'me'] });
    },
  });

  const handleChange = (event) => {
    const { name, value } = event.target;
    setForm((current) => ({ ...current, [name]: value }));
    setFieldErrors((current) => ({ ...current, [name]: undefined }));
    setSaved(false);
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (updateProfile.isPending) return;
    setFormError(null);
    setFieldErrors({});

    // Send only what changed — the API rejects an empty patch, which is the
    // correct answer to "save" on an untouched form.
    const payload = Object.fromEntries(
      Object.entries(form).filter(([key, value]) => value !== (user?.[key] ?? '')),
    );

    if (Object.keys(payload).length === 0) {
      setFormError('Nothing has changed yet.');
      return;
    }

    /**
     * Only the fields being changed are checked, with the server's own rules
     * (lib/fieldRules.js). A value saved before these rules existed is left
     * alone until the person edits it. A cleared phone is sent as null.
     */
    const checks = {
      ...('firstName' in payload && { firstName: checkFirstName(payload.firstName) }),
      ...('lastName' in payload && { lastName: checkLastName(payload.lastName) }),
      ...('phone' in payload && { phone: checkIndianMobile(payload.phone, { required: false }) }),
    };
    const { errors, values } = validateForm(checks);
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }
    Object.assign(payload, values);

    try {
      await updateProfile.mutateAsync(payload);
      // Show what was SAVED: "+91 98765 43210" is stored as "9876543210".
      setForm((current) => ({ ...current, ...values, phone: values.phone ?? (payload.phone === null ? '' : current.phone) }));
    } catch (error) {
      setFieldErrors(error.fieldErrors ?? {});
      setFormError(error.message);
    }
  };

  const active = user?.status === 'ACTIVE';
  const verified = Boolean(user?.emailVerified);
  // One account type, never a list of roles: shopping is every account's, not a badge.
  const accountType = accountTypeLabel(user);
  /**
   * An affiliate APPLICANT's own application: a status row here, in the account
   * area, linking to its status page — never a workspace in the menu. Decided
   * by `workspaceAccess`, the rule the menu and the app use.
   */
  const { data: sellerState } = useMySeller();
  const { data: affiliateState } = useAffiliateProfile();
  const { affiliateApplication } = workspaceAccess(user, {
    isSeller: sellerState?.isSeller ?? Boolean(sellerState?.seller),
    affiliateRecord: affiliateState?.isRegistered ? affiliateState.affiliate : null,
  });
  // The same initial the header shows for this account — nothing uploaded, nothing invented.
  const initial = (user?.fullName ?? user?.firstName ?? user?.email ?? '?').trim().charAt(0).toUpperCase();

  return (
    <Container className="flex flex-col gap-6">
      <header className="flex flex-col gap-4 rounded-card border border-border-subtle bg-surface p-5 shadow-soft sm:flex-row sm:items-center sm:gap-5 sm:p-6">
        <span
          aria-hidden="true"
          className="grid size-16 shrink-0 place-items-center rounded-full bg-brand-600 font-display text-2xl font-bold text-white ring-4 ring-brand-50 sm:size-[4.5rem] sm:text-[1.75rem]"
        >
          {initial}
        </span>

        <div className="min-w-0 flex-1">
          <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">
            Your profile
          </h1>
          <p className="mt-1 text-sm text-muted">Manage your personal details and account information.</p>

          <ul aria-label="Account at a glance" className="mt-3 flex flex-wrap items-center gap-1.5">
            <li>
              <Badge tone={active ? 'success' : 'warning'}>
                <StatusDot />
                {statusLabel(user?.status)}
              </Badge>
            </li>
            <li>
              <Badge tone="brand" data-testid="account-type">
                {accountType}
              </Badge>
            </li>
            <li>
              <Badge tone={verified ? 'success' : 'warning'}>
                {verified ? 'Email verified' : 'Email not verified'}
              </Badge>
            </li>
          </ul>
        </div>
      </header>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card>
          <Card.Header
            title="Personal information"
            description="Your name and how we reach you about your orders."
          />
          <form onSubmit={handleSubmit} noValidate>
            <Card.Body className="flex flex-col gap-5">
              {formError && <Alert tone="danger">{formError}</Alert>}
              {saved && <Alert tone="success">Your profile has been updated.</Alert>}

              <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
                <Input
                  label="First name"
                  name="firstName"
                  autoComplete="given-name"
                  value={form.firstName}
                  onChange={handleChange}
                  error={fieldErrors.firstName}
                  maxLength={LIMITS.firstName.max}
                  required
                />
                <Input
                  label="Last name"
                  name="lastName"
                  autoComplete="family-name"
                  value={form.lastName}
                  onChange={handleChange}
                  error={fieldErrors.lastName}
                  maxLength={LIMITS.lastName.max}
                  required
                />
                <Input
                  label="Mobile number"
                  name="phone"
                  type="tel"
                  inputMode="numeric"
                  autoComplete="tel-national"
                  placeholder="10-digit mobile number"
                  value={form.phone}
                  onChange={handleChange}
                  error={fieldErrors.phone}
                  maxLength={16}
                  hint="Used for delivery updates"
                />
                {/* Not editable here: the lock says so before the reader tries. */}
                <Input
                  label="Email"
                  value={user?.email ?? ''}
                  disabled
                  hint="Contact support to change your email address"
                  trailing={
                    <span className="grid size-9 place-items-center text-muted" title="This field cannot be edited here">
                      <LockIcon />
                    </span>
                  }
                />
              </div>
            </Card.Body>

            <Card.Footer className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-muted">Changes apply to your whole account.</p>
              <Button type="submit" size="lg" isLoading={updateProfile.isPending} className="w-full sm:w-auto">
                Save changes
              </Button>
            </Card.Footer>
          </form>
        </Card>

        <div className="flex flex-col gap-6">
          <Card>
            <Card.Header title="Account summary" />
            <dl className="divide-y divide-border-subtle px-5 text-sm sm:px-6">
              <SummaryRow label="Status">
                <Badge tone={active ? 'success' : 'warning'}>{statusLabel(user?.status)}</Badge>
              </SummaryRow>
              <SummaryRow label="Account type">
                <Badge tone="brand" data-testid="account-type-summary">
                  {accountType}
                </Badge>
              </SummaryRow>
              {affiliateApplication && (
                <SummaryRow label="Affiliate application">
                  <Link
                    to="/affiliate"
                    className="font-semibold text-brand-700"
                    data-testid="affiliate-application-status"
                  >
                    {affiliateLabel(affiliateApplication)}
                  </Link>
                </SummaryRow>
              )}
              <SummaryRow label="Email verified">
                <span className={verified ? 'font-semibold text-success' : 'font-semibold text-warning'}>
                  {verified ? 'Yes' : 'Not yet'}
                </span>
              </SummaryRow>
              <SummaryRow label="Email">
                <span className="break-all text-ink">{user?.email}</span>
              </SummaryRow>
            </dl>
          </Card>

          <Card>
            <Card.Header title="Shortcuts" />
            <nav aria-label="Account shortcuts">
              <ul className="flex flex-col p-2">
                {SHORTCUTS.filter((shortcut) => !shortcut.permission || hasPermission(shortcut.permission)).map((shortcut) => (
                  <li key={shortcut.to}>
                    <Link
                      to={shortcut.to}
                      className="group flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold text-ink no-underline transition-colors hover:bg-surface-muted hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
                    >
                      <span
                        aria-hidden="true"
                        className="grid size-9 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-700 transition-colors group-hover:bg-brand-100"
                      >
                        <svg
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          className="size-[1.125rem]"
                        >
                          {shortcut.icon}
                        </svg>
                      </span>
                      <span className="min-w-0 flex-1">{shortcut.label}</span>
                      <svg
                        aria-hidden="true"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className="size-4 shrink-0 text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-ink"
                      >
                        <path d="m9 6 6 6-6 6" />
                      </svg>
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          </Card>
        </div>
      </div>
    </Container>
  );
}

/** The destinations this page has always linked to, and the way to change a password. */
const SHORTCUTS = [
  {
    // Retail 7-day replacement requests. Same gate as the orders they come from.
    to: '/account/replacements',
    label: 'Replacement requests',
    permission: PERMISSIONS.ORDER_READ_OWN,
    icon: <path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3M18 3v4h-4M6 21v-4h4" />,
  },
  {
    to: '/account/security',
    label: 'Password and security',
    icon: <path d="M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3" />,
  },
  {
    to: '/account/addresses',
    label: 'Delivery addresses',
    icon: <path d="M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.8 12 21 12 21ZM12 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z" />,
  },
  {
    // Phase 3. Apply for (or see the status of) business buying, on this account.
    to: '/account/business-buyer',
    label: 'Business buyer',
    icon: <path d="M4 20V8l8-4 8 4v12M9 20v-6h6v6M4 20h16" />,
  },
  {
    to: '/wishlist',
    label: 'Saved items',
    icon: <path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10Z" />,
  },
  {
    to: '/cart',
    label: 'Your cart',
    icon: <path d="M3 4h2.5l2.2 10.5h9.6L19.5 7.5H7M10 19.5a1 1 0 1 0 0-2 1 1 0 0 0 0 2ZM17 19.5a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z" />,
  },
];

/** "ACTIVE" as the server stores it, "Active" as a person reads it. */
function statusLabel(status) {
  if (!status) return 'Unknown';
  const text = String(status).replace(/_/g, ' ').toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function StatusDot() {
  return <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />;
}

/** One line of the account summary: the label on the left, its value on the right. */
function SummaryRow({ label, children }) {
  return (
    <div className="flex items-center justify-between gap-4 py-3">
      <dt className="shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0 text-right">{children}</dd>
    </div>
  );
}

function LockIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4"
    >
      <path d="M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3" />
    </svg>
  );
}

export default Profile;
