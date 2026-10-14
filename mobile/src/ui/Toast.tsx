import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from './index';
import { colors, radius, shadow, spacing, touchTarget } from './theme';

/**
 * ==========================================================================
 *  A SHORT CONFIRMATION — "that worked", with one thing to do next
 * ==========================================================================
 *
 * For an action whose result is easy to miss where it happened: a product
 * added to the cart from a card half-way down a grid. One line saying what
 * happened, optionally one action ("View cart"), and it leaves by itself.
 *
 * IT CONFIRMS; IT DOES NOT DECIDE. It is shown by the code that received the
 * server's answer, after that answer. It never stands in for one, and a
 * failure is never shown here — an error stays on the control that caused it,
 * in the server's own words, where it can be acted on.
 *
 * It navigates nowhere on its own. The action is the caller's, and is only
 * run if the person taps it.
 *
 * ONE AT A TIME. A second confirmation replaces the first rather than queuing
 * behind it: the newest thing that happened is the one worth saying.
 *
 * `useToast()` works without a provider (it does nothing), so a component that
 * confirms through it can be drawn in isolation.
 */

export interface ToastMessage {
  message: string;
  /** A second, quieter line — which product, which address. */
  detail?: string;
  actionLabel?: string;
  onAction?: () => void;
  /** How long it stays, in milliseconds. */
  duration?: number;
}

interface ToastApi {
  show: (toast: ToastMessage) => void;
  hide: () => void;
}

const NOOP: ToastApi = { show: () => undefined, hide: () => undefined };
const ToastContext = createContext<ToastApi>(NOOP);

/** Long enough to read one line and reach the action; short enough not to be in the way. */
export const TOAST_DURATION_MS = 4000;

export function useToast(): ToastApi {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  const [toast, setToast] = useState<(ToastMessage & { key: number }) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const count = useRef(0);

  const hide = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setToast(null);
  }, []);

  const show = useCallback(
    (next: ToastMessage) => {
      if (timer.current) clearTimeout(timer.current);
      count.current += 1;
      setToast({ ...next, key: count.current });
      timer.current = setTimeout(hide, next.duration ?? TOAST_DURATION_MS);
    },
    [hide],
  );

  // Nothing is left ticking when the app's root goes away.
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const api = useMemo(() => ({ show, hide }), [show, hide]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      {toast ? (
        // Above the tab bar and a screen's own bottom bar, clear of the system's
        // gesture area. Taps beside it go to the screen underneath.
        <View
          pointerEvents="box-none"
          style={[styles.host, { bottom: insets.bottom + TOAST_OFFSET }]}
        >
          <View
            key={toast.key}
            style={[styles.toast, shadow]}
            accessibilityLiveRegion="polite"
            accessibilityRole="alert"
            testID="toast"
          >
            <View style={{ flex: 1, minWidth: 0 }}>
              <AppText variant="smallStrong" color={colors.onPrimary} numberOfLines={2} testID="toast-message">
                {toast.message}
              </AppText>
              {toast.detail ? (
                <AppText variant="caption" color={colors.onPrimary} numberOfLines={1} style={{ opacity: 0.85 }}>
                  {toast.detail}
                </AppText>
              ) : null}
            </View>
            {toast.actionLabel && toast.onAction ? (
              <Pressable
                onPress={() => {
                  const action = toast.onAction;
                  hide();
                  action?.();
                }}
                accessibilityRole="button"
                hitSlop={8}
                style={({ pressed }) => [styles.action, pressed && { opacity: 0.8 }]}
                testID="toast-action"
              >
                <AppText variant="smallStrong" color={colors.ink}>
                  {toast.actionLabel}
                </AppText>
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}
    </ToastContext.Provider>
  );
}

/** Clear of the tab bar (56) and of a product page's action bar. */
const TOAST_OFFSET = 96;

const styles = StyleSheet.create({
  host: { position: 'absolute', left: spacing.lg, right: spacing.lg, alignItems: 'center' },
  toast: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    alignSelf: 'stretch',
    minHeight: touchTarget + spacing.sm,
    paddingVertical: spacing.sm,
    paddingLeft: spacing.lg,
    paddingRight: spacing.sm,
    borderRadius: radius.lg,
    backgroundColor: colors.ink,
  },
  action: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
  },
});
