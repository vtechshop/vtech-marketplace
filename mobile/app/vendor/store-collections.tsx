import React, { useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { ProductPicker } from '../../src/components/ads/Pickers';
import { useSellerCategories } from '../../src/features/vendor/sellerProducts';
import { useMyStore } from '../../src/features/stores/useMyStore';
import {
  useCreateStoreCollection,
  useDeleteStoreCollection,
  useStoreCollection,
  useStoreCollections,
  useUpdateStoreCollection,
  type StoreCollection,
} from '../../src/features/stores/useStoreDesign';
import {
  COLLECTION_KINDS,
  COLLECTION_LIMITS as L,
  HANDLE_PATTERN,
  type CollectionKind,
} from '../../src/features/stores/sectionCatalog';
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
  Select,
  Skeleton,
  colors,
  radius,
  spacing,
} from '../../src/ui';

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
 *
 * S6c. Every collection has its own page (/store/<slug>/collections/<web
 * address>), and is either hand-picked or a whole platform category (its
 * subcategories included; only the seller's own products show). A hidden one
 * shows nowhere. Menus can link to collections too.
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
            Group your products to feature them on your home page, link them from your menus, and give each its own page. Up
            to {L.perStore} collections: up to {L.productsMax} picked products each, or everything you sell in a category.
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
  const store = useMyStore();
  const router = useRouter();
  const ref = collection.ref ?? collection.handle ?? collection.id;
  const path = store.data?.slug ? `/store/${store.data.slug}/collections/${ref}` : null;
  const visible = collection.visible !== false;
  const live = store.data?.status === 'PUBLISHED' && visible;
  return (
    <Card style={{ gap: spacing.sm }} testID={`collections-item-${collection.id}`}>
      <Row gap={spacing.sm} align="center">
        <AppText variant="bodyStrong" style={{ flexShrink: 1 }}>
          {collection.title}
        </AppText>
        {!visible ? <Badge label="Hidden" tone="warning" testID="collections-hidden" /> : null}
      </Row>
      <AppText variant="caption" color={colors.muted}>
        {collection.kind === 'CATEGORY'
          ? `Everything in ${collection.category?.name ?? 'a category'}`
          : `${collection.productCount} ${collection.productCount === 1 ? 'product' : 'products'}`}
      </AppText>
      {path ? (
        <AppText variant="caption" color={colors.muted} testID="collections-path">
          {path}
        </AppText>
      ) : null}
      <Row gap={spacing.sm}>
        <Button title="Edit" size="sm" variant="secondary" fullWidth={false} onPress={onEdit} testID="collections-edit" />
        {live && path ? (
          <Button
            title="View page"
            size="sm"
            variant="ghost"
            fullWidth={false}
            onPress={() => router.push(path as never)}
            testID="collections-view"
          />
        ) : null}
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
        message="The products stay; only this grouping, and its page, are deleted."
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
  const categories = useSellerCategories();
  const [kind, setKind] = useState<CollectionKind>(collection?.kind ?? 'MANUAL');
  const [categoryId, setCategoryId] = useState(collection?.category?.id ?? '');
  const [handle, setHandle] = useState(collection?.handle ?? '');
  const [visible, setVisible] = useState(collection?.visible ?? true);
  const handleProblem = handle && !HANDLE_PATTERN.test(handle) ? 'Use lowercase letters, numbers and single hyphens.' : undefined;
  const [products, setProducts] = useState<{ id: string; name: string }[]>(
    () => collection?.products?.map((product) => ({ id: product.id, name: product.name })) ?? [],
  );
  const [pickerKey, setPickerKey] = useState(0);
  const write = collection ? update : create;
  const failure = write.error as { message: string; fieldErrors?: { message: string }[] } | null;

  const submit = () => {
    const body = {
      title,
      description,
      kind,
      visible,
      ...(handle.trim() ? { handle: handle.trim() } : {}),
      ...(kind === 'CATEGORY'
        ? { productIds: [], ...(categoryId ? { categoryId } : {}) }
        : { productIds: products.map((product) => product.id) }),
    };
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
      <Input
        label="Web address (optional)"
        value={handle}
        maxLength={L.handleMax}
        autoCapitalize="none"
        onChangeText={(next) => setHandle(next.toLowerCase())}
        error={handleProblem}
        hint={collection ? 'Changing it breaks links people have saved.' : 'Left empty, it is made from the name.'}
        testID="collections-handle"
      />
      <Select
        label="What it shows"
        value={kind}
        options={COLLECTION_KINDS}
        onChange={(next) => setKind(next as CollectionKind)}
        testID="collections-kind"
      />
      {kind === 'CATEGORY' ? (
        <Select
          label="Category"
          value={categoryId}
          placeholder="Choose a category"
          options={(categories.data ?? []).map((category) => ({ value: category.id, label: category.name }))}
          onChange={setCategoryId}
          hint="Everything you sell in this category and its subcategories, newest first."
          testID="collections-category"
        />
      ) : null}
      <Checkbox
        label="Show this collection"
        description="A hidden collection is kept, but shows nowhere: not on your page, your menus or its own page."
        checked={visible}
        onChange={setVisible}
        testID="collections-visible"
      />
      {kind === 'MANUAL' ? (
        <>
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
        </>
      ) : null}
      {failure ? (
        <Alert tone="danger" title="Could not save this collection" testID="collections-error">
          {[failure.message, ...(failure.fieldErrors ?? []).map((item) => item.message)].join('\n')}
        </Alert>
      ) : null}
      <Button title="Save collection" loading={write.isPending} disabled={Boolean(handleProblem)} onPress={submit} testID="collections-save" />
      <Button title="Cancel" variant="secondary" onPress={onDone} />
    </Card>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, gap: spacing.md, paddingBottom: spacing.xxl },
  productRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
});
