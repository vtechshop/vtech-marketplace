import React, { useMemo, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { DesignRemovedNotice } from '../../src/features/stores/DesignRemovedNotice';
import { StoreLinkField } from '../../src/features/stores/StoreLinkField';
import {
  usePublishStoreDesign,
  useSaveStoreNavigation,
  useStoreDesign,
  type DesignReferences,
  type DraftNavItem,
  type StoreDesign,
} from '../../src/features/stores/useStoreDesign';
import { NAVIGATION_LIMITS as L } from '../../src/features/stores/sectionCatalog';
import { Alert, AppText, Badge, Button, Card, Input, Row, Skeleton, colors, radius, spacing } from '../../src/ui';

/**
 * ==========================================================================
 *  MENUS (SaaS S6c) — the website's /vendor/store/navigation
 * ==========================================================================
 *
 * The store's header menu (under its name, on every store screen) and footer
 * links: each a name and a link chosen from the store's own pages. Saved as a
 * draft; shoppers see it once published. A menu left empty shows the default
 * one. The footer always ends with the marketplace's policy pages, which the
 * seller cannot change. The same endpoints as the website.
 */

type MenuKey = 'header' | 'footer';
type Item = DraftNavItem & { key: string };

const MENUS: { key: MenuKey; title: string; max: number; empty: string }[] = [
  { key: 'header', title: 'Header menu', max: L.headerMax, empty: 'Empty: shoppers see “Home” and “All products”.' },
  { key: 'footer', title: 'Footer links', max: L.footerMax, empty: 'Empty: shoppers see “About us” and “Contact”, when you have them.' },
];

let nextKey = 1;
const keyed = (item: DraftNavItem): Item => ({ ...item, key: `n${nextKey++}` });
const NO_ITEMS: DraftNavItem[] = [];
const payloadOf = (items: DraftNavItem[]) => items.map(({ label, link }) => ({ label, link }));

/** Server problems by menu item: `navigation.header.2.link` or `body.footer.0.label` (ApiError.fieldErrors). */
type FieldProblems = { fieldErrors?: { field: string; message: string }[] } | null;
function problemsByItem(error: FieldProblems) {
  const map: Record<string, string[]> = {};
  for (const item of error?.fieldErrors ?? []) {
    const match = /(header|footer)\.(\d+)/.exec(item.field ?? '');
    if (!match) continue;
    (map[`${match[1]}.${match[2]}`] ??= []).push(item.message);
  }
  return map;
}

export default function StoreNavigationScreen() {
  const query = useStoreDesign();
  const error = query.error as { code?: string; message: string } | null;
  const disabled = query.isError && error?.code === 'FEATURE_DISABLED';

  return (
    <View style={styles.page}>
      <Stack.Screen options={{ title: 'Menus' }} />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={query.isRefetching} onRefresh={() => void query.refetch()} />}
        testID="navigation-page"
      >
        <View style={{ gap: spacing.xs }}>
          <AppText variant="title" accessibilityRole="header">
            Menus
          </AppText>
          <AppText variant="small" color={colors.muted}>
            The links at the top and bottom of every page of your store. Shoppers see changes once you publish them.
          </AppText>
        </View>
        {query.isPending ? <Skeleton height={240} rounded={radius.lg} /> : null}
        {disabled ? (
          <Alert tone="info" title="Store design is not switched on yet" testID="navigation-disabled">
            Menus arrive with store design. Nothing is lost while it is off.
          </Alert>
        ) : null}
        {query.isError && !disabled ? (
          <Alert tone="danger" title="Could not load your menus">
            {error?.message}
          </Alert>
        ) : null}
        {query.isSuccess ? <DesignRemovedNotice design={query.data.design} /> : null}
        {query.isSuccess ? <Workspace design={query.data.design} references={query.data.references?.products ?? {}} /> : null}
      </ScrollView>
    </View>
  );
}

function Workspace({ design, references }: { design: StoreDesign; references: DesignReferences['products'] }) {
  const router = useRouter();
  const save = useSaveStoreNavigation();
  const publish = usePublishStoreDesign();
  const savedHeader = design.draft.navigation?.header ?? NO_ITEMS;
  const savedFooter = design.draft.navigation?.footer ?? NO_ITEMS;
  const [shown, setShown] = useState({ header: savedHeader, footer: savedFooter });
  const [menus, setMenus] = useState<Record<MenuKey, Item[]>>(() => ({
    header: savedHeader.map(keyed),
    footer: savedFooter.map(keyed),
  }));
  const [notice, setNotice] = useState<string | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});

  // The draft changed on the server (saved, published, restored): show it.
  if (shown.header !== savedHeader || shown.footer !== savedFooter) {
    setShown({ header: savedHeader, footer: savedFooter });
    setMenus({ header: savedHeader.map(keyed), footer: savedFooter.map(keyed) });
  }

  const dirty = useMemo(
    () =>
      JSON.stringify({ header: payloadOf(menus.header), footer: payloadOf(menus.footer) }) !==
      JSON.stringify({ header: payloadOf(savedHeader), footer: payloadOf(savedFooter) }),
    [menus, savedHeader, savedFooter],
  );
  const problems = { ...problemsByItem(save.error as FieldProblems), ...problemsByItem(publish.error as FieldProblems) };
  const nameOf = (id: string) => names[id] ?? references[id]?.name ?? 'A product';
  const remember = (id: string, name: string) => setNames((current) => ({ ...current, [id]: name }));

  const change = (menu: MenuKey, updater: (list: Item[]) => Item[]) => {
    setNotice(null);
    setMenus((current) => ({ ...current, [menu]: updater(current[menu]) }));
  };

  return (
    <View style={{ gap: spacing.md }}>
      {MENUS.map((menu) => (
        <Card key={menu.key} style={{ gap: spacing.sm }} testID={`navigation-${menu.key}`}>
          <AppText variant="heading">{menu.title}</AppText>
          <AppText variant="caption" color={colors.muted}>
            Up to {menu.max} links.
          </AppText>
          {menus[menu.key].length === 0 ? (
            <AppText variant="small" color={colors.muted}>
              {menu.empty}
            </AppText>
          ) : null}
          {menus[menu.key].map((item, index, list) => {
            const here = problems[`${menu.key}.${index}`] ?? [];
            const update = (changes: Partial<DraftNavItem>) =>
              change(menu.key, (items) => items.map((other) => (other.key === item.key ? { ...other, ...changes } : other)));
            const move = (step: number) =>
              change(menu.key, (items) => {
                const next = [...items];
                const [moved] = next.splice(index, 1);
                next.splice(index + step, 0, moved);
                return next;
              });
            return (
              <View
                key={item.key}
                style={[styles.item, here.length ? { borderColor: colors.danger } : null]}
                testID={`navigation-${menu.key}-item-${index}`}
              >
                <Input
                  label="Name"
                  value={item.label}
                  maxLength={L.labelMax}
                  onChangeText={(label) => update({ label })}
                  testID={`navigation-${menu.key}-label-${index}`}
                />
                <StoreLinkField
                  link={item.link}
                  required
                  onChange={(link) => link && update({ link })}
                  nameOf={nameOf}
                  remember={remember}
                  testIDPrefix={`navigation-${menu.key}-link-${index}`}
                />
                <Row gap={spacing.xs} style={{ flexWrap: 'wrap' }}>
                  <Button title="↑" size="sm" variant="secondary" fullWidth={false} disabled={index === 0} onPress={() => move(-1)} testID={`navigation-${menu.key}-up-${index}`} />
                  <Button title="↓" size="sm" variant="secondary" fullWidth={false} disabled={index === list.length - 1} onPress={() => move(1)} testID={`navigation-${menu.key}-down-${index}`} />
                  <Button
                    title="Remove"
                    size="sm"
                    variant="ghost"
                    fullWidth={false}
                    onPress={() => change(menu.key, (items) => items.filter((other) => other.key !== item.key))}
                    testID={`navigation-${menu.key}-remove-${index}`}
                  />
                </Row>
                {here.length ? (
                  <View testID={`navigation-${menu.key}-problems-${index}`}>
                    {here.map((message, at) => (
                      <AppText key={at} variant="caption" color={colors.danger}>
                        • {message}
                      </AppText>
                    ))}
                  </View>
                ) : null}
              </View>
            );
          })}
          <Button
            title="Add a link"
            variant="secondary"
            disabled={menus[menu.key].length >= menu.max}
            onPress={() => change(menu.key, (items) => [...items, keyed({ label: '', link: { kind: 'storeHome' } })])}
            testID={`navigation-${menu.key}-add`}
          />
        </Card>
      ))}

      <Card style={{ gap: spacing.xs }}>
        <AppText variant="smallStrong">Always in your footer</AppText>
        <AppText variant="small" color={colors.muted}>
          The marketplace’s returns and replacement, refund, shipping, cancellation, terms and privacy pages. Every order
          follows them, so they are shown on every store and cannot be changed here.
        </AppText>
      </Card>

      {save.isError ? (
        <Alert tone="danger" title="Could not save your menus" testID="navigation-error">
          {(save.error as { message: string }).message}
        </Alert>
      ) : null}
      {publish.isError ? (
        <Alert tone="danger" title="Could not publish" testID="navigation-publish-error">
          {(publish.error as { message: string }).message}
        </Alert>
      ) : null}
      {notice ? (
        <Alert tone="success" testID="navigation-notice">
          {notice}
        </Alert>
      ) : null}

      <Button
        title="Save draft"
        loading={save.isPending}
        disabled={!dirty}
        onPress={() => {
          setNotice(null);
          publish.reset();
          save.mutate(
            { header: payloadOf(menus.header), footer: payloadOf(menus.footer) },
            { onSuccess: () => setNotice('Draft saved. Preview it, then publish when ready.') },
          );
        }}
        testID="navigation-save"
      />
      <Button
        title="Publish"
        variant="secondary"
        loading={publish.isPending}
        disabled={dirty || !design.canPublish}
        onPress={() => {
          setNotice(null);
          save.reset();
          publish.mutate(undefined, { onSuccess: () => setNotice('Published. Shoppers now see these menus.') });
        }}
        testID="navigation-publish"
      />
      {!dirty && design.hasUnpublishedChanges ? <Badge tone="warning" label="Your draft has unpublished changes" /> : null}
      {dirty ? (
        <AppText variant="caption" color={colors.muted}>
          Save your changes before publishing.
        </AppText>
      ) : null}
      <Button
        title="Preview draft"
        variant="ghost"
        onPress={() => router.push('/vendor/store-preview' as never)}
        testID="navigation-preview"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, gap: spacing.md, paddingBottom: spacing.xxl },
  item: { gap: spacing.sm, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: spacing.md },
});
