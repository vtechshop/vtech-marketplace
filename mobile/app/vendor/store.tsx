import React, { useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';
import { Stack, useRouter } from 'expo-router';
import { useAuth } from '../../src/auth/AuthProvider';
import { SellerImagePicker } from '../../src/components/vendor/SellerImagePicker';
import { SELLER_PERMISSIONS, fieldErrorMap } from '../../src/features/vendor/sellerProfile';
import {
  LIMITS,
  checkAddressLine,
  checkBusinessName,
  checkCity,
  checkEmail,
  checkIndianPhone,
  checkPincode,
  checkState,
  checkText,
} from '../../src/lib/fieldRules';
import { validateForm } from '../../src/lib/validateForm';
import { useDebouncedValue } from '../../src/lib/useDebouncedValue';
import {
  SLUG_FORMAT,
  STORE_IMAGE_RULES,
  STORE_IMAGE_TYPES,
  STORE_LIMITS,
  useMyStore,
  usePauseStore,
  usePublishStore,
  useRequestStoreSlug,
  useWithdrawStoreSlugRequest,
  useRemoveStoreImage,
  useReplaceStoreImage,
  useSaveStore,
  useSetStoreSlug,
  useStoreReadiness,
  useStoreSlugCheck,
  type MyStore,
  type StoreMediaKind,
  type StoreReadiness,
} from '../../src/features/stores/useMyStore';
import { useFeatureOn } from '../../src/features/platform/usePlatformFeatures';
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
  Skeleton,
  colors,
  radius,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  STORE SETTINGS (SaaS S3) — the website's /vendor/store, on a phone
 * ==========================================================================
 *
 * The seller's own store: its address, name, description, contact details,
 * logo and banner, and whether shoppers can visit it (publish / pause, S4a).
 * The same endpoints as the website. The first visit sets the store up as a
 * DRAFT (the server makes it, named after the business).
 *
 * Only offered while the platform's `stores` switch is on. If it is off the
 * server answers FEATURE_DISABLED and this screen says so.
 */

type Form = {
  name: string;
  description: string;
  email: string;
  phone: string;
  addressLine: string;
  city: string;
  state: string;
  pincode: string;
  showAddress: boolean;
};

function initialForm(store: MyStore): Form {
  return {
    name: store.name ?? '',
    description: store.description ?? '',
    email: store.contact?.email ?? '',
    phone: store.contact?.phone ?? '',
    addressLine: store.contact?.addressLine ?? '',
    city: store.contact?.city ?? '',
    state: store.contact?.state ?? '',
    pincode: store.contact?.pincode ?? '',
    showAddress: store.contact?.showAddress ?? false,
  };
}

export default function StoreSettingsScreen() {
  const query = useMyStore();
  const error = query.error as { code?: string; status?: number; message: string } | null;
  const disabled = query.isError && error?.code === 'FEATURE_DISABLED';

  return (
    <View style={styles.page}>
      <Stack.Screen options={{ title: 'Store settings' }} />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={query.isRefetching} onRefresh={() => void query.refetch()} />}
        testID="store-settings"
      >
        <Row justify="space-between" gap={spacing.sm}>
          <View style={{ gap: spacing.xs, flexShrink: 1 }}>
            <AppText variant="title" accessibilityRole="header">
              Store settings
            </AppText>
            <AppText variant="small" color={colors.muted}>
              Your own store on the marketplace: its name, address, contact details, logo and banner.
            </AppText>
          </View>
          {query.isSuccess ? (
            <Badge
              label={(STATUS_COPY[query.data.status] ?? STATUS_COPY.DRAFT).label}
              tone={(STATUS_COPY[query.data.status] ?? STATUS_COPY.DRAFT).tone}
              testID="store-status"
            />
          ) : null}
        </Row>

        {query.isPending ? (
          <View style={{ gap: spacing.md }} accessibilityLabel="Loading your store">
            <Skeleton height={110} rounded={radius.lg} />
            <Skeleton height={360} rounded={radius.lg} />
          </View>
        ) : null}

        {disabled ? (
          <Alert tone="info" title="Stores are not switched on yet" testID="store-disabled">
            Your own store page is coming soon. Nothing is lost while it is off.
          </Alert>
        ) : null}

        {query.isError && !disabled ? (
          <Alert tone="danger" title="Could not load your store" testID="store-load-error">
            <AppText variant="small">
              {error?.status === 403 ? 'Stores belong to approved seller accounts.' : error?.message}
            </AppText>
            <View style={{ marginTop: spacing.sm }}>
              <Button title="Try again" variant="secondary" fullWidth={false} onPress={() => void query.refetch()} />
            </View>
          </Alert>
        ) : null}

        {query.isSuccess ? <Workspace store={query.data} /> : null}
      </ScrollView>
    </View>
  );
}

function Workspace({ store }: { store: MyStore }) {
  const builderOn = useFeatureOn('storeBuilder');
  return (
    <>
      <VisibilityCard store={store} />
      {builderOn ? <DesignCard /> : null}
      <AddressCard store={store} />
      <DetailsForm store={store} />
      <ImageSlot kind="logo" store={store} />
      <ImageSlot kind="banner" store={store} />
    </>
  );
}

/* --------------------------------------------------------------- open to shoppers, or not */

const STATUS_COPY: Record<MyStore['status'], { tone: 'warning' | 'success' | 'danger'; label: string; text: string }> = {
  DRAFT: { tone: 'warning', label: 'Draft', text: 'Only you can see your store. Publish it to open it to shoppers.' },
  PUBLISHED: { tone: 'success', label: 'Open', text: 'Shoppers can visit your store.' },
  PAUSED: {
    tone: 'warning',
    label: 'Paused',
    text: 'Your store is closed to shoppers for now. Your products and orders are not affected.',
  },
  SUSPENDED: { tone: 'danger', label: 'Suspended', text: 'The marketplace has suspended your store. Please contact support.' },
};

function VisibilityCard({ store }: { store: MyStore }) {
  const router = useRouter();
  const { user } = useAuth();
  const canPublish = (user?.permissions ?? []).includes(SELLER_PERMISSIONS.STORE_PUBLISH);
  const publish = usePublishStore();
  const pause = usePauseStore();
  const [confirming, setConfirming] = useState<'publish' | 'pause' | null>(null);
  const closed = store.status === 'DRAFT' || store.status === 'PAUSED';
  // S6a. Asked only of someone who can open the store: they are who it is for.
  const readiness = useStoreReadiness({ enabled: canPublish && closed });
  const ready = readiness.data?.ready === true;
  const copy = STATUS_COPY[store.status] ?? STATUS_COPY.DRAFT;
  const failure = publish.error ?? pause.error;
  const action = confirming === 'publish' ? publish : pause;

  return (
    <Card style={{ gap: spacing.sm }} testID="store-visibility">
      <Row justify="space-between" gap={spacing.sm}>
        <AppText variant="heading" accessibilityRole="header" style={{ flexShrink: 1 }}>
          Open to shoppers
        </AppText>
        <Badge label={copy.label} tone={copy.tone} testID="store-visibility-status" />
      </Row>
      <AppText variant="small" color={colors.muted}>
        {copy.text}
      </AppText>
      {store.status === 'SUSPENDED' && store.suspension ? (
        <Alert tone="danger" title="Reason given" testID="store-suspension">
          {store.suspension.reason}
        </Alert>
      ) : null}
      {failure ? (
        <Alert tone="danger" testID="store-visibility-error">
          {failure.message}
        </Alert>
      ) : null}
      {canPublish && closed ? (
        <Readiness
          readiness={readiness.data}
          loading={readiness.isPending}
          error={readiness.isError ? (readiness.error as { message: string }).message : null}
        />
      ) : null}
      {canPublish && closed ? (
        <Button
          title={store.status === 'PAUSED' ? 'Reopen store' : 'Publish store'}
          onPress={() => setConfirming('publish')}
          disabled={!ready}
          testID="store-publish"
        />
      ) : null}
      {canPublish && store.status === 'PUBLISHED' ? (
        <Button title="Pause store" variant="secondary" onPress={() => setConfirming('pause')} testID="store-pause" />
      ) : null}
      {store.status === 'PUBLISHED' ? (
        <Button
          title="View your store"
          variant="ghost"
          onPress={() => router.push(store.path as never)}
          testID="store-view-link"
        />
      ) : null}
      <ConfirmDialog
        open={confirming !== null}
        title={confirming === 'publish' ? 'Open your store to shoppers?' : 'Pause your store?'}
        message={
          confirming === 'publish'
            ? `Shoppers will be able to visit ${store.path}. After this, only an administrator can change your store address.`
            : 'Shoppers will not be able to visit your store until you reopen it. Your products stay on the marketplace, and orders are not affected.'
        }
        confirmLabel={confirming === 'publish' ? 'Publish' : 'Pause'}
        loading={action.isPending}
        onCancel={() => setConfirming(null)}
        onConfirm={() => action.mutate(undefined, { onSettled: () => setConfirming(null) })}
        testID="store-visibility-dialog"
      />
    </Card>
  );
}

/**
 * SaaS S6a. What the store still needs before it opens, as the server checks
 * it — the website's checklist. Publishing stays off until every item is ticked.
 */
function Readiness({
  readiness,
  loading,
  error,
}: {
  readiness: StoreReadiness | undefined;
  loading: boolean;
  error: string | null;
}) {
  if (loading) return <Skeleton height={96} rounded={radius.md} />;
  if (error) {
    return (
      <Alert tone="danger" testID="store-readiness-error">
        {error}
      </Alert>
    );
  }
  if (!readiness) return null;
  return (
    <View style={{ gap: spacing.xs }} testID="store-readiness" accessibilityLabel={readiness.ready ? 'Ready to open' : 'Not ready to open'}>
      <AppText variant="smallStrong">
        {readiness.ready ? 'Your store is ready to open.' : 'Before your store can open:'}
      </AppText>
      {readiness.checks.map((check) => (
        <Row key={check.key} gap={spacing.sm} align="flex-start">
          <View
            style={[
              styles.tick,
              check.ok ? { backgroundColor: colors.success, borderColor: colors.success } : null,
            ]}
            accessibilityElementsHidden
            importantForAccessibility="no"
          >
            {check.ok ? (
              <AppText variant="caption" color={colors.onPrimary} style={{ fontWeight: '700' }}>
                ✓
              </AppText>
            ) : null}
          </View>
          <AppText
            variant="small"
            color={check.ok ? colors.inkSoft : colors.ink}
            style={{ flex: 1 }}
            accessibilityLabel={`${check.ok ? 'Done' : 'To do'}: ${check.label}`}
            testID={`store-readiness-${check.key}`}
          >
            {check.label}
          </AppText>
        </Row>
      ))}
    </View>
  );
}

/**
 * SaaS S6a. The way into the store page's design (shown while the builder is on).
 * S6b. And into its home page sections, collections and preview.
 */
function DesignCard() {
  const router = useRouter();
  return (
    <Card style={{ gap: spacing.sm }} testID="store-design-card">
      <AppText variant="heading" accessibilityRole="header">
        Store design
      </AppText>
      <AppText variant="small" color={colors.muted}>
        Choose a theme, colours and corners, and build your home page from sections. Shoppers see changes once you
        publish them.
      </AppText>
      <Button
        title="Edit design"
        variant="secondary"
        onPress={() => router.push('/vendor/store-design' as never)}
        testID="store-design-link"
      />
      <Button
        title="Home page sections"
        variant="secondary"
        onPress={() => router.push('/vendor/store-sections' as never)}
        testID="store-sections-link"
      />
      <Button
        title="Collections"
        variant="ghost"
        onPress={() => router.push('/vendor/store-collections' as never)}
        testID="store-collections-link"
      />
      <Button
        title="Menus"
        variant="ghost"
        onPress={() => router.push('/vendor/store-navigation' as never)}
        testID="store-navigation-link"
      />
      <Button
        title="About page"
        variant="ghost"
        onPress={() => router.push('/vendor/store-pages' as never)}
        testID="store-pages-link"
      />
      <Button
        title="Preview your draft"
        variant="ghost"
        onPress={() => router.push('/vendor/store-preview' as never)}
        testID="store-preview-link"
      />
    </Card>
  );
}

/* --------------------------------------------------------------- the address */

function AddressCard({ store }: { store: MyStore }) {
  const [value, setValue] = useState(store.slug);
  const [saved, setSaved] = useState(false);
  const setSlug = useSetStoreSlug();
  const typed = value.trim().toLowerCase();
  const debounced = useDebouncedValue(typed, 400);
  const formatOk = SLUG_FORMAT.test(typed) && !typed.includes('--');
  const changed = typed !== store.slug;
  const check = useStoreSlugCheck(debounced, store.slugEditable && changed && formatOk && debounced === typed);

  let status: { tone: 'success' | 'danger' | 'muted'; text: string } | null = null;
  if (changed && typed) {
    if (!formatOk) {
      status = {
        tone: 'danger',
        text: `Use ${STORE_LIMITS.slugMin} to ${STORE_LIMITS.slugMax} lowercase letters, numbers and single hyphens.`,
      };
    } else if (check.isFetching || debounced !== typed) {
      status = { tone: 'muted', text: 'Checking…' };
    } else if (check.data?.available) {
      status = { tone: 'success', text: 'Available' };
    } else if (check.data) {
      status = { tone: 'danger', text: check.data.message ?? 'Not available' };
    } else if (check.isError) {
      status = { tone: 'danger', text: check.error.message };
    }
  }

  const submit = async () => {
    setSaved(false);
    if (!changed || !formatOk || setSlug.isPending) return;
    try {
      await setSlug.mutateAsync(typed);
      setSaved(true);
    } catch {
      // Shown below.
    }
  };

  const statusColor =
    status?.tone === 'success' ? colors.success : status?.tone === 'danger' ? colors.danger : colors.muted;

  return (
    <Card style={{ gap: spacing.sm }} testID="store-address-card">
      <AppText variant="heading" accessibilityRole="header">
        Store address
      </AppText>
      <AppText variant="small" color={colors.muted}>
        {store.slugEditable
          ? 'The link to your store. You can change it while your store is a draft.'
          : 'Your store is live, so its address can only be changed by an administrator.'}
      </AppText>
      <AppText variant="bodyStrong" testID="store-path">
        {store.path}
      </AppText>

      {store.slugEditable ? (
        <>
          <Input
            label="Address"
            value={value}
            onChangeText={(next) => {
              setSaved(false);
              setSlug.reset();
              setValue(next);
            }}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={STORE_LIMITS.slugMax}
            testID="store-slug-input"
          />
          {status ? (
            <AppText variant="small" color={statusColor} accessibilityLiveRegion="polite" testID="store-slug-check">
              {status.text}
            </AppText>
          ) : null}
          {setSlug.isError ? (
            <Alert tone="danger" testID="store-slug-error">
              {setSlug.error.message}
            </Alert>
          ) : null}
          {saved ? (
            <Alert tone="success" testID="store-slug-saved">
              Address saved.
            </Alert>
          ) : null}
          <Button
            title="Save address"
            variant="secondary"
            loading={setSlug.isPending}
            disabled={!changed || !formatOk || check.data?.available === false}
            onPress={() => void submit()}
            testID="store-slug-save"
          />
        </>
      ) : null}
      {!store.slugEditable && store.status !== 'SUSPENDED' ? <SlugRequest store={store} /> : null}
    </Card>
  );
}

/**
 * SaaS S5 — the website's `SlugRequest`. A live store's address changes only
 * with an administrator's approval: ask here, see the request waiting (and
 * withdraw it), or see why it was turned down.
 */
function SlugRequest({ store }: { store: MyStore }) {
  const request = store.slugRequest;
  const [value, setValue] = useState('');
  const [note, setNote] = useState('');
  const ask = useRequestStoreSlug();
  const withdraw = useWithdrawStoreSlugRequest();
  const typed = value.trim().toLowerCase();
  const debounced = useDebouncedValue(typed, 400);
  const formatOk = SLUG_FORMAT.test(typed) && !typed.includes('--');
  const check = useStoreSlugCheck(
    debounced,
    Boolean(typed) && typed !== store.slug && formatOk && debounced === typed,
  );

  if (request?.status === 'PENDING') {
    return (
      <View style={{ gap: spacing.sm, marginTop: spacing.sm }} testID="store-slug-request">
        <AppText variant="small">
          You asked to change it to{' '}
          <AppText variant="smallStrong" testID="store-slug-request-slug">{`/store/${request.slug}`}</AppText>. An
          administrator will decide.
        </AppText>
        {withdraw.isError ? <Alert tone="danger">{withdraw.error.message}</Alert> : null}
        <Button
          title="Withdraw request"
          variant="secondary"
          size="sm"
          loading={withdraw.isPending}
          onPress={() => withdraw.mutate()}
          testID="store-slug-request-withdraw"
        />
      </View>
    );
  }

  let status: { tone: 'success' | 'danger' | 'muted'; text: string } | null = null;
  if (typed) {
    if (typed === store.slug) status = { tone: 'danger', text: 'That is already your address.' };
    else if (!formatOk) {
      status = {
        tone: 'danger',
        text: `Use ${STORE_LIMITS.slugMin} to ${STORE_LIMITS.slugMax} lowercase letters, numbers and single hyphens.`,
      };
    } else if (check.isFetching || debounced !== typed) status = { tone: 'muted', text: 'Checking…' };
    else if (check.data?.available) status = { tone: 'success', text: 'Available' };
    else if (check.data) status = { tone: 'danger', text: check.data.message ?? 'Not available' };
  }
  const statusColor =
    status?.tone === 'success' ? colors.success : status?.tone === 'danger' ? colors.danger : colors.muted;

  const submit = () => {
    if (!formatOk || typed === store.slug || ask.isPending) return;
    ask.mutate({ slug: typed, note: note.trim() }, { onSuccess: () => setValue('') });
  };

  return (
    <View style={{ gap: spacing.sm, marginTop: spacing.sm }} testID="store-slug-request-form">
      {request?.status === 'REJECTED' ? (
        <Alert
          tone="warning"
          title={`Your request for /store/${request.slug} was not approved`}
          testID="store-slug-request-rejected"
        >
          {request.reason ?? ''}
        </Alert>
      ) : null}
      {request?.status === 'REJECTED' ? (
        <Button
          title="Dismiss"
          variant="ghost"
          size="sm"
          onPress={() => withdraw.mutate()}
          testID="store-slug-request-dismiss"
        />
      ) : null}
      <Input
        label="Ask for a new address"
        value={value}
        onChangeText={(next) => {
          ask.reset();
          setValue(next);
        }}
        autoCapitalize="none"
        autoCorrect={false}
        maxLength={STORE_LIMITS.slugMax}
        testID="store-slug-request-input"
      />
      {status ? (
        <AppText variant="small" color={statusColor} accessibilityLiveRegion="polite" testID="store-slug-request-check">
          {status.text}
        </AppText>
      ) : null}
      <Input
        label="Why (optional, for the administrator)"
        value={note}
        onChangeText={setNote}
        maxLength={300}
        testID="store-slug-request-note"
      />
      {ask.isError ? (
        <Alert tone="danger" testID="store-slug-request-error">
          {ask.error.message}
        </Alert>
      ) : null}
      <Button
        title="Ask for this address"
        variant="secondary"
        loading={ask.isPending}
        disabled={!formatOk || typed === store.slug || check.data?.available === false}
        onPress={submit}
        testID="store-slug-request-submit"
      />
    </View>
  );
}

/* --------------------------------------------------------------- name, description, contact */

function DetailsForm({ store }: { store: MyStore }) {
  const [form, setForm] = useState<Form>(() => initialForm(store));
  const save = useSaveStore();
  const [saved, setSaved] = useState(false);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const serverErrors = fieldErrorMap(save.error);
  const errors: Record<string, string | undefined> = { ...serverErrors, ...problems };

  const set = (name: Exclude<keyof Form, 'showAddress'>) => (value: string) => {
    setSaved(false);
    setProblems(({ [name]: _a, [`contact.${name}`]: _b, ...rest }) => rest);
    setForm((current) => ({ ...current, [name]: value }));
  };

  const submit = async () => {
    if (save.isPending) return;
    setSaved(false);

    const { errors: found, values } = validateForm({
      name: checkBusinessName(form.name, { label: 'Store name', min: STORE_LIMITS.nameMin, max: STORE_LIMITS.nameMax }),
      description: checkText(form.description, {
        label: 'Description',
        max: STORE_LIMITS.descriptionMax,
        required: false,
        multiline: true,
      }),
      'contact.email': checkEmail(form.email, { label: 'Store email', required: false }),
      'contact.phone': checkIndianPhone(form.phone, { label: 'Store phone', required: false }),
      'contact.addressLine': checkAddressLine(form.addressLine, { label: 'Address', min: 1, required: false }),
      'contact.city': checkCity(form.city, { required: false }),
      'contact.state': checkState(form.state, { required: false }),
      'contact.pincode': checkPincode(form.pincode, { required: false }),
    });
    setProblems(found);
    if (Object.keys(found).length > 0) return;

    try {
      await save.mutateAsync({
        name: values.name,
        description: values.description ?? '',
        contact: {
          email: values['contact.email'] ?? '',
          phone: values['contact.phone'] ?? '',
          addressLine: values['contact.addressLine'] ?? '',
          city: values['contact.city'] ?? '',
          state: values['contact.state'] ?? '',
          pincode: values['contact.pincode'] ?? '',
          showAddress: form.showAddress,
        },
      });
      setSaved(true);
    } catch {
      // Shown below, in the server's words.
    }
  };

  const generalError = save.isError && Object.keys(serverErrors).length === 0 ? save.error.message : null;

  return (
    <Card style={{ gap: spacing.md }} testID="store-form">
      <AppText variant="heading" accessibilityRole="header">
        Store details
      </AppText>
      <AppText variant="small" color={colors.muted}>
        Only the store name is required.
      </AppText>

      <Input
        label="Store name"
        value={form.name}
        onChangeText={set('name')}
        error={errors.name}
        maxLength={STORE_LIMITS.nameMax}
        testID="store-name"
      />
      <Input
        label="Description (optional)"
        value={form.description}
        onChangeText={set('description')}
        error={errors.description}
        hint={`${form.description.length}/${STORE_LIMITS.descriptionMax}`}
        multiline
        numberOfLines={4}
        maxLength={STORE_LIMITS.descriptionMax}
        testID="store-description"
      />
      <Input
        label="Store email (optional)"
        value={form.email}
        onChangeText={set('email')}
        error={errors['contact.email']}
        keyboardType="email-address"
        autoCapitalize="none"
        maxLength={LIMITS.email.max}
        testID="store-email"
      />
      <Input
        label="Store phone (optional)"
        value={form.phone}
        onChangeText={set('phone')}
        error={errors['contact.phone']}
        keyboardType="phone-pad"
        maxLength={LIMITS.phone.max}
        testID="store-phone"
      />
      <Input
        label="Shop address (optional)"
        value={form.addressLine}
        onChangeText={set('addressLine')}
        error={errors['contact.addressLine']}
        maxLength={LIMITS.addressLine.max}
        testID="store-address"
      />
      <Input label="City" value={form.city} onChangeText={set('city')} error={errors['contact.city']} maxLength={LIMITS.city.max} testID="store-city" />
      <Input label="State" value={form.state} onChangeText={set('state')} error={errors['contact.state']} maxLength={LIMITS.state.max} testID="store-state" />
      <Input
        label="Pincode"
        value={form.pincode}
        onChangeText={set('pincode')}
        error={errors['contact.pincode']}
        keyboardType="number-pad"
        maxLength={6}
        testID="store-pincode"
      />
      <Checkbox
        label="Show the shop address on my store page"
        description="Off by default. Your email and phone are shown only if you fill them in."
        checked={form.showAddress}
        onChange={(next) => {
          setSaved(false);
          setForm((current) => ({ ...current, showAddress: next }));
        }}
        testID="store-show-address"
      />

      {generalError ? (
        <Alert tone="danger" testID="store-form-error">
          {generalError}
        </Alert>
      ) : null}
      {saved ? (
        <Alert tone="success" testID="store-saved">
          Saved.
        </Alert>
      ) : null}

      <Button title="Save store details" loading={save.isPending} onPress={() => void submit()} testID="store-save" />
    </Card>
  );
}

/* --------------------------------------------------------------- logo and banner */

function ImageSlot({ kind, store }: { kind: StoreMediaKind; store: MyStore }) {
  const rules = STORE_IMAGE_RULES[kind];
  const replace = useReplaceStoreImage();
  const remove = useRemoveStoreImage();
  const [confirming, setConfirming] = useState(false);
  const image = store.branding?.[kind] ?? null;
  const [alt, setAlt] = useState(store.branding?.banner?.alt ?? '');
  const failure = replace.error ?? remove.error;
  const label = rules.label.toLowerCase();

  return (
    <Card style={{ gap: spacing.sm }} testID={`store-${kind}`}>
      <Row justify="space-between" gap={spacing.sm}>
        <AppText variant="heading" accessibilityRole="header">
          {rules.label} (optional)
        </AppText>
        {image ? <Badge label="Added" tone="success" /> : null}
      </Row>
      <AppText variant="small" color={colors.muted}>
        {kind === 'logo'
          ? `Square works best. PNG, JPEG or WebP, up to ${rules.limitLabel}.`
          : `A wide picture for the top of your store page. PNG, JPEG or WebP, up to ${rules.limitLabel}.`}
      </AppText>

      <View style={styles.preview}>
        {image?.url ? (
          <Image
            source={{ uri: image.url }}
            style={{ width: '100%', height: 96 }}
            contentFit="contain"
            accessibilityLabel={kind === 'banner' && store.branding.banner?.alt ? store.branding.banner.alt : `${rules.label} preview`}
            testID={`store-${kind}-preview`}
          />
        ) : (
          <AppText variant="small" color={colors.muted}>
            No {label} yet
          </AppText>
        )}
      </View>

      {kind === 'banner' ? (
        <Input
          label="Describe the banner (optional)"
          value={alt}
          onChangeText={setAlt}
          hint="Read aloud to shoppers who use a screen reader. Saved with the next upload."
          maxLength={STORE_LIMITS.bannerAltMax}
          testID="store-banner-alt"
        />
      ) : null}

      {failure ? (
        <Alert tone="danger" testID={`store-${kind}-error`}>
          {failure.message}
        </Alert>
      ) : null}

      <SellerImagePicker
        onPicked={(file) => replace.mutate({ kind, file, alt: kind === 'banner' ? alt.trim() : undefined })}
        loading={replace.isPending}
        disabled={replace.isPending || remove.isPending}
        libraryLabel={image ? `Replace the ${label}` : `Choose a ${label}`}
        rules={{ accept: STORE_IMAGE_TYPES, maxBytes: rules.maxBytes, acceptLabel: 'PNG, JPEG or WebP', limitLabel: rules.limitLabel }}
        testID={`store-${kind}-picker`}
      />
      {image ? (
        <Button
          title={`Remove the ${label}`}
          variant="ghost"
          size="sm"
          fullWidth={false}
          disabled={remove.isPending}
          onPress={() => setConfirming(true)}
          testID={`store-${kind}-remove`}
        />
      ) : null}

      <ConfirmDialog
        open={confirming}
        title={`Remove the ${label}?`}
        message="You can add a new one at any time."
        confirmLabel="Remove"
        destructive
        loading={remove.isPending}
        onCancel={() => setConfirming(false)}
        onConfirm={() => remove.mutate(kind, { onSettled: () => setConfirming(false) })}
        testID={`store-${kind}-remove-dialog`}
      />
    </Card>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, gap: spacing.md, paddingBottom: spacing.xxl },
  tick: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  preview: {
    height: 112,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceSunken,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.sm,
  },
});
