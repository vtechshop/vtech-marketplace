import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Skeleton } from '@/components/ui/Skeleton';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { usePublishStoreDesign, useSaveStorePages, useStoreDesign } from '@/features/stores/useStoreDesign';
import { NAVIGATION_LIMITS as L } from '@/features/stores/sectionCatalog';
import { RichText } from '@/features/stores/RichText';
import { DesignRemovedNotice } from '@/features/stores/DesignRemovedNotice';

/**
 * ==========================================================================
 *  ABOUT PAGE (SaaS S6c) — /vendor/store/pages
 * ==========================================================================
 *
 * The store's About page, at /store/<slug>/pages/about once published. Plain
 * text with the same few marks as a Text section (bold, italic, lists), drawn
 * as text, never HTML. The Contact page needs no writing: it shows the
 * store's contact details from Store settings.
 *
 * Returns, shipping and refunds are not written here: the marketplace's own
 * policies govern every order, and every store's footer links to them.
 */

const NO_ABOUT = null;

export function VendorStorePages() {
  useDocumentTitle('About page');
  const query = useStoreDesign();
  const disabled = query.isError && query.error?.code === 'FEATURE_DISABLED';

  return (
    <Container className="flex max-w-4xl flex-col gap-6 py-8">
      <header data-testid="pages-page">
        <Link to="/vendor/store/design" className="text-sm font-semibold text-brand-700">
          ← Store design
        </Link>
        <h1 className="mt-2 text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">About page</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          Tell shoppers who you are. Shoppers see it once you publish. Your Contact page shows the details in{' '}
          <Link to="/vendor/store" className="font-semibold text-brand-700">
            Store settings
          </Link>
          .
        </p>
      </header>

      {query.isPending && <Skeleton className="h-72 w-full rounded-2xl" aria-label="Loading your page" />}
      {disabled && (
        <div data-testid="pages-disabled">
          <Alert tone="info" title="Store design is not switched on yet">
            Store pages arrive with store design. Nothing is lost while it is off.
          </Alert>
        </div>
      )}
      {query.isError && !disabled && (
        <Alert tone="danger" title="Could not load your page">
          {query.error.message}
        </Alert>
      )}
      {query.isSuccess && <DesignRemovedNotice design={query.data.design} />}
      {query.isSuccess && <AboutWorkspace design={query.data.design} />}
    </Container>
  );
}

function AboutWorkspace({ design }) {
  const save = useSaveStorePages();
  const publish = usePublishStoreDesign();
  const bodyId = useId();
  const saved = design.draft.pages?.about ?? NO_ABOUT;
  const [shown, setShown] = useState(saved);
  const [heading, setHeading] = useState(saved?.heading ?? '');
  const [body, setBody] = useState(saved?.body ?? '');
  const [notice, setNotice] = useState(null);

  // The draft changed on the server (saved, published, restored): show it.
  if (shown !== saved) {
    setShown(saved);
    setHeading(saved?.heading ?? '');
    setBody(saved?.body ?? '');
  }

  const dirty = (saved?.heading ?? '') !== heading || (saved?.body ?? '') !== body;
  const write = (about, text) => {
    setNotice(null);
    publish.reset();
    save.mutate({ about }, { onSuccess: () => setNotice({ tone: 'success', text }) });
  };
  const onSave = () =>
    write(body.trim() ? { heading: heading.trim() || null, body } : null, body.trim() ? 'Draft saved. Publish when ready.' : 'About page removed from your draft.');
  const onPublish = () => {
    setNotice(null);
    save.reset();
    publish.mutate(undefined, {
      onSuccess: () => setNotice({ tone: 'success', text: 'Published. Shoppers now see this page.' }),
    });
  };

  return (
    <div className="flex flex-col gap-5">
      <Card>
        <Card.Body className="flex flex-col gap-4">
          <Input
            label="Heading (optional)"
            value={heading}
            maxLength={L.aboutHeadingMax}
            onChange={(event) => setHeading(event.target.value)}
            hint="Left empty, the page is called “About us”."
            data-testid="pages-about-heading"
          />
          <div className="flex flex-col gap-1.5">
            <label htmlFor={bodyId} className="text-sm font-semibold text-ink">
              Your story
            </label>
            <textarea
              id={bodyId}
              value={body}
              rows={10}
              maxLength={L.aboutBodyMax}
              onChange={(event) => setBody(event.target.value)}
              className="w-full rounded-xl border border-border-strong bg-surface px-3.5 py-2.5 text-sm text-ink focus:border-brand-600 focus:outline-none focus:ring-4 focus:ring-brand-600/15"
              data-testid="pages-about-body"
            />
            <p className="text-xs text-muted">
              **bold**, *italic*, lines starting “- ” for a list. {body.length} / {L.aboutBodyMax}
            </p>
          </div>
          {body.trim() && (
            <div className="rounded-2xl border border-dashed border-border-strong p-4" data-testid="pages-about-preview">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">How it reads</p>
              <RichText text={body} className="flex flex-col gap-3 text-sm leading-relaxed text-ink-soft" />
            </div>
          )}
        </Card.Body>
      </Card>

      {save.isError && (
        <div data-testid="pages-error">
          <Alert tone="danger" title="Could not save your page">
            {save.error.message}
            {save.error.errors?.length > 0 && (
              <ul className="mt-1 list-disc pl-5">
                {save.error.errors.map((item, index) => (
                  <li key={index}>{item.message}</li>
                ))}
              </ul>
            )}
          </Alert>
        </div>
      )}
      {publish.isError && (
        <div data-testid="pages-publish-error">
          <Alert tone="danger" title="Could not publish">
            {publish.error.message}
          </Alert>
        </div>
      )}
      {notice && (
        <div data-testid="pages-notice">
          <Alert tone={notice.tone}>{notice.text}</Alert>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={onSave} isLoading={save.isPending} disabled={!dirty} data-testid="pages-save">
          Save draft
        </Button>
        <Button
          variant="secondary"
          onClick={onPublish}
          isLoading={publish.isPending}
          disabled={dirty || !design.canPublish}
          data-testid="pages-publish"
        >
          Publish
        </Button>
        {saved && !dirty && (
          <Button variant="ghost" onClick={() => write(null, 'About page removed from your draft.')} data-testid="pages-remove">
            Remove the page
          </Button>
        )}
        <Link to="/vendor/store/preview" className="text-sm font-semibold text-brand-700" data-testid="pages-preview">
          Preview your draft
        </Link>
      </div>
    </div>
  );
}

export default VendorStorePages;
