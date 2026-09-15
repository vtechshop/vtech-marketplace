import env from '@/config/env';

export function Footer() {
  return (
    <footer className="border-t border-border-subtle bg-surface">
      <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-2 px-4 py-5 text-sm text-muted sm:flex-row">
        {/* No build mode here: "development build" is nothing a shopper can act on. */}
        <p>
          © {new Date().getFullYear()} {env.APP_NAME}
        </p>
      </div>
    </footer>
  );
}

export default Footer;
