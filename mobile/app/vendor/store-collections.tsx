import React, { useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Stack } from 'expo-router';
import { ProductPicker } from '../../src/components/ads/Pickers';
import {
  useCreateStoreCollection,
  useDeleteStoreCollection,
  useStoreCollection,
  useStoreCollections,
  useUpdateStoreCollection,
  type StoreCollection,
} from '../../src/features/stores/useStoreDesign';
import { COLLECTION_LIMITS as L } from '../../src/features/stores/sectionCatalog';
import { Alert, AppText, Button, Card, ConfirmDialog, Input, Row, Skeleton, colors, radius, spacing } from '../../src/ui';

/**
 * ==========================================================================
 *  COLLECTIONS (SaaS S6b) — the website's /vendor/store/collections
 * ==========================================================================
 *
 * A seller's own hand-picked groups of products, shown on their home page
 * with a "Featured collection" section. Only the seller's own products can be
 * added (the server checks each one); shoppers see only those on sale. A
 * collection on the page cannot be deleted until its section is removed
 * (409 COLLECTION_IN_USE, shown in the server's words).
 */
export default function StoreCollectionsScreen() {
  const list = useStoreCollections();
  const error = list.error as { code?: string; message: string } | null;
  const disabled = list.isError && error?.code === 'FEATURE_DISABLED';
  const [editing, setEditing] = useState<string | null>(null); // null | 'new' | id

  return (
    <View style={styles.page}>
      <Stack.Screen options={{ title: 'Collections' }} />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={list.isRefetching} onRefresh={() => void list.refetch()} />}
        testID="collections-page"
      >
        <View style={{ gap: spacing.xs }}>
          <AppText variant="title" accessibilityRole="header">
            Collections
          </AppText>
          <AppText variant="small" color={colors.muted}>
            Group some of your products to feature them on your store’s home page. Up to {L.perStore} collections of{' '}
            {L.productsMax} products each.
          </AppText>
        </View>

        {list.isPending ? <Skeleton height={160} rounded={radius.lg} /> : null}
        {disabled ? (
          <Alert tone="info" title="Store design is not switched on yet" testID="collections-disabled">
            Collections arrive with store design.
          </Alert>
        ) : null}
        {list.isError && !disabled ? (
          <Alert tone="danger" title="Could not load your collections">
            {error?.message}
          </Alert>
        ) : null}

        {list.isSuccess ? (
          <>
            {editing ? (
              <CollectionEditor id={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />
            ) : (
              <Button
                title="New collection"
                disabled={list.data.length >= L.perStore}
                onPress={() => setEditing('new')}
                testID="collections-new"
              />
            )}
            {list.data.length === 0 ? (
              <AppText variant="small" color={colors.muted} testID="collections-empty">
                No collections yet.
              </AppText>
            ) : null}
            {list.data.map((collection) => (
              <CollectionRow key={collection.id} collection={collection} onEdit={() => setEditing(collection.id)} />
            ))}
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}

function CollectionRow({ collection, onEdit }: { collection: StoreCollection; onEdit: () => void }) {
  const remove = useDeleteStoreCollection();
  const [confirming, setConfirming] = useState(false);
  return (
    <Card style={{ gap: spacing.sm }} testID={`collections-item-${collection.id}`}>
      <AppText variant="bodyStrong">{collection.title}</AppText>
      <AppText variant="caption" color={colors.muted}>
        {collection.productCount} {collection.productCount === 1 ? 'product' : 'products'}
      </AppText>
      <Row gap={spacing.sm}>
        <Button title="Edit" size="sm" variant="secondary" fullWidth={false} onPress={onEdit} testID="collections-edit" />
        <Button title="Delete" size="sm" variant="ghost" fullWidth={false} onPress={() => setConfirming(true)} testID="collections-delete" />
      </Row>
      {remove.isError ? (
        <AppText variant="caption" color={colors.danger} testID="collections-delete-error">
          {(remove.error as { message: string }).message}
        </AppText>
      ) : null}
      <ConfirmDialog
        open={confirming}
        title={`Delete “${collection.title}”?`}
        message="The products stay; only this grouping is deleted."
        confirmLabel="Delete"
        destructive
        loading={remove.isPending}
        onCancel={() => setConfirming(false)}
        onConfirm={() => remove.mutate(collection.id, { onSettled: () => setConfirming(false) })}
        testID="collections-delete-confirm"
      />
    </Card>
  );
}

function CollectionEditor({ id, onDone }: { id: string | null; onDone: () => void }) {
  const existing = useStoreCollection(id);
  if (id && existing.isPending) return <Skeleton height={200} rounded={radius.lg} />;
  if (id && existing.isError) {
    return (
      <Alert tone="danger" title="Could not load this collection">
        {(existing.error as { message: string }).message}
      </Alert>
    );
  }
  return <CollectionForm collection={id ? (existing.data ?? null) : null} onDone={onDone} />;
}

function CollectionForm({ collection, onDone }: { collection: StoreCollection | null; onDone: () => void }) {
  const create = useCreateStoreCollection();
  const update = useUpdateStoreCollection();
  const [title, setTitle] = useState(collection?.title ?? '');
  const [description, setDescription] = useState(collection?.description ?? '');
  const [products, setProducts] = useState<{ id: string; name: string }[]>(
    () => collection?.products?.map((product) => ({ id: product.id, name: product.name })) ?? [],
  );
  const [pickerKey, setPickerKey] = useState(0);
  const write = collection ? update : create;
  const failure = write.error as { message: string; fieldErrors?: { message: string }[] } | null;

  const submit = () => {
    const body = { title, description, productIds: products.map((product) => product.id) };
    if (collection) update.mutate({ id: collection.id, ...body }, { onSuccess: onDone });
    else create.mutate(body, { onSuccess: onDone });
  };

  return (
    <Card style={{ gap: spacing.sm }} testID="collections-form">
      <AppText variant="heading">{collection ? 'Edit collection' : 'New collection'}</AppText>
      <Input label="Name" value={title} maxLength={L.titleMax} onChangeText={setTitle} testID="collections-title" />
      <Input
        label="Description (optional)"
        value={description}
        maxLength={L.descriptionMax}
        multiline
        onChangeText={setDescription}
      />
      <AppText variant="smallStrong">Products</AppText>
      {products.length === 0 ? (
        <AppText variant="caption" color={colors.muted}>
          No products yet.
        </AppText>
      ) : null}
      {products.map((product) => (
        <View key={product.id} style={styles.productRow} testID={`collections-product-${product.id}`}>
          <AppText variant="small" style={{ flex: 1 }} numberOfLines={1}>
            {product.name}
          </AppText>
          <Button
            title="Remove"
            size="sm"
            variant="ghost"
            fullWidth={false}
            onPress={() => setProducts((list) => list.filter((other) => other.id !== product.id))}
          />
        </View>
      ))}
      {products.length < L.productsMax ? (
        <ProductPicker
          key={pickerKey}
          value=""
          label="Add a product"
          channel="B2C"
          onChange={(productId, picked) => {
            if (!productId) return;
            setProducts((list) =>
              list.some((other) => other.id === productId) ? list : [...list, { id: productId, name: picked?.name ?? 'A product' }],
            );
            setPickerKey((n) => n + 1);
          }}
          testID="collections-picker"
        />
      ) : null}
      {failure ? (
        <Alert tone="danger" title="Could not save this collection" testID="collections-error">
          {[failure.message, ...(failure.fieldErrors ?? []).map((item) => item.message)].join('\n')}
        </Alert>
      ) : null}
      <Button title="Save collection" loading={write.isPending} onPress={submit} testID="collections-save" />
      <Button title="Cancel" variant="secondary" onPress={onDone} />
    </Card>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, gap: spacing.md, paddingBottom: spacing.xxl },
  productRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
});
