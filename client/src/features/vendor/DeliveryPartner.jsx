import { useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Alert } from '@/components/ui/Alert';
import { Input, Select } from '@/components/ui/Input';
import { Spinner } from '@/components/ui/Spinner';
import {
  useDeliveryPartner,
  useSaveDeliveryPartner,
  useTestDeliveryPartner,
  PARTNER_STATUS_LABEL,
  PARTNER_STATUS_TONE,
} from '@/features/vendor/useDeliveryPartner';

/**
 * The seller's delivery partner, set once for the whole account from the main
 * Orders page and used for every retail and wholesale order. It is never set
 * per order, and this component is not rendered on an order's own page.
 */

/** Top-right of the Orders page: "+ Add Delivery Partner", or the partner and "Manage". */
export function DeliveryPartnerAction({ onOpen }) {
  const { data, isPending } = useDeliveryPartner();
  const config = data?.config;

  if (isPending) return <Spinner size="sm" />;

  if (!config) {
    return (
      <Button onClick={onOpen} data-testid="add-delivery-partner">
        + Add Delivery Partner
      </Button>
    );
  }

  return (
    <div
      className="flex flex-wrap items-center gap-2 rounded-full border border-border-subtle bg-surface py-1 pl-4 pr-1 shadow-soft"
      data-testid="delivery-partner-summary"
    >
      <span className="text-sm text-ink">
        Delivery Partner: <span className="font-semibold">{config.providerLabel}</span>
      </span>
      <Badge tone={PARTNER_STATUS_TONE[config.status]}>{PARTNER_STATUS_LABEL[config.status]}</Badge>
      <Button variant="secondary" size="sm" onClick={onOpen}>
        Manage
      </Button>
    </div>
  );
}

export function DeliveryPartnerDialog({ open, onClose }) {
  const { data, isPending } = useDeliveryPartner();

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Delivery partner"
      description="One delivery partner for your whole shop. It is used for every retail and wholesale order you ship."
      size="md"
    >
      {isPending || !data ? (
        <div className="flex items-center gap-2 py-6 text-sm text-muted">
          <Spinner size="sm" /> Loading…
        </div>
      ) : (
        // Remounted on every open, so the form starts from what is saved.
        open && <DeliveryPartnerForm providers={data.providers} config={data.config} onClose={onClose} />
      )}
    </Modal>
  );
}

function initialValues(provider, config) {
  return provider && config?.provider === provider ? { ...config.settings } : {};
}

function DeliveryPartnerForm({ providers, config, onClose }) {
  const save = useSaveDeliveryPartner();
  const test = useTestDeliveryPartner();

  const [provider, setProvider] = useState(config?.provider ?? '');
  const [values, setValues] = useState(() => initialValues(config?.provider, config));
  const [dirty, setDirty] = useState(false);

  const partner = providers.find((item) => item.code === provider);
  const isSaved = config && config.provider === provider;
  const fieldErrors = save.error?.fieldErrors ?? {};

  const choose = (code) => {
    setProvider(code);
    setValues(initialValues(code, config));
    setDirty(true);
    save.reset();
    test.reset();
  };

  const change = (key, value) => {
    setValues((current) => ({ ...current, [key]: value }));
    setDirty(true);
  };

  const submit = async (event) => {
    event.preventDefault();
    if (!partner) return;
    const credentials = Object.fromEntries(
      partner.fields.map((field) => [field.key, String(values[field.key] ?? '').trim()]),
    );
    test.reset();
    await save.mutateAsync({ provider, credentials }).then(
      () => {
        // Secrets are not kept in the browser once saved: only the plain fields stay filled in.
        setValues(
          Object.fromEntries(
            partner.fields.filter((field) => !field.secret).map((field) => [field.key, credentials[field.key]]),
          ),
        );
        setDirty(false);
      },
      () => {},
    );
  };

  const status = isSaved ? config.status : null;

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" data-testid="delivery-partner-form">
      {status && (
        <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="delivery-partner-status">
          <span className="text-muted">Status:</span>
          <Badge tone={PARTNER_STATUS_TONE[status]}>{PARTNER_STATUS_LABEL[status]}</Badge>
          {config.lastTestedAt && (
            <span className="text-xs text-muted">
              last tested {new Date(config.lastTestedAt).toLocaleString()}
            </span>
          )}
        </div>
      )}
      {status === 'FAILED' && config.lastTestMessage && (
        <Alert tone="danger">{config.lastTestMessage}</Alert>
      )}
      {test.isSuccess && test.data.connected && (
        <Alert tone="success">Connected to {config.providerLabel}.</Alert>
      )}
      {test.isError && <Alert tone="danger">{test.error.message}</Alert>}
      {save.isError && <Alert tone="danger">{save.error.message}</Alert>}
      {save.isSuccess && !dirty && <Alert tone="success">Saved. Test the connection to start using it.</Alert>}

      <Select
        label="Delivery partner"
        value={provider}
        onChange={(event) => choose(event.target.value)}
        options={[
          { value: '', label: 'Choose a delivery partner' },
          ...providers.map((item) => ({ value: item.code, label: item.label })),
        ]}
      />

      {provider === 'SHIPROCKET' && (
        <p className="text-sm text-muted" data-testid="shiprocket-help">
          Use a Shiprocket <strong>API user</strong>, not your main login: in Shiprocket go to Settings → API →
          Add New API User (with a different email). The pickup location must be one already added in
          Shiprocket, typed exactly as it appears there — Test connection lists them.
        </p>
      )}

      {partner && !partner.available && (
        <p className="text-sm text-warning" data-testid="delivery-partner-unavailable">
          The {partner.label} integration is not available yet. You can save your details now, but
          shipments cannot be booked through {partner.label} until it is completed.
        </p>
      )}

      {partner?.fields.map((field) => {
        const stored = isSaved && config.secretsSet.includes(field.key);
        // Pickup locations the partner reported at the last test, offered as suggestions.
        const suggestions =
          field.key === 'pickupLocation' && isSaved ? config.availablePickupLocations ?? [] : [];
        const listId = suggestions.length > 0 ? `pickup-locations-${provider}` : undefined;
        return (
          <Input
            key={`${provider}-${field.key}`}
            label={field.label}
            type={field.secret ? 'password' : field.numeric ? 'number' : 'text'}
            inputMode={field.numeric ? 'decimal' : undefined}
            step={field.numeric ? 'any' : undefined}
            min={field.numeric ? '0' : undefined}
            list={listId}
            autoComplete={field.secret ? 'new-password' : 'off'}
            value={values[field.key] ?? ''}
            onChange={(event) => change(field.key, event.target.value)}
            placeholder={stored ? 'Saved — leave blank to keep' : undefined}
            hint={field.secret ? 'Stored encrypted. It is never shown again.' : undefined}
            error={fieldErrors[`credentials.${field.key}`]}
          />
        );
      })}
      {provider && isSaved && (config.availablePickupLocations ?? []).length > 0 && (
        <datalist id={`pickup-locations-${provider}`}>
          {config.availablePickupLocations.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      )}
      {isSaved && (config.availablePickupLocations ?? []).length > 0 && (
        <p className="text-xs text-muted" data-testid="pickup-locations">
          Pickup locations in your {config.providerLabel} account:{' '}
          {config.availablePickupLocations.join(', ')}
        </p>
      )}

      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
        <Button
          variant="secondary"
          onClick={() => test.mutate()}
          isLoading={test.isPending}
          disabled={!isSaved || dirty || save.isPending}
          title={!isSaved || dirty ? 'Save first, then test the connection' : undefined}
        >
          Test connection
        </Button>
        <Button type="submit" isLoading={save.isPending} disabled={!partner || test.isPending}>
          Save
        </Button>
      </div>
    </form>
  );
}
