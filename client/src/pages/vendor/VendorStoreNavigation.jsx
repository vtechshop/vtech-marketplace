import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Skeleton } from '@/components/ui/Skeleton';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { StoreLinkField } from '@/features/stores/StoreLinkField';
import { usePublishStoreDesign, useSaveStoreNavigation, useStoreDesign } from '@/features/stores/useStoreDesign';
import { NAVIGATION_LIMITS as L } from '@/features/stores/sectionCatalog';
import { DesignRemovedNotice } from '@/features/stores/DesignRemovedNotice';

/**
 * ==========================================================================
 *  MENUS (SaaS S6c) — /vendor/store/navigation
 * ==========================================================================
 *
 * The store's header menu (under its name, on every store page) and footer
 * links. Each item is a name and a link chosen from the store's own pages: its
 * home, all its products, a product, a collection, its About or Contact page,
 * or a search. There is nowhere to type an address.
 *
 * Saved as a draft; shoppers see it once the seller publishes (with the theme
 * and sections, as one version). A menu left empty shows the default one. The
 * footer always ends with the marketplace's policy pages, which the seller
 * cannot change: returns, refunds and shipping follow the platform's rules.
 */

const MENUS = [
  { key: 'header', title: 'Header menu', max: L.headerMax, empty: 'Empty: shoppers see “Home” and “All products”.' },
  { key: 'footer', title: 'Footer links', max: L.footerMax, empty: 'Empty: shoppers see “About us” and “Contact”, when you have them.' },
];

const NO_ITEMS = [];
let nextKey = 1;
const keyed = (item) => ({ ...item, key: `n${nextKey++}` });
const fromDraft = (items) => (items ?? []).map(keyed);
const payloadOf = (items) => items.map(({ label, link }) => ({ label, link }));

/** Server problems, by menu and item: `navigation.header.2.link` or `body.footer.0.label`. */
function problemsByItem(error) {
  const map = {};
  for (const problem of error?.errors ?? []) {
    const match = /(header|footer)\.(\d+)/.exec(problem.field ?? '');
    if (!match) continue;
    (map[`${match[1]}.${match[2]}`] ??= []).push(problem.message);
  }
  return map;
}

export function VendorStoreNavigation() {
  useDocumentTitle('Menus');
  const query = useStoreDesign();
  const disabled = query.isError && query.error?.code === 'FEATURE_DISABLED';

  return (
    <Container className="flex max-w-4xl flex-col gap-6 py-8">
      <header data-testid="navigation-page">
        <Link to="/vendor/store/design" className="text-sm font-semibold text-brand-700">
          ← Store design
        </Link>
        <h1 className="mt-2 text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Menus</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          The links at the top and bottom of every page of your store. Shoppers see changes once you publish them.
        </p>
      </header>

      {query.isPending && <Skeleton className="h-72 w-full rounded-2xl" aria-label="Loading your menus" />}
      {disabled && (
        <div data-testid="navigation-disabled">
          <Alert tone="info" title="Store design is not switched on yet">
            Menus arrive with store design. Nothing is lost while it is off.
          </Alert>
        </div>
      )}
      {query.isError && !disabled && (
        <Alert tone="danger" title="Could not load your menus">
          {query.error.message}{' '}
          <button type="button" className="font-semibold underline" onClick={() => query.refetch()}>
            Try again
          </button>
        </Alert>
      )}
      {query.isSuccess && <DesignRemovedNotice design={query.data.design} />}
      {query.isSuccess && <MenusWorkspace design={query.data.design} references={query.data.references?.products ?? {}} />}
    </Container>
  );
}

function MenusWorkspace({ design, references }) {
  const save = useSaveStoreNavigation();
  const publish = usePublishStoreDesign();
  const savedHeader = design.draft.navigation?.header ?? NO_ITEMS;
  const savedFooter = design.draft.navigation?.footer ?? NO_ITEMS;
  const [shown, setShown] = useState({ header: savedHeader, footer: savedFooter });
  const [menus, setMenus] = useState(() => ({ header: fromDraft(savedHeader), footer: fromDraft(savedFooter) }));
  const [notice, setNotice] = useState(null);
  const [names, setNames] = useState({});

  // The draft changed on the server (saved, published, restored): show it.
  if (shown.header !== savedHeader || shown.footer !== savedFooter) {
    setShown({ header: savedHeader, footer: savedFooter });
    setMenus({ header: fromDraft(savedHeader), footer: fromDraft(savedFooter) });
  }

  const dirty = useMemo(
    () =>
      JSON.stringify({ header: payloadOf(menus.header), footer: payloadOf(menus.footer) }) !==
      JSON.stringify({ header: payloadOf(savedHeader), footer: payloadOf(savedFooter) }),
    [menus, savedHeader, savedFooter],
  );
  const problems = { ...problemsByItem(save.error), ...problemsByItem(publish.error) };
  const productNames = { ...references, ...names };
  const rememberName = (id, product) => product && setNames((current) => ({ ...current, [id]: product }));

  const change = (menu, updater) => {
    setNotice(null);
    setMenus((current) => ({ ...current, [menu]: updater(current[menu]) }));
  };

  const onSave = () => {
    setNotice(null);
    publish.reset();
    save.mutate(
      { header: payloadOf(menus.header), footer: payloadOf(menus.footer) },
      { onSuccess: () => setNotice({ tone: 'success', text: 'Draft saved. Preview it, then publish when ready.' }) },
    );
  };
  const onPublish = () => {
    setNotice(null);
    save.reset();
    publish.mutate(undefined, {
      onSuccess: () => setNotice({ tone: 'success', text: 'Published. Shoppers now see these menus.' }),
    });
  };

  return (
    <div className="flex flex-col gap-5">
      {MENUS.map((menu) => (
        <MenuCard
          key={menu.key}
          menu={menu}
          items={menus[menu.key]}
          problems={problems}
          productNames={productNames}
          rememberName={rememberName}
          onChange={(updater) => change(menu.key, updater)}
        />
      ))}

      <Card>
        <Card.Body className="flex flex-col gap-1 text-sm">
          <p className="font-semibold text-ink">Always in your footer</p>
          <p className="text-muted">
            The marketplace&rsquo;s returns and replacement, refund, shipping, cancellation, terms and privacy pages. Every
            order follows them, so they are shown on every store and cannot be changed here.
          </p>
        </Card.Body>
      </Card>

      {save.isError && (
        <div data-testid="navigation-error">
          <Alert tone="danger" title="Could not save your menus">
            {save.error.message}
          </Alert>
        </div>
      )}
      {publish.isError && (
        <div data-testid="navigation-publish-error">
          <Alert tone="danger" title="Could not publish">
            {publish.error.message}
          </Alert>
        </div>
      )}
      {notice && (
        <div data-testid="navigation-notice">
          <Alert tone={notice.tone}>{notice.text}</Alert>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={onSave} isLoading={save.isPending} disabled={!dirty} data-testid="navigation-save">
          Save draft
        </Button>
        <Button
          variant="secondary"
          onClick={onPublish}
          isLoading={publish.isPending}
          disabled={dirty || !design.canPublish}
          data-testid="navigation-publish"
        >
          Publish
        </Button>
        <Link to="/vendor/store/preview" className="text-sm font-semibold text-brand-700" data-testid="navigation-preview">
          Preview your draft
        </Link>
        {dirty && <span className="text-sm text-muted">Save your changes before publishing.</span>}
        {!dirty && design.hasUnpublishedChanges && (
          <Badge tone="warning">Your draft has unpublished changes</Badge>
        )}
      </div>
    </div>
  );
}

function MenuCard({ menu, items, problems, productNames, rememberName, onChange }) {
  const add = () => onChange((list) => [...list, keyed({ label: '', link: { kind: 'storeHome' } })]);
  const update = (key, changes) => onChange((list) => list.map((item) => (item.key === key ? { ...item, ...changes } : item)));
  const move = (index, step) =>
    onChange((list) => {
      const next = [...list];
      const [item] = next.splice(index, 1);
      next.splice(index + step, 0, item);
      return next;
    });
  const remove = (key) => onChange((list) => list.filter((item) => item.key !== key));

  return (
    <Card data-testid={`navigation-${menu.key}`}>
      <Card.Header title={menu.title} description={`Up to ${menu.max} links.`} />
      <Card.Body className="flex flex-col gap-3">
        {items.length === 0 && <p className="text-sm text-muted">{menu.empty}</p>}
        <ol className="flex flex-col gap-3">
          {items.map((item, index) => {
            const here = problems[`${menu.key}.${index}`] ?? [];
            return (
              <li
                key={item.key}
                className="flex flex-col gap-3 rounded-2xl border border-border-subtle p-4"
                data-testid={`navigation-${menu.key}-item`}
              >
                <div className="flex flex-wrap items-end gap-3">
                  <Input
                    label="Name"
                    value={item.label}
                    maxLength={L.labelMax}
                    onChange={(event) => update(item.key, { label: event.target.value })}
                    containerClassName="min-w-48 flex-1"
                    data-testid={`navigation-${menu.key}-label-${index}`}
                  />
                  <div className="flex gap-1">
                    <Button variant="ghost" size="sm" aria-label="Move up" disabled={index === 0} onClick={() => move(index, -1)} data-testid={`navigation-${menu.key}-up-${index}`}>
                      ↑
                    </Button>
                    <Button variant="ghost" size="sm" aria-label="Move down" disabled={index === items.length - 1} onClick={() => move(index, 1)} data-testid={`navigation-${menu.key}-down-${index}`}>
                      ↓
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => remove(item.key)} data-testid={`navigation-${menu.key}-remove-${index}`}>
                      Remove
                    </Button>
                  </div>
                </div>
                <StoreLinkField
                  link={item.link}
                  required
                  onChange={(link) => update(item.key, { link })}
                  productNames={productNames}
                  rememberName={rememberName}
                  testIdPrefix={`navigation-${menu.key}-link-${index}`}
                />
                {here.length > 0 && (
                  <ul className="list-disc pl-5 text-sm text-danger" data-testid={`navigation-${menu.key}-problems-${index}`}>
                    {here.map((message, position) => (
                      <li key={position}>{message}</li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ol>
        <Button
          variant="secondary"
          className="w-fit"
          onClick={add}
          disabled={items.length >= menu.max}
          data-testid={`navigation-${menu.key}-add`}
        >
          Add a link
        </Button>
      </Card.Body>
    </Card>
  );
}

export default VendorStoreNavigation;
