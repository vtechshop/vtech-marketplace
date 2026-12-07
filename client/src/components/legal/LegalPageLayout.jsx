import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';

/**
 * The layout of a public legal or information page — the same one the Terms,
 * Privacy and Refund pages draw: a heading, an optional "Last updated" line, an
 * "On this page" list, and a card of sections.
 *
 * `sections` is `[{ id, title, body }]`. `id` is the anchor and never changes
 * once published; `body` is the section's markup. `numbered` numbers the
 * headings the way the legal pages do; an information page (About) leaves the
 * numbers and the contents list out.
 */

/** A paragraph, a bulleted list and a bold term, styled as the legal pages style them. */
export const P = ({ children }) => (
  <p className="text-[0.9375rem] leading-relaxed text-ink-soft">{children}</p>
);

export const List = ({ children }) => (
  <ul className="flex list-disc flex-col gap-2 pl-5 text-[0.9375rem] leading-relaxed text-ink-soft marker:text-muted">
    {children}
  </ul>
);

export const Term = ({ children }) => <strong className="font-semibold text-ink">{children}</strong>;

export function LegalPageLayout({
  eyebrow,
  title,
  description,
  lastUpdated = null,
  intro = null,
  sections,
  numbered = true,
  contents = true,
  testId,
}) {
  useDocumentTitle(title);
  const contentsId = `${testId ?? 'page'}-contents`;

  return (
    <Container>
      <div className="mx-auto flex max-w-3xl flex-col gap-6" data-testid={testId}>
        <PageHeader eyebrow={eyebrow} title={title} description={description} />

        {lastUpdated && (
          <p className="text-sm text-muted">
            Last updated: <time className="font-semibold text-ink-soft">{lastUpdated}</time>
          </p>
        )}

        {intro}

        {contents && (
          <Card>
            <nav aria-labelledby={contentsId} className="px-5 py-5 sm:px-6">
              <h2 id={contentsId} className="text-sm font-semibold uppercase tracking-[0.08em] text-muted">
                On this page
              </h2>
              <ol className="mt-3 grid list-decimal gap-x-8 gap-y-1.5 pl-5 text-sm marker:text-muted sm:grid-cols-2">
                {sections.map((section) => (
                  <li key={section.id} className="min-w-0 pl-1">
                    <a href={`#${section.id}`} className="break-words font-medium">
                      {section.title}
                    </a>
                  </li>
                ))}
              </ol>
            </nav>
          </Card>
        )}

        <Card>
          <article className="flex flex-col divide-y divide-border-subtle">
            {sections.map((section, index) => (
              <section
                key={section.id}
                id={section.id}
                aria-labelledby={`${section.id}-heading`}
                // Clears the sticky header when reached from the contents list.
                className="flex scroll-mt-32 flex-col gap-3 px-5 py-6 sm:px-6"
              >
                <h2
                  id={`${section.id}-heading`}
                  className="text-lg font-semibold leading-snug tracking-tight text-ink sm:text-xl"
                >
                  {numbered && <span className="mr-2 tabular-nums text-muted">{index + 1}.</span>}
                  {section.title}
                </h2>
                {section.body}
              </section>
            ))}
          </article>
        </Card>

        <p className="text-sm text-muted">
          <Link to="/">Back to the storefront</Link>
        </p>
      </div>
    </Container>
  );
}

export default LegalPageLayout;
