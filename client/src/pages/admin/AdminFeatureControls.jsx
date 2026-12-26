import { useState } from 'react';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { Spinner } from '@/components/ui/Spinner';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';
import { useAdminFeatures, useSetFeature } from '@/features/admin/useAdmin';

/**
 * ==========================================================================
 *  FEATURE CONTROLS (SaaS S2): Admin -> Platform -> Feature controls
 * ==========================================================================
 *
 * Each platform feature switch with what it does, what OFF means, and its
 * state now. Reading needs PLATFORM_SETTINGS_READ; changing needs
 * PLATFORM_FEATURES_MANAGE. The server enforces both, and enforces what each
 * switch does: this page only shows and changes the value.
 *
 * Every change is confirmed first, because turning Sponsor Ads off removes
 * every paid placement from the storefront at once. The result shown is the
 * server's answer, never an optimistic guess.
 *
 * A feature that is not built yet shows as OFF with "Not available yet", and
 * cannot be switched on (the server refuses it too).
 *
 * The mobile console has the same screen (`mobile/app/admin/features.tsx`).
 */

function FeatureRow({ feature, canManage, busy, onAsk }) {
  const locked = !feature.available && !feature.enabled;

  return (
    <li className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold text-ink">{feature.label}</h3>
          <Badge tone={feature.enabled ? 'success' : 'neutral'} data-testid={`feature-state-${feature.key}`}>
            {feature.enabled ? 'ON' : 'OFF'}
          </Badge>
          {!feature.available && <Badge tone="warning">Not available yet</Badge>}
        </div>
        <p className="mt-1 text-[0.8125rem] leading-relaxed text-muted">{feature.description}</p>
        <p className="mt-1 text-[0.8125rem] leading-relaxed text-muted">
          <span className="font-medium text-ink">When off: </span>
          {feature.offMeans}
        </p>
      </div>

      {canManage && (
        <Button
          size="sm"
          variant={feature.enabled ? 'secondary' : 'primary'}
          className="shrink-0"
          disabled={busy || locked}
          onClick={() => onAsk(feature)}
          data-testid={`feature-toggle-${feature.key}`}
        >
          {feature.enabled ? 'Turn off' : 'Turn on'}
        </Button>
      )}
    </li>
  );
}

export function AdminFeatureControls() {
  useDocumentTitle('Feature controls');

  const { hasPermission } = useAuth();
  const canManage = hasPermission(PERMISSIONS.PLATFORM_FEATURES_MANAGE);
  const { data: features, isPending, isError, error } = useAdminFeatures();
  const setFeature = useSetFeature();

  const [asking, setAsking] = useState(null);
  const [result, setResult] = useState(null);

  const confirm = () => {
    if (!asking) return;
    const target = { key: asking.key, label: asking.label, enabled: !asking.enabled };
    setResult(null);
    setFeature.mutate(
      { key: target.key, enabled: target.enabled },
      {
        onSuccess: () => setResult(target),
        onSettled: () => setAsking(null),
      },
    );
  };

  if (isPending) {
    return (
      <Container>
        <div className="flex items-center gap-2 py-12 text-sm text-muted">
          <Spinner size="sm" /> Loading feature controls…
        </div>
      </Container>
    );
  }

  if (isError) {
    return (
      <Container>
        <Alert tone="danger" title="Could not load feature controls">
          {error.message}
        </Alert>
      </Container>
    );
  }

  const turningOff = asking?.enabled === true;

  return (
    <Container className="flex flex-col gap-6">
      <PageHeader
        title="Feature controls"
        description="Turn platform features on or off. Turning a feature off never deletes its data."
      />

      {result && (
        <Alert tone="success" title="Saved" data-testid="feature-saved">
          {result.label} is now {result.enabled ? 'ON' : 'OFF'}, for everyone, from now.
        </Alert>
      )}

      {setFeature.isError && (
        <Alert tone="danger" title="Not changed" data-testid="feature-error">
          {setFeature.error.message}
        </Alert>
      )}

      {!canManage && (
        <Alert tone="info" title="Read only">
          You can see these switches but not change them. That needs the feature management
          permission.
        </Alert>
      )}

      <Card>
        <Card.Header
          title="Features"
          description="Payments, refunds, settlement, payouts and order fulfilment are not switchable here, on purpose."
        />
        <Card.Body>
          <ul className="divide-y divide-border-subtle" aria-label="Feature switches">
            {features.map((feature) => (
              <FeatureRow
                key={feature.key}
                feature={feature}
                canManage={canManage}
                busy={setFeature.isPending}
                onAsk={setAsking}
              />
            ))}
          </ul>
        </Card.Body>
      </Card>

      <Modal
        open={Boolean(asking)}
        onClose={() => setAsking(null)}
        title={asking ? `Turn ${asking.label} ${turningOff ? 'off' : 'on'}?` : ''}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setAsking(null)}>
              Cancel
            </Button>
            <Button
              variant={turningOff ? 'danger' : 'primary'}
              onClick={confirm}
              isLoading={setFeature.isPending}
              data-testid="feature-confirm"
            >
              {turningOff ? 'Yes, turn it off' : 'Yes, turn it on'}
            </Button>
          </>
        }
      >
        {asking && (
          <p className="text-sm text-muted">
            {turningOff ? asking.offMeans : asking.description} This takes effect for everyone
            straight away and is recorded in the audit log.
          </p>
        )}
      </Modal>
    </Container>
  );
}

export default AdminFeatureControls;
