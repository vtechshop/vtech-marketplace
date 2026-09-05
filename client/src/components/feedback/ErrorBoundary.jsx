import { Component } from 'react';
import { Button } from '@/components/ui/Button';
import env from '@/config/env';

/**
 * Catches render-time exceptions so one broken component shows a recoverable
 * message instead of unmounting the app into a blank white page.
 *
 * Must be a class: there is still no hook equivalent of componentDidCatch.
 * Wrapped around the router in providers.jsx.
 */
export class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  /**
   * A thrown value is not necessarily an Error.
   *
   * `throw null`, `throw undefined` and `throw 'oops'` are all legal, and the
   * first two are catastrophic here: the state would hold a falsy `error`, the
   * `if (!error)` guard in `render` would decide nothing had gone wrong, and it
   * would render the children that just threw — for ever. A boundary that loops
   * is worse than no boundary, because it takes the tab with it.
   *
   * Anything falsy or non-Error is therefore normalised into a real Error so
   * the fallback always renders. The original value is preserved on `.cause`,
   * because a thrown string usually IS the diagnosis.
   */
  static getDerivedStateFromError(error) {
    if (error instanceof Error) return { error };

    return {
      error: new Error(
        typeof error === 'string' && error.length > 0
          ? error
          : 'A component threw a value that was not an Error.',
        { cause: error },
      ),
    };
  }

  /**
   * Reporting must never be the thing that breaks the page.
   *
   * This runs while an exception is already in flight, so a throw from inside
   * it replaces a handled render error with an unhandled one — and it does so
   * at the exact moment the logs are being read. `console.error` cannot throw,
   * but the guard is explicit so that wiring a real reporter in here later
   * inherits it rather than having to remember.
   */
  componentDidCatch(error, errorInfo) {
    try {
      // Replace with the error reporting service (Sentry et al) when one exists.
      console.error('Uncaught render error:', error, errorInfo);
    } catch {
      /* Reporting failed. The fallback UI below is what actually matters. */
    }
  }

  handleReset = () => {
    this.setState({ error: null });
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 px-4 text-center">
        <h1 className="text-xl font-semibold text-ink">Something went wrong</h1>
        <p className="max-w-md text-sm text-muted">
          An unexpected error stopped this page from rendering. Try again, and if it keeps
          happening, reload the page.
        </p>

        {/* The message is useful while developing and noise (or a leak) in production. */}
        {!env.isProduction && (
          <pre className="max-w-xl overflow-auto rounded-lg bg-surface-muted p-4 text-left text-xs text-danger">
            {/* `?? ''` because a normalised Error can still carry an empty
                message, and React renders `undefined` as nothing at all —
                leaving an empty box that looks like a second bug. */}
            {error.message || 'No error message was provided.'}
          </pre>
        )}

        <div className="flex gap-2">
          <Button onClick={this.handleReset}>Try again</Button>
          <Button variant="secondary" onClick={() => window.location.assign('/')}>
            Go home
          </Button>
        </div>
      </div>
    );
  }
}

export default ErrorBoundary;
