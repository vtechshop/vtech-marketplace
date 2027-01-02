import React, { useState } from 'react';
import {
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { Stack, useRouter } from 'expo-router';
import type { UseQueryResult } from '@tanstack/react-query';
import { ApiError } from '../../api/client';
import type { Channel } from '../../api/types';
import { formatMoney } from '../../lib/money';
import { LIMITS, checkProductDescription, checkProductName } from '../../lib/fieldRules';
import { fieldErrorMap } from '../../features/vendor/sellerProfile';
import {
  LIVE_STATUSES,
  LOCKED_STATUSES,
  PRODUCT_STATUS_TONE,
  SUBMITTABLE_STATUSES,
  fromMinor,
  moneyField,
  toMinor,
  useConfigureChannel,
  useCreateProduct,
  useDeleteProductMedia,
  useRemoveChannel,
  useSellerCategories,
  useSellerProduct,
  useSubmitProduct,
  useUpdateProduct,
  useUploadProductMedia,
  useWithdrawProduct,
  type ReadinessIssue,
  type SellerProductSuspension,
  type SellerProductReviewHold,
  type SellerCategory,
  type SellerProduct,
} from '../../features/vendor/sellerProducts';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  Divider,
  Input,
  Loading,
  Row,
  Select,
  colors,
  radius,
  spacing,
  KeyboardScreen,
} from '../../ui';
import { SellerImagePicker } from './SellerImagePicker';
import { RequestCategory } from './RequestCategory';

/**
 * ==========================================================================
 *  CREATE AND EDIT ONE PRODUCT — `pages/vendor/VendorProductEditor.jsx`
 * ==========================================================================
 *
 * One component behind two routes: `/vendor/product/new` and
 * `/vendor/product/[id]`. The same fields, the same requests and the same
 * review workflow as the website's editor, so a product made on a phone is the
 * product the website shows, and the other way round.
 *
 * ONE PRODUCT, TWO CONFIGURATIONS. The retail and wholesale panels write to
 * separate endpoints, and the backend asserts that saving one never disturbs
 * the other. They are separate forms with separate save buttons here too, so a
 * seller cannot submit wholesale terms while correcting a retail typo.
 *
 * Money is entered in rupees and converted to integer paise exactly once, in
 * `moneyField`. Nothing between the input and the API sees a decimal.
 *
 * WHAT THIS SCREEN DOES NOT DECIDE: whether a product may be edited, submitted
 * or withdrawn. It reads the status the server sent, offers what that status
 * allows on the website, and shows the server's answer when it says no.
 */

type CategoryQuery = UseQueryResult<SellerCategory[]>;

const categoryOptions = (categories: SellerCategory[]) =>
  categories.map((category) => ({
    value: category.id,
    label: '— '.repeat(category.depth ?? 0) + category.name,
  }));

export function ProductEditor({ productId }: { productId?: string }) {
  const isNew = !productId;
  const router = useRouter();

  const categoryQuery = useSellerCategories();
  const detail = useSellerProduct(productId);

  const title = isNew ? 'New product' : 'Edit product';

  if (!isNew && detail.isPending) {
    return (
      <>
        <Stack.Screen options={{ title }} />
        <Loading label="Loading product…" />
      </>
    );
  }

  if (!isNew && (detail.isError || !detail.data)) {
    const error = detail.error as ApiError | null;
    const missing = error?.status === 404;

    return (
      <View style={styles.page}>
        <Stack.Screen options={{ title }} />
        <View style={{ padding: spacing.lg, gap: spacing.md }}>
          <Alert
            tone="danger"
            title={missing ? 'Product not found' : 'Could not load'}
            testID="product-load-error"
          >
            {missing
              ? 'This product does not exist, or it is not yours.'
              : (error?.message ?? 'The product could not be loaded.')}
          </Alert>
          {error?.isRetryable ? (
            <Button title="Try again" onPress={() => void detail.refetch()} loading={detail.isFetching} />
          ) : null}
          <Button
            title="Back to your products"
            variant="secondary"
            onPress={() => router.replace('/vendor/products' as never)}
            testID="product-back"
          />
        </View>
      </View>
    );
  }

  if (isNew || !detail.data) {
    return (
      <CreateForm
        categoryQuery={categoryQuery}
        onCreated={(id) => router.replace(`/vendor/product/${id}` as never)}
        onCancel={() => router.back()}
      />
    );
  }

  return (
    <EditView
      // A different product is a different set of forms, not the last one's fields.
      key={detail.data.product.id}
      product={detail.data.product}
      readiness={detail.data.readiness ?? []}
      suspension={detail.data.suspension ?? null}
      reviewHold={detail.data.reviewHold ?? null}
      categoryQuery={categoryQuery}
      refreshing={detail.isRefetching}
      onRefresh={() => void detail.refetch()}
    />
  );
}

/* ========================================================================== *
 * Shared pieces
 * ========================================================================== */

/**
 * Why the category list is empty, when it is.
 *
 * Three different things look the same in an empty list: it is still loading,
 * the request failed, or there genuinely are no categories. Only the last is
 * something the seller cannot fix by waiting or trying again.
 */
function CategoryNotice({ query }: { query: CategoryQuery }) {
  if (query.isPending) {
    return (
      <AppText variant="caption" color={colors.muted}>
        Loading categories…
      </AppText>
    );
  }

  if (query.isError) {
    return (
      <Alert tone="danger" title="Could not load the categories" testID="category-error">
        <AppText variant="small" color={colors.inkSoft}>
          {(query.error as ApiError).message}
        </AppText>
        <View style={{ marginTop: spacing.sm }}>
          <Button
            title="Try again"
            variant="secondary"
            size="sm"
            fullWidth={false}
            loading={query.isFetching}
            onPress={() => void query.refetch()}
          />
        </View>
      </Alert>
    );
  }

  if ((query.data ?? []).length === 0) {
    return (
      <Alert tone="warning" title="No categories have been set up yet">
        An administrator has to add one before a product can be filed under it.
      </Alert>
    );
  }

  return null;
}

/**
 * A refused save: the server's message, and every field error that has no
 * input on screen to sit under — a tier band, say, which the server names by
 * its position.
 */
function SaveProblem({ error, placed = [] }: { error: unknown; placed?: string[] }) {
  if (!error) return null;

  const message = error instanceof Error ? error.message : 'That could not be saved.';
  const unplaced = Object.entries(fieldErrorMap(error)).filter(([field]) => !placed.includes(field));

  return (
    <Alert tone="danger" testID="product-save-error">
      <AppText variant="small" color={colors.inkSoft}>
        {message}
      </AppText>
      {unplaced.map(([field, text]) => (
        <AppText key={field} variant="caption" color={colors.inkSoft}>
          • {text}
        </AppText>
      ))}
    </Alert>
  );
}

function PanelHeader({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <View style={{ gap: spacing.xs, marginBottom: spacing.md }}>
      <Row justify="space-between" align="flex-start">
        <AppText variant="heading" accessibilityRole="header" style={{ flex: 1 }}>
          {title}
        </AppText>
        {action}
      </Row>
      {description ? (
        <AppText variant="caption" color={colors.muted}>
          {description}
        </AppText>
      ) : null}
    </View>
  );
}

const AMOUNT_HINT = 'Enter an amount in rupees, for example 249.50';

/** Something was typed, and it is not an amount. Blank is not a problem here. */
const badAmount = (value: string) => (value.trim() !== '' && toMinor(value) === null ? AMOUNT_HINT : undefined);

/* ========================================================================== *
 * New product
 * ========================================================================== */

function CreateForm({
  categoryQuery,
  onCreated,
  onCancel,
}: {
  categoryQuery: CategoryQuery;
  onCreated: (productId: string) => void;
  onCancel: () => void;
}) {
  const createProduct = useCreateProduct();
  const categories = categoryQuery.data ?? [];

  const [form, setForm] = useState({
    name: '',
    sku: '',
    brand: '',
    category: '',
    description: '',
    mrp: '',
    retailPrice: '',
    offerPrice: '',
  });
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<unknown>(null);

  const set = (key: keyof typeof form) => (value: string) => {
    setForm((current) => ({ ...current, [key]: value }));
    setFieldErrors((current) => ({ ...current, [key]: '', [`b2c.${key}`]: '' }));
  };

  const amountsReadable =
    !badAmount(form.mrp) && !badAmount(form.retailPrice) && !badAmount(form.offerPrice);

  // What the server requires of a new product. It still checks every one.
  const complete =
    form.name.trim() !== '' &&
    form.sku.trim() !== '' &&
    form.category !== '' &&
    form.mrp.trim() !== '' &&
    form.retailPrice.trim() !== '' &&
    amountsReadable;

  const submit = async () => {
    if (createProduct.isPending) return;
    setFormError(null);
    setFieldErrors({});

    // The server's own rules (src/lib/fieldRules.js), checked before sending.
    const name = checkProductName(form.name);
    const description = checkProductDescription(form.description);
    if (name.error || description.error) {
      setFieldErrors({
        ...(name.error ? { name: name.error } : {}),
        ...(description.error ? { description: description.error } : {}),
      });
      return;
    }

    try {
      const result = await createProduct.mutateAsync({
        name: name.value as string,
        sku: form.sku,
        brand: form.brand || undefined,
        category: form.category,
        description: form.description || undefined,
        // Every new product starts retail-only; wholesale is added on the
        // edit screen once the basics are saved.
        channels: ['B2C'],
        b2c: {
          mrp: moneyField(form.mrp),
          retailPrice: moneyField(form.retailPrice),
          offerPrice: moneyField(form.offerPrice),
        },
      });
      onCreated(result.product.id);
    } catch (error) {
      setFieldErrors(fieldErrorMap(error));
      setFormError(error);
    }
  };

  return (
    <KeyboardScreen style={styles.page}>
      <Stack.Screen options={{ title: 'New product' }} />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={{ gap: spacing.xs }}>
          <AppText variant="title" accessibilityRole="header">
            New product
          </AppText>
          <AppText variant="small" color={colors.muted}>
            Saves as a draft. You add images, wholesale terms and submit for review next.
          </AppText>
        </View>

        <Card>
          <Input
            label="Product name"
            value={form.name}
            onChangeText={set('name')}
            maxLength={200}
            error={fieldErrors.name || undefined}
            testID="product-name"
          />
          <Input
            label="SKU"
            value={form.sku}
            onChangeText={set('sku')}
            maxLength={60}
            autoCapitalize="characters"
            autoCorrect={false}
            hint="Unique within your catalogue"
            error={fieldErrors.sku || undefined}
            testID="product-sku"
          />
          <Input
            label="Brand"
            value={form.brand}
            onChangeText={set('brand')}
            maxLength={120}
            error={fieldErrors.brand || undefined}
            testID="product-brand"
          />

          <Select
            label="Category"
            value={form.category}
            options={categoryOptions(categories)}
            onChange={set('category')}
            placeholder="Choose a category"
            testID="product-category"
          />
          {fieldErrors.category ? (
            <AppText variant="caption" color={colors.danger} style={{ marginBottom: spacing.md }}>
              {fieldErrors.category}
            </AppText>
          ) : null}
          <CategoryNotice query={categoryQuery} />
          <RequestCategory categories={categories} onChoose={set('category')} />

          <Input
            label="Description"
            value={form.description}
            onChangeText={set('description')}
            multiline
            error={fieldErrors.description || undefined}
            maxLength={LIMITS.productDescription.max}
            testID="product-description"
          />

          <Divider />
          <AppText variant="smallStrong" style={{ marginBottom: spacing.sm }}>
            Retail pricing (₹)
          </AppText>
          <Input
            label="MRP"
            value={form.mrp}
            onChangeText={set('mrp')}
            keyboardType="decimal-pad"
            error={fieldErrors['b2c.mrp'] || badAmount(form.mrp)}
            testID="product-mrp"
          />
          <Input
            label="Selling price"
            value={form.retailPrice}
            onChangeText={set('retailPrice')}
            keyboardType="decimal-pad"
            error={fieldErrors['b2c.retailPrice'] || badAmount(form.retailPrice)}
            testID="product-retail-price"
          />
          <Input
            label="Offer price"
            value={form.offerPrice}
            onChangeText={set('offerPrice')}
            keyboardType="decimal-pad"
            hint="Optional"
            error={fieldErrors['b2c.offerPrice'] || badAmount(form.offerPrice)}
            testID="product-offer-price"
          />

          <SaveProblem
            error={formError}
            placed={[
              'name',
              'sku',
              'brand',
              'category',
              'description',
              'b2c.mrp',
              'b2c.retailPrice',
              'b2c.offerPrice',
            ]}
          />

          <View style={{ gap: spacing.sm, marginTop: spacing.sm }}>
            <Button
              title="Save draft"
              onPress={() => void submit()}
              loading={createProduct.isPending}
              disabled={!complete}
              testID="product-save"
            />
            <Button title="Cancel" variant="secondary" onPress={onCancel} testID="product-cancel" />
          </View>
        </Card>
      </ScrollView>
    </KeyboardScreen>
  );
}

/* ========================================================================== *
 * Edit
 * ========================================================================== */

function EditView({
  product,
  readiness,
  suspension,
  reviewHold,
  categoryQuery,
  refreshing,
  onRefresh,
}: {
  product: SellerProduct;
  readiness: ReadinessIssue[];
  suspension: SellerProductSuspension | null;
  reviewHold: SellerProductReviewHold | null;
  categoryQuery: CategoryQuery;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const submitProduct = useSubmitProduct();
  const withdraw = useWithdrawProduct();
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);

  const editable = !LOCKED_STATUSES.includes(product.status);
  const returnsToReview = LIVE_STATUSES.includes(product.status);
  const submittable = SUBMITTABLE_STATUSES.includes(product.status);
  const underReview = product.status === 'PENDING_REVIEW';
  const holdReasons = underReview && reviewHold?.status !== 'CHECKING' ? (reviewHold?.reasons ?? []) : [];

  return (
    <KeyboardScreen style={styles.page}>
      <Stack.Screen options={{ title: 'Edit product' }} />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      >
        <View style={{ gap: spacing.sm }}>
          <AppText variant="title" accessibilityRole="header" testID="product-title">
            {product.name}
          </AppText>
          <Row style={{ flexWrap: 'wrap' }}>
            <AppText variant="small" color={colors.muted}>
              SKU {product.sku}
            </AppText>
            <Badge
              label={product.status}
              tone={PRODUCT_STATUS_TONE[product.status] ?? 'neutral'}
              testID="product-status"
            />
          </Row>

          {submittable ? (
            <Button
              title="Submit for review"
              onPress={() => submitProduct.mutate(product.id)}
              loading={submitProduct.isPending}
              disabled={readiness.length > 0}
              testID="product-submit"
            />
          ) : null}
        </View>

        {!editable ? (
          <Alert
            tone={holdReasons.length > 0 ? 'warning' : 'info'}
            title={underReview ? (reviewHold?.status === 'CHECKING' ? 'Being checked' : 'Waiting for an admin check') : undefined}
            testID="product-locked"
          >
            {underReview && holdReasons.length > 0 ? (
              <View testID="product-review-hold-reasons" style={{ gap: spacing.xs }}>
                <AppText variant="small" color={colors.inkSoft} style={{ fontWeight: '600' }}>
                  What the check noticed:
                </AppText>
                {holdReasons.map((reason) => (
                  <AppText key={reason.code} variant="small" color={colors.inkSoft}>
                    {`\u2022 ${reason.label}`}
                  </AppText>
                ))}
              </View>
            ) : null}
            <AppText variant="small" color={colors.inkSoft} testID={underReview ? 'product-review-hold' : undefined}>
              {!underReview
                ? 'This product is archived and can no longer be edited.'
                : reviewHold?.status === 'CHECKING'
                  ? 'This product is being checked automatically. If everything looks right it goes live by itself; otherwise an admin checks it. Withdraw it to draft to make changes.'
                  : 'An admin will approve it or tell you what to change. To fix something now, withdraw it to draft, correct it and submit it again.'}
            </AppText>
            {underReview ? (
              <View style={{ marginTop: spacing.sm }}>
                <Button
                  title="Withdraw to draft"
                  variant="secondary"
                  size="sm"
                  fullWidth={false}
                  onPress={() => setConfirmWithdraw(true)}
                  testID="product-withdraw"
                />
              </View>
            ) : null}
          </Alert>
        ) : null}

        {product.status === 'SUSPENDED' ? (
          <Alert tone="danger" title="Suspended by the platform team" testID="product-suspended-notice">
            {suspension?.reason ? (
              <AppText variant="small" color={colors.inkSoft} testID="product-suspended-reason">
                Reason: {suspension.reason}
              </AppText>
            ) : null}
            <AppText variant="small" color={colors.inkSoft}>
              It is not visible to buyers. To fix it, correct the listing below: saving any change moves
              it to Draft. It goes live again only after you submit it for review and the team approves
              it.
            </AppText>
          </Alert>
        ) : null}

        {returnsToReview ? (
          <Alert tone="warning" title="This product is live" testID="product-live">
            Saving any change here returns it to draft for re-review, and it stops appearing to buyers
            until the team approves it again.
          </Alert>
        ) : null}

        {readiness.length > 0 && submittable ? (
          <Alert tone="warning" title="Not ready to submit yet" testID="product-readiness">
            {readiness.map((issue) => (
              <AppText key={issue.field} variant="small" color={colors.inkSoft}>
                • {issue.message}
              </AppText>
            ))}
          </Alert>
        ) : null}

        <SaveProblem error={submitProduct.error} />
        <SaveProblem error={withdraw.error} />

        <MediaPanel product={product} editable={editable} />
        <CommonPanel product={product} categoryQuery={categoryQuery} editable={editable} />
        {/* Keyed by whether the channel is on, so removing it does not leave its old terms on screen. */}
        <ChannelPanel
          key={`B2C-${product.channels.includes('B2C')}`}
          product={product}
          channel="B2C"
          editable={editable}
        />
        <ChannelPanel
          key={`B2B-${product.channels.includes('B2B')}`}
          product={product}
          channel="B2B"
          editable={editable}
        />
      </ScrollView>

      <ConfirmDialog
        open={confirmWithdraw}
        title="Withdraw from review?"
        message="The product goes back to draft so you can change it. You will need to submit it for review again."
        confirmLabel="Withdraw to draft"
        loading={withdraw.isPending}
        onCancel={() => setConfirmWithdraw(false)}
        onConfirm={() =>
          withdraw.mutate(product.id, { onSettled: () => setConfirmWithdraw(false) })
        }
        testID="product-withdraw-dialog"
      />
    </KeyboardScreen>
  );
}

/* -------------------------------------------------------------------------- */

function MediaPanel({ product, editable }: { product: SellerProduct; editable: boolean }) {
  const upload = useUploadProductMedia();
  const remove = useDeleteProductMedia();
  const [removing, setRemoving] = useState<string | null>(null);

  return (
    <Card testID="product-media">
      <PanelHeader title="Images" description="The first image is used in listings." />

      <View style={{ gap: spacing.md }}>
        {upload.isError ? (
          <Alert tone="danger" testID="product-media-error">
            {(upload.error as Error).message}
          </Alert>
        ) : null}
        {remove.isError ? <Alert tone="danger">{(remove.error as Error).message}</Alert> : null}

        {product.media.length === 0 ? (
          <AppText variant="small" color={colors.muted}>
            No images yet. At least one is required to submit.
          </AppText>
        ) : (
          <View style={styles.mediaGrid}>
            {product.media.map((asset, index) => (
              <View key={asset.publicId ?? asset.url} style={styles.mediaItem}>
                <Image
                  source={{ uri: asset.url }}
                  style={styles.mediaImage}
                  contentFit="cover"
                  transition={150}
                  cachePolicy="memory-disk"
                  accessibilityLabel={asset.alt ?? `${product.name}, image ${index + 1}`}
                  accessibilityIgnoresInvertColors
                />
                {editable && asset.publicId ? (
                  <Button
                    title="Remove"
                    variant="ghost"
                    size="sm"
                    onPress={() => setRemoving(asset.publicId)}
                    disabled={remove.isPending}
                    testID={`product-media-remove-${index}`}
                  />
                ) : null}
              </View>
            ))}
          </View>
        )}

        {editable ? (
          <>
            <Divider />
            <AppText variant="smallStrong">Add an image</AppText>
            <SellerImagePicker
              // Choosing the picture is the decision; there is no second "Upload" tap.
              onPicked={(file) => upload.mutate({ productId: product.id, file })}
              loading={upload.isPending}
              testID="product-media-add"
            />
            <AppText variant="caption" color={colors.muted}>
              JPEG, PNG, WebP, AVIF or GIF.
            </AppText>
          </>
        ) : null}
      </View>

      <ConfirmDialog
        open={removing !== null}
        title="Remove this image?"
        message="It is taken off the listing and deleted. This cannot be undone."
        confirmLabel="Remove"
        destructive
        loading={remove.isPending}
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (!removing) return;
          remove.mutate(
            { productId: product.id, publicId: removing },
            { onSettled: () => setRemoving(null) },
          );
        }}
        testID="product-media-remove-dialog"
      />
    </Card>
  );
}

/* -------------------------------------------------------------------------- */

const WARRANTY_PROVIDERS = [
  { value: 'MANUFACTURER', label: 'Manufacturer' },
  { value: 'SELLER', label: 'Seller' },
];

function CommonPanel({
  product,
  categoryQuery,
  editable,
}: {
  product: SellerProduct;
  categoryQuery: CategoryQuery;
  editable: boolean;
}) {
  const update = useUpdateProduct();
  const categories = categoryQuery.data ?? [];

  const [form, setForm] = useState({
    name: product.name ?? '',
    brand: product.brand ?? '',
    category: product.category ?? '',
    description: product.description ?? '',
    shortDescription: product.shortDescription ?? '',
    warrantyMonths: product.warranty?.months ? String(product.warranty.months) : '',
    warrantyProvider: product.warranty?.provider ?? 'MANUFACTURER',
    warrantyCoverage: product.warranty?.coverage ?? '',
  });
  const [saved, setSaved] = useState(false);

  const set = (key: keyof typeof form) => (value: string) => {
    setForm((current) => ({ ...current, [key]: value }));
    setSaved(false);
  };

  const hasWarranty = form.warrantyMonths.trim() !== '';
  // Problems found before sending, with the server's own rules (src/lib/fieldRules.js).
  const [problems, setProblems] = useState<Record<string, string>>({});
  const errors: Record<string, string | undefined> = { ...fieldErrorMap(update.error), ...problems };
  const categoryLabel = categoryOptions(categories).find((option) => option.value === form.category)?.label;

  const save = () => {
    if (update.isPending) return;
    setSaved(false);
    const found: Record<string, string> = {};
    const name = checkProductName(form.name);
    const short = checkProductDescription(form.shortDescription, {
      label: 'Short description',
      max: LIMITS.productShortDescription.max,
    });
    const description = checkProductDescription(form.description);
    if (name.error) found.name = name.error;
    if (short.error) found.shortDescription = short.error;
    if (description.error) found.description = description.error;
    setProblems(found);
    if (Object.keys(found).length > 0) return;
    update.mutate(
      {
        productId: product.id,
        patch: {
          name: form.name,
          brand: form.brand,
          category: form.category,
          description: form.description,
          shortDescription: form.shortDescription,
          // No months, no warranty: it is removed, not guessed.
          warranty: hasWarranty
            ? {
                months: Number(form.warrantyMonths),
                provider: form.warrantyProvider,
                ...(form.warrantyCoverage.trim() ? { coverage: form.warrantyCoverage.trim() } : {}),
              }
            : null,
        },
      },
      { onSuccess: () => setSaved(true) },
    );
  };

  return (
    <Card testID="product-details">
      <PanelHeader title="Product details" description="Shared by every channel this product sells in." />

      <SaveProblem
        error={update.error}
        placed={['name', 'brand', 'category', 'shortDescription', 'description', 'warranty.months', 'warranty.coverage']}
      />
      {saved ? (
        <Alert tone="success" testID="product-details-saved">
          Saved.
        </Alert>
      ) : null}

      <View style={{ marginTop: update.error || saved ? spacing.md : 0 }}>
        <Input
          label="Name"
          value={form.name}
          onChangeText={set('name')}
          maxLength={200}
          editable={editable}
          error={errors.name}
          testID="product-edit-name"
        />
        <Input
          label="Brand"
          value={form.brand}
          onChangeText={set('brand')}
          maxLength={120}
          editable={editable}
          error={errors.brand}
          testID="product-edit-brand"
        />

        {editable ? (
          <>
            <Select
              label="Category"
              value={form.category}
              options={categoryOptions(categories)}
              onChange={set('category')}
              placeholder="Choose a category"
              testID="product-edit-category"
            />
            {errors.category ? (
              <AppText variant="caption" color={colors.danger} style={{ marginBottom: spacing.md }}>
                {errors.category}
              </AppText>
            ) : null}
          </>
        ) : (
          <Input label="Category" value={categoryLabel ?? ''} editable={false} />
        )}
        <CategoryNotice query={categoryQuery} />
        {editable ? <RequestCategory categories={categories} onChoose={set('category')} /> : null}

        <Input
          label="Short description"
          value={form.shortDescription}
          onChangeText={set('shortDescription')}
          maxLength={500}
          editable={editable}
          error={errors.shortDescription}
          testID="product-edit-short-description"
        />
        <Input
          label="Description"
          value={form.description}
          onChangeText={set('description')}
          multiline
          editable={editable}
          error={errors.description}
          maxLength={LIMITS.productDescription.max}
            testID="product-edit-description"
        />

        <View style={styles.fieldset}>
          <AppText variant="smallStrong" style={{ marginBottom: spacing.sm }}>
            Warranty
          </AppText>
          <Input
            label="Warranty (months)"
            value={form.warrantyMonths}
            onChangeText={set('warrantyMonths')}
            keyboardType="number-pad"
            maxLength={3}
            hint="12 = 1 year. Leave empty if there is none."
            editable={editable}
            error={errors['warranty.months']}
            testID="product-edit-warranty-months"
          />
          {editable && hasWarranty ? (
            <Select
              label="Provided by"
              value={form.warrantyProvider}
              options={WARRANTY_PROVIDERS}
              onChange={set('warrantyProvider')}
              testID="product-edit-warranty-provider"
            />
          ) : (
            <Input
              label="Provided by"
              value={
                WARRANTY_PROVIDERS.find((option) => option.value === form.warrantyProvider)?.label ?? ''
              }
              editable={false}
            />
          )}
          <Input
            label="What the warranty covers"
            value={form.warrantyCoverage}
            onChangeText={set('warrantyCoverage')}
            multiline
            maxLength={1000}
            editable={editable && hasWarranty}
            error={errors['warranty.coverage']}
            testID="product-edit-warranty-coverage"
          />
        </View>

        {editable ? (
          <Button
            title="Save details"
            onPress={save}
            loading={update.isPending}
            testID="product-details-save"
          />
        ) : null}
      </View>
    </Card>
  );
}

/* -------------------------------------------------------------------------- */

interface TierDraft {
  minQuantity: string;
  maxQuantity: string;
  unitPrice: string;
}

/**
 * One channel's commercial configuration.
 *
 * Saves through its own endpoint. Enabling a channel here does not touch the
 * other one — the backend asserts that, and this form has no way to send the
 * other channel's fields anyway.
 */
function ChannelPanel({
  product,
  channel,
  editable,
}: {
  product: SellerProduct;
  channel: Channel;
  editable: boolean;
}) {
  const isRetail = channel === 'B2C';
  const enabled = product.channels.includes(channel);

  const configure = useConfigureChannel();
  const removeChannel = useRemoveChannel();

  const [open, setOpen] = useState(enabled);
  const [saved, setSaved] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const [retail, setRetail] = useState(() => ({
    mrp: fromMinor(product.b2c?.mrp ?? null),
    retailPrice: fromMinor(product.b2c?.retailPrice ?? null),
    offerPrice: fromMinor(product.b2c?.offerPrice ?? null),
    taxRateBasisPoints: String(product.b2c?.taxRateBasisPoints ?? 0),
    minimumOrderQuantity: String(product.b2c?.minimumOrderQuantity ?? 1),
    deliveryChargeMinor: fromMinor(product.b2c?.deliveryChargeMinor ?? 0),
    returnWindowDays: String(product.b2c?.returnWindowDays ?? 0),
  }));

  const [wholesale, setWholesale] = useState(() => ({
    wholesalePrice: fromMinor(product.b2b?.wholesalePrice ?? null),
    moq: String(product.b2b?.moq ?? 50),
    leadTimeDays: String(product.b2b?.leadTimeDays ?? ''),
    paymentTerms: product.b2b?.paymentTerms ?? '',
    rfqEnabled: product.b2b?.rfqEnabled ?? true,
    chatEnabled: product.b2b?.chatEnabled ?? true,
    negotiationEnabled: product.b2b?.negotiationEnabled ?? true,
  }));

  const [tiers, setTiers] = useState<TierDraft[]>(() =>
    (product.b2b?.tierPrices ?? []).map((tier) => ({
      minQuantity: String(tier.minQuantity),
      maxQuantity: tier.maxQuantity == null ? '' : String(tier.maxQuantity),
      unitPrice: fromMinor(tier.unitPrice),
    })),
  );

  const setRetailField = (key: keyof typeof retail) => (value: string) => {
    setRetail((current) => ({ ...current, [key]: value }));
    setSaved(false);
  };
  const setWholesaleField =
    <K extends keyof typeof wholesale>(key: K) =>
    (value: (typeof wholesale)[K]) => {
      setWholesale((current) => ({ ...current, [key]: value }));
      setSaved(false);
    };

  const errors = fieldErrorMap(configure.error);

  const save = () => {
    setSaved(false);

    const config = isRetail
      ? {
          mrp: moneyField(retail.mrp),
          retailPrice: moneyField(retail.retailPrice),
          offerPrice: moneyField(retail.offerPrice),
          taxRateBasisPoints: Number(retail.taxRateBasisPoints) || 0,
          minimumOrderQuantity: Number(retail.minimumOrderQuantity) || 1,
          deliveryChargeMinor: moneyField(retail.deliveryChargeMinor) ?? 0,
          returnWindowDays: Number(retail.returnWindowDays) || 0,
        }
      : {
          wholesalePrice: moneyField(wholesale.wholesalePrice),
          moq: Number(wholesale.moq) || 1,
          leadTimeDays: wholesale.leadTimeDays ? Number(wholesale.leadTimeDays) : undefined,
          paymentTerms: wholesale.paymentTerms || undefined,
          rfqEnabled: wholesale.rfqEnabled,
          chatEnabled: wholesale.chatEnabled,
          negotiationEnabled: wholesale.negotiationEnabled,
          tierPrices: tiers
            .filter((tier) => tier.minQuantity && tier.unitPrice)
            .map((tier) => ({
              minQuantity: Number(tier.minQuantity),
              maxQuantity: tier.maxQuantity ? Number(tier.maxQuantity) : null,
              unitPrice: moneyField(tier.unitPrice),
            })),
        };

    configure.mutate({ productId: product.id, channel, config }, { onSuccess: () => setSaved(true) });
  };

  const prefix = isRetail ? 'product-b2c' : 'product-b2b';

  return (
    <Card testID={prefix}>
      <PanelHeader
        title={isRetail ? 'Retail (B2C)' : 'Wholesale (B2B)'}
        description={
          isRetail
            ? 'What individual shoppers pay.'
            : 'MOQ, tier pricing and terms for business buyers. Never shown to retail shoppers.'
        }
        action={
          <Badge
            label={enabled ? 'Enabled' : 'Not enabled'}
            tone={enabled ? 'success' : 'neutral'}
            testID={`${prefix}-state`}
          />
        }
      />

      {!open && editable ? (
        <Button
          title={enabled ? 'Edit' : 'Enable'}
          variant="secondary"
          onPress={() => setOpen(true)}
          testID={`${prefix}-open`}
        />
      ) : null}

      {open ? (
        <View>
          <SaveProblem
            error={configure.error}
            placed={['mrp', 'retailPrice', 'offerPrice', 'wholesalePrice', 'moq']}
          />
          <SaveProblem error={removeChannel.error} />
          {saved ? (
            <Alert tone="success" testID={`${prefix}-saved`}>{`${channel} configuration saved.`}</Alert>
          ) : null}

          <View
            style={{ marginTop: configure.error || removeChannel.error || saved ? spacing.md : 0 }}
          >
            {isRetail ? (
              <>
                <Input
                  label="MRP (₹)"
                  value={retail.mrp}
                  onChangeText={setRetailField('mrp')}
                  keyboardType="decimal-pad"
                  editable={editable}
                  error={errors.mrp ?? badAmount(retail.mrp)}
                  testID="product-b2c-mrp"
                />
                <Input
                  label="Selling price (₹)"
                  value={retail.retailPrice}
                  onChangeText={setRetailField('retailPrice')}
                  keyboardType="decimal-pad"
                  editable={editable}
                  error={errors.retailPrice ?? badAmount(retail.retailPrice)}
                  testID="product-b2c-retail-price"
                />
                <Input
                  label="Offer price (₹)"
                  value={retail.offerPrice}
                  onChangeText={setRetailField('offerPrice')}
                  keyboardType="decimal-pad"
                  editable={editable}
                  error={errors.offerPrice ?? badAmount(retail.offerPrice)}
                  testID="product-b2c-offer-price"
                />
                <Input
                  label="Tax (basis points)"
                  value={retail.taxRateBasisPoints}
                  onChangeText={setRetailField('taxRateBasisPoints')}
                  keyboardType="number-pad"
                  hint="1800 = 18%"
                  editable={editable}
                  testID="product-b2c-tax"
                />
                <Input
                  label="Min quantity"
                  value={retail.minimumOrderQuantity}
                  onChangeText={setRetailField('minimumOrderQuantity')}
                  keyboardType="number-pad"
                  editable={editable}
                  testID="product-b2c-min-quantity"
                />
                <Input
                  label="Delivery charge (₹)"
                  value={retail.deliveryChargeMinor}
                  onChangeText={setRetailField('deliveryChargeMinor')}
                  keyboardType="decimal-pad"
                  editable={editable}
                  error={badAmount(retail.deliveryChargeMinor)}
                  testID="product-b2c-delivery-charge"
                />
                <Input
                  label="Return window (days)"
                  value={retail.returnWindowDays}
                  onChangeText={setRetailField('returnWindowDays')}
                  keyboardType="number-pad"
                  editable={editable}
                  testID="product-b2c-return-window"
                />
              </>
            ) : (
              <>
                <Input
                  label="Wholesale price (₹)"
                  value={wholesale.wholesalePrice}
                  onChangeText={setWholesaleField('wholesalePrice')}
                  keyboardType="decimal-pad"
                  editable={editable}
                  error={errors.wholesalePrice ?? badAmount(wholesale.wholesalePrice)}
                  testID="product-b2b-wholesale-price"
                />
                <Input
                  label="MOQ"
                  value={wholesale.moq}
                  onChangeText={setWholesaleField('moq')}
                  keyboardType="number-pad"
                  editable={editable}
                  error={errors.moq}
                  testID="product-b2b-moq"
                />
                <Input
                  label="Lead time (days)"
                  value={wholesale.leadTimeDays}
                  onChangeText={setWholesaleField('leadTimeDays')}
                  keyboardType="number-pad"
                  editable={editable}
                  testID="product-b2b-lead-time"
                />
                <Input
                  label="Payment terms"
                  value={wholesale.paymentTerms}
                  onChangeText={setWholesaleField('paymentTerms')}
                  maxLength={1000}
                  editable={editable}
                  testID="product-b2b-payment-terms"
                />

                <AppText variant="smallStrong">Buyer contact options</AppText>
                <Checkbox
                  label="Accept quote requests (RFQ)"
                  checked={wholesale.rfqEnabled}
                  onChange={setWholesaleField('rfqEnabled')}
                  disabled={!editable}
                  testID="product-b2b-rfq"
                />
                <Checkbox
                  label="Allow price negotiation"
                  checked={wholesale.negotiationEnabled}
                  onChange={setWholesaleField('negotiationEnabled')}
                  disabled={!editable}
                  testID="product-b2b-negotiation"
                />
                <Checkbox
                  label="Allow buyers to message you"
                  checked={wholesale.chatEnabled}
                  onChange={setWholesaleField('chatEnabled')}
                  disabled={!editable}
                  testID="product-b2b-chat"
                />

                <TierEditor
                  tiers={tiers}
                  onChange={(next) => {
                    setTiers(next);
                    setSaved(false);
                  }}
                  editable={editable}
                  moq={wholesale.moq}
                />
              </>
            )}

            {editable ? (
              <View style={{ gap: spacing.sm, marginTop: spacing.md }}>
                <Button
                  title={`Save ${channel}`}
                  onPress={save}
                  loading={configure.isPending}
                  testID={`${prefix}-save`}
                />
                {enabled && product.channels.length > 1 ? (
                  <Button
                    title="Remove this channel"
                    variant="ghost"
                    onPress={() => setConfirmRemove(true)}
                    disabled={removeChannel.isPending}
                    testID={`${prefix}-remove`}
                  />
                ) : null}
              </View>
            ) : null}
          </View>
        </View>
      ) : null}

      <ConfirmDialog
        open={confirmRemove}
        title={isRetail ? 'Stop selling this at retail?' : 'Stop selling this wholesale?'}
        message={
          isRetail
            ? 'The retail price and terms for this product are removed. The wholesale side is not touched.'
            : 'The wholesale price, tiers and terms for this product are removed. The retail side is not touched.'
        }
        confirmLabel="Remove this channel"
        destructive
        loading={removeChannel.isPending}
        onCancel={() => setConfirmRemove(false)}
        onConfirm={() =>
          removeChannel.mutate(
            { productId: product.id, channel },
            { onSettled: () => setConfirmRemove(false) },
          )
        }
        testID={`${prefix}-remove-dialog`}
      />
    </Card>
  );
}

/** Quantity bands. The server rejects overlaps and names the offending band. */
function TierEditor({
  tiers,
  onChange,
  editable,
  moq,
}: {
  tiers: TierDraft[];
  onChange: (next: TierDraft[]) => void;
  editable: boolean;
  moq: string;
}) {
  const update = (index: number, key: keyof TierDraft, value: string) =>
    onChange(tiers.map((tier, position) => (position === index ? { ...tier, [key]: value } : tier)));

  const first = tiers[0];
  const firstPrice = first ? toMinor(first.unitPrice) : null;

  return (
    <View style={{ marginTop: spacing.md, gap: spacing.sm }}>
      <AppText variant="smallStrong">
        Tier pricing{' '}
        <AppText variant="small" color={colors.muted}>
          — bands must not overlap
        </AppText>
      </AppText>

      {tiers.map((tier, index) => (
        <View key={index} style={styles.fieldset} testID={`product-tier-${index}`}>
          <Row align="flex-start">
            <View style={{ flex: 1 }}>
              <Input
                label="From qty"
                value={tier.minQuantity}
                onChangeText={(value) => update(index, 'minQuantity', value)}
                keyboardType="number-pad"
                editable={editable}
                testID={`product-tier-${index}-from`}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Input
                label="To qty"
                value={tier.maxQuantity}
                onChangeText={(value) => update(index, 'maxQuantity', value)}
                keyboardType="number-pad"
                hint="Blank = and above"
                editable={editable}
                testID={`product-tier-${index}-to`}
              />
            </View>
          </Row>
          <Input
            label="Unit price (₹)"
            value={tier.unitPrice}
            onChangeText={(value) => update(index, 'unitPrice', value)}
            keyboardType="decimal-pad"
            editable={editable}
            error={badAmount(tier.unitPrice)}
            testID={`product-tier-${index}-price`}
          />
          {editable ? (
            <Button
              title="Remove"
              variant="ghost"
              size="sm"
              onPress={() => onChange(tiers.filter((_, position) => position !== index))}
              testID={`product-tier-${index}-remove`}
            />
          ) : null}
        </View>
      ))}

      {editable ? (
        <Button
          title="Add a band"
          variant="secondary"
          size="sm"
          fullWidth={false}
          onPress={() =>
            onChange([
              ...tiers,
              { minQuantity: tiers.length === 0 ? String(moq || 1) : '', maxQuantity: '', unitPrice: '' },
            ])
          }
          testID="product-tier-add"
        />
      ) : null}

      {first ? (
        <AppText variant="caption" color={colors.muted}>
          Example: {first.minQuantity || '?'}+ at {firstPrice === null ? '—' : formatMoney(firstPrice)} each.
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xxxl },
  mediaGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  mediaItem: { width: 96, gap: spacing.xs },
  mediaImage: {
    width: 96,
    height: 96,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceSunken,
  },
  fieldset: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
});

export default ProductEditor;
