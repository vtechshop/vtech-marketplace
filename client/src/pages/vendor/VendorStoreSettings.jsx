import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Checkbox } from '@/components/ui/Checkbox';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Skeleton } from '@/components/ui/Skeleton';
import { ConfirmDialog } from '@/components/ui/Modal';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import {
  LIMITS,
  checkAddressLine,
  checkBusinessName,
  checkCity,
  checkEmail,
  checkIndianPhone,
  checkPincode,
  checkState,
  checkText,
} from '@/lib/fieldRules';
import { validateForm } from '@/lib/validateForm';
import {
  useMyStore,
  useRequestStoreSlug,
  useWithdrawStoreSlugRequest,
  usePauseStore,
  usePublishStore,
  useRemoveStoreImage,
  useReplaceStoreImage,
  useSaveStore,
  useSetStoreSlug,
  useStoreReadiness,
  useStoreSlugCheck,
} from '@/features/stores/useMyStore';
import { useFeatureOn } from '@/features/platform/usePlatformFeatures';

/**
 * ==========================================================================
 *  STORE SETTINGS (SaaS S3) — the seller's own store, as a DRAFT
 * ==========================================================================
 *
 * The first visit sets the store up (the server makes it, named after the
 * business), as a DRAFT only its owner sees. Publishing opens it to shoppers
 * at /store/<slug> (S4a) and locks its address; pausing closes it again.
 *
 * Only reachable while the platform's `stores` switch is on. If it is off the
 * server answers FEATURE_DISABLED and this page says so.
 */

// Mirrors server/src/constants/stores.js.
const STORE_LIMITS = { nameMin: 2, nameMax: 60, descriptionMax: 500, slugMin: 3, slugMax: 40, bannerAltMax: 120 };
const SLUG_FORMAT = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;

const IMAGE_RULES = {
  logo: { label: 'Logo', maxBytes: 2 * 1024 * 1024, limit: '2 MB', help: 'Square works best. Up to 2 MB.' },
  banner: {
    label: 'Banner',
    maxBytes: 4 * 1024 * 1024,
    limit: '4 MB',
    help: 'A wide picture for the top of your store page. Up to 4 MB.',
  },
};
const ACCEPT = 'image/png,image/jpeg,image/webp';

function formFrom(store) {
  return {
    name: store.name ?? '',
    description: store.description ?? '',
    email: store.contact?.email ?? '',
    phone: store.contact?.phone ?? '',
    addressLine: store.contact?.addressLine ?? '',
    city: store.contact?.city ?? '',
    state: store.contact?.state ?? '',
    pincode: store.contact?.pincode ?? '',
    showAddress: store.contact?.showAddress ?? false,
  };
}

export function VendorStoreSettings() {
  useDocumentTitle('Store settings');
  const query = useMyStore();
  const disabled = query.isError && query.error?.code === 'FEATURE_DISABLED';

  return (
    <Container className="flex max-w-4xl flex-col gap-6 py-8">
      <header data-testid="store-page" className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">
            Store settings
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            Your own store on the marketplace: its name, address, contact details, logo and banner.
          </p>
        </div>
        {query.isSuccess && (
          <span data-testid="store-status">
            <Badge tone={(STATUS_COPY[query.data.status] ?? STATUS_COPY.DRAFT).tone}>
              {(STATUS_COPY[query.data.status] ?? STATUS_COPY.DRAFT).label}
            </Badge>
          </span>
        )}
      </header>

      {query.isPending && (
        <div className="flex flex-col gap-4" aria-label="Loading your store">
          <Skeleton className="h-28 w-full rounded-2xl" />
          <Skeleton className="h-96 w-full rounded-2xl" />
        </div>
      )}

      {disabled && (
        <div data-testid="store-disabled">
          <Alert tone="info" title="Stores are not switched on yet">
            Your own store page is coming soon. Nothing is lost while it is off.
          </Alert>
        </div>
      )}

      {query.isError && !disabled && (
        <div data-testid="store-load-error">
          <Alert tone="danger" title="Could not load your store">
            {query.error.status === 403 ? (
              <>
                Stores belong to approved seller accounts.{' '}
                <Link to="/vendor" className="font-semibold">
                  Go to selling
                </Link>
                .
              </>
            ) : (
              <>
                {query.error.message}{' '}
                <button type="button" className="font-semibold underline" onClick={() => query.refetch()}>
                  Try again
                </button>
              </>
            )}
          </Alert>
        </div>
      )}

      {query.isSuccess && <StoreWorkspace store={query.data} />}
    </Container>
  );
}

function StoreWorkspace({ store }) {
  const builderOn = useFeatureOn('storeBuilder');
  return (
    <>
      <VisibilityCard store={store} />
      {builderOn && <DesignCard />}
      <AddressCard store={store} />
      <DetailsForm store={store} />
      <ImagesCard store={store} />
    </>
  );
}

/* --------------------------------------------------------------- open to shoppers, or not */

const STATUS_COPY = {
  DRAFT: { tone: 'warning', label: 'Draft', text: 'Only you can see your store. Publish it to open it to shoppers.' },
  PUBLISHED: { tone: 'success', label: 'Open', text: 'Shoppers can visit your store.' },
  PAUSED: { tone: 'warning', label: 'Paused', text: 'Your store is closed to shoppers for now. Your products and orders are not affected.' },
  SUSPENDED: { tone: 'danger', label: 'Suspended', text: 'The marketplace has suspended your store. Please contact support.' },
};

function VisibilityCard({ store }) {
  const { hasPermission } = useAuth();
  const canPublish = hasPermission(PERMISSIONS.STORE_PUBLISH);
  const publish = usePublishStore();
  const pause = usePauseStore();
  const [confirming, setConfirming] = useState(null);
  const closed = ['DRAFT', 'PAUSED'].includes(store.status);
  const readiness = useStoreReadiness({ enabled: closed });
  const ready = readiness.data?.ready === true;
  const copy = STATUS_COPY[store.status] ?? STATUS_COPY.DRAFT;
  const failure = publish.error ?? pause.error;
  const action = confirming === 'publish' ? publish : pause;

  return (
    <Card data-testid="store-visibility">
      <Card.Header
        title="Open to shoppers"
        description={copy.text}
        action={
          <span data-testid="store-visibility-status">
            <Badge tone={copy.tone}>{copy.label}</Badge>
          </span>
        }
      />
      <Card.Body className="flex flex-col gap-3">
        {store.status === 'SUSPENDED' && store.suspension && (
          <div data-testid="store-suspension">
            <Alert tone="danger" title="Reason given">
              {store.suspension.reason}
            </Alert>
          </div>
        )}
        {failure && (
          <div data-testid="store-visibility-error">
            <Alert tone="danger">{failure.message}</Alert>
          </div>
        )}
        {closed && <Readiness query={readiness} />}
        <div className="flex flex-wrap items-center gap-2">
          {canPublish && closed && (
            <Button onClick={() => setConfirming('publish')} disabled={!ready} data-testid="store-publish">
              {store.status === 'PAUSED' ? 'Reopen store' : 'Publish store'}
            </Button>
          )}
          {canPublish && store.status === 'PUBLISHED' && (
            <Button variant="secondary" onClick={() => setConfirming('pause')} data-testid="store-pause">
              Pause store
            </Button>
          )}
          {store.status === 'PUBLISHED' && (
            <Link to={store.path} data-testid="store-view-link">
              <Button variant="ghost">View your store</Button>
            </Link>
          )}
        </div>
      </Card.Body>
      <ConfirmDialog
        open={confirming !== null}
        title={confirming === 'publish' ? 'Open your store to shoppers?' : 'Pause your store?'}
        description={
          confirming === 'publish'
            ? `Shoppers will be able to visit ${store.path}. After this, only an administrator can change your store address.`
            : 'Shoppers will not be able to visit your store until you reopen it. Your products stay on the marketplace, and orders are not affected.'
        }
        confirmLabel={confirming === 'publish' ? 'Publish' : 'Pause'}
        isLoading={action.isPending}
        onCancel={() => setConfirming(null)}
        onConfirm={() => action.mutate(undefined, { onSettled: () => setConfirming(null) })}
      />
    </Card>
  );
}

/**
 * SaaS S6a. What the store still needs before it opens, as the server checks
 * it. Publishing stays off until every item is ticked.
 */
function Readiness({ query }) {
  if (query.isPending) return <Skeleton className="h-24 w-full rounded-xl" />;
  if (query.isError) {
    return (
      <div data-testid="store-readiness-error">
        <Alert tone="danger">{query.error.message}</Alert>
      </div>
    );
  }
  const { ready, checks } = query.data;
  return (
    <div data-testid="store-readiness" data-ready={ready} className="flex flex-col gap-2">
      <p className="text-sm font-semibold text-ink">
        {ready ? 'Your store is ready to open.' : 'Before your store can open:'}
      </p>
      <ul className="flex flex-col gap-1">
        {checks.map((check) => (
          <li
            key={check.key}
            data-testid={`store-readiness-${check.key}`}
            data-ok={check.ok}
            className={`flex items-center gap-2 text-sm ${check.ok ? 'text-ink-soft' : 'text-ink'}`}
          >
            <span
              aria-hidden="true"
              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                check.ok ? 'bg-success text-white' : 'border border-border-strong text-muted'
              }`}
            >
              {check.ok ? '✓' : ''}
            </span>
            <span>
              <span className="sr-only">{check.ok ? 'Done: ' : 'To do: '}</span>
              {check.label}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * SaaS S6a. The way into the store page's design (shown while the builder is on).
 * S6b. And into its home page sections, collections and preview.
 */
function DesignCard() {
  return (
    <Card data-testid="store-design-card">
      <Card.Header
        title="Store design"
        description="Choose a theme, colours and corners, and build your home page from sections. Shoppers see changes once you publish them."
        action={
          <Link to="/vendor/store/design" data-testid="store-design-link">
            <Button variant="secondary">Edit design</Button>
          </Link>
        }
      />
      <Card.Body className="flex flex-wrap gap-x-5 gap-y-2 text-sm font-semibold">
        <Link to="/vendor/store/sections" className="text-brand-700" data-testid="store-sections-link">
          Home page sections
        </Link>
        <Link to="/vendor/store/collections" className="text-brand-700" data-testid="store-collections-link">
          Collections
        </Link>
        <Link to="/vendor/store/navigation" className="text-brand-700" data-testid="store-navigation-link">
          Menus
        </Link>
        <Link to="/vendor/store/pages" className="text-brand-700" data-testid="store-pages-link">
          About page
        </Link>
        <Link to="/vendor/store/preview" className="text-brand-700" data-testid="store-preview-link">
          Preview your draft
        </Link>
      </Card.Body>
    </Card>
  );
}

/* --------------------------------------------------------------- the address */

function AddressCard({ store }) {
  const [value, setValue] = useState(store.slug);
  const [saved, setSaved] = useState(false);
  const setSlug = useSetStoreSlug();
  const typed = value.trim().toLowerCase();
  const debounced = useDebouncedValue(typed, 400);
  const formatOk = SLUG_FORMAT.test(typed) && !typed.includes('--');
  const changed = typed !== store.slug;
  const check = useStoreSlugCheck(debounced, {
    enabled: store.slugEditable && changed && formatOk && debounced === typed,
  });
  const origin = typeof window === 'undefined' ? '' : window.location.origin;

  let status = null;
  if (changed && typed) {
    if (!formatOk) {
      status = {
        tone: 'danger',
        text: `Use ${STORE_LIMITS.slugMin} to ${STORE_LIMITS.slugMax} lowercase letters, numbers and single hyphens.`,
      };
    } else if (check.isFetching || debounced !== typed) {
      status = { tone: 'muted', text: 'Checking…' };
    } else if (check.data?.available) {
      status = { tone: 'success', text: 'Available' };
    } else if (check.data) {
      status = { tone: 'danger', text: check.data.message };
    } else if (check.isError) {
      status = { tone: 'danger', text: check.error.message };
    }
  }

  const submit = async (event) => {
    event.preventDefault();
    setSaved(false);
    if (!changed || !formatOk || setSlug.isPending) return;
    try {
      await setSlug.mutateAsync(typed);
      setSaved(true);
    } catch {
      // Shown below.
    }
  };

  return (
    <Card data-testid="store-address-card">
      <Card.Header
        title="Store address"
        description={
          store.slugEditable
            ? 'The link to your store. You can change it while your store is a draft.'
            : 'Your store is live, so its address can only be changed by an administrator.'
        }
      />
      <Card.Body>
        <p className="mb-4 break-all text-sm text-ink">
          <span className="text-muted">{origin}</span>
          <span className="font-semibold" data-testid="store-path">
            {store.path}
          </span>
        </p>
        {store.slugEditable && (
          <form className="flex flex-col gap-3" onSubmit={submit} noValidate>
            <Input
              label="Address"
              name="slug"
              value={value}
              onChange={(event) => {
                setSaved(false);
                setSlug.reset();
                setValue(event.target.value);
              }}
              maxLength={STORE_LIMITS.slugMax}
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              data-testid="store-slug-input"
            />
            {status && (
              <p
                role="status"
                data-testid="store-slug-check"
                className={`text-sm ${
                  status.tone === 'success' ? 'text-success' : status.tone === 'danger' ? 'text-danger' : 'text-muted'
                }`}
              >
                {status.text}
              </p>
            )}
            {setSlug.isError && (
              <div data-testid="store-slug-error">
                <Alert tone="danger">{setSlug.error.message}</Alert>
              </div>
            )}
            {saved && (
              <div data-testid="store-slug-saved">
                <Alert tone="success">Address saved.</Alert>
              </div>
            )}
            <div>
              <Button
                type="submit"
                variant="secondary"
                isLoading={setSlug.isPending}
                disabled={!changed || !formatOk || check.data?.available === false}
                data-testid="store-slug-save"
              >
                Save address
              </Button>
            </div>
          </form>
        )}
        {!store.slugEditable && store.status !== 'SUSPENDED' && <SlugRequest store={store} />}
      </Card.Body>
    </Card>
  );
}

/**
 * SaaS S5. A live store's address changes only with an administrator's
 * approval: the seller asks here, sees the request waiting (and can withdraw
 * it), or sees why it was turned down. The address is checked while typing,
 * and again by the server when asked and when approved.
 */
function SlugRequest({ store }) {
  const request = store.slugRequest;
  const [value, setValue] = useState('');
  const [note, setNote] = useState('');
  const ask = useRequestStoreSlug();
  const withdraw = useWithdrawStoreSlugRequest();
  const typed = value.trim().toLowerCase();
  const debounced = useDebouncedValue(typed, 400);
  const formatOk = SLUG_FORMAT.test(typed) && !typed.includes('--');
  const check = useStoreSlugCheck(debounced, {
    enabled: Boolean(typed) && typed !== store.slug && formatOk && debounced === typed,
  });

  if (request?.status === 'PENDING') {
    return (
      <div className="mt-4 flex flex-col gap-3 border-t border-border-subtle pt-4" data-testid="store-slug-request">
        <p className="text-sm text-ink">
          You asked to change it to <strong data-testid="store-slug-request-slug">/store/{request.slug}</strong>. An
          administrator will decide.
        </p>
        {withdraw.isError && <Alert tone="danger">{withdraw.error.message}</Alert>}
        <div>
          <Button
            variant="secondary"
            size="sm"
            isLoading={withdraw.isPending}
            onClick={() => withdraw.mutate()}
            data-testid="store-slug-request-withdraw"
          >
            Withdraw request
          </Button>
        </div>
      </div>
    );
  }

  let status = null;
  if (typed) {
    if (typed === store.slug) status = { tone: 'danger', text: 'That is already your address.' };
    else if (!formatOk) {
      status = {
        tone: 'danger',
        text: `Use ${STORE_LIMITS.slugMin} to ${STORE_LIMITS.slugMax} lowercase letters, numbers and single hyphens.`,
      };
    } else if (check.isFetching || debounced !== typed) status = { tone: 'muted', text: 'Checking…' };
    else if (check.data?.available) status = { tone: 'success', text: 'Available' };
    else if (check.data) status = { tone: 'danger', text: check.data.message };
  }

  const submit = (event) => {
    event.preventDefault();
    if (!formatOk || typed === store.slug || ask.isPending) return;
    ask.mutate({ slug: typed, note: note.trim() }, { onSuccess: () => setValue('') });
  };

  return (
    <div className="mt-4 flex flex-col gap-3 border-t border-border-subtle pt-4">
      {request?.status === 'REJECTED' && (
        <div data-testid="store-slug-request-rejected">
          <Alert tone="warning" title={`Your request for /store/${request.slug} was not approved`}>
            {request.reason}{' '}
            <button
              type="button"
              className="font-semibold underline"
              onClick={() => withdraw.mutate()}
              data-testid="store-slug-request-dismiss"
            >
              Dismiss
            </button>
          </Alert>
        </div>
      )}
      <form className="flex flex-col gap-3" onSubmit={submit} noValidate data-testid="store-slug-request-form">
        <Input
          label="Ask for a new address"
          name="requestedSlug"
          value={value}
          onChange={(event) => {
            ask.reset();
            setValue(event.target.value);
          }}
          maxLength={STORE_LIMITS.slugMax}
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          data-testid="store-slug-request-input"
        />
        {status && (
          <p
            role="status"
            data-testid="store-slug-request-check"
            className={`text-sm ${
              status.tone === 'success' ? 'text-success' : status.tone === 'danger' ? 'text-danger' : 'text-muted'
            }`}
          >
            {status.text}
          </p>
        )}
        <Input
          label="Why (optional, for the administrator)"
          name="requestNote"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          maxLength={300}
          data-testid="store-slug-request-note"
        />
        {ask.isError && (
          <div data-testid="store-slug-request-error">
            <Alert tone="danger">{ask.error.message}</Alert>
          </div>
        )}
        <div>
          <Button
            type="submit"
            variant="secondary"
            isLoading={ask.isPending}
            disabled={!formatOk || typed === store.slug || check.data?.available === false}
            data-testid="store-slug-request-submit"
          >
            Ask for this address
          </Button>
        </div>
      </form>
    </div>
  );
}

/* --------------------------------------------------------------- name, description, contact */

function DetailsForm({ store }) {
  const [form, setForm] = useState(() => formFrom(store));
  const save = useSaveStore();
  const [saved, setSaved] = useState(false);
  const [clientErrors, setClientErrors] = useState({});
  const fieldErrors = { ...(save.error?.fieldErrors ?? {}), ...clientErrors };

  const change = (event) => {
    setSaved(false);
    const { name, type, checked, value } = event.target;
    setClientErrors((current) => ({ ...current, [name]: undefined, [`contact.${name}`]: undefined }));
    setForm((current) => ({ ...current, [name]: type === 'checkbox' ? checked : value }));
  };

  const submit = async (event) => {
    event.preventDefault();
    if (save.isPending) return;
    setSaved(false);

    const { errors, values } = validateForm({
      name: checkBusinessName(form.name, {
        label: 'Store name',
        min: STORE_LIMITS.nameMin,
        max: STORE_LIMITS.nameMax,
      }),
      description: checkText(form.description, {
        label: 'Description',
        max: STORE_LIMITS.descriptionMax,
        required: false,
        multiline: true,
      }),
      'contact.email': checkEmail(form.email, { label: 'Store email', required: false }),
      'contact.phone': checkIndianPhone(form.phone, { label: 'Store phone', required: false }),
      'contact.addressLine': checkAddressLine(form.addressLine, { label: 'Address', min: 1, required: false }),
      'contact.city': checkCity(form.city, { required: false }),
      'contact.state': checkState(form.state, { required: false }),
      'contact.pincode': checkPincode(form.pincode, { required: false }),
    });
    if (Object.keys(errors).length > 0) {
      setClientErrors(errors);
      return;
    }
    setClientErrors({});

    try {
      await save.mutateAsync({
        name: values.name,
        description: values.description ?? '',
        contact: {
          email: values['contact.email'] ?? '',
          phone: values['contact.phone'] ?? '',
          addressLine: values['contact.addressLine'] ?? '',
          city: values['contact.city'] ?? '',
          state: values['contact.state'] ?? '',
          pincode: values['contact.pincode'] ?? '',
          showAddress: form.showAddress,
        },
      });
      setSaved(true);
    } catch {
      // Shown below, in the server's words.
    }
  };

  return (
    <Card data-testid="store-form">
      <Card.Header title="Store details" description="Only the store name is required." />
      <Card.Body>
        <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
          {save.isError && !Object.keys(fieldErrors).length && (
            <div data-testid="store-form-error">
              <Alert tone="danger">{save.error.message}</Alert>
            </div>
          )}
          {saved && (
            <div data-testid="store-saved">
              <Alert tone="success">Saved.</Alert>
            </div>
          )}

          <Input
            label="Store name"
            name="name"
            value={form.name}
            onChange={change}
            error={fieldErrors.name}
            required
            maxLength={STORE_LIMITS.nameMax}
            data-testid="store-name"
          />
          <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
            Description (optional)
            <textarea
              name="description"
              rows={4}
              maxLength={STORE_LIMITS.descriptionMax}
              value={form.description}
              onChange={change}
              aria-invalid={Boolean(fieldErrors.description) || undefined}
              className="rounded-xl border border-border-strong bg-surface px-3.5 py-2.5 text-sm font-normal text-ink transition-[border-color,box-shadow] hover:border-ink/30 focus:border-brand-600 focus:outline-none focus:ring-4 focus:ring-brand-600/15"
              data-testid="store-description"
            />
            <span className="text-xs font-normal text-muted">
              {form.description.length}/{STORE_LIMITS.descriptionMax}
            </span>
            {fieldErrors.description && (
              <span className="text-xs font-normal text-danger">{fieldErrors.description}</span>
            )}
          </label>

          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label="Store email (optional)"
              name="email"
              type="email"
              value={form.email}
              onChange={change}
              error={fieldErrors['contact.email']}
              maxLength={LIMITS.email.max}
              data-testid="store-email"
            />
            <Input
              label="Store phone (optional)"
              name="phone"
              type="tel"
              value={form.phone}
              onChange={change}
              error={fieldErrors['contact.phone']}
              maxLength={LIMITS.phone.max}
              data-testid="store-phone"
            />
          </div>
          <Input
            label="Shop address (optional)"
            name="addressLine"
            value={form.addressLine}
            onChange={change}
            error={fieldErrors['contact.addressLine']}
            maxLength={LIMITS.addressLine.max}
            data-testid="store-address"
          />
          <div className="grid gap-4 sm:grid-cols-3">
            <Input
              label="City"
              name="city"
              value={form.city}
              onChange={change}
              error={fieldErrors['contact.city']}
              maxLength={LIMITS.city.max}
              data-testid="store-city"
            />
            <Input
              label="State"
              name="state"
              value={form.state}
              onChange={change}
              error={fieldErrors['contact.state']}
              maxLength={LIMITS.state.max}
              data-testid="store-state"
            />
            <Input
              label="Pincode"
              name="pincode"
              value={form.pincode}
              onChange={change}
              error={fieldErrors['contact.pincode']}
              inputMode="numeric"
              maxLength={6}
              data-testid="store-pincode"
            />
          </div>
          <Checkbox
            name="showAddress"
            checked={form.showAddress}
            onChange={change}
            label="Show the shop address on my store page"
            description="Off by default. Your email and phone are shown only if you fill them in."
            data-testid="store-show-address"
          />
          <div>
            <Button type="submit" isLoading={save.isPending} data-testid="store-save">
              Save store details
            </Button>
          </div>
        </form>
      </Card.Body>
    </Card>
  );
}

/* --------------------------------------------------------------- logo and banner */

function ImagesCard({ store }) {
  return (
    <Card data-testid="store-images">
      <Card.Header title="Logo and banner" description="Optional. PNG, JPEG or WebP." />
      <Card.Body className="grid gap-6 sm:grid-cols-2">
        <ImageSlot kind="logo" image={store.branding?.logo} />
        <ImageSlot kind="banner" image={store.branding?.banner} />
      </Card.Body>
    </Card>
  );
}

function ImageSlot({ kind, image }) {
  const rules = IMAGE_RULES[kind];
  const replace = useReplaceStoreImage();
  const remove = useRemoveStoreImage();
  const [problem, setProblem] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const [alt, setAlt] = useState(image?.alt ?? '');
  const inputId = `store-${kind}-input`;

  const choose = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    setProblem(null);
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setProblem(`${rules.label} must be a PNG, JPEG or WebP image.`);
      return;
    }
    if (file.size > rules.maxBytes) {
      setProblem(`${rules.label} must be ${rules.limit} or smaller.`);
      return;
    }
    try {
      await replace.mutateAsync({ kind, file, alt: kind === 'banner' ? alt.trim() : undefined });
    } catch (error) {
      setProblem(error.message);
    }
  };

  return (
    <div className="flex flex-col gap-3" data-testid={`store-${kind}`}>
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={inputId} className="text-sm font-medium text-ink">
          {rules.label}
        </label>
        {image && <Badge tone="success">Added</Badge>}
      </div>
      <div className="grid h-28 place-items-center overflow-hidden rounded-xl border border-border bg-surface-muted">
        {image?.url ? (
          <img
            src={image.url}
            alt={kind === 'banner' && image.alt ? image.alt : `${rules.label} preview`}
            className="max-h-24 max-w-full object-contain"
            data-testid={`store-${kind}-preview`}
          />
        ) : (
          <span className="text-sm text-muted">No {rules.label.toLowerCase()} yet</span>
        )}
      </div>
      <p className="text-xs text-muted">{rules.help}</p>
      {kind === 'banner' && (
        <Input
          label="Describe the banner (optional)"
          name="bannerAlt"
          value={alt}
          onChange={(event) => setAlt(event.target.value)}
          hint="Read aloud to shoppers who use a screen reader. Saved with the next upload."
          maxLength={STORE_LIMITS.bannerAltMax}
          data-testid="store-banner-alt"
        />
      )}
      {problem && (
        <div data-testid={`store-${kind}-error`}>
          <Alert tone="danger">{problem}</Alert>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <input
          id={inputId}
          type="file"
          accept={ACCEPT}
          onChange={choose}
          disabled={replace.isPending}
          className="text-sm file:mr-3 file:rounded-full file:border-0 file:bg-brand-50 file:px-4 file:py-2 file:font-semibold file:text-brand-700"
          data-testid={inputId}
        />
        {image && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setConfirming(true)}
            disabled={remove.isPending}
            data-testid={`store-${kind}-remove`}
          >
            Remove
          </Button>
        )}
      </div>
      <ConfirmDialog
        open={confirming}
        title={`Remove the ${rules.label.toLowerCase()}?`}
        description="You can add a new one at any time."
        confirmLabel="Remove"
        isLoading={remove.isPending}
        onCancel={() => setConfirming(false)}
        onConfirm={() =>
          remove.mutate(kind, {
            onSettled: () => setConfirming(false),
            onError: (error) => setProblem(error.message),
          })
        }
      />
    </div>
  );
}

export default VendorStoreSettings;
