import { useEffect, useRef } from 'react';

/**
 * What every modal panel in the app needs, in one place.
 *
 *   - focus moves into the panel when it opens,
 *   - Tab and Shift+Tab wrap at its ends, so focus never falls behind it,
 *   - Escape closes it,
 *   - the page behind it does not scroll,
 *   - and focus goes back to whatever opened it when it closes.
 *
 * The panel element is the one carrying `role="dialog"`, and it needs
 * `tabIndex={-1}` so it can hold focus itself before anything inside it has.
 * `onClose` is read through a ref, so this runs once per opening rather than
 * on every render of the page behind it.
 */
export function useDialog(panelRef, onClose) {
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });

  useEffect(() => {
    const opener = document.activeElement;
    const panel = panelRef.current;
    panel?.focus();

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab' || !panel) return;
      const focusable = [
        ...panel.querySelectorAll('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])'),
      ].filter((el) => !el.disabled && el.offsetParent !== null);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === panel)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);

    const { overflow } = document.body.style;
    document.body.style.overflow = 'hidden';

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = overflow;
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, [panelRef]);
}

export default useDialog;
