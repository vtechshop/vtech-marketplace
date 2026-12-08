import React, { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import { Image } from 'expo-image';
import { Stack } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import {
  AdminGate,
  AdminIntro,
  AdminScroll,
  QueryError,
  SkeletonRows,
  errorMessage,
  fieldError,
} from '../../src/components/admin';
import { SellerImagePicker } from '../../src/components/vendor/SellerImagePicker';
import type { PickedFile } from '../../src/features/vendor/sellerProfile';
import { PERMISSIONS } from '../../src/features/admin/permissions';
import {
  useAdminBanners,
  useCreateBanner,
  useDeleteBanner,
  useReorderBanners,
  useReplaceBannerImage,
  useSetBannerActive,
  useUpdateBanner,
  type AdminBanner,
  type BannerStatus,
} from '../../src/features/admin/banners/useAdminBanners';
import { api } from '../../src/api/client';
import { ENDPOINTS } from '../../src/api/endpoints';
import type { BannerChannel } from '../../src/features/banners/useBanners';
import type { ProductDTO } from '../../src/api/types';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  Input,
  Row,
  colors,
  radius,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  HOME BANNERS — the website's Banners page (`AdminBanners.jsx`), on a phone
 * ==========================================================================
 *
 * The same banners, the same endpoints, the same rules: two lists, one per
 * Home — Retail (B2C: the retail Home on the website and the app) and Wholesale
 * (B2B: the Wholesale Home) — each banner in exactly one, each list in its own
 * order. A banner shows while it is switched on, inside its dates, and only
 * while the product it links is visible in its channel — the server decides,
 * and its status is shown beside each. The image is the banner, shown whole;
 * wide artwork (about 3:1) fits best.
 */

const CHANNELS: Record<BannerChannel, { tab: string; home: string; description: string; empty: string; deleted: string }> = {
  B2C: {
    tab: 'Retail (B2C)',
    home: 'Retail Home',
    description:
      'The artwork at the top of the retail Home, on the website and the app. Shown while switched on, inside its dates, and only while its product is on the storefront.',
    empty: 'Add one, and it appears at the top of the retail Home on the website and the app.',
    deleted: 'from the retail Home on the website and the app',
  },
  B2B: {
    tab: 'Wholesale (B2B)',
    home: 'Wholesale Home',
    description:
      'The artwork at the top of the Wholesale Home. Shown while switched on, inside its dates, and only while its product is in the wholesale catalogue.',
    empty: 'Add one, and it appears at the top of the Wholesale Home.',
    deleted: 'from the Wholesale Home',
  },
};

/** Retail or Wholesale, as a pair of buttons — the website's tabs and its "Shows on". */
function ChannelChoice({
  value,
  onChange,
  label,
  testID,
}: {
  value: BannerChannel;
  onChange: (next: BannerChannel) => void;
  label: string;
  testID: string;
}) {
  return (
    <View style={{ gap: spacing.xs }} accessibilityRole="tablist" accessibilityLabel={label} testID={testID}>
      <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
        {(['B2C', 'B2B'] as const).map((each) => (
          <Button
            key={each}
            title={CHANNELS[each].tab}
            variant={value === each ? 'primary' : 'secondary'}
            size="sm"
            fullWidth={false}
            onPress={() => onChange(each)}
            accessibilityHint={value === each ? 'Selected' : undefined}
            testID={`${testID}-${each}`}
          />
        ))}
      </Row>
    </View>
  );
}

const STATUS: Record<BannerStatus, { label: string; tone: 'success' | 'neutral' | 'brand' | 'warning' }> = {
  LIVE: { label: 'Live', tone: 'success' },
  OFF: { label: 'Off', tone: 'neutral' },
  SCHEDULED: { label: 'Scheduled', tone: 'brand' },
  EXPIRED: { label: 'Ended', tone: 'neutral' },
  PRODUCT_UNAVAILABLE: { label: 'Product unavailable', tone: 'warning' },
};

/** "2026-11-01 09:00", in this phone's time, to and from the server's ISO. */
const pad = (value: number) => String(value).padStart(2, '0');
function toLocalText(value: string | null) {
  if (!value) return '';
  const date = new Date(value);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
function fromLocalText(text: string): string | null | 'invalid' {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?$/.exec(trimmed);
  if (!match) return 'invalid';
  const [, y, m, d, h = '00', min = '00'] = match;
  const date = new Date(Number(y), Number(m) - 1, Number(d), Number(h), Number(min));
  return Number.isNaN(date.getTime()) ? 'invalid' : date.toISOString();
}

function scheduleText(banner: AdminBanner) {
  const start = banner.startAt ? toLocalText(banner.startAt) : null;
  const end = banner.endAt ? toLocalText(banner.endAt) : null;
  if (start && end) return `${start} – ${end}`;
  if (start) return `From ${start}`;
  if (end) return `Until ${end}`;
  return 'No dates — shown while switched on';
}

/* ---------------------------------------------------------- product picker */

type Linked = { id: string; name: string | null; sku: string | null } | null;

/** Only what a banner's own Home shows can be linked: the storefront's search, or the wholesale catalogue's. */
function ProductPicker({
  value,
  onChange,
  error,
  channel = 'B2C',
}: {
  value: Linked;
  onChange: (next: Linked) => void;
  error?: string;
  channel?: BannerChannel;
}) {
  const [text, setText] = useState('');
  const [term, setTerm] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setTerm(text.trim()), 300);
    return () => clearTimeout(timer);
  }, [text]);

  const results = useQuery({
    queryKey: ['admin', 'banner-product-search', channel, term],
    queryFn: async ({ signal }) =>
      (
        await api.envelope<ProductDTO[]>(channel === 'B2B' ? ENDPOINTS.customer.b2b.products : ENDPOINTS.catalog.search, {
          params: { q: term, limit: 8 },
          signal,
        })
      ).data ?? [],
    enabled: term.length >= 2,
  });

  if (value) {
    return (
      <View style={{ gap: spacing.xs }}>
        <AppText variant="smallStrong">Linked product</AppText>
        <Row justify="space-between" gap={spacing.sm}>
          <AppText variant="small" style={{ flex: 1 }} testID="banner-product-selected">
            {value.name ?? 'A product'}
            {value.sku ? ` · ${value.sku}` : ''}
          </AppText>
          <Button title="Remove link" variant="ghost" size="sm" fullWidth={false} onPress={() => onChange(null)} />
        </Row>
        {error ? <AppText variant="caption" color={colors.danger}>{error}</AppText> : null}
      </View>
    );
  }

  return (
    <View style={{ gap: spacing.xs }}>
      <Input
        label="Link a product (optional)"
        hint={
          channel === 'B2B'
            ? 'Search the wholesale catalogue. Only products business buyers can see are offered.'
            : 'Search the storefront. Only products shoppers can see are offered.'
        }
        value={text}
        onChangeText={setText}
        error={error}
        autoCapitalize="none"
        testID="banner-product-search"
      />
      {term.length >= 2 ? (
        <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: radius.md }}>
          {results.isPending ? <AppText variant="small" color={colors.muted} style={{ padding: spacing.sm }}>Searching…</AppText> : null}
          {results.isError ? <AppText variant="small" color={colors.danger} style={{ padding: spacing.sm }}>{errorMessage(results.error)}</AppText> : null}
          {results.data?.length === 0 ? <AppText variant="small" color={colors.muted} style={{ padding: spacing.sm }}>No products match.</AppText> : null}
          {results.data?.map((product) => (
            <Pressable
              key={product.id}
              onPress={() => onChange({ id: product.id, name: product.name, sku: product.sku ?? null })}
              style={{ padding: spacing.sm, borderTopWidth: 1, borderTopColor: colors.border }}
              accessibilityRole="button"
              testID={`banner-product-option-${product.id}`}
            >
              <AppText variant="small">{product.name}</AppText>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/* -------------------------------------------------------------------- form */

function BannerForm({
  banner,
  channel: listChannel = 'B2C',
  onDone,
}: {
  banner: AdminBanner | null;
  channel?: BannerChannel;
  onDone: () => void;
}) {
  const editing = Boolean(banner);
  const create = useCreateBanner();
  const update = useUpdateBanner();
  const replaceImage = useReplaceBannerImage();

  const [file, setFile] = useState<PickedFile | null>(null);
  const [name, setName] = useState(banner?.name ?? '');
  const [altText, setAltText] = useState(banner?.altText ?? '');
  const [product, setProduct] = useState<Linked>(banner?.product ?? null);
  const [channel, setChannel] = useState<BannerChannel>(banner?.channel ?? listChannel);
  const [isActive, setIsActive] = useState(banner?.isActive ?? true);
  const [startText, setStartText] = useState(toLocalText(banner?.startAt ?? null));
  const [endText, setEndText] = useState(toLocalText(banner?.endAt ?? null));
  const [localError, setLocalError] = useState<string | null>(null);

  const failure = create.error ?? update.error ?? replaceImage.error;
  const busy = create.isPending || update.isPending || replaceImage.isPending;

  const save = async () => {
    setLocalError(null);
    if (!editing && !file) return setLocalError('Choose an image for the banner.');
    const startAt = fromLocalText(startText);
    const endAt = fromLocalText(endText);
    if (startAt === 'invalid' || endAt === 'invalid') return setLocalError('Write dates as 2026-11-01 09:00.');
    const fields = { name: name.trim(), altText: altText.trim(), channel, productId: product?.id ?? null, isActive, startAt, endAt };
    try {
      if (banner) {
        await update.mutateAsync({ bannerId: banner.id, patch: fields });
        if (file) await replaceImage.mutateAsync({ bannerId: banner.id, file });
      } else if (file) {
        await create.mutateAsync({ file, fields });
      }
      onDone();
    } catch {
      // Shown below, in the server's words.
    }
  };

  const preview = file?.uri ?? banner?.image.url ?? null;

  return (
    <Card style={{ gap: spacing.md }} testID="banner-form">
      <AppText variant="heading" accessibilityRole="header">
        {banner ? `Edit “${banner.name}”` : 'Add a banner'}
      </AppText>

      <View style={{ gap: spacing.sm }}>
        <AppText variant="smallStrong">{editing ? 'Replace the image (optional)' : 'Banner image'}</AppText>
        <SellerImagePicker onPicked={setFile} disabled={busy} libraryLabel="Choose artwork" testID="banner-image-picker" />
        <AppText variant="caption" color={colors.muted}>
          Wide artwork works best — about 3:1, for example 1500 × 500 pixels. It is shown whole on the website and
          the app. JPEG, PNG, WebP, AVIF or GIF, up to 5 MB.
        </AppText>
        {preview ? (
          <Image
            source={{ uri: preview }}
            style={{ width: '100%', aspectRatio: 3, borderRadius: radius.md, backgroundColor: colors.surfaceSunken }}
            contentFit="contain"
            accessibilityLabel="Banner preview"
            testID="banner-preview"
          />
        ) : null}
      </View>

      <Input
        label="Name (only administrators see this)"
        value={name}
        onChangeText={setName}
        error={fieldError(failure, 'name')}
        testID="banner-name"
      />
      <Input
        label="Image description"
        hint="What the banner says, for shoppers using a screen reader."
        value={altText}
        onChangeText={setAltText}
        error={fieldError(failure, 'altText')}
        testID="banner-alt"
      />
      <View style={{ gap: spacing.xs }}>
        <AppText variant="smallStrong">Shows on</AppText>
        <ChannelChoice value={channel} onChange={setChannel} label="Shows on" testID="banner-channel" />
        {fieldError(failure, 'channel') ? (
          <AppText variant="caption" color={colors.danger}>{fieldError(failure, 'channel')}</AppText>
        ) : null}
      </View>
      <ProductPicker value={product} onChange={setProduct} error={fieldError(failure, 'productId')} channel={channel} />
      <Input
        label="Starts (optional)"
        hint="Like 2026-11-01 09:00, in this phone's time"
        value={startText}
        onChangeText={setStartText}
        error={fieldError(failure, 'startAt')}
        testID="banner-start"
      />
      <Input
        label="Ends (optional)"
        value={endText}
        onChangeText={setEndText}
        error={fieldError(failure, 'endAt')}
        testID="banner-end"
      />
      <Checkbox label="Switched on" checked={isActive} onChange={setIsActive} testID="banner-active" />

      {localError || failure ? (
        <Alert tone="danger" testID="banner-form-error">
          {localError ?? errorMessage(failure)}
        </Alert>
      ) : null}

      <Button title={banner ? 'Save changes' : 'Add banner'} loading={busy} onPress={() => void save()} testID="banner-save" />
      <Button title="Cancel" variant="ghost" disabled={busy} onPress={onDone} />
    </Card>
  );
}

/* -------------------------------------------------------------------- list */

function Banners() {
  const [channel, setChannel] = useState<BannerChannel>('B2C');
  const copy = CHANNELS[channel];
  const query = useAdminBanners(channel);
  const setActive = useSetBannerActive();
  const reorder = useReorderBanners();
  const remove = useDeleteBanner();

  const [editing, setEditing] = useState<AdminBanner | 'new' | null>(null);
  const [deleting, setDeleting] = useState<AdminBanner | null>(null);

  const banners = query.data ?? [];
  const actionError = setActive.error ?? reorder.error ?? remove.error;

  const move = (index: number, step: number) => {
    const ids = banners.map((banner) => banner.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(index + step, 0, moved);
    reorder.mutate({ channel, bannerIds: ids });
  };

  const showChannel = (next: BannerChannel) => {
    setEditing(null);
    setChannel(next);
  };

  return (
    <AdminScroll refreshing={query.isRefetching} onRefresh={() => query.refetch()} testID="admin-banners">
      <AdminIntro title="Home banners" description={copy.description} />
      <ChannelChoice value={channel} onChange={showChannel} label="Which Home" testID="banner-tabs" />

      {editing === null ? <Button title="Add banner" onPress={() => setEditing('new')} testID="banner-add" /> : null}
      {editing !== null ? (
        <BannerForm
          key={editing === 'new' ? `new-${channel}` : editing.id}
          banner={editing === 'new' ? null : editing}
          channel={channel}
          onDone={() => setEditing(null)}
        />
      ) : null}

      {actionError ? <Alert tone="danger" testID="banner-action-error">{errorMessage(actionError)}</Alert> : null}

      {query.isPending ? <SkeletonRows rows={3} label="Loading banners…" /> : null}
      {query.isError ? (
        <QueryError title="Could not load the banners" error={query.error} onRetry={() => query.refetch()} testID="banner-list-error" />
      ) : null}
      {query.isSuccess && banners.length === 0 ? (
        <EmptyState title="No banners yet" description={copy.empty} />
      ) : null}

      {banners.map((banner, index) => {
        const status = STATUS[banner.status] ?? STATUS.OFF;
        return (
          <Card key={banner.id} style={{ gap: spacing.sm }} testID={`banner-row-${banner.id}`}>
            <Image
              source={{ uri: banner.image.url }}
              style={{ width: '100%', aspectRatio: 3, borderRadius: radius.md, backgroundColor: colors.surfaceSunken }}
              contentFit="contain"
              accessibilityLabel={banner.altText}
            />
            <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
              <AppText variant="smallStrong" color={colors.muted}>#{index + 1}</AppText>
              <AppText variant="bodyStrong" style={{ flexShrink: 1 }}>{banner.name}</AppText>
              <Badge label={status.label} tone={status.tone} testID={`banner-row-${banner.id}-status`} />
            </Row>
            <AppText variant="small" color={colors.muted}>
              {banner.product
                ? `Links to ${banner.product.name ?? 'a product'}${banner.product.visible ? '' : ' — not on the storefront'}`
                : 'No product link'}
            </AppText>
            <AppText variant="caption" color={colors.muted}>{scheduleText(banner)}</AppText>
            <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
              <Button title="Move up" variant="secondary" size="sm" fullWidth={false} disabled={index === 0 || reorder.isPending} onPress={() => move(index, -1)} testID={`banner-row-${banner.id}-up`} />
              <Button title="Move down" variant="secondary" size="sm" fullWidth={false} disabled={index === banners.length - 1 || reorder.isPending} onPress={() => move(index, 1)} testID={`banner-row-${banner.id}-down`} />
              <Button
                title={banner.isActive ? 'Switch off' : 'Switch on'}
                variant="secondary"
                size="sm"
                fullWidth={false}
                disabled={setActive.isPending}
                onPress={() => setActive.mutate({ bannerId: banner.id, isActive: !banner.isActive })}
                testID={`banner-row-${banner.id}-toggle`}
              />
              <Button title="Edit" variant="secondary" size="sm" fullWidth={false} onPress={() => setEditing(banner)} testID={`banner-row-${banner.id}-edit`} />
              <Button title="Delete" variant="danger" size="sm" fullWidth={false} onPress={() => setDeleting(banner)} testID={`banner-row-${banner.id}-delete`} />
            </Row>
          </Card>
        );
      })}

      <ConfirmDialog
        open={Boolean(deleting)}
        title="Delete this banner?"
        message={deleting ? `“${deleting.name}” and its image are removed for good, ${copy.deleted}.` : ''}
        confirmLabel="Delete banner"
        destructive
        loading={remove.isPending}
        onCancel={() => setDeleting(null)}
        onConfirm={() => deleting && remove.mutate(deleting.id, { onSettled: () => setDeleting(null) })}
        testID="banner-delete-dialog"
      />
    </AdminScroll>
  );
}

export default function AdminBannersScreen() {
  return (
    <>
      <Stack.Screen options={{ title: 'Banners' }} />
      <AdminGate permission={PERMISSIONS.CONTENT_MANAGE}>
        <Banners />
      </AdminGate>
    </>
  );
}
