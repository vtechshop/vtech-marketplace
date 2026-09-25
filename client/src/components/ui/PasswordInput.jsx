import { useId, useState } from 'react';
import { Input } from './Input';

/**
 * ==========================================================================
 *  A PASSWORD FIELD YOU CAN CHECK BEFORE YOU SUBMIT IT
 * ==========================================================================
 *
 * Typing a password blind into a form that answers "invalid credentials" is
 * how a correct password becomes a failed sign-in and, two attempts later, a
 * reset request. On a phone keyboard it is worse. So the field can be revealed
 * — by the person typing it, on their own device, on purpose.
 *
 * WHAT THIS DOES NOT CHANGE
 * -------------------------
 * The value, the name, the autoComplete, the validation, and what is sent. The
 * toggle flips ONE thing: the `type` attribute, in this browser, for as long as
 * the page is open. It is a rendering decision, not a security one — the field
 * starts hidden, nothing is stored, nothing is logged, and the server sees
 * exactly the same request either way.
 *
 * WHY A `<button type="button">`
 * ------------------------------
 * Inside a form, a button with no type is a SUBMIT button. A reveal control
 * that posts the form the moment somebody clicks it — or presses Enter on it —
 * would be a genuinely confusing bug, and this is the kind of detail that is
 * invisible until it happens to a customer.
 *
 * The accessible name says what the button WILL DO, not what the field is
 * ("Show password" / "Hide password"), which is what a screen-reader user needs
 * from a control whose only visible content is an icon.
 */

/** An open eye. Matches the app's other inline icons: 24px box, 1.8 stroke. */
function EyeIcon({ className }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

/** The same eye, struck through: the state you move to by hiding. */
function EyeOffIcon({ className }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M10.6 5.2A9.9 9.9 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.2M6.6 6.6A17.7 17.7 0 0 0 2 12s3.5 7 10 7a9.8 9.8 0 0 0 4.5-1.1" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
      <path d="m3 3 18 18" />
    </svg>
  );
}

export function PasswordInput({ label = 'Password', id, ...props }) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const [revealed, setRevealed] = useState(false);

  return (
    <Input
      {...props}
      id={inputId}
      label={label}
      type={revealed ? 'text' : 'password'}
      trailing={
        <button
          type="button"
          onClick={() => setRevealed((current) => !current)}
          aria-label={revealed ? 'Hide password' : 'Show password'}
          aria-pressed={revealed}
          aria-controls={inputId}
          title={revealed ? 'Hide password' : 'Show password'}
          className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-muted hover:text-ink"
        >
          {revealed ? <EyeOffIcon className="h-4.5 w-4.5" /> : <EyeIcon className="h-4.5 w-4.5" />}
        </button>
      }
    />
  );
}

export default PasswordInput;
