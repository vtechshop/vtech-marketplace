import { useEffect, useRef, useState } from 'react';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { ToggleRow } from '@/components/ui/Checkbox';
import { PageHeader } from '@/components/ui/PageHeader';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { Spinner } from '@/components/ui/Spinner';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney, fromMinor, toMinor } from '@/lib/money';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';
import { useAdminSettings, useUpdateSettings } from '@/features/admin/useAdmin';
import { LIMITS, checkEmail } from '@/lib/fieldRules';

/**
 * ==========================================================================
 *  PLATFORM SETTINGS
 * ==========================================================================
 *
 * WHAT IS NOT ON THIS PAGE
 * ------------------------
 * No database connection string, no JWT secret, no payment webhook secret, no
 * Cloudinary key, no ad-placement secret. Not because the fields were left for
 * later — because a credential that can be edited from a browser is a
 * credential that anybody who reaches an admin session owns. Those live in the
 * environment and change by deploy.
 *
 * If somebody asks where to put an API key, the answer is `server/.env`, and
 * this page is deliberately unable to accept one.
 *
 * MAINTENANCE MODE IS REAL, NOT A BANNER
 * --------------------------------------
 * Turning it on returns 503 to every write across the whole API — a browser
 * banner would stop nobody with curl. Reads, sign-in and the admin console stay
 * open so the platform can be fixed and the switch turned back off. The toggle
 * asks for confirmation because its effect is an outage.
 */

/**
 * The form, mounted only once the server's values are in hand.
 *
 * State is INITIALISED FROM PROPS rather than seeded by an effect. An effect
 * that calls setState runs after a render that showed empty fields, so the
 * operator sees the form flash blank and then fill — and the same effect
 * silently discards whatever they had typed if the query refetches mid-edit.
 * The parent gives this component a `key` derived from the saved record, so a
 * successful save remounts it with the stored values and nothing else does.
 */
function SettingsForm({ settings, canEdit, canApproveProducts }) {
  const update = useUpdateSettings();
  // AI auto-approval delegates a product decision, so changing it needs both
  // permissions — the server checks the same, this only mirrors it.
  const autoApprove = settings.aiAutoApprove ?? { enabled: false, enabledAt: null, allowedByDeployment: false };
  const canEditAutoApprove = canEdit && canApproveProducts && (autoApprove.allowedByDeployment || autoApprove.enabled);

  const [platformName, setPlatformName] = useState(settings.platformName ?? '');
  const [supportEmail, setSupportEmail] = useState(settings.supportEmail ?? '');
  const [maintenanceMessage, setMaintenanceMessage] = useState(
    settings.maintenance?.message ?? '',
  );
  const [confirmingMaintenance, setConfirmingMaintenance] = useState(false);
  // Cash on delivery ceiling, as typed, in rupees. Empty means no ceiling.
  const [codMax, setCodMax] = useState(fromMinor(settings.cod?.maxOrderAmount ?? null));

  const maintenanceOn = settings.maintenance?.enabled ?? false;

  /** Has anything in the General card actually been edited? */
  const dirty =
    platformName !== (settings.platformName ?? '') ||
    supportEmail !== (settings.supportEmail ?? '');

  // The server's email rule (lib/fieldRules.js), checked only once it is edited.
  const supportEmailChanged = supportEmail !== (settings.supportEmail ?? '');
  const supportEmailProblem = supportEmailChanged
    ? checkEmail(supportEmail, { label: 'Support email', required: false }).error
    : null;

  const saveGeneral = () =>
    update.mutate({
      platformName,
      ...(supportEmailChanged && {
        supportEmail: checkEmail(supportEmail, { required: false }).value,
      }),
    });

  const toggleMaintenance = () => {
    update.mutate({
      maintenance: {
        enabled: !maintenanceOn,
        ...(maintenanceMessage.trim() && { message: maintenanceMessage.trim() }),
      },
    });
    setConfirmingMaintenance(false);
  };

  const setLimit = (key, value) => update.mutate({ limits: { [key]: value } });

  const codEnabled = settings.cod?.enabled ?? false;
  const codMaxTyped = codMax.trim();
  const codMaxMinor = codMaxTyped === '' ? null : toMinor(codMaxTyped);
  /** A typed ceiling that is not a positive amount of money is explained, not sent. */
  const codMaxProblem =
    codMaxTyped !== '' && (codMaxMinor === null || codMaxMinor <= 0)
      ? 'Enter an amount in rupees, like 5000 or 4999.50 — or leave it empty for no maximum.'
      : null;
  const codMaxDirty = codMaxMinor !== (settings.cod?.maxOrderAmount ?? null);
  const saveCodMax = () => update.mutate({ cod: { maxOrderAmount: codMaxMinor } });

  return (
    <>
      {maintenanceOn && (
        <Alert tone="danger" title="Maintenance mode is ON">
          Every write across the API is returning 503. Reads, sign-in and this console still work.
        </Alert>
      )}

      {update.isError && <Alert tone="danger">{update.error.message}</Alert>}

      <Card>
        <Card.Header
          title="General"
          description="How the platform introduces itself to customers."
        />
        <Card.Body className="grid gap-4 sm:max-w-xl">
          <Input
            label="Platform name"
            value={platformName}
            onChange={(event) => setPlatformName(event.target.value)}
            disabled={!canEdit}
            hint="Used in the browser tab, in emails, and anywhere the platform is named."
          />
          <Input
            label="Support email"
            type="email"
            value={supportEmail}
            onChange={(event) => setSupportEmail(event.target.value)}
            disabled={!canEdit}
            maxLength={LIMITS.email.max}
            error={supportEmailProblem ?? undefined}
            hint="Shown to customers who need to reach a human."
          />
        </Card.Body>
        {canEdit && (
          <Card.Footer className="flex items-center justify-end gap-3">
            {/*
              Disabled until something actually changed. A Save that is always
              live invites a click that writes the same values back and looks,
              from the outside, exactly like a click that did nothing.

              Success feedback is raised by the PAGE, not here: a save remounts
              this form with the stored values (see the `key` below), which
              would take any "Saved" state in this component with it.
            */}
            <Button onClick={saveGeneral} isLoading={update.isPending} disabled={!dirty || Boolean(supportEmailProblem)}>
              Save
            </Button>
          </Card.Footer>
        )}
      </Card>

      <Card>
        <Card.Header
          title="Registration"
          description="Who may apply to join the platform. Each switch saves as you change it."
        />
        <Card.Body className="divide-y divide-border-subtle py-1">
          <ToggleRow
            label="Seller registration open"
            description="When closed, new sellers cannot apply. Existing sellers are unaffected."
            checked={settings.limits?.sellerRegistrationOpen ?? true}
            disabled={!canEdit || update.isPending}
            onChange={(event) => setLimit('sellerRegistrationOpen', event.target.checked)}
          />

          <ToggleRow
            label="Affiliate registration open"
            description="When open, “Affiliate” can be chosen on the Create Account page. When closed, it shows that registration is currently unavailable. Existing affiliates are not affected."
            checked={settings.limits?.affiliateRegistrationOpen ?? false}
            disabled={!canEdit || update.isPending}
            onChange={(event) => setLimit('affiliateRegistrationOpen', event.target.checked)}
          />
        </Card.Body>
      </Card>

      {/*
        Cash on delivery. The switch saves as it changes, like Registration;
        the ceiling is typed, so it has a Save of its own. Both are enforced by
        the server on every order — this card only sets them.
      */}
      <Card>
        <Card.Header
          title="Cash on delivery"
          description="Let retail buyers pay the courier in cash. Online payments are unaffected."
        />
        <Card.Body className="flex flex-col gap-4">
          <div className="divide-y divide-border-subtle">
            <ToggleRow
              label="Cash on delivery available"
              description="When off, the option is not offered and any request for it is refused."
              checked={codEnabled}
              disabled={!canEdit || update.isPending}
              onChange={(event) => update.mutate({ cod: { enabled: event.target.checked } })}
            />
          </div>
          <div className="grid gap-4 sm:max-w-xl">
            <Input
              label="Maximum order value for cash on delivery (₹)"
              inputMode="decimal"
              value={codMax}
              onChange={(event) => setCodMax(event.target.value)}
              disabled={!canEdit}
              error={codMaxProblem}
              hint={
                settings.cod?.maxOrderAmount
                  ? `Now ${formatMoney(settings.cod.maxOrderAmount)}. Leave empty for no maximum.`
                  : 'No maximum is set. Leave empty to keep it that way.'
              }
            />
          </div>
        </Card.Body>
        {canEdit && (
          <Card.Footer className="flex items-center justify-end gap-3">
            <Button
              onClick={saveCodMax}
              isLoading={update.isPending}
              disabled={!codMaxDirty || Boolean(codMaxProblem)}
            >
              Save
            </Button>
          </Card.Footer>
        )}
      </Card>

      {/* Phase 3. Business buyer verification — off until the owner switches it on. */}
      <BusinessBuyerVerificationCard settings={settings} canEdit={canEdit} update={update} />

      {/*
        Product AI auto-approval (Phase 3.5). The server decides, by fixed
        checks on Gemini's review; this switch only allows it. Saves as it
        changes, like the switches above.
      */}
      <Card>
        <Card.Header
          title="AI auto-approval"
          description="Let the server approve and publish a submitted product by itself when its AI review passes every check. Off by default."
        />
        <Card.Body className="flex flex-col gap-3">
          {/*
            The state in words, not just the switch's position. "Not operating"
            is the one case a switch alone would hide: on here, but the
            deployment does not allow it, so the server approves nothing.
          */}
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-semibold text-ink">Status:</span>
            <span data-testid="ai-auto-approve-status">
              {!autoApprove.enabled ? (
                <Badge tone="neutral">OFF · Disabled</Badge>
              ) : autoApprove.allowedByDeployment ? (
                <Badge tone="success">ON · Enabled</Badge>
              ) : (
                <Badge tone="warning">ON · Not operating</Badge>
              )}
            </span>
          </div>
          <div className="divide-y divide-border-subtle">
            <ToggleRow
              label="Approve products automatically when the AI review passes every check"
              description="Applies only to reviews completed after you turn it on — it never approves listings already waiting. Anything that misses a check stays in the review queue for a person to decide."
              checked={autoApprove.enabled}
              disabled={!canEditAutoApprove || update.isPending}
              onChange={(event) => update.mutate({ aiAutoApprove: { enabled: event.target.checked } })}
            />
          </div>
          {autoApprove.enabled && autoApprove.enabledAt && (
            <p className="text-sm text-muted">
              On since {new Date(autoApprove.enabledAt).toLocaleString()}. Reviews completed before then are not approved automatically.
            </p>
          )}
          {!autoApprove.allowedByDeployment &&
            (autoApprove.enabled ? (
              <Alert tone="warning" title="Turned on, but not operating">
                The server&apos;s AI_AUTO_APPROVE_ALLOWED switch is off, so no product is approved automatically
                even though this setting is on. Every product waits for a person. You can still turn this off here.
              </Alert>
            ) : (
              <Alert tone="info" title="Not available in this deployment">
                The server&apos;s AI_AUTO_APPROVE_ALLOWED switch is off, so this cannot be turned on here.
              </Alert>
            ))}
          {canEdit && !canApproveProducts && (
            <p className="text-sm text-muted">Changing this also needs permission to approve products.</p>
          )}
        </Card.Body>
      </Card>

      {/*
        Laid out like the two cards above it: the explanation in the header,
        fields capped at the same width, the action at the right of the footer.
        This card had kept its explanation in the body, a full-width input and a
        left-aligned button — three differences from its neighbours on one page.
      */}
      <Card className={maintenanceOn ? 'border-danger' : undefined}>
        <Card.Header
          title="Maintenance mode"
          description="Blocks every write across the API and returns 503 with the message below. Reads, sign-in and the admin console stay open — otherwise nobody could turn it back off."
        />
        <Card.Body className="grid gap-4 sm:max-w-xl">
          <Input
            label="Message shown to customers"
            value={maintenanceMessage}
            onChange={(event) => setMaintenanceMessage(event.target.value)}
            disabled={!canEdit}
            placeholder="We are back shortly."
          />

          {maintenanceOn && settings.maintenance?.enabledAt && (
            <p className="text-xs text-muted">
              Enabled {new Date(settings.maintenance.enabledAt).toLocaleString()}.
            </p>
          )}
        </Card.Body>
        {canEdit && (
          <Card.Footer className="flex items-center justify-end gap-3">
            <Button
              variant={maintenanceOn ? 'secondary' : 'danger'}
              onClick={() => (maintenanceOn ? toggleMaintenance() : setConfirmingMaintenance(true))}
              isLoading={update.isPending}
            >
              {maintenanceOn ? 'Turn maintenance off' : 'Turn maintenance on'}
            </Button>
          </Card.Footer>
        )}
      </Card>

      <p className="text-xs text-muted">
        Database credentials, signing secrets and API keys are read from the server environment and
        cannot be set here. That is deliberate: a secret editable from a browser is a secret anybody
        with an admin session controls.
      </p>

      <Modal
        open={confirmingMaintenance}
        onClose={() => setConfirmingMaintenance(false)}
        title="Take the platform down for maintenance?"
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmingMaintenance(false)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={toggleMaintenance} isLoading={update.isPending}>
              Yes, enable it
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted">
          Customers will not be able to place orders, pay, or change anything until you turn this
          off. They will still be able to browse and sign in.
        </p>
      </Modal>
    </>
  );
}

export function AdminSettings() {
  useDocumentTitle('Platform settings');

  const { hasPermission } = useAuth();
  const { data: settings, isPending, isError, error } = useAdminSettings();
  const canManage = hasPermission(PERMISSIONS.PLATFORM_SETTINGS_MANAGE);
  const canApproveProducts = hasPermission(PERMISSIONS.PRODUCT_APPROVE);

  /**
   * "Saved" comes from the record changing, not from a mutation's own state.
   *
   * A save invalidates the query, the refetch brings a new `updatedAt`, and
   * that new value remounts the form. Watching the record means the receipt
   * survives the remount and — more importantly — it is only shown once the
   * SERVER has confirmed, never merely because a request was sent.
   *
   * Hooks run before the loading and error returns below, because they must run
   * on every render of this component regardless of which branch it takes.
   */
  const savedAt = settings?.updatedAt ?? null;
  const knownSavedAt = useRef(savedAt);
  const [justSaved, setJustSaved] = useState(false);

  useEffect(() => {
    if (!savedAt) return undefined;
    if (knownSavedAt.current === null) {
      knownSavedAt.current = savedAt;
      return undefined;
    }
    if (savedAt === knownSavedAt.current) return undefined;

    knownSavedAt.current = savedAt;
    setJustSaved(true);
    const clear = setTimeout(() => setJustSaved(false), 5_000);
    return () => clearTimeout(clear);
  }, [savedAt]);

  if (isPending) {
    return (
      <Container>
        <div className="flex items-center gap-2 py-12 text-sm text-muted">
          <Spinner size="sm" /> Loading settings…
        </div>
      </Container>
    );
  }

  if (isError) {
    return (
      <Container>
        <Alert tone="danger" title="Could not load settings">
          {error.message}
        </Alert>
      </Container>
    );
  }

  return (
    <Container className="flex flex-col gap-6">
      <PageHeader
        title="Platform settings"
        description="Operational policy that changes without a deploy. Infrastructure credentials are not editable here by design."
      />

      {/*
        The save confirmation lives here because a successful save changes
        `updatedAt`, which remounts the form below — taking any state the form
        held with it. The remount IS the receipt, so it is what this watches.
      */}
      {justSaved && (
        <Alert tone="success" title="Settings saved">
          The change is live for everyone from now.
        </Alert>
      )}

      {!canManage && (
        <Alert tone="info" title="Read only">
          You can see these settings but not change them. That needs the
          platform-settings management permission.
        </Alert>
      )}

      <SettingsForm
        key={settings.updatedAt ?? 'settings'}
        settings={settings}
        canEdit={canManage}
        canApproveProducts={canApproveProducts}
      />
    </Container>
  );
}

export default AdminSettings;

/* ========================================================================== *
 * Phase 3 — business buyer verification
 * ========================================================================== */

const NUMBER_FIELDS = [
  {
    key: 'reapplyCooldownDays',
    label: 'Days before a rejected applicant may apply again',
    hint: 'Empty: no waiting period.',
    min: 0,
    max: 3650,
  },
  {
    key: 'maxApplicationsPerAccount',
    label: 'Most applications one account may make',
    hint: 'Empty: no limit.',
    min: 1,
    max: 100,
  },
  {
    key: 'documentRetentionDays',
    label: 'Days to keep documents of rejected or revoked applications',
    hint: 'Empty: kept until a period is decided. Files are removed only by the retention job, run by a person.',
    min: 30,
    max: 36500,
  },
];

function BusinessBuyerVerificationCard({ settings, canEdit, update }) {
  const block = settings.b2bVerification ?? {};
  const [values, setValues] = useState(() =>
    Object.fromEntries(NUMBER_FIELDS.map(({ key }) => [key, block[key] == null ? '' : String(block[key])])),
  );

  const parsed = Object.fromEntries(
    NUMBER_FIELDS.map(({ key, min, max }) => {
      const typed = values[key].trim();
      if (typed === '') return [key, { value: null, error: null }];
      const number = Number(typed);
      const ok = Number.isInteger(number) && number >= min && number <= max;
      return [key, { value: ok ? number : null, error: ok ? null : `A whole number from ${min} to ${max}` }];
    }),
  );
  const invalid = Object.values(parsed).some((entry) => entry.error);
  const dirty = NUMBER_FIELDS.some(({ key }) => parsed[key].value !== (block[key] ?? null));

  const save = () =>
    update.mutate({
      b2bVerification: Object.fromEntries(NUMBER_FIELDS.map(({ key }) => [key, parsed[key].value])),
    });

  return (
    <Card>
      <Card.Header
        title="Business buyer verification"
        description="When on, wholesale buying needs an administrator-approved application with PAN card and GST certificate."
      />
      <Card.Body className="flex flex-col gap-4">
        <Alert tone="warning" title="Before turning this on">
          Run migration 031 and review the notice to existing business buyers first. While off, business buyers work
          exactly as before.
        </Alert>
        <div className="divide-y divide-border-subtle">
          <ToggleRow
            label="Verification required"
            description="New business buyers apply with documents; existing ones are reviewed. Retail shopping is not affected."
            checked={block.enforced ?? false}
            disabled={!canEdit || update.isPending}
            onChange={(event) => update.mutate({ b2bVerification: { enforced: event.target.checked } })}
          />
          <ToggleRow
            label="Accept masked Aadhaar"
            description="Optional extra proof, only as a masked copy (last 4 digits). Never required."
            checked={block.acceptMaskedAadhaar ?? false}
            disabled={!canEdit || update.isPending}
            onChange={(event) => update.mutate({ b2bVerification: { acceptMaskedAadhaar: event.target.checked } })}
          />
        </div>
        <p className="text-sm text-muted">
          Required documents: PAN card and GST registration certificate (always).
        </p>
        <div className="grid gap-4 sm:max-w-xl">
          {NUMBER_FIELDS.map((field) => (
            <Input
              key={field.key}
              label={field.label}
              inputMode="numeric"
              value={values[field.key]}
              onChange={(event) => setValues((prev) => ({ ...prev, [field.key]: event.target.value }))}
              disabled={!canEdit}
              error={parsed[field.key].error}
              hint={field.hint}
            />
          ))}
        </div>
      </Card.Body>
      {canEdit && (
        <Card.Footer className="flex items-center justify-end gap-3">
          <Button onClick={save} isLoading={update.isPending} disabled={!dirty || invalid}>
            Save
          </Button>
        </Card.Footer>
      )}
    </Card>
  );
}
