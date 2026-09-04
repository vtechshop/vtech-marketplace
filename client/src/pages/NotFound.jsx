import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Button } from '@/components/ui/Button';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';

/** Catch-all route. Vercel rewrites deep links to index.html so this renders. */
export function NotFound() {
  useDocumentTitle('Page not found');

  return (
    <Container className="flex min-h-[50vh] flex-col items-center justify-center gap-3 text-center">
      <p className="text-5xl font-semibold text-brand-600">404</p>
      <h1 className="text-xl font-semibold text-ink">Page not found</h1>
      <p className="max-w-md text-sm text-muted">
        The page you are looking for does not exist or has been moved.
      </p>
      <Link to="/">
        <Button variant="secondary">Go home</Button>
      </Link>
    </Container>
  );
}

export default NotFound;
