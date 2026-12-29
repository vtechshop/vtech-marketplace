import React, { useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { errorMessage, formatDate } from '../../../components/admin';
import { SECTION_LABELS } from '../../stores/sectionCatalog';
import { REASON_MAX, REASON_MIN, useAdminStoreDesign, useRemoveStoreDesign } from './useAdminStores';
import { Alert, AppText, Badge, Button, Card, ConfirmDialog, Input, Row, Skeleton, colors, radius, spacing } from '../../../ui';

/**
 * ==========================================================================
 *  A STORE'S DESIGN, FOR ADMINISTRATORS (SaaS S6d)
 * ==========================================================================
 *
 * The website's features/admin/AdminStoreDesignCard.jsx, on the same API:
 * what shoppers see (the published version, sections, menus, About page),
 * whether the seller's draft differs, the kept revisions and the collections.
 * Read-only. REMOVE DESIGN (with `store:moderate`) takes the published design
 * down with a reason the seller sees; they keep their draft and may publish
 * again.
 */

const KIND_LABELS: Record<string, string> = { MANUAL: 'Hand-picked', CATEGORY: 'Category' };

export function AdminStoreDesignCard({ storeId, canModerate }: { storeId: string; canModerate: boolean }) {
  const router = useRouter();
  const query = useAdminStoreDesign(storeId);
  const remove = useRemoveStoreDesign();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const [removed, setRemoved] = useState(false);

  if (query.isPending) {
    return (
      <Card style={{ gap: spacing.sm }} testID="admin-store-design">
        <AppText variant="heading">Store design</AppText>
        <Skeleton height={120} rounded={radius.lg} />
      </Card>
    );
  }
  if (query.isError) {
    return (
      <Card style={{ gap: spacing.sm }} testID="admin-store-design">
        <AppText variant="heading">Store design</AppText>
        <Alert tone="danger" title="Could not load the design" testID="admin-store-design-error">
          {errorMessage(query.error)}
        </Alert>
      </Card>
    );
  }

  const { design, collections, revisions, imageCount, store } = query.data;
  const published = design.published;
  const sections = published?.homepage?.sections ?? [];
  const menus = published?.navigation ?? { header: [], footer: [] };
  const about = published?.pages?.about ?? null;
  const theme = (published ?? design.draft).theme;
  const reasonOk = reason.trim().length >= REASON_MIN;
  const openPreview = (suffix: string) => router.push(`/admin/store/${storeId}/design${suffix}` as never);

  const confirm = () => {
    if (!reasonOk) return;
    remove.mutate(
      { storeId, reason: reason.trim() },
      { onSuccess: () => setRemoved(true), onSettled: () => setAsking(false) },
    );
  };

  return (
    <Card style={{ gap: spacing.md }} testID="admin-store-design">
      <View style={{ gap: spacing.xs }}>
        <AppText variant="heading">Store design</AppText>
        <AppText variant="small" color={colors.muted}>
          {published
            ? `Version ${design.version}, published ${formatDate(design.publishedAt)}`
            : design.removal
              ? 'Removed: shoppers see the marketplace’s look'
              : 'Never published: shoppers see the marketplace’s look'}
        </AppText>
      </View>

      {removed ? (
        <Alert tone="success" title="Design removed" testID="admin-store-design-removed">
          Shoppers now see the marketplace’s look. The seller was told in the app and can publish again.
        </Alert>
      ) : null}
      {remove.isError ? (
        <Alert tone="danger" title="Not removed" testID="admin-store-design-remove-error">
          {errorMessage(remove.error)}
        </Alert>
      ) : null}
      {design.removal ? (
        <Alert
          tone="warning"
          title={`Removed on ${formatDate(design.removal.at)} (version ${design.removal.version})`}
          testID="admin-store-design-removal"
        >
          {design.removal.reason}
        </Alert>
      ) : null}

      <View style={{ gap: spacing.xs }} testID="admin-store-design-summary">
        <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
          <Badge label={published ? 'Published' : 'Not published'} tone={published ? 'success' : 'neutral'} />
          {design.hasUnpublishedChanges ? <Badge label="Draft has changes" tone="warning" /> : null}
        </Row>
        <AppText variant="caption" color={colors.muted}>
          Theme: {theme.preset}
          {theme.brand ? `, brand ${theme.brand}` : ''} · {imageCount} uploaded {imageCount === 1 ? 'picture' : 'pictures'}
        </AppText>
      </View>

      {published ? (
        <View style={{ gap: spacing.sm }}>
          <AppText variant="smallStrong">Home page sections</AppText>
          <AppText variant="small" testID="admin-store-design-sections">
            {sections.length ? sections.map((section, index) => `${index + 1}. ${SECTION_LABELS[section.type] ?? section.type}`).join('\n') : 'No sections.'}
          </AppText>
          <AppText variant="smallStrong">Menus</AppText>
          <AppText variant="small" testID="admin-store-design-menus">
            {`Header: ${menus.header.map((item) => item.label).join(', ') || 'the default'}\nFooter: ${
              menus.footer.map((item) => item.label).join(', ') || 'the default'
            }`}
          </AppText>
          <AppText variant="smallStrong">About page</AppText>
          <AppText variant="small" testID="admin-store-design-about">
            {about
              ? `${about.heading ?? 'About us'}: ${about.body.slice(0, 280)}${about.body.length > 280 ? '…' : ''}`
              : 'None.'}
          </AppText>
        </View>
      ) : null}

      <View style={{ gap: spacing.xs }}>
        <AppText variant="smallStrong">Collections</AppText>
        {collections.length ? (
          <View style={{ gap: spacing.xs }} testID="admin-store-design-collections">
            {collections.map((collection) => (
              <Row key={collection.id} gap={spacing.sm} style={{ flexWrap: 'wrap', alignItems: 'center' }}>
                <AppText variant="small">{collection.title}</AppText>
                <AppText variant="caption" color={colors.muted}>
                  {KIND_LABELS[collection.kind ?? 'MANUAL'] ?? collection.kind}
                  {(collection.kind ?? 'MANUAL') === 'MANUAL' ? `, ${collection.productCount} products` : ''}
                  {collection.handle ? ` · /store/${store.slug}/collections/${collection.handle}` : ''}
                </AppText>
                {collection.visible === false ? <Badge label="Hidden" tone="warning" /> : null}
              </Row>
            ))}
          </View>
        ) : (
          <AppText variant="small" color={colors.muted} testID="admin-store-design-collections">
            No collections.
          </AppText>
        )}
      </View>

      <View style={{ gap: spacing.xs }}>
        <AppText variant="smallStrong">Published versions</AppText>
        {revisions.length ? (
          <View style={{ gap: spacing.xs }} testID="admin-store-design-revisions">
            {revisions.map((revision) => (
              <View key={revision.version} style={{ flexDirection: 'row', gap: spacing.sm, alignItems: 'center', flexWrap: 'wrap' }} testID={`admin-store-design-revision-${revision.version}`}>
                <AppText variant="small">
                  Version {revision.version}, {formatDate(revision.publishedAt)}
                  {revision.restoredFrom ? ` (restored from ${revision.restoredFrom})` : ''}
                </AppText>
                {revision.live ? <Badge label="Live" tone="success" /> : null}
                <Button
                  title="View"
                  size="sm"
                  variant="ghost"
                  fullWidth={false}
                  onPress={() => openPreview(`?view=revision&version=${revision.version}`)}
                  testID={`admin-store-design-revision-view-${revision.version}`}
                />
              </View>
            ))}
          </View>
        ) : (
          <AppText variant="small" color={colors.muted}>
            None yet.
          </AppText>
        )}
      </View>

      {published ? (
        <Button title="View as shoppers see it" variant="secondary" onPress={() => openPreview('')} testID="admin-store-design-view" />
      ) : null}
      <Button title="View the seller’s draft" variant="secondary" onPress={() => openPreview('?view=draft')} testID="admin-store-design-view-draft" />
      {canModerate && published ? (
        <Button
          title="Remove design"
          variant="danger"
          onPress={() => {
            setReason('');
            setRemoved(false);
            remove.reset();
            setAsking(true);
          }}
          testID="admin-store-design-remove"
        />
      ) : null}

      <ConfirmDialog
        open={asking}
        title="Remove this store’s design?"
        message="Shoppers will see the marketplace’s standard look: no theme, no sections, the default menus, no About page and no collection pages. The store stays open and keeps selling. The seller keeps their draft, sees your reason in the app, and can publish again."
        confirmLabel="Remove design"
        destructive
        loading={remove.isPending}
        onConfirm={confirm}
        onCancel={() => setAsking(false)}
        testID="admin-store-design-confirm"
      >
        <Input
          label="Reason (the seller sees this)"
          value={reason}
          onChangeText={setReason}
          maxLength={REASON_MAX}
          multiline
          hint={`At least ${REASON_MIN} characters.`}
          error={reason && !reasonOk ? `At least ${REASON_MIN} characters.` : undefined}
          testID="admin-store-design-reason"
        />
      </ConfirmDialog>
    </Card>
  );
}

export default AdminStoreDesignCard;
