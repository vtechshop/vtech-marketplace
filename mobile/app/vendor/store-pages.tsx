import React, { useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { DesignRemovedNotice } from '../../src/features/stores/DesignRemovedNotice';
import { RichText } from '../../src/features/stores/StoreSections';
import {
  usePublishStoreDesign,
  useSaveStorePages,
  useStoreDesign,
  type DraftPages,
  type StoreDesign,
} from '../../src/features/stores/useStoreDesign';
import { NAVIGATION_LIMITS as L } from '../../src/features/stores/sectionCatalog';
import { Alert, AppText, Button, Card, Input, Skeleton, colors, radius, spacing } from '../../src/ui';

/**
 * ==========================================================================
 *  ABOUT PAGE (SaaS S6c) — the website's /vendor/store/pages
 * ==========================================================================
 *
 * The store's About page, at /store/<slug>/pages/about once published: plain
 * text with the few marks of a Text section, drawn as text. The Contact page
 * needs no writing: it shows the store's contact details. Returns, shipping
 * and refunds are not written here: the marketplace's own policies govern
 * every order, and every store's footer links to them.
 */

const NO_ABOUT: DraftPages['about'] = null;

export default function StorePagesScreen() {
  const query = useStoreDesign();
  const error = query.error as { code?: string; message: string } | null;
  const disabled = query.isError && error?.code === 'FEATURE_DISABLED';

  return (
    <View style={styles.page}>
      <Stack.Screen options={{ title: 'About page' }} />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={query.isRefetching} onRefresh={() => void query.refetch()} />}
        testID="pages-page"
      >
        <View style={{ gap: spacing.xs }}>
          <AppText variant="title" accessibilityRole="header">
            About page
          </AppText>
          <AppText variant="small" color={colors.muted}>
            Tell shoppers who you are. Shoppers see it once you publish. Your Contact page shows the details in Store
            settings.
          </AppText>
        </View>
        {query.isPending ? <Skeleton height={240} rounded={radius.lg} /> : null}
        {disabled ? (
          <Alert tone="info" title="Store design is not switched on yet" testID="pages-disabled">
            Store pages arrive with store design. Nothing is lost while it is off.
          </Alert>
        ) : null}
        {query.isError && !disabled ? (
          <Alert tone="danger" title="Could not load your page">
            {error?.message}
          </Alert>
        ) : null}
        {query.isSuccess ? <DesignRemovedNotice design={query.data.design} /> : null}
        {query.isSuccess ? <AboutWorkspace design={query.data.design} /> : null}
      </ScrollView>
    </View>
  );
}

function AboutWorkspace({ design }: { design: StoreDesign }) {
  const router = useRouter();
  const save = useSaveStorePages();
  const publish = usePublishStoreDesign();
  const saved = design.draft.pages?.about ?? NO_ABOUT;
  const [shown, setShown] = useState(saved);
  const [heading, setHeading] = useState(saved?.heading ?? '');
  const [body, setBody] = useState(saved?.body ?? '');
  const [notice, setNotice] = useState<string | null>(null);

  // The draft changed on the server (saved, published, restored): show it.
  if (shown !== saved) {
    setShown(saved);
    setHeading(saved?.heading ?? '');
    setBody(saved?.body ?? '');
  }

  const dirty = (saved?.heading ?? '') !== heading || (saved?.body ?? '') !== body;
  const failure = save.error as { message: string; fieldErrors?: { message: string }[] } | null;
  const write = (about: DraftPages['about'], text: string) => {
    setNotice(null);
    publish.reset();
    save.mutate({ about }, { onSuccess: () => setNotice(text) });
  };

  return (
    <View style={{ gap: spacing.md }}>
      <Card style={{ gap: spacing.sm }}>
        <Input
          label="Heading (optional)"
          value={heading}
          maxLength={L.aboutHeadingMax}
          onChangeText={setHeading}
          hint="Left empty, the page is called “About us”."
          testID="pages-about-heading"
        />
        <Input
          label="Your story"
          value={body}
          maxLength={L.aboutBodyMax}
          multiline
          onChangeText={setBody}
          hint={`**bold**, *italic*, lines starting “- ” for a list. ${body.length} / ${L.aboutBodyMax}`}
          testID="pages-about-body"
        />
        {body.trim() ? (
          <View style={styles.preview} testID="pages-about-preview">
            <AppText variant="caption" color={colors.muted}>
              How it reads
            </AppText>
            <RichText text={body} />
          </View>
        ) : null}
      </Card>

      {failure ? (
        <Alert tone="danger" title="Could not save your page" testID="pages-error">
          {[failure.message, ...(failure.fieldErrors ?? []).map((item) => item.message)].join('\n')}
        </Alert>
      ) : null}
      {publish.isError ? (
        <Alert tone="danger" title="Could not publish" testID="pages-publish-error">
          {(publish.error as { message: string }).message}
        </Alert>
      ) : null}
      {notice ? (
        <Alert tone="success" testID="pages-notice">
          {notice}
        </Alert>
      ) : null}

      <Button
        title="Save draft"
        loading={save.isPending}
        disabled={!dirty}
        onPress={() =>
          body.trim()
            ? write({ heading: heading.trim() || null, body }, 'Draft saved. Publish when ready.')
            : write(null, 'About page removed from your draft.')
        }
        testID="pages-save"
      />
      <Button
        title="Publish"
        variant="secondary"
        loading={publish.isPending}
        disabled={dirty || !design.canPublish}
        onPress={() => {
          setNotice(null);
          save.reset();
          publish.mutate(undefined, { onSuccess: () => setNotice('Published. Shoppers now see this page.') });
        }}
        testID="pages-publish"
      />
      {saved && !dirty ? (
        <Button
          title="Remove the page"
          variant="ghost"
          onPress={() => write(null, 'About page removed from your draft.')}
          testID="pages-remove"
        />
      ) : null}
      <Button
        title="Preview draft"
        variant="ghost"
        onPress={() => router.push('/vendor/store-preview' as never)}
        testID="pages-preview"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, gap: spacing.md, paddingBottom: spacing.xxl },
  preview: { gap: spacing.xs, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.border, borderRadius: radius.md, padding: spacing.md },
});
