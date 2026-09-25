import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Input, Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Modal } from '@/components/ui/Modal';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';
import apiClient, { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';
import {
  deliveryLabel,
  DELIVERY_TONES,
  relativeTime,
} from '@/features/notifications/notificationDisplay';

/**
 * ==========================================================================
 *  NOTIFICATION OPERATIONS — monitoring, retry, and the template library.
 * ==========================================================================
 *
 * THERE IS NO CONTROL ON THIS PAGE THAT MARKS A MESSAGE SENT.
 *
 * A delivery becomes SENT when a provider says so and at no other time. What an
 * operator can do is make something eligible to be ATTEMPTED again — a request
 * to the provider, not an assertion about what already happened.
 *
 * WHAT THIS PAGE IS FOR
 * ---------------------
 * Answering "why did this person not get the email". That has four possible
 * answers and this page distinguishes them: the notification was never created,
 * it was created but email was suppressed by preference, it was attempted and
 * permanently failed, or nobody knows. A screen that could not tell those apart
 * would send every such question to an engineer.
 *
 * ADDRESSES ARE MASKED, by the server's DTO rather than here. A monitoring
 * screen is shoulder-surfed, screenshotted into tickets and pasted into chat far
 * more often than a database is.
 */

/* ========================================================================== *
 * Queries — local to this page, since nothing else needs them
 * ========================================================================== */

const adminKeys = {
  all: ['admin', 'notifications'],
  deliveries: (params) => ['admin', 'notifications', 'deliveries', params],
  exceptions: () => ['admin', 'notifications', 'exceptions'],
  templates: (params) => ['admin', 'notifications', 'templates', params],
  catalogue: () => ['admin', 'notifications', 'catalogue'],
};

async function fetchPage(url, params) {
  const response = await apiClient.get(url, { params });
  return {
    items: response.data?.data ?? [],
    pagination: response.data?.meta?.pagination ?? null,
  };
}

/* ========================================================================== *
 * Delivery monitoring
 * ========================================================================== */

const STATUS_FILTERS = [
  { value: '', label: 'All deliveries' },
  { value: 'PENDING', label: 'Queued' },
  { value: 'RETRYING', label: 'Retrying' },
  { value: 'SENT', label: 'Sent' },
  { value: 'PERMANENTLY_FAILED', label: 'Failed' },
  { value: 'UNKNOWN', label: 'Needs checking' },
  { value: 'SKIPPED', label: 'Not sent' },
];

export function AdminNotificationDeliveries() {
  useDocumentTitle('Notification delivery');

  const { hasPermission } = useAuth();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);

  const canManage = hasPermission(PERMISSIONS.NOTIFICATION_MANAGE);

  const exceptions = useQuery({
    queryKey: adminKeys.exceptions(),
    queryFn: () => api.get(ENDPOINTS.admin.deliveryExceptions),
    staleTime: 15_000,
  });

  const params = { page, limit: 20, ...(status && { status }) };
  const deliveries = useQuery({
    queryKey: adminKeys.deliveries(params),
    queryFn: () => fetchPage(ENDPOINTS.admin.deliveries, params),
  });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: adminKeys.all });

  const retry = useMutation({
    mutationFn: ({ deliveryId }) => api.post(ENDPOINTS.admin.retryDelivery(deliveryId), {}),
    retry: 0,
    onSuccess: invalidate,
  });

  const processDue = useMutation({
    mutationFn: () => api.post(ENDPOINTS.admin.processDeliveries, { limit: 200 }),
    retry: 0,
    onSuccess: invalidate,
  });

  return (
    <Container className="flex flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Notification delivery</h1>
          <p className="mt-1 text-sm text-muted">
            Why a message did or did not reach somebody. In-app notifications always arrive; this is
            about email.
          </p>
        </div>
        {canManage && (
          <Button
            variant="secondary"
            isLoading={processDue.isPending}
            onClick={() => processDue.mutate()}
          >
            Send what is due
          </Button>
        )}
      </header>

      {/*
        An operator should learn that email is unwired from a dashboard, not
        from a customer complaint.
      */}
      {exceptions.data && !exceptions.data.emailConfigured && (
        <Alert tone="danger" title="Email is not configured">
          No sender identity or provider is set, so email deliveries are being recorded as
          &quot;not sent&quot; rather than attempted. In-app notifications are unaffected.
        </Alert>
      )}

      {exceptions.data && exceptions.data.total > 0 && (
        <Alert tone="warning" title={`${exceptions.data.total} deliver(ies) need attention`}>
          <ul className="mt-1 text-sm">
            {exceptions.data.unknown.length > 0 && (
              <li>{exceptions.data.unknown.length} with an unknown outcome — the provider never said.</li>
            )}
            {exceptions.data.permanentlyFailed.length > 0 && (
              <li>{exceptions.data.permanentlyFailed.length} permanently failed.</li>
            )}
            {exceptions.data.stuck.length > 0 && (
              <li>{exceptions.data.stuck.length} stuck — a worker did not finish.</li>
            )}
          </ul>
        </Alert>
      )}

      {exceptions.data?.healthy && (
        <Alert tone="success" title="Everything is delivering">
          No failures, nothing unknown, nothing stuck.
        </Alert>
      )}

      {/*
        A failed health check must not read as health. With only the `data`
        branches above, an exceptions call that 500s rendered NOTHING — and a
        page with no warning on it looks exactly like a platform with no
        problems, which is the one conclusion an operator must not draw here.
      */}
      {exceptions.isError && (
        <Alert tone="danger" title="Could not check delivery health">
          {exceptions.error.message}
          <Button
            variant="secondary"
            size="sm"
            className="mt-2"
            onClick={() => exceptions.refetch()}
            isLoading={exceptions.isFetching}
          >
            Try again
          </Button>
        </Alert>
      )}

      {retry.isError && <Alert tone="danger">{retry.error.message}</Alert>}

      <Select
        label="Filter by status"
        value={status}
        onChange={(event) => {
          setStatus(event.target.value);
          setPage(1);
        }}
        options={STATUS_FILTERS}
        containerClassName="max-w-xs"
      />

      {deliveries.isPending && <Spinner size="sm" />}

      {/* "The list could not be loaded" is not the same as "there is nothing". */}
      {deliveries.isError && (
        <Alert tone="danger" title="Could not load deliveries">
          {deliveries.error.message}
          <Button
            variant="secondary"
            size="sm"
            className="mt-2"
            onClick={() => deliveries.refetch()}
            isLoading={deliveries.isFetching}
          >
            Try again
          </Button>
        </Alert>
      )}

      {deliveries.data?.items.length === 0 && (
        <EmptyState
          title="No deliveries"
          description="Email deliveries appear here as notifications are created."
        />
      )}

      {deliveries.data?.items.map((delivery) => (
        <Card key={delivery.id}>
          <Card.Body className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={DELIVERY_TONES[delivery.status] ?? 'neutral'}>
                  {deliveryLabel(delivery.status)}
                </Badge>
                <span className="text-sm text-ink">{delivery.channel}</span>
                {/* Masked by the server. Recognisable, not readable. */}
                <span className="font-mono text-xs text-muted">{delivery.destination}</span>
              </div>
              <p className="mt-1 text-xs text-muted">
                {delivery.attempts} attempt{delivery.attempts === 1 ? '' : 's'} ·{' '}
                {relativeTime(delivery.createdAt)}
                {delivery.provider && ` · via ${delivery.provider}`}
                {delivery.providerReference && ` · ${delivery.providerReference}`}
              </p>
              {delivery.failureReason && (
                <p className="mt-1 text-xs text-danger">{delivery.failureReason}</p>
              )}
              {delivery.status === 'UNKNOWN' && (
                <p className="mt-1 text-xs text-muted">
                  The provider did not confirm. It may have been delivered — retrying could send it
                  twice.
                </p>
              )}
            </div>

            {/*
              Retry is offered only where it is meaningful. A SENT delivery has
              nothing to retry, and the server refuses — the button does not
              tempt anybody into finding that out.
            */}
            {canManage && delivery.status !== 'SENT' && delivery.status !== 'PROCESSING' && (
              <Button
                variant="secondary"
                size="sm"
                isLoading={retry.isPending}
                onClick={() => retry.mutate({ deliveryId: delivery.id })}
              >
                Try again
              </Button>
            )}
          </Card.Body>
        </Card>
      ))}

      {deliveries.data?.pagination && deliveries.data.pagination.totalPages > 1 && (
        <div className="flex items-center justify-between text-sm text-muted">
          <Button
            variant="secondary"
            size="sm"
            disabled={!deliveries.data.pagination.hasPrevPage}
            onClick={() => setPage(page - 1)}
          >
            Previous
          </Button>
          <span>
            Page {deliveries.data.pagination.page} of {deliveries.data.pagination.totalPages}
          </span>
          <Button
            variant="secondary"
            size="sm"
            disabled={!deliveries.data.pagination.hasNextPage}
            onClick={() => setPage(page + 1)}
          >
            Next
          </Button>
        </div>
      )}
    </Container>
  );
}

/* ========================================================================== *
 * Templates
 * ========================================================================== */

/**
 * The template editor.
 *
 * Publishing creates a NEW VERSION and never edits one — so the dialog says
 * "Publish", not "Save". That wording matters: an administrator who believes
 * they are editing will be surprised that old notifications did not change,
 * and one who knows they are publishing will not.
 *
 * The variable list for the chosen type is shown beside the fields, because the
 * allowlist is enforced on save and an administrator guessing at names would
 * otherwise find out by being refused.
 */
function TemplateEditor({ catalogue, template, onClose }) {
  const queryClient = useQueryClient();
  const [type, setType] = useState(template?.type ?? catalogue[0]?.type ?? '');
  const [channel, setChannel] = useState(template?.channel ?? 'IN_APP');
  const [subject, setSubject] = useState(template?.subject ?? '');
  const [title, setTitle] = useState(template?.title ?? '');
  const [body, setBody] = useState(template?.body ?? '');
  const [preview, setPreview] = useState(null);

  const definition = catalogue.find((entry) => entry.type === type);

  const publish = useMutation({
    mutationFn: (payload) => api.post(ENDPOINTS.admin.templates, payload),
    retry: 0,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: adminKeys.all });
      onClose();
    },
  });

  const runPreview = useMutation({
    mutationFn: (payload) => api.post(ENDPOINTS.admin.previewTemplate, payload),
    retry: 0,
    onSuccess: (data) => setPreview(data.preview),
  });

  const payload = {
    type,
    channel,
    ...(channel === 'EMAIL' && subject.trim() && { subject: subject.trim() }),
    title: title.trim(),
    body: body.trim(),
  };

  const ready = type && title.trim().length > 0 && body.trim().length > 0;

  return (
    <Modal
      open
      onClose={onClose}
      title="Publish a template version"
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="secondary"
            disabled={!ready}
            isLoading={runPreview.isPending}
            onClick={() =>
              runPreview.mutate({
                ...payload,
                // Sample values, filtered to the allowlist by the server.
                data: Object.fromEntries(
                  (definition?.variables ?? []).map((name) => [name, `«${name}»`]),
                ),
              })
            }
          >
            Preview
          </Button>
          <Button disabled={!ready} isLoading={publish.isPending} onClick={() => publish.mutate(payload)}>
            Publish
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Alert tone="warning">
          Publishing creates a new version. Notifications already sent keep the wording they were
          sent with — this only affects what goes out from now on.
        </Alert>

        <div className="grid gap-3 sm:grid-cols-2">
          <Select
            label="Notification"
            value={type}
            onChange={(event) => setType(event.target.value)}
            options={catalogue.map((entry) => ({ value: entry.type, label: entry.type }))}
          />
          <Select
            label="Channel"
            value={channel}
            onChange={(event) => setChannel(event.target.value)}
            options={(definition?.channels ?? ['IN_APP']).map((value) => ({
              value,
              label: value === 'IN_APP' ? 'In app' : 'Email',
            }))}
          />
        </div>

        {/* The allowlist, shown rather than discovered by being refused. */}
        {definition && (
          <div className="rounded-xl bg-surface-muted p-4">
            <p className="text-xs font-medium text-ink">Available variables</p>
            <p className="mt-1 font-mono text-xs text-muted">
              {(definition.variables ?? []).map((name) => `{{${name}}}`).join('  ') || 'none'}
            </p>
            <p className="mt-2 text-xs text-muted">
              Only these can be used. There is no other template syntax — no conditionals, no loops,
              no code. Values are escaped automatically.
            </p>
          </div>
        )}

        {channel === 'EMAIL' && (
          <Input label="Subject" value={subject} onChange={(event) => setSubject(event.target.value)} />
        )}

        <Input label="Title" value={title} onChange={(event) => setTitle(event.target.value)} />

        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-ink">Body</span>
          <textarea
            className="min-h-28 rounded-xl border border-border-strong bg-surface px-3.5 py-2.5 text-sm text-ink transition-[border-color,box-shadow] hover:border-ink/30 focus:border-brand-600 focus:outline-none focus:ring-4 focus:ring-brand-600/15"
            value={body}
            onChange={(event) => setBody(event.target.value)}
          />
        </label>

        {preview && (
          <div className="rounded-xl border border-border-subtle p-4">
            <p className="text-xs font-medium text-muted">Preview</p>
            {preview.subject && <p className="mt-1 text-sm text-ink">Subject: {preview.subject}</p>}
            <p className="mt-1 font-medium text-ink">{preview.title}</p>
            <p className="mt-1 text-sm text-muted">{preview.body}</p>
          </div>
        )}

        {(publish.isError || runPreview.isError) && (
          <Alert tone="danger">{(publish.error ?? runPreview.error).message}</Alert>
        )}
      </div>
    </Modal>
  );
}

export function AdminNotificationTemplates() {
  useDocumentTitle('Notification templates');

  const { hasPermission } = useAuth();
  const [editing, setEditing] = useState(false);

  const canManage = hasPermission(PERMISSIONS.NOTIFICATION_TEMPLATE_MANAGE);

  const catalogue = useQuery({
    queryKey: adminKeys.catalogue(),
    queryFn: () => api.get(ENDPOINTS.admin.templateCatalogue),
    enabled: canManage,
  });

  const templates = useQuery({
    queryKey: adminKeys.templates({ page: 1, limit: 50 }),
    queryFn: () => fetchPage(ENDPOINTS.admin.templates, { page: 1, limit: 50, activeOnly: false }),
    enabled: canManage,
  });

  if (!canManage) {
    return (
      <Container>
        <Alert tone="danger" title="Not available">
          You do not have permission to manage notification templates.
        </Alert>
      </Container>
    );
  }

  return (
    <Container className="flex flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Notification templates</h1>
          <p className="mt-1 text-sm text-muted">
            The wording that goes out under the platform&apos;s name. Every change is a new version;
            nothing already sent is rewritten.
          </p>
        </div>
        <Button onClick={() => setEditing(true)}>Publish a version</Button>
      </header>

      {(catalogue.isPending || templates.isPending) && <Spinner size="sm" />}

      {/*
        Silence here would be read as "nothing has been published", which is a
        statement about the platform's wording. A page that could not ask must
        say so rather than imply the defaults are in use.
      */}
      {(templates.isError || catalogue.isError) && (
        <Alert tone="danger" title="Could not load the published templates">
          {(templates.error ?? catalogue.error).message}
          <Button
            variant="secondary"
            size="sm"
            className="mt-2"
            onClick={() => {
              if (templates.isError) templates.refetch();
              if (catalogue.isError) catalogue.refetch();
            }}
            isLoading={templates.isFetching || catalogue.isFetching}
          >
            Try again
          </Button>
        </Alert>
      )}

      {templates.data?.items.length === 0 && (
        <EmptyState
          title="Using the built-in wording"
          description="No custom templates have been published. The platform's default text is being used, so notifications work out of the box."
        />
      )}

      {templates.data?.items.map((template) => (
        <Card key={template.id}>
          <Card.Body className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-ink">{template.type}</span>
                <Badge tone="neutral">{template.channel === 'IN_APP' ? 'In app' : 'Email'}</Badge>
                <Badge tone={template.active ? 'success' : 'neutral'}>
                  v{template.version}
                  {template.active ? ' · live' : ' · superseded'}
                </Badge>
              </div>
              <p className="mt-1 text-sm text-ink">{template.title}</p>
              <p className="mt-1 text-sm text-muted">{template.body}</p>
              <p className="mt-1 font-mono text-xs text-muted">
                {template.variables.map((name) => `{{${name}}}`).join(' ')}
              </p>
            </div>
          </Card.Body>
        </Card>
      ))}

      <p className="text-xs text-muted">
        Templates cannot be edited or deleted — only superseded. A notification records the version
        it was rendered from, so correcting wording today never changes what somebody was told last
        month.
      </p>

      {editing && catalogue.data && (
        <TemplateEditor catalogue={catalogue.data.catalogue} onClose={() => setEditing(false)} />
      )}
    </Container>
  );
}

export default AdminNotificationDeliveries;
