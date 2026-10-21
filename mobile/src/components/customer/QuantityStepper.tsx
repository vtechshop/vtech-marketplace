import React, { useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import { AppText, colors, fontFamilyFor, radius, controlCompact } from '../../ui';

/**
 * ==========================================================================
 *  HOW MANY — one control: [ − ]  3  [ + ]
 * ==========================================================================
 *
 * The website's cart has a number box with a minimum and a maximum
 * (`pages/Cart.jsx`: `min={line.minimumQuantity}`, `max={limits.maxQuantityPerLine}`,
 * disabled while a change is in flight or the line cannot be ordered). On a
 * phone that is this: the same number, moved one at a time, inside one frame
 * so it reads as a single control.
 *
 * THE RULES ARE THE CALLER'S, AND THE SERVER'S. This draws a number and two
 * buttons; `minimum`, `maximum` and `disabled` say when each may be pressed,
 * and the server is asked for every change and may still refuse it. Nothing is
 * totalled or validated here.
 *
 *   −   is off at the minimum: the server refuses fewer, so fewer is not offered
 *   +   is off at the maximum
 *   both are off while `disabled` — a change is already on its way, so a second
 *       tap cannot send a second request
 *
 * The buttons keep "−" and "+" as their text, so they are found by what they
 * show; `name` goes into what is said about them.
 *
 * ---------------------------------------------------------------------------
 * `typed` — THE NUMBER CAN BE TYPED, AS IN THE WEBSITE'S BOX
 * ---------------------------------------------------------------------------
 * The website's box takes a typed number and asks the server ONCE, when the
 * box is left (`onBlur`), and only if the number is a real one and differs
 * from what the cart holds. With `typed` the middle of this control is that
 * box: twenty is typed as "20" and is one request, not nineteen taps.
 *
 *   WHEN     on leaving the box, or "Done" on the keyboard — never per keystroke
 *   NOTHING  for an empty box, the same number, or anything that is not a number
 *            (the website sends nothing for those either)
 *   LIMITS   a whole number from the minimum to the maximum. One outside them is
 *            not sent — the server refuses it — and the box says what is allowed
 *
 * That last line is narrower than the website on purpose. Its box hands a
 * fraction, or a number past the limit, to the server and shows the refusal;
 * here those are the same limits the − and + already keep, so they are kept
 * before asking. The server still checks every number it is sent.
 */

/**
 * What a typed quantity comes to.
 *
 *   'same'     nothing to do: empty, or the number the cart already holds
 *   'invalid'  not a whole number in range: not sent, and said
 *   a number   the quantity to ask the server for
 */
export function readTypedQuantity(
  text: string,
  current: number,
  minimum: number,
  maximum: number | undefined,
): number | 'same' | 'invalid' {
  const typed = text.trim();
  if (typed === '') return 'same';
  // Digits only. "2.5", "-3", "1e2" and "two" are not quantities.
  if (!/^\d+$/.test(typed)) return 'invalid';

  const quantity = Number(typed);
  if (quantity === current) return 'same';
  if (quantity < minimum || (maximum !== undefined && quantity > maximum)) return 'invalid';
  return quantity;
}
export function QuantityStepper({
  quantity,
  minimum = 1,
  maximum,
  disabled = false,
  name,
  onChange,
  typed = false,
  onEditStart,
  onEditEnd,
  testID,
}: {
  quantity: number;
  minimum?: number;
  maximum?: number;
  /** A change is in flight, or the line cannot be ordered. */
  disabled?: boolean;
  /** What is being counted, for a screen reader. */
  name: string;
  onChange: (quantity: number) => void;
  /** The number can be typed as well as stepped — the website's quantity box. */
  typed?: boolean;
  /** The box has been entered: a number may now be typed that is not yet saved. */
  onEditStart?: () => void;
  /** The box has been left, and this is what became of what was typed. */
  onEditEnd?: (outcome: number | 'same' | 'invalid') => void;
  testID?: string;
}) {
  const canDecrease = !disabled && quantity > minimum;
  const canIncrease = !disabled && (maximum === undefined || quantity < maximum);

  // What is in the box WHILE it is being typed in; otherwise the box shows the
  // quantity it was given — the server's, never a number that was only typed.
  const [draft, setDraft] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);

  /** Leaving the box, or "Done": the one moment a typed number is acted on. */
  const commit = () => {
    if (draft === null) return;
    const outcome = disabled ? 'same' : readTypedQuantity(draft, quantity, minimum, maximum);
    setDraft(null);
    setRefused(outcome === 'invalid');
    if (typeof outcome === 'number') onChange(outcome);
    onEditEnd?.(outcome);
  };

  const range =
    maximum === undefined
      ? `Enter a whole number, ${minimum} or more.`
      : `Enter a whole number from ${minimum} to ${maximum}.`;

  const control = (
    <View style={styles.frame} testID={testID}>
      <Pressable
        onPress={() => onChange(quantity - 1)}
        disabled={!canDecrease}
        accessibilityRole="button"
        accessibilityHint={`Reduce quantity of ${name}`}
        accessibilityState={{ disabled: !canDecrease }}
        hitSlop={4}
        style={({ pressed }) => [styles.step, pressed && styles.pressed, !canDecrease && styles.off]}
        testID={testID ? `${testID}-minus` : undefined}
      >
        <AppText variant="bodyStrong" color={colors.ink}>
          −
        </AppText>
      </Pressable>

      {typed ? (
        <TextInput
          value={draft ?? String(quantity)}
          onFocus={() => {
            setDraft(String(quantity));
            setRefused(false);
            onEditStart?.();
          }}
          onChangeText={setDraft}
          onBlur={commit}
          onSubmitEditing={commit}
          // Not while a change is on its way, or the line cannot be ordered.
          editable={!disabled}
          keyboardType="number-pad"
          inputMode="numeric"
          returnKeyType="done"
          selectTextOnFocus
          maxLength={4}
          accessibilityLabel={`Quantity for ${name}`}
          accessibilityHint={range}
          accessibilityState={{ disabled }}
          style={[styles.value, styles.input, disabled && styles.off]}
          testID={testID ? `${testID}-input` : undefined}
        />
      ) : (
        <View style={styles.value}>
          <AppText
            variant="bodyStrong"
            style={{ fontVariant: ['tabular-nums'] }}
            testID={testID ? `${testID}-value` : undefined}
          >
            {quantity}
          </AppText>
        </View>
      )}

      <Pressable
        onPress={() => onChange(quantity + 1)}
        disabled={!canIncrease}
        accessibilityRole="button"
        accessibilityHint={`Increase quantity of ${name}`}
        accessibilityState={{ disabled: !canIncrease }}
        hitSlop={4}
        style={({ pressed }) => [styles.step, pressed && styles.pressed, !canIncrease && styles.off]}
        testID={testID ? `${testID}-plus` : undefined}
      >
        <AppText variant="bodyStrong" color={colors.ink}>
          +
        </AppText>
      </Pressable>
    </View>
  );

  if (!typed) return control;

  return (
    <View style={styles.typed}>
      {control}
      {/* A number that was not sent is said, with what may be entered. */}
      {refused ? (
        <AppText
          variant="caption"
          color={colors.danger}
          accessibilityLiveRegion="polite"
          testID={testID ? `${testID}-hint` : undefined}
        >
          {range}
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // One frame round all three, so it is one control and not two loose buttons.
  frame: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    overflow: 'hidden',
  },
  step: {
    width: controlCompact,
    height: controlCompact,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { backgroundColor: colors.surfaceMuted },
  off: { opacity: 0.35 },
  value: {
    minWidth: 40,
    height: controlCompact,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: colors.border,
  },
  // The same cell, as a box to type in: wide enough for two digits and a caret.
  input: {
    minWidth: 52,
    paddingVertical: 0,
    textAlign: 'center',
    fontSize: 16,
    color: colors.ink,
    fontFamily: fontFamilyFor('sans', '600'),
    fontVariant: ['tabular-nums'],
  },
  typed: { alignSelf: 'flex-start', gap: 4, flexShrink: 1 },
});

export default QuantityStepper;
