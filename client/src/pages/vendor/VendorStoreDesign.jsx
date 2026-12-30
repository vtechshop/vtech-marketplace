import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Skeleton } from '@/components/ui/Skeleton';
import { ConfirmDialog } from '@/components/ui/Modal';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { useMyStore } from '@/features/stores/useMyStore';
import {
  useDiscardStoreDesign,
  usePublishStoreDesign,
  useRestoreStoreRevision,
  useSaveStoreTheme,
  useStoreDesign,
  useStoreRevisions,
  useThemePreview,
} from '@/features/stores/useStoreDesign';
import { StoreThemeProvider } from '@/features/stores/StoreThemeProvider';
import { HEADING_FONT_LABELS, RADIUS_LABELS } from '@/features/stores/storeTheme';
import { cn } from '@/lib/cn';
import { DesignRemovedNotice } from '@/features/stores/DesignRemovedNotice';

/**
 * ==========================================================================
 *  STORE DESIGN (SaaS S6a) — /vendor/store/design
 * ==========================================================================
 *
 * The seller picks one of four themes, and may change its brand and accent
 * colours, heading typeface and corners. Changes go to a DRAFT; shoppers see
 * them only after "Publish". Each publish is kept as a version (the last 20),
 * and any version can be copied back into the draft.
 *
 * The preview is drawn by the same wrapper as the live store page, with the
 * colours the SERVER computes for the settings on screen (nothing is saved
 * for a preview), so it shows exactly what publishing gives. Colours that
 * would be hard to read are named, and cannot be saved.
 *
 * Needs the `stores` and `storeBuilder` switches. While either is off the
 * server answers FEATURE_DISABLED and this page says so.
 */

const HEX = /^#[0-9a-f]{6}$/i;

const formFrom = (theme) => ({
  preset: theme?.preset ?? 'classic',
  brand: theme?.brand ?? '',
  accent: theme?.accent ?? '',
  headingFont: theme?.headingFont ?? '',
  radius: theme?.radius ?? '',
});

const payloadFrom = (form) => ({
  preset: form.preset,
  brand: form.brand.trim() ? form.brand.trim().toLowerCase() : null,
  accent: form.accent.trim() ? form.accent.trim().toLowerCase() : null,
  headingFont: form.headingFont || null,
  radius: form.radius || null,
});

const formatDate = (value) =>
  value ? new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '';

export function VendorStoreDesign() {
  useDocumentTitle('Store design');
  const query = useStoreDesign();
  const disabled = query.isError && query.error?.code === 'FEATURE_DISABLED';

  return (
    <Container className="flex max-w-6xl flex-col gap-6 py-8">
      <header data-testid="design-page" className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link to="/vendor/store" className="text-sm font-semibold text-brand-700" data-testid="design-back">
            ← Store settings
          </Link>
          <h1 className="mt-2 text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">
            Store design
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            Choose how your store page looks. Shoppers see your changes only after you publish them.
          </p>
          {/* S6b. The home page's sections, and the whole draft previewed. */}
          <p className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm font-semibold">
            <Link to="/vendor/store/sections" className="text-brand-700" data-testid="design-sections-link">
              Home page sections
            </Link>
            {/* S6c. The menus and the About page. */}
            <Link to="/vendor/store/navigation" className="text-brand-700" data-testid="design-navigation-link">
              Menus
            </Link>
            <Link to="/vendor/store/pages" className="text-brand-700" data-testid="design-pages-link">
              About page
            </Link>
            <Link to="/vendor/store/preview" className="text-brand-700" data-testid="design-preview-link">
              Preview your draft
            </Link>
          </p>
        </div>
        {query.isSuccess && <PublishState design={query.data.design} />}
      </header>

      {query.isPending && (
        <div className="grid gap-6 lg:grid-cols-2" aria-label="Loading your design">
          <Skeleton className="h-[32rem] w-full rounded-2xl" />
          <Skeleton className="h-[32rem] w-full rounded-2xl" />
        </div>
      )}

      {disabled && (
        <div data-testid="design-disabled">
          <Alert tone="info" title="Store design is not switched on yet">
            Your store keeps the marketplace&rsquo;s look for now. Nothing is lost while it is off.
          </Alert>
        </div>
      )}

      {query.isError && !disabled && (
        <div data-testid="design-load-error">
          <Alert tone="danger" title="Could not load your store design">
            {query.error.message}{' '}
            <button type="button" className="font-semibold underline" onClick={() => query.refetch()}>
              Try again
            </button>
          </Alert>
        </div>
      )}

      {query.isSuccess && <DesignRemovedNotice design={query.data.design} />}
      {query.isSuccess && (
        <DesignWorkspace
          design={query.data.design}
          themes={query.data.themes ?? []}
        />
      )}
    </Container>
  );
}

function PublishState({ design }) {
  let badge = { tone: 'success', label: `Published · version ${design.version}` };
  if (design.version === 0) badge = { tone: 'warning', label: 'Not published yet' };
  else if (design.hasUnpublishedChanges) badge = { tone: 'warning', label: 'Unpublished changes' };
  return (
    <span data-testid="design-state">
      <Badge tone={badge.tone}>{badge.label}</Badge>
    </span>
  );
}

function DesignWorkspace({ design, themes }) {
  const [form, setForm] = useState(() => formFrom(design.draft.theme));
  // A restored version or a discard changes the draft on the server: show it
  // (adjusted while rendering, as React recommends, rather than in an effect).
  const savedDraft = JSON.stringify(design.draft.theme);
  const [shownDraft, setShownDraft] = useState(savedDraft);
  if (shownDraft !== savedDraft) {
    setShownDraft(savedDraft);
    setForm(formFrom(design.draft.theme));
  }
  const payload = useMemo(() => payloadFrom(form), [form]);
  const colourErrors = {
    brand: form.brand.trim() && !HEX.test(form.brand.trim()) ? 'Use a colour like #1a7f5a' : null,
    accent: form.accent.trim() && !HEX.test(form.accent.trim()) ? 'Use a colour like #f6ae2f' : null,
  };
  const formOk = !colourErrors.brand && !colourErrors.accent;
  const debounced = useDebouncedValue(payload, 300);
  const preview = useThemePreview(debounced, { enabled: formOk });
  const dirty = JSON.stringify(payload) !== JSON.stringify(payloadFrom(formFrom(design.draft.theme)));
  const resolved = (dirty && formOk ? preview.data?.resolved : null) ?? design.resolved.draft;
  const problems = dirty ? (preview.data?.problems ?? []) : [];
  const preset = themes.find((theme) => theme.name === form.preset);

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="flex flex-col gap-6">
        <ThemeEditor
          form={form}
          setForm={setForm}
          themes={themes}
          preset={preset}
          colourErrors={colourErrors}
          resolved={resolved}
        />
        <DraftActions
          design={design}
          payload={payload}
          dirty={dirty}
          blocked={!formOk || problems.length > 0}
          problems={problems}
          onReset={() => setForm(formFrom(design.draft.theme))}
        />
      </div>
      <div className="flex flex-col gap-6 lg:sticky lg:top-24">
        <DesignPreview theme={resolved} />
        <Revisions design={design} />
      </div>
    </div>
  );
}

/* --------------------------------------------------------------- the settings */

function ThemeEditor({ form, setForm, themes, preset, colourErrors, resolved }) {
  const set = (field) => (event) => setForm((current) => ({ ...current, [field]: event.target.value }));
  const defaults = preset?.defaults ?? {};

  return (
    <Card data-testid="design-editor">
      <Card.Header title="Theme" description="Start from a theme, then make it yours." />
      <Card.Body className="flex flex-col gap-6">
        <fieldset>
          <legend className="sr-only">Theme</legend>
          <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label="Theme">
            {themes.map((theme) => {
              const selected = theme.name === form.preset;
              return (
                <button
                  key={theme.name}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setForm((current) => ({ ...current, preset: theme.name }))}
                  data-testid={`design-preset-${theme.name}`}
                  className={cn(
                    'flex flex-col gap-2 rounded-xl border p-3 text-left transition-colors',
                    selected
                      ? 'border-brand-600 bg-brand-50 ring-2 ring-brand-600'
                      : 'border-border-strong hover:border-ink/30',
                  )}
                >
                  <span className="flex items-center gap-2">
                    <Swatch colour={theme.defaults.brand} />
                    <Swatch colour={theme.defaults.accent} />
                    <span className="font-semibold text-ink">{theme.label}</span>
                  </span>
                  <span className="text-xs text-muted">{theme.description}</span>
                </button>
              );
            })}
          </div>
        </fieldset>

        <div className="grid gap-4 sm:grid-cols-2">
          <ColourField
            label="Brand colour"
            hint="Buttons and links. White text sits on it."
            name="brand"
            value={form.brand}
            fallback={defaults.brand}
            error={colourErrors.brand}
            onChange={(value) => setForm((current) => ({ ...current, brand: value }))}
          />
          <ColourField
            label="Accent colour"
            hint="Deal and discount labels. Dark text sits on it."
            name="accent"
            value={form.accent}
            fallback={defaults.accent}
            error={colourErrors.accent}
            onChange={(value) => setForm((current) => ({ ...current, accent: value }))}
          />
          <Select
            label="Heading typeface"
            value={form.headingFont}
            onChange={set('headingFont')}
            data-testid="design-heading-font"
            options={[
              { value: '', label: `Theme default (${HEADING_FONT_LABELS[defaults.headingFont] ?? '—'})` },
              ...Object.entries(HEADING_FONT_LABELS).map(([value, label]) => ({ value, label })),
            ]}
          />
          <Select
            label="Corners"
            value={form.radius}
            onChange={set('radius')}
            data-testid="design-radius"
            options={[
              { value: '', label: `Theme default (${RADIUS_LABELS[defaults.radius] ?? '—'})` },
              ...Object.entries(RADIUS_LABELS).map(([value, label]) => ({ value, label })),
            ]}
          />
        </div>

        <Readability resolved={resolved} />
      </Card.Body>
    </Card>
  );
}

function Swatch({ colour, className }) {
  return (
    <span
      aria-hidden="true"
      className={cn('inline-block h-5 w-5 shrink-0 rounded-full border border-border-subtle', className)}
      style={{ backgroundColor: colour }}
    />
  );
}

function ColourField({ label, hint, name, value, fallback, error, onChange }) {
  const shown = HEX.test(value.trim()) ? value.trim().toLowerCase() : fallback;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-end gap-2">
        <input
          type="color"
          aria-label={`${label} picker`}
          value={shown ?? '#000000'}
          onChange={(event) => onChange(event.target.value)}
          className="h-11 w-12 shrink-0 cursor-pointer rounded-xl border border-border-strong bg-surface p-1"
          data-testid={`design-${name}-picker`}
        />
        <Input
          label={label}
          name={name}
          value={value}
          placeholder={fallback}
          onChange={(event) => onChange(event.target.value)}
          maxLength={7}
          autoComplete="off"
          spellCheck={false}
          error={error ?? undefined}
          containerClassName="min-w-0 flex-1"
          data-testid={`design-${name}`}
        />
      </div>
      <p className="text-xs text-muted">
        {hint}{' '}
        {value.trim() && (
          <button
            type="button"
            className="font-semibold text-brand-700 underline"
            onClick={() => onChange('')}
            data-testid={`design-${name}-reset`}
          >
            Use the theme&rsquo;s
          </button>
        )}
      </p>
    </div>
  );
}

/** Every pairing the store page uses, measured by the server against WCAG AA. */
function Readability({ resolved }) {
  if (!resolved?.contrast) return null;
  return (
    <div data-testid="design-contrast" className="flex flex-col gap-2">
      <p className="text-sm font-semibold text-ink">Readability (WCAG AA, at least 4.5:1)</p>
      <ul className="flex flex-col gap-1.5">
        {resolved.contrast.map((check) => (
          <li
            key={check.key}
            data-testid={`design-contrast-${check.key}`}
            data-ok={check.ok}
            className="flex items-start justify-between gap-3 text-sm"
          >
            <span className={check.ok ? 'text-ink-soft' : 'text-danger'}>{check.label}</span>
            <span className={cn('shrink-0 font-semibold tabular-nums', check.ok ? 'text-success' : 'text-danger')}>
              {check.ok ? '✓' : '✗'} {check.ratio.toFixed(2)}:1
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* --------------------------------------------------------------- save, publish, discard */

function DraftActions({ design, payload, dirty, blocked, problems, onReset }) {
  const { hasPermission } = useAuth();
  const canPublish = hasPermission(PERMISSIONS.STORE_PUBLISH) && design.canPublish;
  const save = useSaveStoreTheme();
  const publish = usePublishStoreDesign();
  const discard = useDiscardStoreDesign();
  const [confirming, setConfirming] = useState(null);
  const [notice, setNotice] = useState(null);
  const failure = save.error ?? publish.error ?? discard.error;
  const publishable = !dirty && design.hasUnpublishedChanges;

  const run = (mutation, args, message) =>
    mutation.mutate(args, {
      onSuccess: () => setNotice(message),
      onSettled: () => setConfirming(null),
    });

  return (
    <Card data-testid="design-actions">
      <Card.Header
        title="Draft"
        description={
          design.restoredFrom
            ? `Your draft is a copy of version ${design.restoredFrom}. Publish it to show it to shoppers.`
            : 'Save your changes as a draft, then publish them when you are ready.'
        }
      />
      <Card.Body className="flex flex-col gap-3">
        {problems.length > 0 && (
          <div data-testid="design-problems">
            <Alert tone="danger" title="Some colours would be hard to read">
              <ul className="list-disc pl-5">
                {problems.map((problem) => (
                  <li key={problem.message}>{problem.message}</li>
                ))}
              </ul>
            </Alert>
          </div>
        )}
        {failure && (
          <div data-testid="design-error">
            <Alert tone="danger" title={failure.message}>
              {failure.errors?.length > 0 && (
                <ul className="list-disc pl-5">
                  {failure.errors.map((error) => (
                    <li key={error.message}>{error.message}</li>
                  ))}
                </ul>
              )}
            </Alert>
          </div>
        )}
        {notice && !failure && !dirty && (
          <div data-testid="design-notice">
            <Alert tone="success">{notice}</Alert>
          </div>
        )}
        {!design.canPublish && (
          <Alert tone="warning">Your store is suspended, so its design cannot be published.</Alert>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            onClick={() => {
              publish.reset();
              discard.reset();
              run(save, payload, 'Draft saved. Publish it to show it to shoppers.');
            }}
            isLoading={save.isPending}
            disabled={!dirty || blocked}
            data-testid="design-save"
          >
            Save draft
          </Button>
          {dirty && (
            <Button variant="ghost" onClick={onReset} data-testid="design-reset">
              Undo changes
            </Button>
          )}
          {canPublish && (
            <Button
              variant="secondary"
              onClick={() => setConfirming('publish')}
              disabled={!publishable}
              data-testid="design-publish"
            >
              Publish
            </Button>
          )}
          {design.hasUnpublishedChanges && design.version > 0 && !dirty && (
            <Button variant="ghost" onClick={() => setConfirming('discard')} data-testid="design-discard">
              Discard draft
            </Button>
          )}
        </div>
        {dirty && <p className="text-xs text-muted">Save your draft before publishing.</p>}
      </Card.Body>
      <ConfirmDialog
        open={confirming !== null}
        tone={confirming === 'publish' ? 'primary' : 'danger'}
        title={confirming === 'publish' ? 'Publish your design?' : 'Discard your draft?'}
        description={
          confirming === 'publish'
            ? 'Shoppers will see this design on your store page. The version they see now is kept, and you can go back to it.'
            : 'Your draft goes back to the design shoppers see now.'
        }
        confirmLabel={confirming === 'publish' ? 'Publish' : 'Discard'}
        isLoading={publish.isPending || discard.isPending}
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          save.reset();
          if (confirming === 'publish') run(publish, undefined, 'Published. Shoppers now see this design.');
          else run(discard, undefined, 'Draft discarded.');
        }}
      />
    </Card>
  );
}

/* --------------------------------------------------------------- preview */

/** A small store page in the theme: the same wrapper and classes as the live one. */
function DesignPreview({ theme }) {
  const store = useMyStore();
  const name = store.data?.name ?? 'Your store';
  const logo = store.data?.branding?.logo?.url;

  return (
    <Card data-testid="design-preview">
      <Card.Header title="Preview" description="How your store page will look." />
      <Card.Body>
        <StoreThemeProvider
          theme={theme}
          className="flex flex-col gap-4 rounded-2xl border border-border-subtle bg-surface p-4"
          data-testid="design-preview-theme"
        >
          <div className="flex items-center gap-3 rounded-2xl bg-brand-50 p-3">
            {logo ? (
              <img src={logo} alt="" className="h-12 w-12 rounded-xl border border-border-subtle object-contain bg-surface" />
            ) : (
              <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-brand-600 text-lg font-bold text-white">
                {name.slice(0, 1).toUpperCase()}
              </span>
            )}
            <div className="min-w-0">
              <h3 className="truncate text-xl font-semibold text-ink">{name}</h3>
              <p className="text-sm text-brand-800">Fresh stock every week</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-xl border border-brand-600 bg-brand-50 px-3 py-1 text-sm font-semibold text-brand-700">
              Newest
            </span>
            <span className="rounded-xl border border-border-strong px-3 py-1 text-sm text-ink-soft">Price</span>
            <span className="text-sm font-semibold text-brand-700 underline">View all products</span>
          </div>
          <div className="grid grid-cols-2 gap-3">
            {['Tomatoes, 1 kg', 'Basmati rice, 5 kg'].map((label, index) => (
              <div key={label} className="flex flex-col gap-2 rounded-card border border-border-subtle p-3 shadow-soft">
                <div className="relative aspect-square rounded-xl bg-surface-sunken">
                  {index === 0 && (
                    <span className="absolute left-2 top-2 rounded-xl bg-accent-400 px-2 py-0.5 text-xs font-bold text-ink">
                      20% off
                    </span>
                  )}
                </div>
                <p className="text-sm font-semibold text-ink">{label}</p>
                <p className="text-sm text-ink">
                  ₹{index === 0 ? '48' : '640'}{' '}
                  {index === 0 && <span className="text-xs text-muted line-through">₹60</span>}
                </p>
                <span className="inline-flex h-9 items-center justify-center rounded-xl bg-brand-600 text-sm font-semibold text-white">
                  Add to cart
                </span>
              </div>
            ))}
          </div>
        </StoreThemeProvider>
      </Card.Body>
    </Card>
  );
}

/* --------------------------------------------------------------- versions */

function Revisions({ design }) {
  const revisions = useStoreRevisions();
  const restore = useRestoreStoreRevision();
  const [choosing, setChoosing] = useState(null);

  return (
    <Card data-testid="design-revisions">
      <Card.Header
        title="Published versions"
        description="Your last 20 published designs. Copy one into your draft to bring it back."
      />
      <Card.Body className="flex flex-col gap-3">
        {revisions.isPending && <Skeleton className="h-16 w-full rounded-xl" />}
        {revisions.isError && <Alert tone="danger">{revisions.error.message}</Alert>}
        {restore.isError && (
          <div data-testid="design-restore-error">
            <Alert tone="danger">{restore.error.message}</Alert>
          </div>
        )}
        {revisions.isSuccess && revisions.data.length === 0 && (
          <p className="text-sm text-muted" data-testid="design-revisions-empty">
            Nothing published yet.
          </p>
        )}
        {revisions.isSuccess && revisions.data.length > 0 && (
          <ul className="flex flex-col divide-y divide-border-subtle">
            {revisions.data.map((revision) => (
              <li
                key={revision.version}
                className="flex flex-wrap items-center justify-between gap-3 py-2"
                data-testid="design-revision"
                data-version={revision.version}
              >
                <div className="flex items-center gap-3">
                  <span className="flex gap-1">
                    <Swatch colour={revision.resolved.colors.brand} />
                    <Swatch colour={revision.resolved.colors.accent} />
                  </span>
                  <div className="text-sm">
                    <p className="font-semibold text-ink">
                      Version {revision.version}{' '}
                      {revision.live && (
                        <span data-testid="design-revision-live">
                          <Badge tone="success">Live</Badge>
                        </span>
                      )}
                    </p>
                    <p className="text-muted">
                      {formatDate(revision.publishedAt)} · {revision.config.theme.preset}
                      {revision.restoredFrom ? ` · copy of version ${revision.restoredFrom}` : ''}
                    </p>
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setChoosing(revision.version)}
                  data-testid={`design-revision-restore-${revision.version}`}
                >
                  Copy to draft
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card.Body>
      <ConfirmDialog
        open={choosing !== null}
        tone="primary"
        title={`Copy version ${choosing} into your draft?`}
        description={
          design.hasUnpublishedChanges && design.version > 0
            ? 'Your unpublished changes are replaced. Shoppers keep seeing the published design until you publish.'
            : 'Shoppers keep seeing the published design until you publish.'
        }
        confirmLabel="Copy to draft"
        isLoading={restore.isPending}
        onCancel={() => setChoosing(null)}
        onConfirm={() => restore.mutate(choosing, { onSettled: () => setChoosing(null) })}
      />
    </Card>
  );
}

export default VendorStoreDesign;
