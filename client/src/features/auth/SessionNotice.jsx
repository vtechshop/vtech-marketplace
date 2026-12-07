import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { useAuth } from './useAuth';

/**
 * Why the session ended or changed, when it was not the person's own click
 * here: another tab signed out or in as somebody else, or a sign-out the
 * server could not confirm. Shown once, until dismissed or the next sign-in.
 */
export function SessionNotice({ className }) {
  const { sessionNotice, dismissSessionNotice } = useAuth();
  if (!sessionNotice) return null;

  return (
    <div className={className} data-testid="session-notice">
      <Alert tone={sessionNotice.tone}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <p className="min-w-0 flex-1">{sessionNotice.message}</p>
          <Button variant="ghost" size="sm" onClick={dismissSessionNotice}>
            Dismiss
          </Button>
        </div>
      </Alert>
    </div>
  );
}

export default SessionNotice;
