import { useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Skeleton } from '@/components/ui/Skeleton';
import { ConfirmDialog } from '@/components/ui/Modal';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { ProductPicker } from '@/features/vendor/ProductPicker';
import { useCategories } from '@/features/vendor/useVendorProducts';
import {
  usePublishStoreDesign,
  useSaveStoreSections,
  useStoreCollections,
  useStoreDesign,
  useUploadSectionImage,
} from '@/features/stores/useStoreDesign';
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
} from '@/features/stores/sectionCatalog';
import { cn } from '@/lib/cn';

/**
 * ==========================================================================
 *  HOME PAGE SECTIONS (SaaS S6b) — /vendor/store/sections
 * ==========================================================================
 *
 * The seller builds their store's home page from ten kinds of section: adds
 * them, fills them in, moves them up and down, removes them. "Save draft"
 * sends the whole list; shoppers see nothing until "Publish" (which publishes
 * the theme and the sections together, as one new version). "Preview" shows
 * the saved draft exactly as shoppers would see it.
 *
 * The SERVER checks everything (every setting, and that every product,
 * collection and picture is the store's own); its problems are shown on the
 * section they belong to. Nothing here is HTML: text is text, links are
 * chosen from the store's own pages, pictures are uploads.
 */

const NO_SECTIONS = [];
let nextKey = 1;
const keyed = (section) => ({ ...section, key: `s${nextKey++}` });
const fromDraft = (design) => (design?.draft?.homepage?.sections ?? []).map(keyed);
const payloadOf = (sections) =>
  sections.map(({ id, type, settings }) => ({ ...(id && { id }), type, settings: settingsPayload(type, settings) }));

export function VendorStoreSections() {
  useDocumentTitle('Home page sections');
  const query = useStoreDesign();
  const disabled = query.isError && query.error?.code === 'FEATURE_DISABLED';

  return (
    <Container className="flex max-w-5xl flex-col gap-6 py-8">
      <header data-testid="sections-page" className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link to="/vendor/store/design" className="text-sm font-semibold text-brand-700" data-testid="sections-back">
            ← Store design
          </Link>
          <h1 className="mt-2 text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">
            Home page sections
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            Build your store&rsquo;s home page from sections. Shoppers see changes only after you publish them; all
            your products are always listed below.
          </p>
        </div>
        {query.isSuccess && <PublishState design={query.data.design} />}
      </header>

      {query.isPending && <Skeleton className="h-96 w-full rounded-2xl" aria-label="Loading your sections" />}

      {disabled && (
        <div data-testid="sections-disabled">
          <Alert tone="info" title="Store design is not switched on yet">
            Your store keeps the marketplace&rsquo;s look for now. Nothing is lost while it is off.
          </Alert>
        </div>
      )}

      {query.isError && !disabled && (
        <div data-testid="sections-load-error">
          <Alert tone="danger" title="Could not load your sections">
            {query.error.message}{' '}
            <button type="button" className="font-semibold underline" onClick={() => query.refetch()}>
              Try again
            </button>
          </Alert>
        </div>
      )}

      {query.isSuccess && (
        <SectionsWorkspace design={query.data.design} references={query.data.references?.products ?? {}} />
      )}
    </Container>
  );
}

function PublishState({ design }) {
  let badge = { tone: 'success', label: `Published · version ${design.version}` };
  if (design.version === 0) badge = { tone: 'warning', label: 'Not published yet' };
  else if (design.hasUnpublishedChanges) badge = { tone: 'warning', label: 'Unpublished changes' };
  return (
    <span data-testid="sections-state">
      <Badge tone={badge.tone}>{badge.label}</Badge>
    </span>
  );
}

/** Server problems, by section index: `body.sections.3.settings.heading` → 3. */
function problemsBySection(error) {
  const map = {};
  for (const item of error?.errors ?? []) {
    const match = /sections\.(\d+)(?:\.(.*))?$/.exec(item.field ?? '');
    if (!match) continue;
    const index = Number(match[1]);
    (map[index] ??= []).push(item.message);
  }
  return map;
}

function SectionsWorkspace({ design, references }) {
  const save = useSaveStoreSections();
  const publish = usePublishStoreDesign();
  const savedDraft = design.draft.homepage?.sections ?? NO_SECTIONS;
  const [shownDraft, setShownDraft] = useState(savedDraft);
  const [sections, setSections] = useState(() => fromDraft(design));
  const [open, setOpen] = useState(null);
  const [adding, setAdding] = useState(SECTION_TYPES[0].type);
  const [confirmRemove, setConfirmRemove] = useState(null);
  const [notice, setNotice] = useState(null);
  const [names, setNames] = useState({});

  // The draft changed on the server (saved, published, restored): show it.
  if (shownDraft !== savedDraft) {
    setShownDraft(savedDraft);
    setSections(fromDraft(design));
  }

  const dirty = useMemo(
    () => JSON.stringify(payloadOf(sections)) !== JSON.stringify(payloadOf(savedDraft)),
    [sections, savedDraft],
  );
  const problems = problemsBySection(save.error);
  const productNames = { ...references, ...names };
  const rememberName = (id, product) => product && setNames((current) => ({ ...current, [id]: product }));

  const update = (key, settings) => {
    setNotice(null);
    setSections((list) => list.map((section) => (section.key === key ? { ...section, settings } : section)));
  };
  const move = (index, step) => {
    setNotice(null);
    setSections((list) => {
      const next = [...list];
      const [item] = next.splice(index, 1);
      next.splice(index + step, 0, item);
      return next;
    });
  };
  const add = () => {
    setNotice(null);
    const section = keyed({ type: adding, settings: newSettings(adding) });
    setSections((list) => [...list, section]);
    setOpen(section.key);
  };
  const remove = (key) => {
    setNotice(null);
    setSections((list) => list.filter((section) => section.key !== key));
    setConfirmRemove(null);
  };

  const onSave = () => {
    setNotice(null);
    publish.reset();
    save.mutate(payloadOf(sections), {
      onSuccess: () => setNotice({ tone: 'success', text: 'Draft saved. Preview it, then publish when ready.' }),
    });
  };
  const onPublish = () => {
    setNotice(null);
    save.reset();
    publish.mutate(undefined, {
      onSuccess: () => setNotice({ tone: 'success', text: 'Published. Shoppers now see these sections.' }),
    });
  };
  const publishProblems = problemsBySection(publish.error);

  return (
    <div className="flex flex-col gap-5">
      <ol className="flex flex-col gap-3" data-testid="sections-list">
        {sections.length === 0 && (
          <li
            className="rounded-2xl border border-dashed border-border-strong px-4 py-8 text-center text-sm text-muted"
            data-testid="sections-empty"
          >
            No sections yet. Shoppers see your products under your store&rsquo;s name. Add a section below.
          </li>
        )}
        {sections.map((section, index) => (
          <SectionCard
            key={section.key}
            section={section}
            index={index}
            count={sections.length}
            open={open === section.key}
            problems={[...(problems[index] ?? []), ...(publishProblems[index] ?? [])]}
            productNames={productNames}
            onToggle={() => setOpen(open === section.key ? null : section.key)}
            onMove={(step) => move(index, step)}
            onRemove={() => setConfirmRemove(section.key)}
            onChange={(settings) => update(section.key, settings)}
            rememberName={rememberName}
          />
        ))}
      </ol>

      <Card>
        <Card.Body className="flex flex-wrap items-end gap-3">
          <Select
            label="Add a section"
            value={adding}
            onChange={(event) => setAdding(event.target.value)}
            options={SECTION_TYPES.map(({ type, label }) => ({ value: type, label }))}
            containerClassName="min-w-56 flex-1"
            data-testid="sections-add-type"
          />
          <Button onClick={add} disabled={sections.length >= SECTIONS_MAX} data-testid="sections-add">
            Add section
          </Button>
          <p className="w-full text-xs text-muted">
            {SECTION_TYPES.find((entry) => entry.type === adding)?.description} Up to {SECTIONS_MAX} sections.
          </p>
        </Card.Body>
      </Card>

      {save.isError && (
        <div data-testid="sections-error">
          <Alert tone="danger" title="Could not save your sections">
            {save.error.message}
            {Object.keys(problems).length > 0 && ' The sections that need attention are marked.'}
          </Alert>
        </div>
      )}
      {publish.isError && (
        <div data-testid="sections-publish-error">
          <Alert tone="danger" title="Could not publish">
            {publish.error.message}
          </Alert>
        </div>
      )}
      {notice && (
        <div data-testid="sections-notice">
          <Alert tone={notice.tone}>{notice.text}</Alert>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3" data-testid="sections-actions">
        <Button onClick={onSave} isLoading={save.isPending} disabled={!dirty || save.isPending} data-testid="sections-save">
          Save draft
        </Button>
        <Button
          variant="secondary"
          onClick={() => {
            setSections(fromDraft(design));
            save.reset();
            setNotice(null);
          }}
          disabled={!dirty}
          data-testid="sections-reset"
        >
          Undo changes
        </Button>
        <Link
          to="/vendor/store/preview"
          className={cn('text-sm font-semibold text-brand-700', dirty && 'pointer-events-none opacity-50')}
          aria-disabled={dirty || undefined}
          data-testid="sections-preview"
        >
          Preview draft
        </Link>
        <Button
          variant="secondary"
          onClick={onPublish}
          isLoading={publish.isPending}
          disabled={dirty || !design.canPublish || !design.hasUnpublishedChanges || publish.isPending}
          data-testid="sections-publish"
        >
          Publish
        </Button>
        {dirty && <span className="text-xs text-muted">Save your draft to preview or publish it.</span>}
      </div>

      <ConfirmDialog
        open={Boolean(confirmRemove)}
        title="Remove this section?"
        description="It is removed from your draft. Shoppers keep seeing it until you save and publish."
        confirmLabel="Remove"
        onCancel={() => setConfirmRemove(null)}
        onConfirm={() => remove(confirmRemove)}
      />
    </div>
  );
}

/** One line saying what a section holds, for the closed card. */
function summaryOf(section, productNames) {
  const s = section.settings;
  switch (section.type) {
    case 'hero':
    case 'imageWithText':
      return s.heading || 'No heading yet';
    case 'featuredCollection':
      return s.title || (s.collectionId ? 'A collection' : 'No collection chosen');
    case 'productGrid':
      if (s.source === 'manual') return `${s.productIds.length} chosen ${s.productIds.length === 1 ? 'product' : 'products'}`;
      return GRID_SOURCES.find((entry) => entry.value === s.source)?.label ?? '';
    case 'richText':
      return s.heading || (s.body ? `${s.body.slice(0, 60)}${s.body.length > 60 ? '…' : ''}` : 'Empty');
    case 'banner':
      return s.image ? (s.link?.kind === 'product' ? `Links to ${productNames[s.link.productId]?.name ?? 'a product'}` : 'A picture') : 'No picture yet';
    case 'testimonials':
      return `${s.items.length} ${s.items.length === 1 ? 'quote' : 'quotes'}`;
    case 'faq':
      return `${s.items.length} ${s.items.length === 1 ? 'question' : 'questions'}`;
    case 'contact':
      return [s.showEmail && 'email', s.showPhone && 'phone', s.showAddress && 'address'].filter(Boolean).join(', ');
    case 'trustBadges':
      return s.badges.map((key) => TRUST_BADGES.find((badge) => badge.key === key)?.label).join(', ');
    default:
      return '';
  }
}

function SectionCard({ section, index, count, open, problems, productNames, onToggle, onMove, onRemove, onChange, rememberName }) {
  const label = SECTION_LABELS[section.type];
  return (
    <li data-testid="sections-item" data-type={section.type}>
      <Card className={cn(problems.length > 0 && 'border-danger')}>
        <div className="flex flex-wrap items-center gap-3 px-5 py-3.5">
          <span className="grid size-7 shrink-0 place-items-center rounded-full bg-brand-50 text-xs font-bold text-brand-700">
            {index + 1}
          </span>
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-ink">{label}</p>
            <p className="truncate text-xs text-muted">{summaryOf(section, productNames)}</p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onMove(-1)}
              disabled={index === 0}
              aria-label={`Move ${label} up`}
              data-testid={`sections-up-${index}`}
            >
              ↑
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onMove(1)}
              disabled={index === count - 1}
              aria-label={`Move ${label} down`}
              data-testid={`sections-down-${index}`}
            >
              ↓
            </Button>
            <Button variant="secondary" size="sm" onClick={onToggle} aria-expanded={open} data-testid={`sections-edit-${index}`}>
              {open ? 'Close' : 'Edit'}
            </Button>
            <Button variant="ghost" size="sm" onClick={onRemove} data-testid={`sections-remove-${index}`}>
              Remove
            </Button>
          </div>
        </div>
        {problems.length > 0 && (
          <ul className="mx-5 mb-3 list-disc rounded-xl bg-danger/5 py-2 pl-8 pr-3 text-sm text-danger" data-testid={`sections-problems-${index}`}>
            {problems.map((message, position) => (
              <li key={position}>{message}</li>
            ))}
          </ul>
        )}
        {open && (
          <div className="flex flex-col gap-4 border-t border-border-subtle px-5 py-5" data-testid={`sections-form-${index}`}>
            <SectionForm section={section} onChange={onChange} productNames={productNames} rememberName={rememberName} />
          </div>
        )}
      </Card>
    </li>
  );
}

function SectionForm({ section, onChange, productNames, rememberName }) {
  const s = section.settings;
  const set = (changes) => onChange({ ...s, ...changes });
  switch (section.type) {
    case 'hero':
      return (
        <>
          <Input label="Heading" value={s.heading} maxLength={L.headingMax} onChange={(e) => set({ heading: e.target.value })} data-testid="field-heading" />
          <Input label="Subheading (optional)" value={s.subheading ?? ''} maxLength={L.subheadingMax} onChange={(e) => set({ subheading: e.target.value })} />
          <ImageField label="Picture (optional)" image={s.image} onChange={(image) => set({ image })} />
          <Select
            label="Text position"
            value={s.align}
            onChange={(e) => set({ align: e.target.value })}
            options={[
              { value: 'left', label: 'Left' },
              { value: 'center', label: 'Centre' },
            ]}
          />
          <fieldset className="flex flex-col gap-3 rounded-xl border border-border-subtle p-4">
            <legend className="px-1 text-sm font-medium text-ink">Button (optional)</legend>
            <Input
              label="Button label"
              value={s.cta?.label ?? ''}
              maxLength={L.ctaLabelMax}
              onChange={(e) => set({ cta: e.target.value || s.cta?.link ? { label: e.target.value, link: s.cta?.link ?? { kind: 'storeHome' } } : null })}
              data-testid="field-cta-label"
            />
            {s.cta && (
              <LinkField
                link={s.cta.link}
                required
                onChange={(link) => set({ cta: { ...s.cta, link } })}
                productNames={productNames}
                rememberName={rememberName}
              />
            )}
            {s.cta && (
              <Button variant="ghost" size="sm" className="w-fit" onClick={() => set({ cta: null })}>
                Remove the button
              </Button>
            )}
          </fieldset>
        </>
      );
    case 'featuredCollection':
      return <FeaturedCollectionForm s={s} set={set} />;
    case 'productGrid':
      return <ProductGridForm s={s} set={set} productNames={productNames} rememberName={rememberName} />;
    case 'imageWithText':
      return (
        <>
          <ImageField label="Picture" image={s.image} onChange={(image) => set({ image })} />
          <Input label="Heading" value={s.heading} maxLength={L.headingMax} onChange={(e) => set({ heading: e.target.value })} data-testid="field-heading" />
          <TextArea label="Text (optional)" value={s.body ?? ''} maxLength={L.imageWithTextBodyMax} onChange={(body) => set({ body })} />
          <Select
            label="Picture side"
            value={s.imageSide}
            onChange={(e) => set({ imageSide: e.target.value })}
            options={[
              { value: 'left', label: 'Left' },
              { value: 'right', label: 'Right' },
            ]}
          />
        </>
      );
    case 'richText':
      return (
        <>
          <Input label="Heading (optional)" value={s.heading ?? ''} maxLength={L.headingMax} onChange={(e) => set({ heading: e.target.value })} data-testid="field-heading" />
          <TextArea
            label="Text"
            value={s.body}
            rows={8}
            maxLength={L.richTextBodyMax}
            onChange={(body) => set({ body })}
            hint="**bold**, *italic*, lines starting with “- ” make a list, “1. ” a numbered list. A blank line starts a new paragraph."
            testId="field-body"
          />
        </>
      );
    case 'banner':
      return (
        <>
          <ImageField label="Picture" image={s.image} onChange={(image) => set({ image })} withAlt />
          <LinkField link={s.link} onChange={(link) => set({ link })} productNames={productNames} rememberName={rememberName} />
        </>
      );
    case 'testimonials':
      return (
        <ItemsForm
          title={s.title}
          onTitle={(title) => set({ title })}
          items={s.items}
          max={L.testimonialsMax}
          blank={{ quote: '', name: '' }}
          addLabel="Add a quote"
          onItems={(items) => set({ items })}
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
          title={s.title}
          onTitle={(title) => set({ title })}
          items={s.items}
          max={L.faqMax}
          blank={{ question: '', answer: '' }}
          addLabel="Add a question"
          onItems={(items) => set({ items })}
          fields={[
            { key: 'question', label: 'Question', max: L.faqQuestionMax },
            { key: 'answer', label: 'Answer', max: L.faqAnswerMax, multiline: true },
          ]}
        />
      );
    case 'contact':
      return (
        <>
          <Input label="Title (optional)" value={s.title ?? ''} maxLength={L.titleMax} onChange={(e) => set({ title: e.target.value })} />
          <Check label="Show my store’s email" checked={s.showEmail} onChange={(showEmail) => set({ showEmail })} />
          <Check label="Show my store’s phone" checked={s.showPhone} onChange={(showPhone) => set({ showPhone })} />
          <Check
            label="Show my store’s address"
            hint="Only if “Show address on my store page” is also on in Store settings."
            checked={s.showAddress}
            onChange={(showAddress) => set({ showAddress })}
          />
        </>
      );
    case 'trustBadges':
      return (
        <>
          <Input label="Title (optional)" value={s.title ?? ''} maxLength={L.titleMax} onChange={(e) => set({ title: e.target.value })} />
          <p className="text-sm text-muted">
            Badges are worded from your products and the marketplace&rsquo;s rules, never typed. A badge that is not true
            right now is not shown.
          </p>
          {TRUST_BADGES.map((badge) => (
            <Check
              key={badge.key}
              label={badge.label}
              hint={badge.hint}
              checked={s.badges.includes(badge.key)}
              onChange={(on) => set({ badges: on ? [...s.badges, badge.key] : s.badges.filter((key) => key !== badge.key) })}
              testId={`field-badge-${badge.key}`}
            />
          ))}
        </>
      );
    default:
      return null;
  }
}

function FeaturedCollectionForm({ s, set }) {
  const collections = useStoreCollections();
  const options = [
    { value: '', label: collections.isPending ? 'Loading…' : 'Choose a collection' },
    ...(collections.data ?? []).map((collection) => ({
      value: collection.id,
      label: `${collection.title} (${collection.productCount})`,
    })),
  ];
  return (
    <>
      <Select label="Collection" value={s.collectionId} onChange={(e) => set({ collectionId: e.target.value })} options={options} data-testid="field-collection" />
      <p className="-mt-2 text-xs text-muted">
        <Link to="/vendor/store/collections" className="font-semibold text-brand-700">
          Manage your collections
        </Link>
      </p>
      <Input label="Title (optional — the collection’s name if blank)" value={s.title ?? ''} maxLength={L.titleMax} onChange={(e) => set({ title: e.target.value })} />
      <Select
        label="How many products"
        value={String(s.maxItems)}
        onChange={(e) => set({ maxItems: Number(e.target.value) })}
        options={[4, 6, 8, 12].map((n) => ({ value: String(n), label: String(n) }))}
      />
      <Select
        label="Layout"
        value={s.layout}
        onChange={(e) => set({ layout: e.target.value })}
        options={[
          { value: 'grid', label: 'Grid' },
          { value: 'carousel', label: 'A row that scrolls' },
        ]}
      />
    </>
  );
}

function ProductGridForm({ s, set, productNames, rememberName }) {
  const categories = useCategories();
  const [pickerKey, setPickerKey] = useState(0);
  return (
    <>
      <Input label="Title (optional)" value={s.title ?? ''} maxLength={L.titleMax} onChange={(e) => set({ title: e.target.value })} data-testid="field-title" />
      <Select
        label="Show"
        value={s.source}
        onChange={(e) => set({ source: e.target.value })}
        options={GRID_SOURCES}
        data-testid="field-source"
      />
      {s.source === 'category' && (
        <Select
          label="Category"
          value={s.categoryId ?? ''}
          onChange={(e) => set({ categoryId: e.target.value || null })}
          options={[{ value: '', label: 'Choose a category' }, ...(categories.data ?? []).map((category) => ({ value: category.id, label: category.name }))]}
        />
      )}
      {s.source === 'manual' && (
        <div className="flex flex-col gap-2">
          <ul className="flex flex-col gap-1.5" data-testid="field-products">
            {s.productIds.map((id, position) => (
              <li key={id} className="flex items-center justify-between gap-2 rounded-xl border border-border-subtle px-3 py-2 text-sm">
                <span className="min-w-0 truncate">{productNames[id]?.name ?? id}</span>
                <span className="flex shrink-0 gap-1">
                  <Button variant="ghost" size="sm" disabled={position === 0} aria-label="Move up" onClick={() => set({ productIds: swap(s.productIds, position, position - 1) })}>
                    ↑
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => set({ productIds: s.productIds.filter((other) => other !== id) })}>
                    Remove
                  </Button>
                </span>
              </li>
            ))}
          </ul>
          {s.productIds.length < L.manualProductsMax && (
            <ProductPicker
              key={pickerKey}
              label="Add a product"
              channel="B2C"
              onChange={(id, product) => {
                if (!id) return;
                rememberName(id, product);
                if (!s.productIds.includes(id)) set({ productIds: [...s.productIds, id] });
                setPickerKey((n) => n + 1);
              }}
            />
          )}
          <p className="text-xs text-muted">Only products on sale are shown to shoppers. Up to {L.manualProductsMax}.</p>
        </div>
      )}
      {s.source !== 'manual' && (
        <Select
          label="How many products"
          value={String(s.maxItems)}
          onChange={(e) => set({ maxItems: Number(e.target.value) })}
          options={[4, 8, 12, 16, 24].map((n) => ({ value: String(n), label: String(n) }))}
        />
      )}
    </>
  );
}

const swap = (list, a, b) => {
  const next = [...list];
  [next[a], next[b]] = [next[b], next[a]];
  return next;
};

function LinkField({ link, onChange, productNames, rememberName, required = false }) {
  const kind = link?.kind ?? '';
  const kinds = required ? LINK_KINDS.filter((entry) => entry.value) : LINK_KINDS;
  return (
    <div className="flex flex-col gap-3">
      <Select
        label="Link to"
        value={kind}
        onChange={(e) => {
          const next = e.target.value;
          if (!next) onChange(null);
          else if (next === 'storeHome') onChange({ kind: 'storeHome' });
          else if (next === 'product') onChange({ kind: 'product', productId: '' });
          else onChange({ kind: 'storeSearch', q: '' });
        }}
        options={kinds}
        data-testid="field-link-kind"
      />
      {kind === 'product' && (
        <ProductPicker
          label="Product"
          channel="B2C"
          value={link.productId ? (productNames[link.productId]?.name ?? link.productId) : undefined}
          onChange={(id, product) => {
            rememberName(id, product);
            onChange({ kind: 'product', productId: id ?? '' });
          }}
        />
      )}
      {kind === 'storeSearch' && (
        <Input
          label="Search words"
          value={link.q}
          maxLength={L.searchTermMax}
          onChange={(e) => onChange({ kind: 'storeSearch', q: e.target.value })}
          hint="Opens your store’s search with these words."
          data-testid="field-link-q"
        />
      )}
    </div>
  );
}

function ImageField({ label, image, onChange, withAlt = true }) {
  const upload = useUploadSectionImage();
  const inputRef = useRef(null);
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm font-medium text-ink">{label}</span>
      {image?.url ? (
        <img src={image.url} alt="" className="max-h-40 w-fit rounded-xl border border-border-subtle object-contain" />
      ) : (
        <p className="text-sm text-muted">No picture yet.</p>
      )}
      <div className="flex flex-wrap gap-2">
        <input
          ref={inputRef}
          id={id}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="sr-only"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (!file) return;
            upload.mutate(file, { onSuccess: (stored) => onChange({ ...stored, alt: image?.alt ?? '' }) });
          }}
        />
        <Button variant="secondary" size="sm" isLoading={upload.isPending} onClick={() => inputRef.current?.click()}>
          {image?.url ? 'Replace picture' : 'Upload a picture'}
        </Button>
        {image && (
          <Button variant="ghost" size="sm" onClick={() => onChange(null)}>
            Remove picture
          </Button>
        )}
      </div>
      {upload.isError && <p className="text-sm text-danger">{upload.error.message}</p>}
      {withAlt && image && (
        <Input
          label="Describe the picture (optional)"
          value={image.alt ?? ''}
          maxLength={L.imageAltMax}
          onChange={(e) => onChange({ ...image, alt: e.target.value })}
          hint="Read aloud to shoppers who use a screen reader."
        />
      )}
    </div>
  );
}

function ItemsForm({ title, onTitle, items, max, blank, addLabel, onItems, fields, note }) {
  return (
    <>
      <Input label="Title (optional)" value={title ?? ''} maxLength={L.titleMax} onChange={(e) => onTitle(e.target.value)} />
      {note && <p className="text-sm text-muted">{note}</p>}
      <ol className="flex flex-col gap-3">
        {items.map((item, index) => (
          <li key={index} className="flex flex-col gap-3 rounded-xl border border-border-subtle p-4">
            {fields.map((field) =>
              field.multiline ? (
                <TextArea
                  key={field.key}
                  label={`${field.label} ${index + 1}`}
                  value={item[field.key]}
                  maxLength={field.max}
                  rows={3}
                  onChange={(value) => onItems(items.map((other, at) => (at === index ? { ...other, [field.key]: value } : other)))}
                  testId={`field-${field.key}-${index}`}
                />
              ) : (
                <Input
                  key={field.key}
                  label={`${field.label} ${index + 1}`}
                  value={item[field.key]}
                  maxLength={field.max}
                  onChange={(e) => onItems(items.map((other, at) => (at === index ? { ...other, [field.key]: e.target.value } : other)))}
                  data-testid={`field-${field.key}-${index}`}
                />
              ),
            )}
            {items.length > 1 && (
              <Button variant="ghost" size="sm" className="w-fit" onClick={() => onItems(items.filter((_, at) => at !== index))}>
                Remove
              </Button>
            )}
          </li>
        ))}
      </ol>
      {items.length < max && (
        <Button variant="secondary" size="sm" className="w-fit" onClick={() => onItems([...items, { ...blank }])}>
          {addLabel}
        </Button>
      )}
    </>
  );
}

function TextArea({ label, value, onChange, maxLength, rows = 4, hint, testId }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {label}
      </label>
      <textarea
        id={id}
        value={value}
        rows={rows}
        maxLength={maxLength}
        onChange={(event) => onChange(event.target.value)}
        className="w-full rounded-xl border border-border-strong bg-surface px-3.5 py-2.5 text-sm text-ink focus:border-brand-600 focus:outline-none focus:ring-4 focus:ring-brand-600/15"
        data-testid={testId}
      />
      <p className="flex justify-between gap-3 text-xs text-muted">
        <span>{hint}</span>
        <span className="tabular-nums">
          {value.length}/{maxLength}
        </span>
      </p>
    </div>
  );
}

function Check({ label, hint, checked, onChange, testId }) {
  const id = useId();
  return (
    <div className="flex items-start gap-3">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-1 size-4 accent-brand-600"
        data-testid={testId}
      />
      <label htmlFor={id} className="text-sm text-ink">
        {label}
        {hint && <span className="block text-xs text-muted">{hint}</span>}
      </label>
    </div>
  );
}

export default VendorStoreSections;
