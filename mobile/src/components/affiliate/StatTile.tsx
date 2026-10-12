import React from 'react';
import { View } from 'react-native';
import { formatMoney } from '../../lib/money';
import { AppText, colors } from '../../ui';

/**
 * One figure of an affiliate's money, with what it means underneath.
 *
 * The website's `Stat`: a small label, the amount, and a line saying what
 * state that money is in. The amount is integer paise from the server and is
 * only formatted here — never added to, never derived.
 */
export function StatTile({
  label,
  amount,
  note,
  emphasis = false,
  testID,
}: {
  label: string;
  amount: number;
  note?: string;
  /** The figure that matters most on the screen: what can be paid. */
  emphasis?: boolean;
  testID?: string;
}) {
  return (
    <View style={{ flex: 1 }} accessible accessibilityLabel={`${label}: ${formatMoney(amount)}${note ? `. ${note}` : ''}`}>
      <AppText variant="overline" color={colors.muted}>
        {label.toUpperCase()}
      </AppText>
      <AppText
        variant={emphasis ? 'display' : 'title'}
        testID={testID}
        adjustsFontSizeToFit
        numberOfLines={1}
        style={{ fontVariant: ['tabular-nums'] }}
      >
        {formatMoney(amount)}
      </AppText>
      {note ? (
        <AppText variant="caption" color={colors.muted}>
          {note}
        </AppText>
      ) : null}
    </View>
  );
}

export default StatTile;
