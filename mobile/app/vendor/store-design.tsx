import React, { useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { DesignRemovedNotice } from '../../src/features/stores/DesignRemovedNotice';
import { Image } from 'expo-image';
import { useAuth } from '../../src/auth/AuthProvider';
import { SELLER_PERMISSIONS } from '../../src/features/vendor/sellerProfile';
import { useMyStore } from '../../src/features/stores/useMyStore';
import {
  useDiscardStoreDesign,
  usePublishStoreDesign,
  useRestoreStoreRevision,
  useSaveStoreTheme,
  useStoreDesign,
  useStoreRevisions,
  useThemePreview,
  type StoreDesign,
  type ThemeChoice,
  type ThemeSettings,
} from '../../src/features/stores/useStoreDesign';
import {
  HEADING_FONT_LABELS,
  RADIUS_LABELS,
  StoreThemeProvider,
  useStoreLook,
  type HeadingFont,
  type RadiusName,
  type ResolvedTheme,
  type ThemePreset,
} from '../../src/features/stores/storeTheme';
import { useDebouncedValue } from '../../src/lib/useDebouncedValue';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Input,
  Row,
  Select,
  Skeleton,
  colors,
  radius,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  STORE DESIGN (SaaS S6a) — the website's /vendor/store/design, on a phone
 * ==========================================================================
 *
 * The seller picks one of four themes, and may change its brand and accent
 * colours, heading typeface and corners. Changes go to a DRAFT; shoppers see
 * them only after "Publish". Each publish is kept as a version (the last 20),
 * and any version can be copied back into the draft. The same endpoints as
 * the website.
 *
 * The preview uses the colours the SERVER computes for the settings on screen
 * (nothing is saved for a preview), and the same theme context the store
 * screen draws with, so it shows what publishing gives. Colours that would be
 * hard to read are named, and cannot be saved.
 *
 * Needs the `stores` and `storeBuilder` switches. While either is off the
 * server answers FEATURE_DISABLED and this screen says so.
 */

const HEX = /^#[0-9a-f]{6}$/i;

type Form = { preset: ThemePreset; brand: string; accent: string; headingFont: string; radius: string };

const formFrom = (theme: ThemeSettings | undefined): Form => ({
  preset: theme?.preset ?? 'classic',
  brand: theme?.brand ?? '',
  accent: theme?.accent ?? '',
  headingFont: theme?.headingFont ?? '',
  radius: theme?.radius ?? '',
});

const settingsFrom = (form: Form): ThemeSettings => ({
  preset: form.preset,
  brand: form.brand.trim() ? form.brand.trim().toLowerCase() : null,
  accent: form.accent.trim() ? form.accent.trim().toLowerCase() : null,
  headingFont: (form.headingFont || null) as HeadingFont | null,
  radius: (form.radius || null) as RadiusName | null,
});

const formatDate = (value: string | null) =>
  value ? new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '';

export default function StoreDesignScreen() {
  const router = useRouter();
  const query = useStoreDesign();
  const error = query.error as { code?: string; message: string } | null;
  const disabled = query.isError && error?.code === 'FEATURE_DISABLED';

  return (
    <View style={styles.page}>
      <Stack.Screen options={{ title: 'Store design' }} />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={query.isRefetching} onRefresh={() => void query.refetch()} />}
        testID="design-page"
      >
        <Row justify="space-between" gap={spacing.sm} align="flex-start">
          <View style={{ gap: spacing.xs, flexShrink: 1 }}>
            <AppText variant="title" accessibilityRole="header">
              Store design
            </AppText>
            <AppText variant="small" color={colors.muted}>
              Choose how your store page looks. Shoppers see your changes only after you publish them.
            </AppText>
            {/* S6b. The home page's sections, and the whole draft previewed. */}
            <Row gap={spacing.md} style={{ flexWrap: 'wrap' }}>
              <AppText
                variant="smallStrong"
                color={colors.primary}
                accessibilityRole="link"
                onPress={() => router.push('/vendor/store-sections' as never)}
                testID="design-sections-link"
              >
                Home page sections
              </AppText>
              <AppText
                variant="smallStrong"
                color={colors.primary}
                accessibilityRole="link"
                onPress={() => router.push('/vendor/store-navigation' as never)}
                testID="design-navigation-link"
              >
                Menus
              </AppText>
              <AppText
                variant="smallStrong"
                color={colors.primary}
                accessibilityRole="link"
                onPress={() => router.push('/vendor/store-pages' as never)}
                testID="design-pages-link"
              >
                About page
              </AppText>
              <AppText
                variant="smallStrong"
                color={colors.primary}
                accessibilityRole="link"
                onPress={() => router.push('/vendor/store-preview' as never)}
                testID="design-preview-link"
              >
                Preview your draft
              </AppText>
            </Row>
          </View>
          {query.isSuccess ? <PublishState design={query.data.design} /> : null}
        </Row>

        {query.isPending ? (
          <View style={{ gap: spacing.md }} accessibilityLabel="Loading your design">
            <Skeleton height={260} rounded={radius.lg} />
            <Skeleton height={200} rounded={radius.lg} />
          </View>
        ) : null}

        {disabled ? (
          <Alert tone="info" title="Store design is not switched on yet" testID="design-disabled">
            Your store keeps the marketplace’s look for now. Nothing is lost while it is off.
          </Alert>
        ) : null}

        {query.isError && !disabled ? (
          <Alert tone="danger" title="Could not load your store design" testID="design-load-error">
            <AppText variant="small">{error?.message}</AppText>
            <View style={{ marginTop: spacing.sm }}>
              <Button title="Try again" variant="secondary" fullWidth={false} onPress={() => void query.refetch()} />
            </View>
          </Alert>
        ) : null}

        {query.isSuccess ? <DesignRemovedNotice design={query.data.design} /> : null}
        {query.isSuccess ? <Workspace design={query.data.design} themes={query.data.themes ?? []} /> : null}
      </ScrollView>
    </View>
  );
}

function PublishState({ design }: { design: StoreDesign }) {
  let badge: { tone: 'success' | 'warning'; label: string } = {
    tone: 'success',
    label: `Published · version ${design.version}`,
  };
  if (design.version === 0) badge = { tone: 'warning', label: 'Not published yet' };
  else if (design.hasUnpublishedChanges) badge = { tone: 'warning', label: 'Unpublished changes' };
  return <Badge label={badge.label} tone={badge.tone} testID="design-state" />;
}

function Workspace({ design, themes }: { design: StoreDesign; themes: ThemeChoice[] }) {
  const [form, setForm] = useState<Form>(() => formFrom(design.draft.theme));
  // A restored version or a discard changes the draft on the server: show it.
  const savedDraft = JSON.stringify(design.draft.theme);
  const [shownDraft, setShownDraft] = useState(savedDraft);
  if (shownDraft !== savedDraft) {
    setShownDraft(savedDraft);
    setForm(formFrom(design.draft.theme));
  }

  const settings = useMemo(() => settingsFrom(form), [form]);
  const colourErrors = {
    brand: form.brand.trim() && !HEX.test(form.brand.trim()) ? 'Use a colour like #1a7f5a' : undefined,
    accent: form.accent.trim() && !HEX.test(form.accent.trim()) ? 'Use a colour like #f6ae2f' : undefined,
  };
  const formOk = !colourErrors.brand && !colourErrors.accent;
  const debounced = useDebouncedValue(settings, 300);
  const preview = useThemePreview(debounced, { enabled: formOk });
  const dirty = JSON.stringify(settings) !== JSON.stringify(settingsFrom(formFrom(design.draft.theme)));
  const resolved = (dirty && formOk ? preview.data?.resolved : null) ?? design.resolved.draft;
  const problems = dirty ? (preview.data?.problems ?? []) : [];
  const preset = themes.find((theme) => theme.name === form.preset);

  return (
    <>
      <ThemeEditor form={form} setForm={setForm} themes={themes} preset={preset} colourErrors={colourErrors} />
      <Readability resolved={resolved} />
      <DraftActions
        design={design}
        settings={settings}
        dirty={dirty}
        blocked={!formOk || problems.length > 0}
        problems={problems}
        onReset={() => setForm(formFrom(design.draft.theme))}
      />
      <StoreThemeProvider theme={resolved}>
        <DesignPreview />
      </StoreThemeProvider>
      <Revisions design={design} />
    </>
  );
}

/* --------------------------------------------------------------- the settings */

function Swatch({ colour }: { colour: string }) {
  return <View style={[styles.swatch, { backgroundColor: colour }]} accessibilityElementsHidden importantForAccessibility="no" />;
}

function ThemeEditor({
  form,
  setForm,
  themes,
  preset,
  colourErrors,
}: {
  form: Form;
  setForm: React.Dispatch<React.SetStateAction<Form>>;
  themes: ThemeChoice[];
  preset: ThemeChoice | undefined;
  colourErrors: { brand?: string; accent?: string };
}) {
  const defaults = preset?.defaults;
  const set = (field: keyof Form) => (value: string) => setForm((current) => ({ ...current, [field]: value }));

  return (
    <Card style={{ gap: spacing.md }} testID="design-editor">
      <AppText variant="heading" accessibilityRole="header">
        Theme
      </AppText>
      <View style={{ gap: spacing.sm }} accessibilityRole="radiogroup">
        {themes.map((theme) => {
          const selected = theme.name === form.preset;
          return (
            <Pressable
              key={theme.name}
              onPress={() => setForm((current) => ({ ...current, preset: theme.name }))}
              accessibilityRole="radio"
              accessibilityState={{ selected, checked: selected }}
              accessibilityLabel={`${theme.label} theme`}
              testID={`design-preset-${theme.name}`}
              style={[styles.preset, selected && styles.presetSelected]}
            >
              <Row gap={spacing.sm}>
                <Swatch colour={theme.defaults.brand} />
                <Swatch colour={theme.defaults.accent} />
                <AppText variant="bodyStrong">{theme.label}</AppText>
              </Row>
              <AppText variant="caption" color={colors.muted}>
                {theme.description}
              </AppText>
            </Pressable>
          );
        })}
      </View>

      <ColourField
        label="Brand colour"
        hint="Buttons and links. White text sits on it."
        name="brand"
        value={form.brand}
        fallback={defaults?.brand}
        error={colourErrors.brand}
        onChange={set('brand')}
      />
      <ColourField
        label="Accent colour"
        hint="Deal and discount labels. Dark text sits on it."
        name="accent"
        value={form.accent}
        fallback={defaults?.accent}
        error={colourErrors.accent}
        onChange={set('accent')}
      />
      <Select
        label="Heading typeface"
        value={form.headingFont}
        onChange={set('headingFont')}
        testID="design-heading-font"
        options={[
          { value: '', label: `Theme default (${defaults ? HEADING_FONT_LABELS[defaults.headingFont] : '—'})` },
          ...Object.entries(HEADING_FONT_LABELS).map(([value, label]) => ({ value, label })),
        ]}
      />
      <Select
        label="Corners"
        value={form.radius}
        onChange={set('radius')}
        testID="design-radius"
        options={[
          { value: '', label: `Theme default (${defaults ? RADIUS_LABELS[defaults.radius] : '—'})` },
          ...Object.entries(RADIUS_LABELS).map(([value, label]) => ({ value, label })),
        ]}
      />
    </Card>
  );
}

function ColourField({
  label,
  hint,
  name,
  value,
  fallback,
  error,
  onChange,
}: {
  label: string;
  hint: string;
  name: 'brand' | 'accent';
  value: string;
  fallback: string | undefined;
  error?: string;
  onChange: (value: string) => void;
}) {
  const shown = HEX.test(value.trim()) ? value.trim() : fallback;
  return (
    <View style={{ gap: spacing.xs }}>
      <Row gap={spacing.sm} align="flex-end">
        <View style={[styles.colourChip, { backgroundColor: shown ?? colors.surfaceSunken }]} testID={`design-${name}-swatch`} />
        <View style={{ flex: 1 }}>
          <Input
            label={label}
            value={value}
            placeholder={fallback}
            onChangeText={onChange}
            maxLength={7}
            autoCapitalize="none"
            autoCorrect={false}
            error={error}
            testID={`design-${name}`}
          />
        </View>
      </Row>
      <AppText variant="caption" color={colors.muted}>
        {hint}
      </AppText>
      {value.trim() ? (
        <Button
          title="Use the theme’s colour"
          variant="ghost"
          size="sm"
          fullWidth={false}
          onPress={() => onChange('')}
          testID={`design-${name}-reset`}
        />
      ) : null}
    </View>
  );
}

/** Every pairing the store page uses, measured by the server against WCAG AA. */
function Readability({ resolved }: { resolved: ResolvedTheme | undefined }) {
  if (!resolved?.contrast) return null;
  return (
    <Card style={{ gap: spacing.sm }} testID="design-contrast">
      <AppText variant="smallStrong">Readability (WCAG AA, at least 4.5:1)</AppText>
      {resolved.contrast.map((check) => (
        <Row key={check.key} justify="space-between" align="flex-start" gap={spacing.sm}>
          <AppText variant="small" color={check.ok ? colors.inkSoft : colors.danger} style={{ flex: 1 }}>
            {check.label}
          </AppText>
          <AppText
            variant="smallStrong"
            color={check.ok ? colors.success : colors.danger}
            testID={`design-contrast-${check.key}`}
            accessibilityLabel={`${check.ok ? 'Readable' : 'Not readable'}: ${check.ratio.toFixed(2)} to 1`}
          >
            {check.ok ? '✓' : '✗'} {check.ratio.toFixed(2)}:1
          </AppText>
        </Row>
      ))}
    </Card>
  );
}

/* --------------------------------------------------------------- save, publish, discard */

function DraftActions({
  design,
  settings,
  dirty,
  blocked,
  problems,
  onReset,
}: {
  design: StoreDesign;
  settings: ThemeSettings;
  dirty: boolean;
  blocked: boolean;
  problems: { field: string; message: string }[];
  onReset: () => void;
}) {
  const { user } = useAuth();
  const canPublish = (user?.permissions ?? []).includes(SELLER_PERMISSIONS.STORE_PUBLISH) && design.canPublish;
  const save = useSaveStoreTheme();
  const publish = usePublishStoreDesign();
  const discard = useDiscardStoreDesign();
  const [confirming, setConfirming] = useState<'publish' | 'discard' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const failure = (save.error ?? publish.error ?? discard.error) as
    | { message: string; errors?: { message: string }[] }
    | null;
  const publishable = !dirty && design.hasUnpublishedChanges;

  return (
    <Card style={{ gap: spacing.sm }} testID="design-actions">
      <AppText variant="heading" accessibilityRole="header">
        Draft
      </AppText>
      <AppText variant="small" color={colors.muted}>
        {design.restoredFrom
          ? `Your draft is a copy of version ${design.restoredFrom}. Publish it to show it to shoppers.`
          : 'Save your changes as a draft, then publish them when you are ready.'}
      </AppText>
      {problems.length > 0 ? (
        <Alert tone="danger" title="Some colours would be hard to read" testID="design-problems">
          {problems.map((problem) => problem.message).join('\n')}
        </Alert>
      ) : null}
      {failure ? (
        <Alert tone="danger" title={failure.message} testID="design-error">
          {(failure.errors ?? []).map((item) => item.message).join('\n')}
        </Alert>
      ) : null}
      {notice && !failure && !dirty ? (
        <Alert tone="success" testID="design-notice">
          {notice}
        </Alert>
      ) : null}
      {!design.canPublish ? (
        <Alert tone="warning">Your store is suspended, so its design cannot be published.</Alert>
      ) : null}
      <Button
        title="Save draft"
        onPress={() => {
          publish.reset();
          discard.reset();
          save.mutate(settings, { onSuccess: () => setNotice('Draft saved. Publish it to show it to shoppers.') });
        }}
        loading={save.isPending}
        disabled={!dirty || blocked}
        testID="design-save"
      />
      {dirty ? <Button title="Undo changes" variant="ghost" onPress={onReset} testID="design-reset" /> : null}
      {dirty ? (
        <AppText variant="caption" color={colors.muted}>
          Save your draft before publishing.
        </AppText>
      ) : null}
      {canPublish ? (
        <Button
          title="Publish"
          variant="secondary"
          onPress={() => setConfirming('publish')}
          disabled={!publishable}
          testID="design-publish"
        />
      ) : null}
      {design.hasUnpublishedChanges && design.version > 0 && !dirty ? (
        <Button title="Discard draft" variant="ghost" onPress={() => setConfirming('discard')} testID="design-discard" />
      ) : null}
      <ConfirmDialog
        open={confirming !== null}
        title={confirming === 'publish' ? 'Publish your design?' : 'Discard your draft?'}
        message={
          confirming === 'publish'
            ? 'Shoppers will see this design on your store page. The version they see now is kept, and you can go back to it.'
            : 'Your draft goes back to the design shoppers see now.'
        }
        confirmLabel={confirming === 'publish' ? 'Publish' : 'Discard'}
        destructive={confirming === 'discard'}
        loading={publish.isPending || discard.isPending}
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          save.reset();
          const mutation = confirming === 'publish' ? publish : discard;
          mutation.mutate(undefined, {
            onSuccess: () => setNotice(confirming === 'publish' ? 'Published. Shoppers now see this design.' : 'Draft discarded.'),
            onSettled: () => setConfirming(null),
          });
        }}
        testID="design-dialog"
      />
    </Card>
  );
}

/* --------------------------------------------------------------- preview */

/** A small store page in the theme, drawn from the same theme context as the store screen. */
function DesignPreview() {
  const look = useStoreLook();
  const store = useMyStore();
  const name = store.data?.name ?? 'Your store';
  const logo = store.data?.branding?.logo?.url;

  return (
    <Card style={{ gap: spacing.md }} testID="design-preview">
      <AppText variant="heading" accessibilityRole="header">
        Preview
      </AppText>
      <View
        style={{ gap: spacing.md }}
        testID="design-preview-theme"
        accessibilityLabel={`Preview in the ${look.preset ?? 'classic'} theme`}
      >
        <Row gap={spacing.md} style={{ backgroundColor: look.brandSurface, borderRadius: look.radius.panel, padding: spacing.md }}>
          {logo ? (
            <Image source={{ uri: logo }} style={{ width: 48, height: 48, borderRadius: look.radius.control }} contentFit="contain" />
          ) : (
            <View style={[styles.initial, { backgroundColor: look.brand, borderRadius: look.radius.control }]}>
              <AppText variant="heading" color={look.onBrand}>
                {name.slice(0, 1).toUpperCase()}
              </AppText>
            </View>
          )}
          <View style={{ flex: 1 }}>
            <AppText variant="title" style={{ fontFamily: look.headingFont }} numberOfLines={1} testID="design-preview-name">
              {name}
            </AppText>
            <AppText variant="small" color={look.brandDeep}>
              Fresh stock every week
            </AppText>
          </View>
        </Row>
        <Row gap={spacing.sm}>
          <View style={[styles.pill, { backgroundColor: look.brand, borderColor: look.brand, borderRadius: look.radius.control }]}>
            <AppText variant="smallStrong" color={look.onBrand}>
              Newest
            </AppText>
          </View>
          <View style={[styles.pill, { borderColor: colors.borderStrong, borderRadius: look.radius.control }]}>
            <AppText variant="small" color={colors.inkSoft}>
              Price
            </AppText>
          </View>
          <AppText variant="smallStrong" color={look.brand}>
            View all
          </AppText>
        </Row>
        <View style={[styles.previewCard, { borderRadius: look.radius.card }]}>
          <View style={[styles.previewImage, { borderRadius: look.radius.control }]}>
            <View style={[styles.deal, { backgroundColor: look.accent, borderRadius: look.radius.control }]} testID="design-preview-deal">
              <AppText variant="caption" color={look.onAccent} style={{ fontWeight: '700' }}>
                20% off
              </AppText>
            </View>
          </View>
          <AppText variant="smallStrong">Tomatoes, 1 kg</AppText>
          <AppText variant="small">₹48</AppText>
          <View style={[styles.cta, { backgroundColor: look.brand, borderRadius: look.radius.control }]} testID="design-preview-cta">
            <AppText variant="smallStrong" color={look.onBrand}>
              Add to cart
            </AppText>
          </View>
        </View>
      </View>
    </Card>
  );
}

/* --------------------------------------------------------------- versions */

function Revisions({ design }: { design: StoreDesign }) {
  const revisions = useStoreRevisions();
  const restore = useRestoreStoreRevision();
  const [choosing, setChoosing] = useState<number | null>(null);
  const router = useRouter();

  return (
    <Card style={{ gap: spacing.sm }} testID="design-revisions">
      <AppText variant="heading" accessibilityRole="header">
        Published versions
      </AppText>
      <AppText variant="small" color={colors.muted}>
        Your last 20 published designs. Copy one into your draft to bring it back.
      </AppText>
      {revisions.isPending ? <Skeleton height={56} rounded={radius.md} /> : null}
      {revisions.isError ? <Alert tone="danger">{(revisions.error as { message: string }).message}</Alert> : null}
      {restore.isError ? (
        <Alert tone="danger" testID="design-restore-error">
          {(restore.error as { message: string }).message}
        </Alert>
      ) : null}
      {revisions.isSuccess && revisions.data.length === 0 ? (
        <AppText variant="small" color={colors.muted} testID="design-revisions-empty">
          Nothing published yet.
        </AppText>
      ) : null}
      {revisions.data?.map((revision) => (
        <View key={revision.version} style={styles.revision} testID={`design-revision-${revision.version}`}>
          <Row gap={spacing.sm} style={{ flex: 1 }}>
            <Swatch colour={revision.resolved.colors.brand} />
            <Swatch colour={revision.resolved.colors.accent} />
            <View style={{ flex: 1 }}>
              <Row gap={spacing.xs}>
                <AppText variant="smallStrong">Version {revision.version}</AppText>
                {revision.live ? <Badge label="Live" tone="success" testID="design-revision-live" /> : null}
              </Row>
              <AppText variant="caption" color={colors.muted}>
                {formatDate(revision.publishedAt)} · {revision.config.theme.preset}
                {revision.restoredFrom ? ` · copy of version ${revision.restoredFrom}` : ''}
              </AppText>
            </View>
          </Row>
          <Button
            title="Copy to draft"
            variant="ghost"
            size="sm"
            fullWidth={false}
            onPress={() => setChoosing(revision.version)}
            testID={`design-revision-restore-${revision.version}`}
          />
        </View>
      ))}
      <Button title="Back to Store settings" variant="ghost" onPress={() => router.back()} testID="design-back" />
      <ConfirmDialog
        open={choosing !== null}
        title={`Copy version ${choosing ?? ''} into your draft?`}
        message={
          design.hasUnpublishedChanges && design.version > 0
            ? 'Your unpublished changes are replaced. Shoppers keep seeing the published design until you publish.'
            : 'Shoppers keep seeing the published design until you publish.'
        }
        confirmLabel="Copy to draft"
        loading={restore.isPending}
        onCancel={() => setChoosing(null)}
        onConfirm={() => {
          if (choosing !== null) restore.mutate(choosing, { onSettled: () => setChoosing(null) });
        }}
        testID="design-restore-dialog"
      />
    </Card>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, gap: spacing.md, paddingBottom: spacing.xxl },
  swatch: { width: 20, height: 20, borderRadius: 10, borderWidth: 1, borderColor: colors.border },
  preset: {
    gap: spacing.xs,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
  },
  presetSelected: { borderColor: colors.primary, borderWidth: 2, backgroundColor: colors.brandSurface },
  colourChip: { width: 44, height: 44, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderStrong, marginBottom: 2 },
  initial: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  pill: { borderWidth: 1, paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  previewCard: { gap: spacing.xs, padding: spacing.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  previewImage: { height: 120, backgroundColor: colors.surfaceSunken, padding: spacing.sm },
  deal: { alignSelf: 'flex-start', paddingHorizontal: spacing.sm, paddingVertical: 2 },
  cta: { height: 40, alignItems: 'center', justifyContent: 'center', marginTop: spacing.xs },
  revision: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
});
