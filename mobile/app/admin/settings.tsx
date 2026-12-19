import React, { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { Stack } from 'expo-router';
import {
  AdminGate,
  AdminIntro,
  AdminScroll,
  QueryError,
  SkeletonRows,
  errorMessage,
  fieldError,
  formatDateTime,
} from '../../src/components/admin';
import { formatRate, fromMinor, toMinor } from '../../src/features/admin/core/money';
import { useAdminSettings, useUpdateSettings } from '../../src/features/admin/core/useAdminCore';
import type { PlatformSettings } from '../../src/features/admin/core/types';
import { PERMISSIONS, useCan } from '../../src/features/admin/permissions';
import { formatMoney } from '../../src/lib/money';
import { LIMITS, checkEmail } from '../../src/lib/fieldRules';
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
  SummaryRow,
  colors,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  PLATFORM SETTINGS — `pages/admin/AdminSettings.jsx`
 * ==========================================================================
 *
 * WHAT IS NOT ON THIS SCREEN. No database connection string, no signing
 * secret, no payment webhook secret, no storage key. Not because the fields
 * were left for later — because a credential that can be edited from a phone
 * is a credential that anybody who reaches an admin session owns. Those live
 * in the server environment and change by deploy, and the API has no field
 * through which this screen could send one.
 *
 * MAINTENANCE MODE IS REAL, NOT A BANNER. Turning it on returns 503 to every
 * write across the whole API. Reads, sign-in and the admin console stay open
 * so the platform can be fixed and the switch turned back off. Turning it on
 * asks for confirmation because its effect is an outage.
 *
 * READING AND CHANGING ARE DIFFERENT PERMISSIONS. `PLATFORM_SETTINGS_READ`
 * opens this screen; `PLATFORM_SETTINGS_MANAGE` is what the server requires of
 * every change, and without it the fields here are shown but not offered.
 *
 * SETTLEMENT TERMS ARE SHOWN, NOT EDITED. The settings response carries them
 * and the website's settings page has no control for them, so neither has
 * this one.
 */

/** A card's heading and the line under it. */
function CardHeading({ title, description }: { title: string; description: string }) {
  return (
    <View style={{ gap: 2 }}>
      <AppText variant="heading" accessibilityRole="header">
        {title}
      </AppText>
      <AppText variant="small" color={colors.muted}>
        {description}
      </AppText>
    </View>
  );
}

/**
 * The form, mounted only once the server's values are in hand.
 *
 * State is INITIALISED FROM PROPS. The parent gives this component a `key`
 * derived from the saved record, so a successful save remounts it with the
 * stored values and nothing else does — a background refetch never discards
 * what is being typed.
 *
 * Each card has its own mutation, so a refusal is shown in the card it belongs
 * to rather than at the top of a page the operator has scrolled past.
 */
function SettingsForm({
  settings,
  canEdit,
  canApproveProducts,
  onAttempt,
}: {
  settings: PlatformSettings;
  canEdit: boolean;
  /** AI auto-approval delegates a product decision: changing it also needs product:approve. */
  canApproveProducts: boolean;
  /** A save has been sent. Whatever the last one's receipt said is now stale. */
  onAttempt: () => void;
}) {
  const general = useUpdateSettings();
  const limits = useUpdateSettings();
  const cod = useUpdateSettings();
  const maintenance = useUpdateSettings();
  const aiAuto = useUpdateSettings();
  const buyers = useUpdateSettings();

  // AI auto-approval delegates a product decision, so changing it needs both
  // permissions — the server checks the same, this only mirrors it.
  const autoApprove = settings.aiAutoApprove ?? { enabled: false, enabledAt: null, allowedByDeployment: false };
  const canEditAutoApprove = canEdit && canApproveProducts && (autoApprove.allowedByDeployment || autoApprove.enabled);

  // The receipt at the top of the page is for the LAST save. The moment
  // another one is sent it is withdrawn, so a refusal is never shown under a
  // "Settings saved" that belongs to an earlier change.
  const saving =
    general.isPending || limits.isPending || cod.isPending || maintenance.isPending || aiAuto.isPending || buyers.isPending;
  useEffect(() => {
    if (saving) onAttempt();
  }, [saving, onAttempt]);

  const [platformName, setPlatformName] = useState(settings.platformName ?? '');
  const [supportEmail, setSupportEmail] = useState(settings.supportEmail ?? '');
  const [maintenanceMessage, setMaintenanceMessage] = useState(settings.maintenance?.message ?? '');
  const [confirmingMaintenance, setConfirmingMaintenance] = useState(false);
  // Cash on delivery ceiling, as typed, in rupees. Empty means no ceiling.
  const [codMax, setCodMax] = useState(fromMinor(settings.cod?.maxOrderAmount ?? null));

  const maintenanceOn = settings.maintenance?.enabled ?? false;

  /** Has anything in the General card actually been edited? */
  const dirty =
    platformName !== (settings.platformName ?? '') || supportEmail !== (settings.supportEmail ?? '');

  // The server's email rule (src/lib/fieldRules.js), checked only once it is edited.
  const supportEmailChanged = supportEmail !== (settings.supportEmail ?? '');
  const supportEmailProblem = supportEmailChanged
    ? checkEmail(supportEmail, { label: 'Support email', required: false }).error
    : null;

  const saveGeneral = () =>
    general.mutate({
      platformName,
      ...(supportEmailChanged ? { supportEmail: checkEmail(supportEmail, { required: false }).value as string | null } : {}),
    });

  const toggleMaintenance = () =>
    maintenance.mutate(
      {
        maintenance: {
          enabled: !maintenanceOn,
          ...(maintenanceMessage.trim() && { message: maintenanceMessage.trim() }),
        },
      },
      { onSettled: () => setConfirmingMaintenance(false) },
    );

  const codEnabled = settings.cod?.enabled ?? false;
  const codMaxTyped = codMax.trim();
  const codMaxMinor = codMaxTyped === '' ? null : toMinor(codMaxTyped);
  /** A typed ceiling that is not a positive amount of money is explained, not sent. */
  const codMaxProblem =
    codMaxTyped !== '' && (codMaxMinor === null || codMaxMinor <= 0)
      ? 'Enter an amount in rupees, like 5000 or 4999.50 — or leave it empty for no maximum.'
      : undefined;
  const codMaxDirty = codMaxMinor !== (settings.cod?.maxOrderAmount ?? null);

  const terms = settings.settlement;

  return (
    <>
      {maintenanceOn ? (
        <Alert tone="danger" title="Maintenance mode is ON" testID="admin-settings-maintenance-on">
          Every write across the API is returning 503. Reads, sign-in and this console still work.
        </Alert>
      ) : null}

      {/* ---------------------------------------------------------- general */}
      <Card style={{ gap: spacing.md }} testID="admin-settings-general">
        <CardHeading title="General" description="How the platform introduces itself to customers." />
        <View>
          <Input
            label="Platform name"
            value={platformName}
            onChangeText={setPlatformName}
            editable={canEdit}
            maxLength={120}
            hint="Used in the browser tab, in emails, and anywhere the platform is named."
            error={fieldError(general.error, 'platformName')}
            testID="admin-settings-platform-name"
          />
          <Input
            label="Support email"
            value={supportEmail}
            onChangeText={setSupportEmail}
            editable={canEdit}
            maxLength={LIMITS.email.max}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            hint="Shown to customers who need to reach a human."
            error={supportEmailProblem ?? fieldError(general.error, 'supportEmail')}
            testID="admin-settings-support-email"
          />
        </View>
        {general.isError && !fieldError(general.error, 'platformName', 'supportEmail') ? (
          <Alert tone="danger" testID="admin-settings-general-error">
            {errorMessage(general.error)}
          </Alert>
        ) : null}
        {canEdit ? (
          // Disabled until something actually changed: a Save that is always
          // live invites a tap that writes the same values back.
          <Button
            title="Save"
            loading={general.isPending}
            disabled={!dirty || Boolean(supportEmailProblem)}
            onPress={saveGeneral}
            testID="admin-settings-general-save"
          />
        ) : null}
      </Card>

      {/* ----------------------------------------------------- registration */}
      <Card style={{ gap: spacing.sm }} testID="admin-settings-registration">
        <CardHeading
          title="Registration"
          description="Who may apply to join the platform. Each switch saves as you change it."
        />
        <Checkbox
          label="Seller registration open"
          description="When closed, new sellers cannot apply. Existing sellers are unaffected."
          checked={settings.limits?.sellerRegistrationOpen ?? true}
          disabled={!canEdit || limits.isPending}
          onChange={(next) => limits.mutate({ limits: { sellerRegistrationOpen: next } })}
          testID="admin-settings-seller-registration"
        />
        <Checkbox
          label="Affiliate registration open"
          description="When open, “Affiliate” can be chosen on the Create Account screen. When closed, it shows that registration is currently unavailable. Existing affiliates are not affected."
          checked={settings.limits?.affiliateRegistrationOpen ?? false}
          disabled={!canEdit || limits.isPending}
          onChange={(next) => limits.mutate({ limits: { affiliateRegistrationOpen: next } })}
          testID="admin-settings-affiliate-registration"
        />
        {limits.isError ? (
          <Alert tone="danger" testID="admin-settings-registration-error">
            {errorMessage(limits.error)}
          </Alert>
        ) : null}
      </Card>

      {/*
        Cash on delivery. The switch saves as it changes, like Registration;
        the ceiling is typed, so it has a Save of its own. Both are enforced by
        the server on every order — this card only sets them.
      */}
      <Card style={{ gap: spacing.sm }} testID="admin-settings-cod">
        <CardHeading
          title="Cash on delivery"
          description="Let retail buyers pay the courier in cash. Online payments are unaffected."
        />
        <Checkbox
          label="Cash on delivery available"
          description="When off, the option is not offered and any request for it is refused."
          checked={codEnabled}
          disabled={!canEdit || cod.isPending}
          onChange={(next) => cod.mutate({ cod: { enabled: next } })}
          testID="admin-settings-cod-enabled"
        />
        <Input
          label="Maximum order value for cash on delivery (₹)"
          value={codMax}
          onChangeText={setCodMax}
          editable={canEdit}
          keyboardType="decimal-pad"
          error={codMaxProblem ?? fieldError(cod.error, 'cod.maxOrderAmount', 'maxOrderAmount')}
          hint={
            settings.cod?.maxOrderAmount
              ? `Now ${formatMoney(settings.cod.maxOrderAmount)}. Leave empty for no maximum.`
              : 'No maximum is set. Leave empty to keep it that way.'
          }
          testID="admin-settings-cod-max"
        />
        {cod.isError && !fieldError(cod.error, 'cod.maxOrderAmount', 'maxOrderAmount') ? (
          <Alert tone="danger" testID="admin-settings-cod-error">
            {errorMessage(cod.error)}
          </Alert>
        ) : null}
        {canEdit ? (
          <Button
            title="Save"
            loading={cod.isPending}
            disabled={!codMaxDirty || Boolean(codMaxProblem)}
            onPress={() => cod.mutate({ cod: { maxOrderAmount: codMaxMinor } })}
            testID="admin-settings-cod-save"
          />
        ) : null}
      </Card>

      {/* Phase 3. Business buyer verification — the website's card. Off until the owner switches it on. */}
      <BuyerVerificationCard settings={settings} canEdit={canEdit} update={buyers} />

      {/*
        Product AI auto-approval — the website's card. The server decides, by
        fixed checks on Gemini's review; this switch only allows it. Saves as it
        changes, like the switches above.
      */}
      <Card style={{ gap: spacing.sm }} testID="admin-settings-ai-auto-approve">
        <CardHeading
          title="AI auto-approval"
          description="Let the server approve and publish a submitted product by itself when its AI review passes every check. Off by default."
        />
        {/*
          The state in words, not just the switch's position. "Not operating"
          is the one case a switch alone would hide: on here, but the
          deployment does not allow it, so the server approves nothing.
        */}
        <Row gap={spacing.sm}>
          <AppText variant="smallStrong">Status:</AppText>
          {!autoApprove.enabled ? (
            <Badge label="OFF · Disabled" tone="neutral" testID="admin-settings-ai-auto-approve-status" />
          ) : autoApprove.allowedByDeployment ? (
            <Badge label="ON · Enabled" tone="success" testID="admin-settings-ai-auto-approve-status" />
          ) : (
            <Badge label="ON · Not operating" tone="warning" testID="admin-settings-ai-auto-approve-status" />
          )}
        </Row>
        <Checkbox
          label="Approve products automatically when the AI review passes every check"
          description="Applies only to reviews completed after you turn it on — it never approves listings already waiting. Anything that misses a check stays in the review queue for a person to decide."
          checked={autoApprove.enabled}
          disabled={!canEditAutoApprove || aiAuto.isPending}
          onChange={(next) => aiAuto.mutate({ aiAutoApprove: { enabled: next } })}
          testID="admin-settings-ai-auto-approve-toggle"
        />
        {autoApprove.enabled && autoApprove.enabledAt ? (
          <AppText variant="caption" color={colors.muted} testID="admin-settings-ai-auto-approve-since">
            On since {formatDateTime(autoApprove.enabledAt)}. Reviews completed before then are not approved automatically.
          </AppText>
        ) : null}
        {!autoApprove.allowedByDeployment ? (
          autoApprove.enabled ? (
            <Alert tone="warning" title="Turned on, but not operating" testID="admin-settings-ai-auto-approve-not-operating">
              The server&apos;s AI_AUTO_APPROVE_ALLOWED switch is off, so no product is approved automatically even
              though this setting is on. Every product waits for a person. You can still turn this off here.
            </Alert>
          ) : (
            <Alert tone="info" title="Not available in this deployment" testID="admin-settings-ai-auto-approve-unavailable">
              The server&apos;s AI_AUTO_APPROVE_ALLOWED switch is off, so this cannot be turned on here.
            </Alert>
          )
        ) : null}
        {canEdit && !canApproveProducts ? (
          <AppText variant="caption" color={colors.muted} testID="admin-settings-ai-auto-approve-needs-approve">
            Changing this also needs permission to approve products.
          </AppText>
        ) : null}
        {aiAuto.isError ? (
          <Alert tone="danger" testID="admin-settings-ai-auto-approve-error">
            {errorMessage(aiAuto.error)}
          </Alert>
        ) : null}
      </Card>

      {/* ------------------------------------------------------ maintenance */}
      <Card
        style={{ gap: spacing.sm, ...(maintenanceOn ? { borderColor: colors.danger } : null) }}
        testID="admin-settings-maintenance"
      >
        <CardHeading
          title="Maintenance mode"
          description="Blocks every write across the API and returns 503 with the message below. Reads, sign-in and the admin console stay open — otherwise nobody could turn it back off."
        />
        <Input
          label="Message shown to customers"
          value={maintenanceMessage}
          onChangeText={setMaintenanceMessage}
          editable={canEdit}
          maxLength={500}
          placeholder="We are back shortly."
          error={fieldError(maintenance.error, 'maintenance.message', 'message')}
          testID="admin-settings-maintenance-message"
        />
        {maintenanceOn && settings.maintenance?.enabledAt ? (
          <AppText variant="caption" color={colors.muted}>
            Enabled {formatDateTime(settings.maintenance.enabledAt)}.
          </AppText>
        ) : null}
        {maintenance.isError && !fieldError(maintenance.error, 'maintenance.message', 'message') ? (
          <Alert tone="danger" testID="admin-settings-maintenance-error">
            {errorMessage(maintenance.error)}
          </Alert>
        ) : null}
        {canEdit ? (
          <Button
            title={maintenanceOn ? 'Turn maintenance off' : 'Turn maintenance on'}
            variant={maintenanceOn ? 'secondary' : 'danger'}
            loading={maintenance.isPending}
            // Turning it OFF ends an outage and is not asked about twice.
            onPress={() => (maintenanceOn ? toggleMaintenance() : setConfirmingMaintenance(true))}
            testID="admin-settings-maintenance-toggle"
          />
        ) : null}
      </Card>

      {/* ------------------------------------------- settlement, read only */}
      {terms ? (
        <Card style={{ gap: spacing.sm }} testID="admin-settings-settlement">
          <CardHeading
            title="Settlement terms"
            description="The terms the settlement ledger is run on, as they stand now. Shown for reference; they are not changed from this screen."
          />
          <View>
            <SummaryRow label="Platform fee" value={formatRate(terms.platformFeeBasisPoints)} />
            <SummaryRow
              label="Retail fee"
              value={terms.b2cFeeBasisPoints === null ? 'Platform fee' : formatRate(terms.b2cFeeBasisPoints)}
            />
            <SummaryRow
              label="Wholesale fee"
              value={terms.b2bFeeBasisPoints === null ? 'Platform fee' : formatRate(terms.b2bFeeBasisPoints)}
            />
            <SummaryRow
              label="Seller hold"
              value={`${terms.sellerHoldDays} day${terms.sellerHoldDays === 1 ? '' : 's'}`}
            />
            <SummaryRow label="Minimum payout" value={formatMoney(terms.minimumPayoutAmount)} />
            <SummaryRow
              label="Payout destination cooling period"
              value={`${terms.destinationChangeCoolingHours} hour${terms.destinationChangeCoolingHours === 1 ? '' : 's'}`}
              testID="admin-settings-cooling-hours"
            />
            <SummaryRow label="Seller payout requests" value={terms.sellerPayoutRequestsOpen ? 'Open' : 'Closed'} />
            <SummaryRow
              label="Payouts to suspended sellers"
              value={terms.suspendedSellerPayoutsAllowed ? 'Allowed' : 'Not allowed'}
            />
          </View>
        </Card>
      ) : null}

      <AppText variant="caption" color={colors.muted}>
        Database credentials, signing secrets and API keys are read from the server environment and
        cannot be set here. That is deliberate: a secret editable from a browser is a secret anybody
        with an admin session controls.
      </AppText>

      <ConfirmDialog
        open={confirmingMaintenance}
        title="Take the platform down for maintenance?"
        message="Customers will not be able to place orders, pay, or change anything until you turn this off. They will still be able to browse and sign in."
        confirmLabel="Yes, enable it"
        destructive
        loading={maintenance.isPending}
        onCancel={() => setConfirmingMaintenance(false)}
        onConfirm={toggleMaintenance}
        testID="admin-settings-maintenance-confirm"
      />
    </>
  );
}

function Settings() {
  const query = useAdminSettings();
  const canManage = useCan(PERMISSIONS.PLATFORM_SETTINGS_MANAGE);
  const canApproveProducts = useCan(PERMISSIONS.PRODUCT_APPROVE);

  /**
   * "Saved" comes from the RECORD changing, not from a mutation's own state.
   *
   * A save invalidates the query, the refetch brings a new `updatedAt`, and
   * that new value remounts the form. Comparing against the first `updatedAt`
   * this screen was shown means the receipt survives the remount and is given
   * only once the SERVER has confirmed, never merely because a request was
   * sent. The baseline is set during render, the way React asks for state that
   * follows a prop.
   */
  const savedAt = query.data?.updatedAt ?? null;
  const [openedAt, setOpenedAt] = useState<string | null>(null);
  if (savedAt && openedAt === null) setOpenedAt(savedAt);
  const justSaved = Boolean(savedAt && openedAt && savedAt !== openedAt);
  // A new save re-baselines: the receipt returns only if THAT save is confirmed.
  const onAttempt = useCallback(() => setOpenedAt(savedAt), [savedAt]);

  return (
    <AdminScroll refreshing={query.isRefetching} onRefresh={() => query.refetch()} testID="admin-settings">
      <AdminIntro
        title="Platform settings"
        description="Operational policy that changes without a deploy. Infrastructure credentials are not editable here by design."
      />

      {query.isPending ? <SkeletonRows rows={4} label="Loading settings…" /> : null}

      {query.isError ? (
        <QueryError
          title="Could not load settings"
          error={query.error}
          onRetry={() => query.refetch()}
          testID="admin-settings-error"
        />
      ) : null}

      {query.data ? (
        <>
          {justSaved ? (
            <Alert tone="success" title="Settings saved" testID="admin-settings-saved">
              The change is live for everyone from now.
            </Alert>
          ) : null}

          {!canManage ? (
            <Alert tone="info" title="Read only" testID="admin-settings-read-only">
              You can see these settings but not change them. That needs the platform-settings
              management permission.
            </Alert>
          ) : null}

          <SettingsForm
            key={query.data.updatedAt ?? 'settings'}
            settings={query.data}
            canEdit={canManage}
            canApproveProducts={canApproveProducts}
            onAttempt={onAttempt}
          />
        </>
      ) : null}
    </AdminScroll>
  );
}

export default function AdminSettingsScreen() {
  return (
    <>
      <Stack.Screen options={{ title: 'Platform settings' }} />
      <AdminGate permission={PERMISSIONS.PLATFORM_SETTINGS_READ}>
        <Settings />
      </AdminGate>
    </>
  );
}

/* ========================================================================== *
 * Phase 3 — business buyer verification (website: AdminSettings.jsx)
 * ========================================================================== */

const BUYER_NUMBERS = [
  { key: 'reapplyCooldownDays', label: 'Days before a rejected applicant may apply again', hint: 'Empty: no waiting period.', min: 0, max: 3650 },
  { key: 'maxApplicationsPerAccount', label: 'Most applications one account may make', hint: 'Empty: no limit.', min: 1, max: 100 },
  {
    key: 'documentRetentionDays',
    label: 'Days to keep documents of rejected or revoked applications',
    hint: 'Empty: kept until a period is decided. Files are removed only by the retention job, run by a person.',
    min: 30,
    max: 36500,
  },
] as const;

type BuyerNumberKey = (typeof BUYER_NUMBERS)[number]['key'];

function BuyerVerificationCard({
  settings,
  canEdit,
  update,
}: {
  settings: PlatformSettings;
  canEdit: boolean;
  update: ReturnType<typeof useUpdateSettings>;
}) {
  const block = settings.b2bVerification;
  const [values, setValues] = useState<Record<BuyerNumberKey, string>>(() => ({
    reapplyCooldownDays: block?.reapplyCooldownDays == null ? '' : String(block.reapplyCooldownDays),
    maxApplicationsPerAccount: block?.maxApplicationsPerAccount == null ? '' : String(block.maxApplicationsPerAccount),
    documentRetentionDays: block?.documentRetentionDays == null ? '' : String(block.documentRetentionDays),
  }));

  const parsed = Object.fromEntries(
    BUYER_NUMBERS.map(({ key, min, max }) => {
      const typed = values[key].trim();
      if (typed === '') return [key, { value: null, error: null }];
      const number = Number(typed);
      const ok = Number.isInteger(number) && number >= min && number <= max;
      return [key, { value: ok ? number : null, error: ok ? null : `A whole number from ${min} to ${max}` }];
    }),
  ) as Record<BuyerNumberKey, { value: number | null; error: string | null }>;
  const invalid = BUYER_NUMBERS.some(({ key }) => parsed[key].error);
  const dirty = BUYER_NUMBERS.some(({ key }) => parsed[key].value !== (block?.[key] ?? null));

  return (
    <Card style={{ gap: spacing.sm }} testID="admin-settings-business-buyers">
      <CardHeading
        title="Business buyer verification"
        description="When on, wholesale buying needs an administrator-approved application with PAN card and GST certificate."
      />
      <Alert tone="warning" title="Before turning this on">
        Run migration 031 and review the notice to existing business buyers first. While off, business buyers work
        exactly as before.
      </Alert>
      <Checkbox
        label="Verification required"
        description="New business buyers apply with documents; existing ones are reviewed. Retail shopping is not affected."
        checked={block?.enforced ?? false}
        disabled={!canEdit || update.isPending}
        onChange={(next) => update.mutate({ b2bVerification: { enforced: next } })}
        testID="admin-settings-b2b-verification"
      />
      <Checkbox
        label="Accept masked Aadhaar"
        description="Optional extra proof, only as a masked copy (last 4 digits). Never required."
        checked={block?.acceptMaskedAadhaar ?? false}
        disabled={!canEdit || update.isPending}
        onChange={(next) => update.mutate({ b2bVerification: { acceptMaskedAadhaar: next } })}
        testID="admin-settings-b2b-aadhaar"
      />
      <AppText variant="caption" color={colors.muted}>
        Required documents: PAN card and GST registration certificate (always).
      </AppText>
      {BUYER_NUMBERS.map((field) => (
        <Input
          key={field.key}
          label={field.label}
          value={values[field.key]}
          onChangeText={(text) => setValues((prev) => ({ ...prev, [field.key]: text }))}
          editable={canEdit}
          keyboardType="number-pad"
          error={parsed[field.key].error ?? undefined}
          hint={field.hint}
        />
      ))}
      {update.isError ? <Alert tone="danger">{errorMessage(update.error)}</Alert> : null}
      {canEdit ? (
        <Button
          title="Save"
          loading={update.isPending}
          disabled={!dirty || invalid}
          onPress={() =>
            update.mutate({
              b2bVerification: {
                reapplyCooldownDays: parsed.reapplyCooldownDays.value,
                maxApplicationsPerAccount: parsed.maxApplicationsPerAccount.value,
                documentRetentionDays: parsed.documentRetentionDays.value,
              },
            })
          }
          testID="admin-settings-b2b-save"
        />
      ) : null}
    </Card>
  );
}
