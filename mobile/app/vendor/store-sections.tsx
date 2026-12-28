import React, { useMemo, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { Image } from 'expo-image';
import { ProductPicker } from '../../src/components/ads/Pickers';
import { SellerImagePicker } from '../../src/components/vendor/SellerImagePicker';
import { useSellerCategories } from '../../src/features/vendor/sellerProducts';
import {
  usePublishStoreDesign,
  useSaveStoreSections,
  useStoreCollections,
  useStoreDesign,
  useUploadSectionImage,
  type DesignReferences,
  type StoreDesign,
} from '../../src/features/stores/useStoreDesign';
import {
  GRID_SOURCES,
  LINK_KINDS,
  SECTION_LABELS,
  SECTION_LIMITS as L,
  SECTION_TYPES,
  SECTIONS_MAX,
  TRUST_BADGES,
  newSettings,
  settingsPayload,
  type DraftSection,
  type SectionImage,
  type SectionLink,
  type SectionType,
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
 *  HOME PAGE SECTIONS (SaaS S6b) — the website's /vendor/store/sections
 * ==========================================================================
 *
 * The seller builds their store's home page from ten kinds of section: adds
 * them, fills them in, moves them up and down, removes them. "Save draft"
 * sends the whole list; shoppers see nothing until "Publish" (which
 * publishes the theme and the sections together, as one new version).
 * "Preview" shows the saved draft as shoppers would see it.
 *
 * The SERVER checks everything (every setting, and that every product,
 * collection and picture is the store's own); its problems are shown on the
 * section they belong to. The same endpoints as the website.
 */

type Item = DraftSection & { key: string };

let nextKey = 1;
const keyed = (section: DraftSection): Item => ({ ...section, key: `s${nextKey++}` });
const NO_SECTIONS: DraftSection[] = [];
const payloadOf = (sections: DraftSection[]) =>
  sections.map(({ id, type, settings }) => ({ ...(id ? { id } : {}), type, settings: settingsPayload(type, settings) }));

/** Server problems, by section: `body.sections.3.settings.heading` → 3 (ApiError.fieldErrors). */
type FieldProblems = { fieldErrors?: { field: string; message: string }[] } | null;
function problemsBySection(error: FieldProblems) {
  const map: Record<number, string[]> = {};
  for (const item of error?.fieldErrors ?? []) {
    const match = /sections\.(\d+)(?:\.(.*))?$/.exec(item.field ?? '');
    if (!match) continue;
    (map[Number(match[1])] ??= []).push(item.message);
  }
  return map;
}

export default function StoreSectionsScreen() {
  const query = useStoreDesign();
  const error = query.error as { code?: string; message: string } | null;
  const disabled = query.isError && error?.code === 'FEATURE_DISABLED';

  return (
    <View style={styles.page}>
      <Stack.Screen options={{ title: 'Home page sections' }} />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={query.isRefetching} onRefresh={() => void query.refetch()} />}
        testID="sections-page"
      >
        <View style={{ gap: spacing.xs }}>
          <AppText variant="title" accessibilityRole="header">
            Home page sections
          </AppText>
          <AppText variant="small" color={colors.muted}>
            Build your store’s home page from sections. Shoppers see changes only after you publish them; all your
            products are always listed below.
          </AppText>
        </View>

        {query.isPending ? <Skeleton height={300} rounded={radius.lg} /> : null}

        {disabled ? (
          <Alert tone="info" title="Store design is not switched on yet" testID="sections-disabled">
            Your store keeps the marketplace’s look for now. Nothing is lost while it is off.
          </Alert>
        ) : null}

        {query.isError && !disabled ? (
          <Alert tone="danger" title="Could not load your sections" testID="sections-load-error">
            <AppText variant="small">{error?.message}</AppText>
          </Alert>
        ) : null}

        {query.isSuccess ? (
          <Workspace design={query.data.design} references={query.data.references?.products ?? {}} />
        ) : null}
      </ScrollView>
    </View>
  );
}

function PublishState({ design }: { design: StoreDesign }) {
  let badge: { tone: 'success' | 'warning'; label: string } = { tone: 'success', label: `Published · version ${design.version}` };
  if (design.version === 0) badge = { tone: 'warning', label: 'Not published yet' };
  else if (design.hasUnpublishedChanges) badge = { tone: 'warning', label: 'Unpublished changes' };
  return <Badge tone={badge.tone} label={badge.label} testID="sections-state" />;
}

function Workspace({ design, references }: { design: StoreDesign; references: DesignReferences['products'] }) {
  const router = useRouter();
  const save = useSaveStoreSections();
  const publish = usePublishStoreDesign();
  const savedDraft = design.draft.homepage?.sections ?? NO_SECTIONS;
  const [shownDraft, setShownDraft] = useState(savedDraft);
  const [sections, setSections] = useState<Item[]>(() => savedDraft.map(keyed));
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState<SectionType>('hero');
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});

  // The draft changed on the server (saved, published, restored): show it.
  if (shownDraft !== savedDraft) {
    setShownDraft(savedDraft);
    setSections(savedDraft.map(keyed));
  }

  const dirty = useMemo(
    () => JSON.stringify(payloadOf(sections)) !== JSON.stringify(payloadOf(savedDraft)),
    [sections, savedDraft],
  );
  const problems = problemsBySection(save.error as FieldProblems);
  const publishProblems = problemsBySection(publish.error as FieldProblems);
  const nameOf = (id: string) => names[id] ?? references[id]?.name ?? 'A product';

  const change = (updater: (list: Item[]) => Item[]) => {
    setNotice(null);
    setSections(updater);
  };
  const move = (index: number, step: number) =>
    change((list) => {
      const next = [...list];
      const [item] = next.splice(index, 1);
      next.splice(index + step, 0, item);
      return next;
    });

  return (
    <View style={{ gap: spacing.md }}>
      <Row justify="space-between" gap={spacing.sm}>
        <PublishState design={design} />
      </Row>

      {sections.length === 0 ? (
        <AppText variant="small" color={colors.muted} testID="sections-empty">
          No sections yet. Shoppers see your products under your store’s name. Add a section below.
        </AppText>
      ) : null}

      {sections.map((section, index) => {
        const sectionProblems = [...(problems[index] ?? []), ...(publishProblems[index] ?? [])];
        const isOpen = open === section.key;
        return (
          <Card key={section.key} style={{ gap: spacing.sm, ...(sectionProblems.length ? { borderColor: colors.danger } : {}) }} testID={`sections-item-${index}`}>
            <Row justify="space-between" gap={spacing.sm}>
              <AppText variant="bodyStrong" style={{ flexShrink: 1 }} testID={`sections-type-${index}`}>
                {index + 1}. {SECTION_LABELS[section.type]}
              </AppText>
            </Row>
            <Row gap={spacing.xs} style={{ flexWrap: 'wrap' }}>
              <Button title="↑" size="sm" variant="secondary" fullWidth={false} disabled={index === 0} onPress={() => move(index, -1)} testID={`sections-up-${index}`} accessibilityHint={`Moves ${SECTION_LABELS[section.type]} up`} />
              <Button title="↓" size="sm" variant="secondary" fullWidth={false} disabled={index === sections.length - 1} onPress={() => move(index, 1)} testID={`sections-down-${index}`} accessibilityHint={`Moves ${SECTION_LABELS[section.type]} down`} />
              <Button title={isOpen ? 'Close' : 'Edit'} size="sm" variant="secondary" fullWidth={false} onPress={() => setOpen(isOpen ? null : section.key)} testID={`sections-edit-${index}`} />
              <Button title="Remove" size="sm" variant="ghost" fullWidth={false} onPress={() => setConfirmRemove(section.key)} testID={`sections-remove-${index}`} />
            </Row>
            {sectionProblems.length ? (
              <View testID={`sections-problems-${index}`}>
                {sectionProblems.map((message, at) => (
                  <AppText key={at} variant="caption" color={colors.danger}>
                    • {message}
                  </AppText>
                ))}
              </View>
            ) : null}
            {isOpen ? (
              <SectionForm
                section={section}
                nameOf={nameOf}
                remember={(id, name) => setNames((current) => ({ ...current, [id]: name }))}
                onChange={(settings) =>
                  change((list) => list.map((other) => (other.key === section.key ? { ...other, settings } : other)))
                }
              />
            ) : null}
          </Card>
        );
      })}

      <Card style={{ gap: spacing.sm }}>
        <Select
          label="Add a section"
          value={adding}
          options={SECTION_TYPES.map(({ type, label, description }) => ({ value: type, label, detail: description }))}
          onChange={(value) => setAdding(value as SectionType)}
          testID="sections-add-type"
        />
        <Button
          title="Add section"
          disabled={sections.length >= SECTIONS_MAX}
          onPress={() => {
            const section = keyed({ type: adding, settings: newSettings(adding) });
            change((list) => [...list, section]);
            setOpen(section.key);
          }}
          testID="sections-add"
        />
        <AppText variant="caption" color={colors.muted}>
          Up to {SECTIONS_MAX} sections.
        </AppText>
      </Card>

      {save.isError ? (
        <Alert tone="danger" title="Could not save your sections" testID="sections-error">
          {(save.error as { message: string }).message}
        </Alert>
      ) : null}
      {publish.isError ? (
        <Alert tone="danger" title="Could not publish" testID="sections-publish-error">
          {(publish.error as { message: string }).message}
        </Alert>
      ) : null}
      {notice ? (
        <Alert tone="success" testID="sections-notice">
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
          save.mutate(payloadOf(sections), {
            onSuccess: () => setNotice('Draft saved. Preview it, then publish when ready.'),
          });
        }}
        testID="sections-save"
      />
      {dirty ? (
        <Button
          title="Undo changes"
          variant="secondary"
          onPress={() => {
            setSections(savedDraft.map(keyed));
            save.reset();
            setNotice(null);
          }}
          testID="sections-reset"
        />
      ) : (
        <Button
          title="Preview draft"
          variant="secondary"
          onPress={() => router.push('/vendor/store-preview' as never)}
          testID="sections-preview"
        />
      )}
      <Button
        title="Publish"
        variant="secondary"
        loading={publish.isPending}
        disabled={dirty || !design.canPublish || !design.hasUnpublishedChanges}
        onPress={() => {
          setNotice(null);
          save.reset();
          publish.mutate(undefined, { onSuccess: () => setNotice('Published. Shoppers now see these sections.') });
        }}
        testID="sections-publish"
      />
      {dirty ? (
        <AppText variant="caption" color={colors.muted}>
          Save your draft to preview or publish it.
        </AppText>
      ) : null}
      <Button
        title="Manage collections"
        variant="ghost"
        onPress={() => router.push('/vendor/store-collections' as never)}
        testID="sections-collections"
      />

      <ConfirmDialog
        open={confirmRemove !== null}
        title="Remove this section?"
        message="It is removed from your draft. Shoppers keep seeing it until you save and publish."
        confirmLabel="Remove"
        destructive
        onCancel={() => setConfirmRemove(null)}
        onConfirm={() => {
          change((list) => list.filter((section) => section.key !== confirmRemove));
          setConfirmRemove(null);
        }}
        testID="sections-remove-confirm"
      />
    </View>
  );
}

type FormProps = {
  section: Item;
  onChange: (settings: Record<string, any>) => void;
  nameOf: (id: string) => string;
  remember: (id: string, name: string) => void;
};

function SectionForm({ section, onChange, nameOf, remember }: FormProps) {
  const s = section.settings;
  const set = (changes: Record<string, unknown>) => onChange({ ...s, ...changes });
  switch (section.type) {
    case 'hero':
      return (
        <View>
          <Input label="Heading" value={s.heading} maxLength={L.headingMax} onChangeText={(heading) => set({ heading })} testID="field-heading" />
          <Input label="Subheading (optional)" value={s.subheading ?? ''} maxLength={L.subheadingMax} onChangeText={(subheading) => set({ subheading })} />
          <ImageField label="Picture (optional)" image={s.image} onChange={(image) => set({ image })} />
          <Select
            label="Text position"
            value={s.align}
            options={[
              { value: 'left', label: 'Left' },
              { value: 'center', label: 'Centre' },
            ]}
            onChange={(align) => set({ align })}
          />
          <Input
            label="Button label (optional)"
            value={s.cta?.label ?? ''}
            maxLength={L.ctaLabelMax}
            onChangeText={(label) => set({ cta: label || s.cta?.link ? { label, link: s.cta?.link ?? { kind: 'storeHome' } } : null })}
            testID="field-cta-label"
          />
          {s.cta ? (
            <>
              <LinkField link={s.cta.link} required onChange={(link) => set({ cta: { ...s.cta, link } })} nameOf={nameOf} remember={remember} />
              <Button title="Remove the button" variant="ghost" fullWidth={false} onPress={() => set({ cta: null })} />
            </>
          ) : null}
        </View>
      );
    case 'featuredCollection':
      return <FeaturedCollectionForm s={s} set={set} />;
    case 'productGrid':
      return <ProductGridForm s={s} set={set} nameOf={nameOf} remember={remember} />;
    case 'imageWithText':
      return (
        <View>
          <ImageField label="Picture" image={s.image} onChange={(image) => set({ image })} />
          <Input label="Heading" value={s.heading} maxLength={L.headingMax} onChangeText={(heading) => set({ heading })} testID="field-heading" />
          <Input label="Text (optional)" value={s.body ?? ''} maxLength={L.imageWithTextBodyMax} multiline onChangeText={(body) => set({ body })} />
          <Select
            label="Picture side (on a wide screen)"
            value={s.imageSide}
            options={[
              { value: 'left', label: 'Left' },
              { value: 'right', label: 'Right' },
            ]}
            onChange={(imageSide) => set({ imageSide })}
          />
        </View>
      );
    case 'richText':
      return (
        <View>
          <Input label="Heading (optional)" value={s.heading ?? ''} maxLength={L.headingMax} onChangeText={(heading) => set({ heading })} testID="field-heading" />
          <Input
            label="Text"
            value={s.body}
            maxLength={L.richTextBodyMax}
            multiline
            onChangeText={(body) => set({ body })}
            hint="**bold**, *italic*, lines starting with “- ” make a list, “1. ” a numbered list."
            testID="field-body"
          />
        </View>
      );
    case 'banner':
      return (
        <View>
          <ImageField label="Picture" image={s.image} onChange={(image) => set({ image })} />
          <LinkField link={s.link} onChange={(link) => set({ link })} nameOf={nameOf} remember={remember} />
        </View>
      );
    case 'testimonials':
      return (
        <ItemsForm
          s={s}
          set={set}
          max={L.testimonialsMax}
          blank={{ quote: '', name: '' }}
          addLabel="Add a quote"
          note="Shown as shared by your store. Use only words your customers really wrote."
          fields={[
            { key: 'quote', label: 'Quote', max: L.testimonialQuoteMax, multiline: true },
            { key: 'name', label: 'Name', max: L.testimonialNameMax },
          ]}
        />
      );
    case 'faq':
      return (
        <ItemsForm
          s={s}
          set={set}
          max={L.faqMax}
          blank={{ question: '', answer: '' }}
          addLabel="Add a question"
          fields={[
            { key: 'question', label: 'Question', max: L.faqQuestionMax },
            { key: 'answer', label: 'Answer', max: L.faqAnswerMax, multiline: true },
          ]}
        />
      );
    case 'contact':
      return (
        <View>
          <Input label="Title (optional)" value={s.title ?? ''} maxLength={L.titleMax} onChangeText={(title) => set({ title })} />
          <Checkbox label="Show my store’s email" checked={s.showEmail} onChange={(showEmail) => set({ showEmail })} />
          <Checkbox label="Show my store’s phone" checked={s.showPhone} onChange={(showPhone) => set({ showPhone })} />
          <Checkbox
            label="Show my store’s address"
            description="Only if “Show address on my store page” is also on in Store settings."
            checked={s.showAddress}
            onChange={(showAddress) => set({ showAddress })}
          />
        </View>
      );
    case 'trustBadges':
      return (
        <View>
          <Input label="Title (optional)" value={s.title ?? ''} maxLength={L.titleMax} onChangeText={(title) => set({ title })} />
          <AppText variant="caption" color={colors.muted} style={{ marginBottom: spacing.sm }}>
            Badges are worded from your products and the marketplace’s rules, never typed. A badge that is not true right
            now is not shown.
          </AppText>
          {TRUST_BADGES.map((badge) => (
            <Checkbox
              key={badge.key}
              label={badge.label}
              description={badge.hint}
              checked={s.badges.includes(badge.key)}
              onChange={(on) =>
                set({ badges: on ? [...s.badges, badge.key] : s.badges.filter((key: string) => key !== badge.key) })
              }
              testID={`field-badge-${badge.key}`}
            />
          ))}
        </View>
      );
    default:
      return null;
  }
}

function FeaturedCollectionForm({ s, set }: { s: Record<string, any>; set: (changes: Record<string, unknown>) => void }) {
  const router = useRouter();
  const collections = useStoreCollections();
  return (
    <View>
      <Select
        label="Collection"
        value={s.collectionId}
        placeholder={collections.isPending ? 'Loading…' : 'Choose a collection'}
        options={(collections.data ?? []).map((collection) => ({
          value: collection.id,
          label: collection.title,
          detail: `${collection.productCount} ${collection.productCount === 1 ? 'product' : 'products'}`,
        }))}
        onChange={(collectionId) => set({ collectionId })}
        testID="field-collection"
      />
      <Button title="Manage your collections" variant="ghost" fullWidth={false} onPress={() => router.push('/vendor/store-collections' as never)} />
      <Input label="Title (optional — the collection’s name if blank)" value={s.title ?? ''} maxLength={L.titleMax} onChangeText={(title) => set({ title })} />
      <Select
        label="How many products"
        value={String(s.maxItems)}
        options={[4, 6, 8, 12].map((n) => ({ value: String(n), label: String(n) }))}
        onChange={(value) => set({ maxItems: Number(value) })}
      />
      <Select
        label="Layout"
        value={s.layout}
        options={[
          { value: 'grid', label: 'Grid' },
          { value: 'carousel', label: 'A row that scrolls' },
        ]}
        onChange={(layout) => set({ layout })}
      />
    </View>
  );
}

function ProductGridForm({
  s,
  set,
  nameOf,
  remember,
}: {
  s: Record<string, any>;
  set: (changes: Record<string, unknown>) => void;
  nameOf: (id: string) => string;
  remember: (id: string, name: string) => void;
}) {
  const categories = useSellerCategories();
  const [pickerKey, setPickerKey] = useState(0);
  const ids: string[] = s.productIds;
  return (
    <View>
      <Input label="Title (optional)" value={s.title ?? ''} maxLength={L.titleMax} onChangeText={(title) => set({ title })} testID="field-title" />
      <Select label="Show" value={s.source} options={GRID_SOURCES} onChange={(source) => set({ source })} testID="field-source" />
      {s.source === 'category' ? (
        <Select
          label="Category"
          value={s.categoryId ?? ''}
          placeholder="Choose a category"
          options={(categories.data ?? []).map((category) => ({ value: category.id, label: category.name }))}
          onChange={(categoryId) => set({ categoryId: categoryId || null })}
        />
      ) : null}
      {s.source === 'manual' ? (
        <View style={{ gap: spacing.xs }}>
          {ids.map((id, position) => (
            <Row key={id} justify="space-between" gap={spacing.sm}>
              <AppText variant="small" style={{ flex: 1 }} numberOfLines={1}>
                {nameOf(id)}
              </AppText>
              <Button title="Remove" size="sm" variant="ghost" fullWidth={false} onPress={() => set({ productIds: ids.filter((_, at) => at !== position) })} />
            </Row>
          ))}
          {ids.length < L.manualProductsMax ? (
            <ProductPicker
              key={pickerKey}
              value=""
              label="Add a product"
              channel="B2C"
              onChange={(id, product) => {
                if (!id) return;
                if (product) remember(id, product.name);
                if (!ids.includes(id)) set({ productIds: [...ids, id] });
                setPickerKey((n) => n + 1);
              }}
              testID="field-products-picker"
            />
          ) : null}
          <AppText variant="caption" color={colors.muted}>
            Only products on sale are shown to shoppers. Up to {L.manualProductsMax}.
          </AppText>
        </View>
      ) : (
        <Select
          label="How many products"
          value={String(s.maxItems)}
          options={[4, 8, 12, 16, 24].map((n) => ({ value: String(n), label: String(n) }))}
          onChange={(value) => set({ maxItems: Number(value) })}
        />
      )}
    </View>
  );
}

function LinkField({
  link,
  onChange,
  nameOf,
  remember,
  required = false,
}: {
  link: SectionLink | null;
  onChange: (link: SectionLink | null) => void;
  nameOf: (id: string) => string;
  remember: (id: string, name: string) => void;
  required?: boolean;
}) {
  const kinds = required ? LINK_KINDS.filter((entry) => entry.value) : LINK_KINDS;
  const kind = link?.kind ?? '';
  return (
    <View>
      <Select
        label="Link to"
        value={kind || (required ? '' : 'none')}
        options={kinds.map((entry) => ({ value: entry.value || 'none', label: entry.label }))}
        onChange={(next) => {
          if (next === 'none') onChange(null);
          else if (next === 'storeHome') onChange({ kind: 'storeHome' });
          else if (next === 'product') onChange({ kind: 'product', productId: '' });
          else onChange({ kind: 'storeSearch', q: '' });
        }}
        testID="field-link-kind"
      />
      {link?.kind === 'product' ? (
        <ProductPicker
          value={link.productId ? nameOf(link.productId) : ''}
          label="Product"
          channel="B2C"
          onChange={(id, product) => {
            if (id && product) remember(id, product.name);
            onChange({ kind: 'product', productId: id ?? '' });
          }}
          testID="field-link-product"
        />
      ) : null}
      {link?.kind === 'storeSearch' ? (
        <Input
          label="Search words"
          value={link.q}
          maxLength={L.searchTermMax}
          onChangeText={(q) => onChange({ kind: 'storeSearch', q })}
          hint="Opens your store’s search with these words."
          testID="field-link-q"
        />
      ) : null}
    </View>
  );
}

function ImageField({ label, image, onChange }: { label: string; image: SectionImage | null; onChange: (image: SectionImage | null) => void }) {
  const upload = useUploadSectionImage();
  return (
    <View style={{ gap: spacing.sm, marginBottom: spacing.md }}>
      <AppText variant="smallStrong">{label}</AppText>
      {image?.url ? (
        <Image source={{ uri: image.url }} style={styles.thumb} contentFit="contain" accessibilityIgnoresInvertColors />
      ) : (
        <AppText variant="caption" color={colors.muted}>
          No picture yet.
        </AppText>
      )}
      <SellerImagePicker
        loading={upload.isPending}
        libraryLabel={image ? 'Replace picture' : 'Choose a picture'}
        rules={{ accept: ['image/jpeg', 'image/png', 'image/webp'], acceptLabel: 'JPEG, PNG or WebP' }}
        onPicked={(file) => upload.mutate(file, { onSuccess: (stored) => onChange({ ...stored, alt: image?.alt ?? '' }) })}
        testID="field-image"
      />
      {upload.isError ? (
        <AppText variant="caption" color={colors.danger}>
          {(upload.error as { message: string }).message}
        </AppText>
      ) : null}
      {image ? (
        <>
          <Input
            label="Describe the picture (optional)"
            value={image.alt ?? ''}
            maxLength={L.imageAltMax}
            onChangeText={(alt) => onChange({ ...image, alt })}
            hint="Read aloud to shoppers who use a screen reader."
          />
          <Button title="Remove picture" variant="ghost" fullWidth={false} onPress={() => onChange(null)} />
        </>
      ) : null}
    </View>
  );
}

function ItemsForm({
  s,
  set,
  max,
  blank,
  addLabel,
  fields,
  note,
}: {
  s: Record<string, any>;
  set: (changes: Record<string, unknown>) => void;
  max: number;
  blank: Record<string, string>;
  addLabel: string;
  fields: { key: string; label: string; max: number; multiline?: boolean }[];
  note?: string;
}) {
  const items: Record<string, string>[] = s.items;
  return (
    <View>
      <Input label="Title (optional)" value={s.title ?? ''} maxLength={L.titleMax} onChangeText={(title) => set({ title })} />
      {note ? (
        <AppText variant="caption" color={colors.muted} style={{ marginBottom: spacing.sm }}>
          {note}
        </AppText>
      ) : null}
      {items.map((item, index) => (
        <View key={index} style={styles.item}>
          {fields.map((field) => (
            <Input
              key={field.key}
              label={`${field.label} ${index + 1}`}
              value={item[field.key]}
              maxLength={field.max}
              multiline={field.multiline}
              onChangeText={(value) =>
                set({ items: items.map((other, at) => (at === index ? { ...other, [field.key]: value } : other)) })
              }
              testID={`field-${field.key}-${index}`}
            />
          ))}
          {items.length > 1 ? (
            <Button title="Remove" variant="ghost" fullWidth={false} onPress={() => set({ items: items.filter((_, at) => at !== index) })} />
          ) : null}
        </View>
      ))}
      {items.length < max ? (
        <Button title={addLabel} variant="secondary" fullWidth={false} onPress={() => set({ items: [...items, { ...blank }] })} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, gap: spacing.md, paddingBottom: spacing.xxl },
  thumb: { width: '100%', height: 140, borderRadius: radius.md, backgroundColor: colors.surfaceSunken },
  item: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: spacing.sm, marginBottom: spacing.sm },
});
