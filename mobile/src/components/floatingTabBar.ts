import { useContext } from 'react';
import { Platform, type ViewStyle } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { colors, spacing } from '../ui/theme';

/**
 * ==========================================================================
 *  THE FLOATING TAB BAR
 * ==========================================================================
 *
 * Home, Search, Cart, Orders and Profile sit in a rounded bar that floats a
 * little above the foot of the screen, clear of the phone's own navigation
 * bar, with the page scrolling on underneath it — rather than a strip welded
 * to the bottom edge.
 *
 * Because the bar floats OVER the page, a tab screen must end far enough
 * above it that its last row can be scrolled into view: every tab screen pads
 * the foot of what it scrolls by `useTabBarClearance()`, and the cart lifts its
 * checkout bar by the same amount. The figures are here, once, so the bar and
 * the room left for it cannot disagree.
 */

export const TAB_BAR = {
  /** The bar itself: room for an icon and its label at a comfortable 48dp target. */
  height: 64,
  /** From each side of the screen. */
  side: spacing.lg,
  /** Above the phone's navigation bar (or the screen's edge, where there is none). */
  lift: spacing.sm,
  /** Fully rounded ends. */
  radius: 32,
} as const;

/**
 * The round "Ask AI" button that sits BESIDE the bar, at its right — as the big
 * shopping apps put their assistant. The same height as the bar, so the two
 * line up; the bar ends this much sooner when the button is there.
 */
export const ASK_AI_BUTTON = {
  size: TAB_BAR.height,
  /** Between the bar and the button. */
  gap: spacing.sm,
} as const;

/**
 * The phone's bottom inset — its navigation bar or home indicator — or none
 * where nothing provides one (a screen drawn on its own, as in a test), the
 * same way the UI kit reads it.
 */
export function useBottomInset(): number {
  return useContext(SafeAreaInsetsContext)?.bottom ?? 0;
}

/** How far above the foot of the screen the top of the bar is. */
export const tabBarTop = (bottomInset: number) => bottomInset + TAB_BAR.lift + TAB_BAR.height;

/**
 * The room a tab screen leaves at the foot of what it scrolls, so nothing ends
 * up under the bar: the bar's height and lift, the phone's navigation bar, and
 * a little air above the bar.
 */
export function useTabBarClearance(): number {
  return tabBarTop(useBottomInset()) + spacing.md;
}

/**
 * The bar's own style, given the phone's bottom inset — and whether the round
 * Ask AI button sits beside it. It replaces what the tab
 * navigator would otherwise do — span the full width and pad itself down into
 * the navigation bar — so the height and padding are set here, not added to.
 */
export function floatingTabBarStyle(bottomInset: number, { besideAskAi = false } = {}): ViewStyle {
  return {
    position: 'absolute',
    // `start`/`end`, not `left`/`right`: the navigator's own style sets those,
    // and they would win.
    start: TAB_BAR.side,
    // Room for the round Ask AI button at the bar's right, when it is there.
    end: besideAskAi ? TAB_BAR.side + ASK_AI_BUTTON.size + ASK_AI_BUTTON.gap : TAB_BAR.side,
    bottom: bottomInset + TAB_BAR.lift,
    height: TAB_BAR.height,
    paddingTop: 0,
    paddingBottom: 0,
    paddingHorizontal: spacing.xs,
    borderRadius: TAB_BAR.radius,
    borderTopWidth: 0,
    backgroundColor: colors.surface,
    ...Platform.select<ViewStyle>({
      ios: {
        shadowColor: '#121e1f',
        shadowOpacity: 0.16,
        shadowRadius: 16,
        shadowOffset: { width: 0, height: 6 },
      },
      default: { elevation: 10 },
    }),
  };
}
