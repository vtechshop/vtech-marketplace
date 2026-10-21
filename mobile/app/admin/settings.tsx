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
import {
  Alert,
  AppText,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  Input,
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
  onAttempt,
}: {
  settings: PlatformSettings;
  canEdit: boolean;
  /** A save has been sent. Whatever the last one's receipt said is now stale. */
  onAttempt: () => void;
}) {
  const general = useUpdateSettings();
  const limits = useUpdateSettings();
  const cod = useUpdateSettings();
  const maintenance = useUpdateSettings();

  // The receipt at the top of the page is for the LAST save. The moment
  // another one is sent it is withdrawn, so a refusal is never shown under a
  // "Settings saved" that belongs to an earlier change.
  const saving = general.isPending || limits.isPending || cod.isPending || maintenance.isPending;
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

  const saveGeneral = () =>
    general.mutate({ platformName, supportEmail: supportEmail.trim() || null });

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
            maxLength={200}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            hint="Shown to customers who need to reach a human."
            error={fieldError(general.error, 'supportEmail')}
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
            disabled={!dirty}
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
          description="When closed, new affiliate applications are not accepted."
          checked={settings.limits?.affiliateRegistrationOpen ?? true}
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
