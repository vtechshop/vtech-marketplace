import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Button } from '@/components/ui/Button';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';

/** Where RoleRoute sends an authenticated user who lacks the required access. */
export function Forbidden() {
  useDocumentTitle('Access denied');

  return (
    <Container className="flex min-h-[50vh] flex-col items-center justify-center gap-3 text-center">
      <p className="text-5xl font-semibold text-brand-600">403</p>
      <h1 className="text-xl font-semibold text-ink">Access denied</h1>
      <p className="max-w-md text-sm text-muted">
        Your account does not have permission to view this page. If you think that is wrong, contact
        an administrator.
      </p>
      <Link to="/dashboard">
        <Button variant="secondary">Back to dashboard</Button>
      </Link>
    </Container>
  );
}

export default Forbidden;
