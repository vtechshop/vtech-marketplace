import { Animated } from 'react-native';
import { hideOnScrollOffset } from '../src/components/hideOnScroll';

/**
 * ==========================================================================
 *  HOME'S SEARCH BOX — out of the way going down, back going up
 * ==========================================================================
 *
 * Each `read` is one scroll position, in order, as the page would report it.
 */
const BAR = 60;

function follow(positions: number[], height = BAR) {
  const scrollY = new Animated.Value(0);
  const offset = hideOnScrollOffset(scrollY, height) as unknown as { __getValue(): number };
  offset.__getValue();
  return positions.map((y) => {
    scrollY.setValue(y);
    return offset.__getValue() + 0; // -0 is 0 here
  });
}

describe('the search box that hides on scroll', () => {
  it('is fully shown at the top of the page', () => {
    expect(follow([0])).toEqual([0]);
  });

  it('slides up with the page, and no further than its own height', () => {
    expect(follow([20, 45, 300, 900])).toEqual([-20, -45, -BAR, -BAR]);
  });

  it('comes back as soon as the page is scrolled up — far from the top', () => {
    // Deep in the page, hidden; then 25 back up, then 80 back up.
    expect(follow([900, 1500, 1475, 1395])).toEqual([-BAR, -BAR, -(BAR - 25), 0]);
  });

  it('hides again on the next scroll down', () => {
    expect(follow([1500, 1400, 1430])).toEqual([-BAR, 0, -30]);
  });

  it('is not moved by pulling the page past its top (pull to refresh)', () => {
    expect(follow([-80, -20, 0])).toEqual([0, 0, 0]);
  });

  it('moves nothing before the bar has been measured', () => {
    const moved = follow([0, 50, 500], 0);
    expect(moved.every((y) => y === 0)).toBe(true);
  });
});
