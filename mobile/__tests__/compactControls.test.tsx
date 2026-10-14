import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import {
  CHIP_COMPACT_HEIGHT,
  CHIP_COMPACT_HIT_SLOP,
  CHIP_HEIGHT,
  CHIP_HIT_SLOP,
  Chip,
  Input,
  Select,
} from '../src/ui';

/**
 * ==========================================================================
 *  THE COMPACT TOOLBAR CONTROLS — the Search screen's search box, Sort and chips
 * ==========================================================================
 *
 * The compact forms are opt-in and change only how a control is drawn: what it
 * does, what opens, and what a screen reader is told stay the same. Every other
 * screen keeps the ordinary forms, untouched.
 */

const SORTS = [
  { value: 'relevance', label: 'Relevance' },
  { value: 'newest', label: 'Newest first' },
];

describe('the compact chip', () => {
  it('is still a 48-tall target, and reaches no further sideways than before — neighbours never overlap', () => {
    expect(CHIP_COMPACT_HEIGHT + CHIP_COMPACT_HIT_SLOP.top + CHIP_COMPACT_HIT_SLOP.bottom).toBe(48);
    expect(CHIP_COMPACT_HIT_SLOP.left).toBe(CHIP_HIT_SLOP);
    expect(CHIP_COMPACT_HIT_SLOP.right).toBe(CHIP_HIT_SLOP);
    // The ordinary chip is unchanged.
    expect(CHIP_HEIGHT + CHIP_HIT_SLOP * 2).toBe(48);
  });

  it('does what a chip does: pressed, it calls back; selected, it says so', async () => {
    const onPress = jest.fn();
    await render(<Chip label="Drills" compact onPress={onPress} testID="chip" />);
    await fireEvent.press(screen.getByTestId('chip'));
    expect(onPress).toHaveBeenCalledTimes(1);

    await render(<Chip label="Drills" compact selected testID="chip-on" />);
    expect(screen.getByTestId('chip-on').props.accessibilityState).toMatchObject({ selected: true });
  });
});

describe('the compact Select (Sort)', () => {
  it('says the same thing to a screen reader, and opens the same list of choices', async () => {
    const onChange = jest.fn();
    await render(
      <Select label="Sort by" compact value="relevance" options={SORTS} onChange={onChange} testID="sort" />,
    );
    // What the device flows and a screen reader read: unchanged.
    expect(screen.getByLabelText('Sort by: Relevance')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('sort'));
    await fireEvent.press(screen.getByTestId('sort-option-newest'));
    expect(onChange).toHaveBeenCalledWith('newest');
  });

  it('the ordinary Select still draws its label above the field', async () => {
    await render(<Select label="Category" value="" options={SORTS} onChange={jest.fn()} testID="plain" />);
    expect(screen.getByText('Category')).toBeTruthy();
  });
});

describe('the compact Input (search box)', () => {
  it('keeps its label for a screen reader without drawing it, and takes what is typed', async () => {
    const onChangeText = jest.fn();
    await render(<Input label="Search" compact value="" onChangeText={onChangeText} testID="search" />);
    expect(screen.queryByText('Search')).toBeNull();
    expect(screen.getByTestId('search').props.accessibilityLabel).toBe('Search');
    await fireEvent.changeText(screen.getByTestId('search'), 'drill');
    expect(onChangeText).toHaveBeenCalledWith('drill');
  });

  it('the ordinary Input still draws its label', async () => {
    await render(<Input label="Email" value="" onChangeText={jest.fn()} testID="email" />);
    expect(screen.getByText('Email')).toBeTruthy();
  });
});
