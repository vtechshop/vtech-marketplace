import { useCallback, useRef, useState } from 'react';
import { reverseGeocode } from './address.api';

/**
 * "Use current location" for the address form.
 *
 * The browser is asked for the position ONLY when `locate()` is called — that
 * is, only after the customer presses the button. Nothing is ever saved here:
 * the result prefills the form, and the customer's own "Save address" is the
 * only thing that stores an address.
 *
 * status:
 *   idle       nothing asked yet
 *   locating   waiting for the browser (and the customer's permission)
 *   resolving  have coordinates, asking the server for the address
 *   resolved   coordinates + an address to prefill
 *   partial    coordinates kept, but no address could be worked out
 *   error      no coordinates (denied, unsupported, insecure, timed out…)
 *
 * Every failure leaves the manual form exactly as usable as before.
 */

export const LOCATION_ERRORS = Object.freeze({
  UNSUPPORTED: 'This browser cannot share your location. Please enter the address below.',
  INSECURE:
    'Your location can only be shared over a secure (https) connection. Please enter the address below.',
  DENIED:
    'Location permission was denied. You can allow it in your browser settings, or enter the address below.',
  UNAVAILABLE: 'Your location could not be determined right now. Please try again or enter the address below.',
  TIMEOUT: 'Finding your location took too long. Please try again or enter the address below.',
});

const POSITION_OPTIONS = { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 };

/** Six decimals is ~0.1 m: more than any phone knows, and a tidy value to store. */
const round = (value) => Math.round(value * 1e6) / 1e6;

function getPosition() {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, POSITION_OPTIONS);
  });
}

function messageForPositionError(error) {
  // GeolocationPositionError codes: 1 denied, 2 unavailable, 3 timeout.
  if (error?.code === 1) return LOCATION_ERRORS.DENIED;
  if (error?.code === 3) return LOCATION_ERRORS.TIMEOUT;
  return LOCATION_ERRORS.UNAVAILABLE;
}

export function useCurrentLocation() {
  const [state, setState] = useState({ status: 'idle', error: null, location: null, address: null, reason: null });
  /**
   * Only the latest press counts; a late answer to an earlier one is ignored.
   * Deliberately NOT bumped on unmount: React's development double-mount runs
   * that cleanup once, which would discard the request a form opened with.
   */
  const attempt = useRef(0);

  /** Resolves to the final state of this attempt, or null if a newer one replaced it. */
  const locate = useCallback(async () => {
    const id = ++attempt.current;
    /** Applies `next` if this is still the latest press; returns it, or null if superseded. */
    const set = (next) => {
      if (attempt.current !== id) return null;
      setState(next);
      return next;
    };

    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      return set({ status: 'error', error: LOCATION_ERRORS.INSECURE, location: null, address: null, reason: null });
    }
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      return set({ status: 'error', error: LOCATION_ERRORS.UNSUPPORTED, location: null, address: null, reason: null });
    }

    set({ status: 'locating', error: null, location: null, address: null, reason: null });

    let location;
    try {
      const position = await getPosition();
      location = { latitude: round(position.coords.latitude), longitude: round(position.coords.longitude) };
    } catch (error) {
      return set({ status: 'error', error: messageForPositionError(error), location: null, address: null, reason: null });
    }

    if (!set({ status: 'resolving', error: null, location, address: null, reason: null })) return null;

    try {
      const result = await reverseGeocode(location);
      if (result?.resolved && result.address) {
        return set({ status: 'resolved', error: null, location, address: result.address, reason: null });
      }
      return set({ status: 'partial', error: null, location, address: null, reason: result?.reason ?? 'NOT_FOUND' });
    } catch {
      // The lookup itself failed (offline, rate limited…): the coordinates are still good.
      return set({ status: 'partial', error: null, location, address: null, reason: 'UNAVAILABLE' });
    }
  }, []);

  const reset = useCallback(() => {
    attempt.current += 1;
    setState({ status: 'idle', error: null, location: null, address: null, reason: null });
  }, []);

  return {
    ...state,
    isBusy: state.status === 'locating' || state.status === 'resolving',
    locate,
    reset,
  };
}
