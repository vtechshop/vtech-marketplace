import React from 'react';
import { View } from 'react-native';
import type { Pagination } from '../../features/ads/useAds';
import { AppText, Button, Row, colors, radius, spacing } from '../../ui';

/**
 * Small pieces the advertising screens share: the page turner, the budget bar
 * and a labelled figure. Each is the phone's version of markup the website
 * repeats across its campaign, auction and placement pages.
 */

/**
 * Previous / "Page 2 of 5" / Next — the website's pagination, for a thumb.
 *
 * Shown only when there is more than one page. Which pages exist is the
 * server's arithmetic (`meta.pagination`); nothing is counted here.
 */
export function Pager({
  pagination,
  onPage,
  busy = false,
  testID = 'pager',
}: {
  pagination: Pagination | null | undefined;
  onPage: (page: number) => void;
  busy?: boolean;
  testID?: string;
}) {
  if (!pagination || pagination.totalPages <= 1) return null;

  return (
    <Row justify="space-between" style={{ marginTop: spacing.sm }}>
      <Button
        title="Previous"
        variant="secondary"
        size="sm"
        fullWidth={false}
        disabled={busy || pagination.page <= 1}
        onPress={() => onPage(pagination.page - 1)}
        testID={`${testID}-previous`}
      />
      <AppText variant="small" color={colors.muted} style={{ fontVariant: ['tabular-nums'] }} testID={`${testID}-page`}>
        Page {pagination.page} of {pagination.totalPages}
      </AppText>
      <Button
        title="Next"
        variant="secondary"
        size="sm"
        fullWidth={false}
        disabled={busy || pagination.page >= pagination.totalPages}
        onPress={() => onPage(pagination.page + 1)}
        testID={`${testID}-next`}
      />
    </Row>
  );
}

/** How much of a budget is gone. Decoration: the figures beside it are the truth. */
export function SpendBar({ percent, height = 6 }: { percent: number; height?: number }) {
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: 100, now: percent }}
      style={{ height, borderRadius: radius.pill, backgroundColor: colors.surfaceSunken, overflow: 'hidden' }}
    >
      <View style={{ width: `${percent}%`, height: '100%', borderRadius: radius.pill, backgroundColor: colors.primary }} />
    </View>
  );
}

/** A small label over its value — the website's `<dt>`/`<dd>` pair. */
export function Fact({
  label,
  value,
  testID,
  emphasis = false,
  style,
}: {
  label: string;
  value: string;
  testID?: string;
  emphasis?: boolean;
  style?: object;
}) {
  return (
    <View style={[{ minWidth: '45%', flexGrow: 1 }, style]}>
      <AppText variant="caption" color={colors.muted}>
        {label}
      </AppText>
      <AppText
        variant={emphasis ? 'heading' : 'smallStrong'}
        testID={testID}
        style={{ fontVariant: ['tabular-nums'] }}
      >
        {value}
      </AppText>
    </View>
  );
}

/** A wrapping grid of `Fact`s: two to a row on a phone. */
export function Facts({ children }: { children: React.ReactNode }) {
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md }}>{children}</View>;
}
