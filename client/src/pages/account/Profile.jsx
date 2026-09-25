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
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { ROLE_LABELS } from '@/constants/roles';
import { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';

/**
 * Account profile.
 *
 * Uses the existing `/users/me` endpoints rather than adding a customer-only
 * duplicate — one account, one identity (§1). Roles and permissions are shown
 * read-only: they are granted server-side and a customer cannot edit them here
 * or anywhere else.
 */
export function Profile() {
  useDocumentTitle('Your profile');

  const { user, setUser, roles } = useAuth();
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

    try {
      await updateProfile.mutateAsync(payload);
    } catch (error) {
      setFieldErrors(error.fieldErrors ?? {});
      setFormError(error.message);
    }
  };

  return (
    <Container className="flex flex-col gap-6">
      <header>
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Your profile</h1>
        <p className="mt-1 text-sm text-muted">Your account details and how we reach you.</p>
      </header>

      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <Card>
          <Card.Header title="Personal details" />
          <Card.Body>
            <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
              {formError && <Alert tone="danger">{formError}</Alert>}
              {saved && <Alert tone="success">Your profile has been updated.</Alert>}

              <div className="grid gap-4 sm:grid-cols-2">
                <Input
                  label="First name"
                  name="firstName"
                  autoComplete="given-name"
                  value={form.firstName}
                  onChange={handleChange}
                  error={fieldErrors.firstName}
                  required
                />
                <Input
                  label="Last name"
                  name="lastName"
                  autoComplete="family-name"
                  value={form.lastName}
                  onChange={handleChange}
                  error={fieldErrors.lastName}
                  required
                />
              </div>

              <Input
                label="Phone"
                name="phone"
                type="tel"
                autoComplete="tel"
                value={form.phone}
                onChange={handleChange}
                error={fieldErrors.phone}
                hint="Used for delivery updates"
              />

              <Input
                label="Email"
                value={user?.email ?? ''}
                disabled
                hint="Contact support to change your email address"
              />

              <div className="flex justify-end">
                <Button type="submit" isLoading={updateProfile.isPending}>
                  Save changes
                </Button>
              </div>
            </form>
          </Card.Body>
        </Card>

        <div className="flex flex-col gap-4">
          <Card>
            <Card.Header title="Account" />
            <Card.Body className="flex flex-col gap-3 text-sm">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">Status</p>
                <p className="mt-1">
                  <Badge tone={user?.status === 'ACTIVE' ? 'success' : 'warning'}>
                    {user?.status}
                  </Badge>
                </p>
              </div>
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">Roles</p>
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {roles.map((role) => (
                    <Badge key={role} tone="brand">
                      {ROLE_LABELS[role] ?? role}
                    </Badge>
                  ))}
                </div>
              </div>
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">
                  Email verified
                </p>
                <p className="mt-0.5 text-ink">{user?.emailVerified ? 'Yes' : 'Not yet'}</p>
              </div>
            </Card.Body>
          </Card>

          <Card>
            <Card.Header title="Shortcuts" />
            <Card.Body className="flex flex-col gap-2 text-sm">
              <Link to="/account/addresses">Delivery addresses</Link>
              <Link to="/wishlist">Saved items</Link>
              <Link to="/cart">Your cart</Link>
            </Card.Body>
          </Card>
        </div>
      </div>
    </Container>
  );
}

export default Profile;
