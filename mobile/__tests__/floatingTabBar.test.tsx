import React from 'react';
import { Text } from 'react-native';
import { render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { TAB_BAR, floatingTabBarStyle, tabBarTop, useTabBarClearance } from '../src/components/floatingTabBar';

/**
 * The tab bar floats: a rounded bar above the foot of the screen, clear of the
 * phone's navigation bar, with the page scrolling underneath. Each tab screen
 * ends far enough above it that nothing is left under the bar.
 */

const phone = (bottom: number) => ({
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 24, right: 0, bottom, left: 0 },
});

function Clearance() {
  return <Text testID="clearance">{String(useTabBarClearance())}</Text>;
}

describe('the floating tab bar', () => {
  it('floats above the navigation bar, inset from both sides, with rounded ends', () => {
    const style = floatingTabBarStyle(48);

    expect(style.position).toBe('absolute');
    expect(style.bottom).toBe(48 + TAB_BAR.lift);
    expect(style.start).toBe(TAB_BAR.side);
    expect(style.end).toBe(TAB_BAR.side);
    expect(style.height).toBe(TAB_BAR.height);
    expect(style.borderRadius).toBe(TAB_BAR.radius);
    // It does not pad itself down into the navigation bar as a full-width bar would.
    expect(style.paddingBottom).toBe(0);
    expect(style.borderTopWidth).toBe(0);
  });

  it('sits just above the screen’s edge on a phone with no navigation bar', () => {
    expect(floatingTabBarStyle(0).bottom).toBe(TAB_BAR.lift);
  });

  it('a tab screen leaves room for the whole bar, the navigation bar and a little air', async () => {
    await render(
      <SafeAreaProvider initialMetrics={phone(48)}>
        <Clearance />
      </SafeAreaProvider>,
    );

    const clearance = Number(screen.getByTestId('clearance').props.children);
    expect(clearance).toBeGreaterThan(tabBarTop(48));
    expect(clearance).toBe(48 + TAB_BAR.lift + TAB_BAR.height + 12);
  });
});
