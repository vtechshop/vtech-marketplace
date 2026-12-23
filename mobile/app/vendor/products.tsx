import React, { useState } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';
import { SizedImage } from '../../src/components/SizedImage';
import { Stack, useRouter } from 'expo-router';
import { ApiError } from '../../src/api/client';
import { useAuth } from '../../src/auth/AuthProvider';
import { SELLER_PERMISSIONS, fieldErrorMap } from '../../src/features/vendor/sellerProfile';
import {
  PRODUCT_ACTIONS,
  PRODUCT_STATUS_FILTERS,
  PRODUCT_STATUS_TONE,
  SUBMITTABLE_STATUSES,
  availableProductActions,
  useSellerProducts,
  useSetProductStatus,
  useSubmitProduct,
  type ProductAction,
  type SellerProduct,
} from '../../src/features/vendor/sellerProducts';
import { useDebouncedValue } from '../../src/lib/useDebouncedValue';
import { formatMoney } from '../../src/lib/money';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Input,
  Loading,
  Row,
  Select,
  colors,
  radius,
  spacing,
} from '../../src/ui';
import { PagedListFoot, PagedListRefreshError } from '../../src/components/PagedListStates';
import { loadNextOnScroll } from '../../src/lib/pagedList';

/**
 * ==========================================================================
 *  YOUR PRODUCTS — `pages/vendor/VendorProducts.jsx`
 * ==========================================================================
 *
 * Status is the organising idea, because it is what a seller acts on: drafts
 * need finishing, rejected listings need fixing, pending ones need waiting on.
 * "Submit for review" is offered inline for anything that can be submitted, and
 * the server answers with what is missing when it is not ready.
 *
 * Paginated and virtualised: a seller with four thousand listings must not pull
 * four thousand rows to a handset. Search and the status filter are the
 * server's own (`status`, `search` on `GET /vendor/products`) — nothing is
 * filtered on the phone.
 *
 * The badge shows the SERVER's lifecycle value. The app maps it to a colour and
 * to which buttons the website offers for it, and nothing more.
 *
 * Unpublish and Delete sit beside Edit, as on the website (`PRODUCT_ACTIONS`).
 * Each asks first and says what will happen; the server's answer — a refusal
 * included — is shown as it is.
 */
export default function VendorProducts() {
  const router = useRouter();

  const [term, setTerm] = useState('');
  const [status, setStatus] = useState('');
  const search = useDebouncedValue(term, 350).trim();

  const query = useSellerProducts({ search: search || undefined, status: status || undefined });
  const submitProduct = useSubmitProduct();
  const changeStatus = useSetProductStatus();
  const { user } = useAuth();
  const canManage = (user?.permissions ?? []).includes(SELLER_PERMISSIONS.CATALOG_MANAGE);

  // The action waiting on the seller's confirmation, and what the last one did.
  const [confirming, setConfirming] = useState<{ action: ProductAction; product: SellerProduct } | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const askTo = (action: ProductAction, product: SellerProduct) => {
    changeStatus.reset();
    setDone(null);
    setConfirming({ action, product });
  };
  const closeConfirm = () => {
    if (changeStatus.isPending) return;
    setConfirming(null);
    changeStatus.reset();
  };
  const confirmAction = () => {
    if (!confirming) return;
    const { action, product } = confirming;
    changeStatus.mutate(
      { productId: product.id, status: PRODUCT_ACTIONS[action].status },
      {
        onSuccess: () => {
          setConfirming(null);
          setDone(PRODUCT_ACTIONS[action].done(product));
        },
      },
    );
  };
  const confirmCopy = confirming ? PRODUCT_ACTIONS[confirming.action] : null;

  const products = query.data?.pages.flatMap((page) => page.items) ?? [];
  const total = query.data?.pages[0]?.total;
  const filtering = Boolean(search || status);

  const submitIssues = Object.entries(fieldErrorMap(submitProduct.error));

  const header = (
    <View style={{ gap: spacing.md, marginBottom: spacing.md }}>
      <Row justify="space-between" align="flex-start">
        <View style={{ flex: 1 }}>
          <AppText variant="title" accessibilityRole="header">
            Your products
          </AppText>
          {total !== undefined ? (
            <AppText variant="small" color={colors.muted} testID="vendor-product-total">
              {total} {total === 1 ? 'product' : 'products'}
            </AppText>
          ) : null}
        </View>
        <Button
          title="Add product"
          size="sm"
          fullWidth={false}
          onPress={() => router.push('/vendor/product/new' as never)}
          testID="vendor-product-add"
        />
      </Row>

      {done ? (
        <Alert tone="success" title="Done" testID="vendor-product-action-done">
          <AppText variant="small" color={colors.inkSoft}>
            {done}
          </AppText>
        </Alert>
      ) : null}

      {submitProduct.isError ? (
        <Alert tone="danger" title="Could not submit" testID="vendor-product-submit-error">
          <AppText variant="small" color={colors.inkSoft}>
            {(submitProduct.error as Error).message}
          </AppText>
          {submitIssues.map(([field, message]) => (
            <AppText key={field} variant="caption" color={colors.inkSoft}>
              • {message}
            </AppText>
          ))}
        </Alert>
      ) : null}

      <View>
        <Input
          label="Search"
          value={term}
          onChangeText={setTerm}
          placeholder="Name, SKU or brand"
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          maxLength={120}
          testID="vendor-product-search"
        />
        <Select
          label="Status"
          value={status}
          options={PRODUCT_STATUS_FILTERS}
          onChange={setStatus}
          testID="vendor-product-status"
        />
      </View>
    </View>
  );

  const renderItem = ({ item }: { item: SellerProduct }) => {
    const image = item.media?.[0]?.url;
    const open = () => router.push(`/vendor/product/${item.id}` as never);
    const submitting = submitProduct.isPending && submitProduct.variables === item.id;
    const allowed = availableProductActions(item.status);

    return (
      <Card testID={`vendor-product-${item.id}`}>
        <Row align="flex-start" gap={spacing.md}>
          {image ? (
            <SizedImage
              uri={image}
              displayWidth={64}
              style={styles.thumb}
              contentFit="cover"
              transition={150}
              cachePolicy="memory-disk"
              accessibilityIgnoresInvertColors
            />
          ) : (
            <View style={styles.thumb} />
          )}

          <View style={{ flex: 1, gap: spacing.xs }}>
            <AppText variant="bodyStrong" numberOfLines={2}>
              {item.name}
            </AppText>
            <Row style={{ flexWrap: 'wrap' }} gap={spacing.xs}>
              <Badge label={item.status} tone={PRODUCT_STATUS_TONE[item.status] ?? 'neutral'} />
              {(item.channels ?? []).map((channel) => (
                <Badge key={channel} label={channel === 'B2C' ? 'Retail' : 'Wholesale'} tone="brand" />
              ))}
            </Row>
            {item.status === 'SUSPENDED' ? (
              <AppText variant="caption" color={colors.danger} testID={`vendor-product-${item.id}-suspended`}>
                Taken down by the platform team. Edit it to correct it: it moves to Draft and needs review
                again.
              </AppText>
            ) : null}
            <AppText variant="caption" color={colors.muted}>
              SKU {item.sku}
              {item.b2c ? ` · Retail ${formatMoney(item.b2c.offerPrice ?? item.b2c.retailPrice)}` : ''}
              {item.b2b
                ? ` · Wholesale ${formatMoney(item.b2b.wholesalePrice)} (MOQ ${item.b2b.moq})`
                : ''}
            </AppText>
          </View>
        </Row>

        {SUBMITTABLE_STATUSES.includes(item.status) ? (
          <View style={{ marginTop: spacing.md }}>
            <Button
              title="Submit for review"
              size="sm"
              onPress={() => submitProduct.mutate(item.id)}
              loading={submitting}
              disabled={submitProduct.isPending && !submitting}
              testID={`vendor-product-submit-${item.id}`}
            />
          </View>
        ) : null}
        {/* Edit, Unpublish and Delete side by side; each takes an equal share of a narrow phone. */}
        <View style={styles.actions} testID={`vendor-product-actions-${item.id}`}>
          <View style={{ flex: 1 }}>
            <Button
              title="Edit"
              variant="secondary"
              size="sm"
              onPress={open}
              testID={`vendor-product-edit-${item.id}`}
            />
          </View>
          {canManage && allowed.unpublish ? (
            <View style={{ flex: 1 }}>
              <Button
                title="Unpublish"
                variant="secondary"
                size="sm"
                onPress={() => askTo('unpublish', item)}
                testID={`vendor-product-unpublish-${item.id}`}
              />
            </View>
          ) : null}
          {canManage && allowed.delete ? (
            <View style={{ flex: 1 }}>
              <Button
                title="Delete"
                variant="ghost"
                size="sm"
                onPress={() => askTo('delete', item)}
                testID={`vendor-product-delete-${item.id}`}
              />
            </View>
          ) : null}
        </View>
      </Card>
    );
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <Stack.Screen options={{ title: 'Your products' }} />

      <FlatList
        testID="vendor-products-list"
        // What is loaded is shown. A later page, or a refresh, that failed takes
        // nothing away: the failure is said beside the rows, not instead of them.
        data={products}
        keyExtractor={(product) => product.id}
        renderItem={renderItem}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, flexGrow: 1 }}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={10}
        windowSize={7}
        onEndReachedThreshold={0.6}
        onEndReached={() => {
          // Not while a page is loading, and not straight after one FAILED — the
          // end of the list is still on screen, and asking again by itself would
          // be a request loop. "Try again" at the foot asks again.
          loadNextOnScroll(query);
        }}
        refreshing={query.isRefetching && !query.isFetchingNextPage}
        onRefresh={() => void query.refetch()}
        ListHeaderComponent={
          <>
            {/* A refresh that failed: said here, with the rows still shown below. */}
            <PagedListRefreshError query={query} testID="vendor-products" />
            {header}
          </>
        }
        ListEmptyComponent={
          query.isPending ? (
            <Loading label="Loading your catalogue…" />
          ) : query.isError && !query.data ? (
            <ErrorState
              title="Could not load your products"
              message={(query.error as ApiError).message}
              onRetry={(query.error as ApiError).isRetryable ? () => void query.refetch() : undefined}
              testID="vendor-product-error"
            />
          ) : (
            <EmptyState
              title={filtering ? 'No products match' : 'No products yet'}
              description={
                filtering
                  ? 'Try a different search or status filter.'
                  : 'Create your first listing. It starts as a draft and goes live once our team approves it.'
              }
              actionLabel={filtering ? undefined : 'Add your first product'}
              onAction={filtering ? undefined : () => router.push('/vendor/product/new' as never)}
            />
          )
        }
        ListFooterComponent={<PagedListFoot query={query} what="products" testID="vendor-products" />}
      />

      <ConfirmDialog
        open={confirming !== null}
        title={confirmCopy?.title ?? ''}
        message={confirming && confirmCopy ? confirmCopy.explain(confirming.product) : undefined}
        confirmLabel={confirmCopy?.confirmLabel}
        destructive={confirming?.action === 'delete'}
        loading={changeStatus.isPending}
        onCancel={closeConfirm}
        onConfirm={confirmAction}
        testID="vendor-product-action-dialog"
      >
        {changeStatus.isError ? (
          <Alert tone="danger" title="That did not go through" testID="vendor-product-action-error">
            <AppText variant="small" color={colors.inkSoft}>
              {(changeStatus.error as Error).message}
            </AppText>
          </Alert>
        ) : null}
      </ConfirmDialog>
    </View>
  );
}

const styles = StyleSheet.create({
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  thumb: {
    width: 64,
    height: 64,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceSunken,
  },
});
