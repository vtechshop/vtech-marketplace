import React, { useState } from 'react';
import { Platform, StyleSheet } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import {
  AppText,
  Button,
  CHIP_HEIGHT,
  CHIP_HIT_SLOP,
  Chip,
  Input,
  KeyboardScreen,
  PasswordInput,
  Sheet,
  touchTarget,
} from '../src/ui';

/**
 * The platform's keyboard-avoiding view, stood in for by a plain view that
 * records what it was asked to do — how it avoids the keyboard is not something
 * a rendered tree shows.
 */
const mockKeyboardAvoiding = jest.fn();
jest.mock('react-native/Libraries/Components/Keyboard/KeyboardAvoidingView', () => {
  const ReactLib = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  const Stand = (props: Record<string, unknown>) => {
    mockKeyboardAvoiding(props);
    return ReactLib.createElement(View, { style: props.style, testID: 'keyboard-avoiding' }, props.children);
  };
  return { __esModule: true, default: Stand };
});

/** What the keyboard-avoiding view was last asked for. */
const asked = () => mockKeyboardAvoiding.mock.calls[mockKeyboardAvoiding.mock.calls.length - 1][0];

beforeEach(() => mockKeyboardAvoiding.mockClear());

/**
 * ==========================================================================
 *  FORMS AND TOUCH — a password you can check, a keyboard that does not
 *  cover the form, a sheet that stays usable, a chip you can hit
 * ==========================================================================
 *
 * These are the design system's own pieces, drawn on their own. What a phone
 * does with a real keyboard cannot be shown here — that needs the device — so
 * what is pinned down is what each piece ASKS for: concealed by default, the
 * keyboard handled the same way on both platforms, the sheet's button outside
 * what scrolls, a 48-point target.
 */

/* ========================================================================== */

describe('UX-12 — a password field', () => {
  it('is concealed to begin with', async () => {
    await render(<PasswordInput value="s3cret-value" onChangeText={jest.fn()} testID="pw" />);

    expect(screen.getByTestId('pw').props.secureTextEntry).toBe(true);
    expect(screen.getByLabelText('Show password')).toBeTruthy();
    expect(screen.queryByLabelText('Hide password')).toBeNull();
  });

  it('is shown when asked, and concealed again when asked again', async () => {
    await render(<PasswordInput value="s3cret-value" onChangeText={jest.fn()} testID="pw" />);

    await fireEvent.press(screen.getByTestId('pw-reveal'));
    expect(screen.getByTestId('pw').props.secureTextEntry).toBe(false);
    expect(screen.getByLabelText('Hide password')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('pw-reveal'));
    expect(screen.getByTestId('pw').props.secureTextEntry).toBe(true);
    expect(screen.getByLabelText('Show password')).toBeTruthy();
  });

  it('showing one field does not show another', async () => {
    await render(
      <>
        <PasswordInput label="New password" value="one" onChangeText={jest.fn()} testID="new" />
        <PasswordInput label="Confirm new password" value="two" onChangeText={jest.fn()} testID="confirm" />
      </>,
    );

    await fireEvent.press(screen.getByTestId('new-reveal'));

    expect(screen.getByTestId('new').props.secureTextEntry).toBe(false);
    expect(screen.getByTestId('confirm').props.secureTextEntry).toBe(true);
  });

  it('says which field its control belongs to', async () => {
    await render(<PasswordInput label="Current password" value="" onChangeText={jest.fn()} testID="pw" />);
    expect(screen.getByTestId('pw-reveal').props.accessibilityHint).toBe('For the field “Current password”');
  });

  it('keeps everything else about the field: label, value, typing, error, what the keyboard is told', async () => {
    const Field = () => {
      const [value, setValue] = useState('');
      return (
        <PasswordInput
          label="New password"
          value={value}
          onChangeText={setValue}
          error={value.length > 0 && value.length < 8 ? 'Use at least 8 characters' : undefined}
          hint="At least 8 characters, with a letter and a number."
          autoCapitalize="none"
          autoComplete="new-password"
          textContentType="newPassword"
          testID="pw"
        />
      );
    };
    await render(<Field />);

    expect(screen.getByText('New password')).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('pw'), 'abc');
    expect(screen.getByTestId('pw').props.value).toBe('abc');
    // The screen's own validation is untouched: the error is still said.
    expect(screen.getByText('Use at least 8 characters')).toBeTruthy();

    // Showing the password changes how it is drawn, and nothing else.
    await fireEvent.press(screen.getByTestId('pw-reveal'));
    expect(screen.getByTestId('pw').props.value).toBe('abc');
    expect(screen.getByText('Use at least 8 characters')).toBeTruthy();

    const field = screen.getByTestId('pw').props;
    expect(field.autoCapitalize).toBe('none');
    expect(field.autoComplete).toBe('new-password');
    expect(field.textContentType).toBe('newPassword');
  });

  it('starts concealed again each time it is drawn', async () => {
    const first = await render(<PasswordInput value="x" onChangeText={jest.fn()} testID="pw" />);
    await fireEvent.press(screen.getByTestId('pw-reveal'));
    expect(screen.getByTestId('pw').props.secureTextEntry).toBe(false);
    await first.unmount();

    await render(<PasswordInput value="x" onChangeText={jest.fn()} testID="pw" />);
    expect(screen.getByTestId('pw').props.secureTextEntry).toBe(true);
  });

  it('an ordinary field has no reveal control, and a concealed non-password field keeps none', async () => {
    await render(
      <>
        <Input label="Email" value="" onChangeText={jest.fn()} testID="email" />
        {/* An account number is concealed as on the website, which has no reveal for it. */}
        <Input label="Account number" value="" onChangeText={jest.fn()} secureTextEntry testID="account" />
      </>,
    );

    expect(screen.queryByLabelText('Show password')).toBeNull();
    expect(screen.getByTestId('account').props.secureTextEntry).toBe(true);
  });

  it('the control is a full-size target', async () => {
    await render(<PasswordInput value="" onChangeText={jest.fn()} testID="pw" />);
    const style = StyleSheet.flatten(screen.getByTestId('pw-reveal').props.style);
    // 44 on its own, and 4 more each way.
    expect(style.width + 2 * 4).toBeGreaterThanOrEqual(touchTarget);
    expect(style.height + 2 * 4).toBeGreaterThanOrEqual(touchTarget);
  });
});

/* ========================================================================== */

describe('UX-07 — a form keeps clear of the keyboard, on Android as on iOS', () => {
  const original = Platform.OS;
  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { value: original, configurable: true });
  });

  it.each(['android', 'ios'] as const)('on %s the keyboard is avoided by padding', async (os) => {
    Object.defineProperty(Platform, 'OS', { value: os, configurable: true });

    await render(
      <KeyboardScreen testID="screen">
        <AppText>Form</AppText>
      </KeyboardScreen>,
    );

    // The same on both: it used to be switched off for Android.
    expect(asked().behavior).toBe('padding');
    expect(screen.getByText('Form')).toBeTruthy();
  });

  it('gives the screen its frame and lays its content out inside it', async () => {
    await render(
      <KeyboardScreen style={{ flex: 1, backgroundColor: 'white' }} contentStyle={{ justifyContent: 'flex-end' }} testID="screen">
        <AppText>Form</AppText>
      </KeyboardScreen>,
    );

    expect(StyleSheet.flatten(screen.getByTestId('screen').props.style)).toMatchObject({ flex: 1 });
    const inner = StyleSheet.flatten(screen.getByTestId('keyboard-avoiding').props.style);
    // Fills the frame, so nothing is left blank when the keyboard is closed.
    expect(inner).toMatchObject({ flex: 1, justifyContent: 'flex-end' });
  });

  it('starts by assuming nothing is above it, until it has measured', async () => {
    await render(
      <KeyboardScreen>
        <AppText>Form</AppText>
      </KeyboardScreen>,
    );
    expect(asked().keyboardVerticalOffset).toBe(0);
  });
});

/* ========================================================================== */

describe('UX-06 — the sheet (the filters) stays usable with the keyboard up', () => {
  const Filters = ({ insetBottom = 0 }: { insetBottom?: number }) => {
    const [min, setMin] = useState('500');
    const [max, setMax] = useState('');
    return (
      <SafeAreaInsetsContext.Provider value={{ top: 24, right: 0, bottom: insetBottom, left: 0 }}>
        <Sheet
          open
          onClose={jest.fn()}
          title="Filters"
          testID="filters"
          footer={<Button title="Show results" onPress={jest.fn()} testID="apply" />}
        >
          <Input label="Minimum price" value={min} onChangeText={setMin} keyboardType="numeric" testID="min" />
          <Input label="Maximum price" value={max} onChangeText={setMax} keyboardType="numeric" testID="max" />
        </Sheet>
      </SafeAreaInsetsContext.Provider>
    );
  };

  it('rises with the keyboard: it is laid out inside the keyboard-aware frame', async () => {
    await render(<Filters />);
    expect(asked().behavior).toBe('padding');
  });

  it('keeps "Show results" OUTSIDE what scrolls, so it cannot be scrolled out of reach', async () => {
    await render(<Filters />);

    const body = screen.getByTestId('filters-body');
    const footer = screen.getByTestId('filters-footer');
    const isInside = (node: { parent: unknown } | null, ancestor: unknown): boolean => {
      for (let current = node as { parent: unknown } | null; current; current = current.parent as never) {
        if (current === ancestor) return true;
      }
      return false;
    };

    expect(isInside(screen.getByTestId('apply') as never, footer)).toBe(true);
    expect(isInside(screen.getByTestId('apply') as never, body)).toBe(false);
    // The fields are in the part that scrolls.
    expect(isInside(screen.getByTestId('max') as never, body)).toBe(true);
  });

  it('lets its body give way and scroll when there is less room', async () => {
    await render(<Filters />);
    expect(StyleSheet.flatten(screen.getByTestId('filters-body').props.style)).toMatchObject({
      flexGrow: 0,
      flexShrink: 1,
    });
    expect(StyleSheet.flatten(screen.getByTestId('filters').props.style)).toMatchObject({ flexShrink: 1 });
    expect(screen.getByTestId('filters-body').props.keyboardShouldPersistTaps).toBe('handled');
  });

  it('keeps what was typed while another field is being typed in', async () => {
    await render(<Filters />);

    await fireEvent.changeText(screen.getByTestId('max'), '9000');

    expect(screen.getByTestId('min').props.value).toBe('500');
    expect(screen.getByTestId('max').props.value).toBe('9000');
  });

  it('keeps clear of the system’s gesture area and the status bar', async () => {
    await render(<Filters insetBottom={34} />);

    const sheet = StyleSheet.flatten(screen.getByTestId('filters').props.style);
    expect(sheet.paddingBottom).toBeGreaterThanOrEqual(34);

    const frame = StyleSheet.flatten(screen.getByTestId('keyboard-avoiding').props.style);
    expect(frame.paddingTop).toBe(24);
  });

  it('still has room at the bottom on a phone with no gesture area', async () => {
    await render(<Filters insetBottom={0} />);
    expect(StyleSheet.flatten(screen.getByTestId('filters').props.style).paddingBottom).toBeGreaterThan(0);
  });

  it('draws without a safe-area provider at all', async () => {
    await render(
      <Sheet open onClose={jest.fn()} title="Sort by" testID="sort">
        <AppText>Newest</AppText>
      </Sheet>,
    );
    expect(screen.getByText('Newest')).toBeTruthy();
  });
});

/* ========================================================================== */

describe('UX-14 — a chip is a full-size target', () => {
  it('is 40 tall and reaches 4 further each way: 48', async () => {
    expect(CHIP_HEIGHT + 2 * CHIP_HIT_SLOP).toBe(touchTarget);

    await render(<Chip label="Cordless Drills" onPress={jest.fn()} testID="chip" />);
    const chip = screen.getByTestId('chip');
    expect(StyleSheet.flatten(chip.props.style).minHeight).toBe(40);
    expect(chip.props.hitSlop).toBe(4);
  });

  it('two chips 8 apart do not reach into each other', () => {
    // The rows that hold chips space them by 8; each reaches 4 towards the other.
    expect(2 * CHIP_HIT_SLOP).toBeLessThanOrEqual(8);
  });

  it('is still announced by its own label, and a removable one says what it removes', async () => {
    await render(
      <>
        <Chip label="Cordless Drills" onPress={jest.fn()} testID="plain" />
        <Chip label="ProLine  ✕" accessibilityLabel="Remove filter: ProLine" selected onPress={jest.fn()} testID="removable" />
      </>,
    );

    expect(screen.getByTestId('plain').props.accessibilityLabel).toBe('Cordless Drills');
    expect(screen.getByTestId('removable').props.accessibilityLabel).toBe('Remove filter: ProLine');
    expect(screen.getByTestId('removable').props.accessibilityState).toMatchObject({ selected: true });
  });

  it('still does what it is for when tapped', async () => {
    const onPress = jest.fn();
    await render(<Chip label="Clear all" onPress={onPress} testID="chip" />);
    await fireEvent.press(screen.getByTestId('chip'));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
