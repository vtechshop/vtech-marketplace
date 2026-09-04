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

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, errorInfo) {
    // Replace with the error reporting service (Sentry et al) when one exists.
    console.error('Uncaught render error:', error, errorInfo);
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
            {error.message}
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
