import React from 'react';
import { View } from 'react-native';
import { AppText, Card, Divider, Row, SummaryRow, colors, spacing } from '../../ui';
import { formatMoney } from '../../lib/money';
import {
  formatRate,
  shortDate,
  supplierLabel,
  tierRange,
  totalQuantity,
  unitWord,
} from '../../features/b2b/display';
import type {
  Counterparty,
  PublishedTerms,
  QuotationVersion,
  Rfq,
  VersionTerms,
} from '../../features/b2b/types';
import { Fact, FactGrid, Field, Overline, Quote } from './bits';

/**
 * A set of commercial terms — one version in the negotiation — as a reader
 * checks it: what each line costs, what is added, the total, and the terms that
 * came with the price. The phone's `features/b2b/rfq/QuotationTerms.jsx`.
 *
 * Every figure is the server's. Nothing here multiplies or adds: the version
 * already carries each line's subtotal and tax and the totals, computed from the
 * product's own tax rate, so this can never disagree with the order it becomes.
 */

/** "Tax (18%)" when every line shares one rate, "Tax" otherwise. */
function taxLabel(version: QuotationVersion): string {
  const rates = [...new Set(version.lines.map((line) => line.taxRateBasisPoints))];
  return rates.length === 1 && rates[0] > 0 ? `Tax (${formatRate(rates[0])})` : 'Tax';
}

const shipping = (version: QuotationVersion) =>
  version.totals.deliveryTotal > 0 ? formatMoney(version.totals.deliveryTotal) : 'Included';

export function TermsBreakdown({ version }: { version: QuotationVersion }) {
  const { totals } = version;

  return (
    <View style={{ gap: spacing.sm }}>
      {version.lines.map((line) => (
        <Row key={line.id} justify="space-between" align="flex-start">
          <View style={{ flex: 1, paddingRight: spacing.md }}>
            {version.lines.length > 1 ? <AppText variant="smallStrong">{line.name ?? 'Product'}</AppText> : null}
            <AppText variant="small" color={colors.inkSoft} style={{ fontVariant: ['tabular-nums'] }}>
              {line.quantity} {unitWord(line.unit, line.quantity)} × {formatMoney(line.unitPrice)}
            </AppText>
          </View>
          <AppText variant="smallStrong" style={{ fontVariant: ['tabular-nums'] }}>
            {formatMoney(line.lineSubtotal)}
          </AppText>
        </Row>
      ))}

      <Divider />

      <SummaryRow label="Subtotal" value={formatMoney(totals.subtotal)} />
      <SummaryRow label={taxLabel(version)} value={formatMoney(totals.taxTotal)} />
      <SummaryRow label="Shipping" value={shipping(version)} />
      {totals.discountTotal > 0 ? (
        <SummaryRow label="Discount" value={`− ${formatMoney(totals.discountTotal)}`} />
      ) : null}
      <SummaryRow label="Total" value={formatMoney(totals.grandTotal)} strong />

      <TermsList terms={version.terms} />
    </View>
  );
}

/** The terms that came with the price. Only those that were set — nothing is shown as blank. */
export function TermsList({ terms, skipHeadline = false }: { terms: VersionTerms; skipHeadline?: boolean }) {
  const entries = (
    [
      ['Lead time', !skipHeadline && terms.deliveryDays != null ? `${terms.deliveryDays} days` : null],
      ['Valid until', !skipHeadline && terms.validUntil ? shortDate(terms.validUntil) : null],
      ['Payment', terms.paymentTerms],
      ['Delivery', terms.deliveryTerms],
      ['Advance', terms.advancePercentBasisPoints > 0 ? formatRate(terms.advancePercentBasisPoints) : null],
      ['Packaging', terms.packaging],
      ['Warranty', terms.warranty],
      ['Notes', terms.notes],
    ] as [string, string | null][]
  ).filter((entry): entry is [string, string] => Boolean(entry[1]));

  if (entries.length === 0) return null;

  return (
    <View style={{ gap: spacing.sm }}>
      {entries.map(([label, value]) => (
        <Field key={label} label={label} value={value} />
      ))}
    </View>
  );
}

/** "₹92.00 / piece · Quantity: 100 pieces · Total: ₹10,856.00" — the terms a form is answering. */
export function CurrentTerms({ version, title = 'Current offer' }: { version: QuotationVersion; title?: string }) {
  const first = version.lines[0];
  const quantity = totalQuantity(version.lines);

  return (
    <Card style={{ backgroundColor: colors.surfaceMuted }}>
      <Overline>{title}</Overline>
      {version.lines.length === 1 ? (
        <AppText variant="bodyStrong" style={{ fontVariant: ['tabular-nums'] }}>
          {formatMoney(first.unitPrice)}
          <AppText variant="small" color={colors.muted}>
            {' '}
            / {unitWord(first.unit, 1)}
          </AppText>
        </AppText>
      ) : (
        <AppText variant="small">{version.lines.length} products</AppText>
      )}
      <AppText variant="small" color={colors.inkSoft} style={{ fontVariant: ['tabular-nums'] }}>
        Quantity: {quantity} {unitWord(first.unit, quantity)} · Total: {formatMoney(version.totals.grandTotal)}
      </AppText>
    </Card>
  );
}

/**
 * THE CURRENT QUOTATION — the terms on the table, and the actions on them.
 *
 * Leads with what a buyer compares first — the unit price and the total — then
 * everything that makes up the total, the published MOQ and volume pricing for
 * reference, and who is offering it. `children` are the actions.
 */
export function QuotationCard({
  version,
  rfq,
  publishedTerms,
  counterparty,
  eyebrow = 'Current quotation',
  children,
}: {
  version: QuotationVersion;
  rfq: Rfq;
  publishedTerms: Record<string, PublishedTerms> | null | undefined;
  counterparty: Counterparty | null | undefined;
  eyebrow?: string;
  children?: React.ReactNode;
}) {
  const first = version.lines[0];
  const single = version.lines.length === 1;
  const quantity = totalQuantity(version.lines);
  const rfqLine = rfq.lines.find((line) => line.productId === first.productId) ?? rfq.lines[0];
  const published = publishedTerms?.[first.productId] ?? null;
  const moq = published?.moq ?? rfqLine?.moqAtRequest ?? null;
  const unit = first.unit ?? rfqLine?.moqUnit;

  const byline =
    version.authorType === 'BUYER'
      ? 'Your counter-offer'
      : version.kind === 'FINAL'
        ? 'Final offer'
        : 'Supplier’s quotation';

  return (
    <Card testID="current-quotation">
      <Overline color={colors.trade}>{eyebrow}</Overline>
      <AppText variant="heading" accessibilityRole="header">
        {byline}
        <AppText variant="small" color={colors.muted}>
          {' '}
          · v{version.version}
        </AppText>
      </AppText>

      <Divider />

      <View style={{ gap: spacing.md }}>
        <Row justify="space-between" align="flex-end">
          <View style={{ flex: 1 }}>
            {single ? (
              <AppText variant="title" style={{ fontVariant: ['tabular-nums'] }}>
                {formatMoney(first.unitPrice)}
                <AppText variant="small" color={colors.muted}>
                  {' '}
                  / {unitWord(unit, 1)}
                </AppText>
              </AppText>
            ) : (
              <AppText variant="small" color={colors.inkSoft}>
                {version.lines.length} products
              </AppText>
            )}
            <AppText variant="small" color={colors.inkSoft} style={{ fontVariant: ['tabular-nums'] }}>
              {quantity} {unitWord(unit, quantity)}
            </AppText>
          </View>
          <View style={{ alignItems: 'flex-end' }}>
            <Overline>Estimated total</Overline>
            <AppText variant="heading" testID="quotation-total" style={{ fontVariant: ['tabular-nums'] }}>
              {formatMoney(version.totals.grandTotal)}
            </AppText>
          </View>
        </Row>

        <FactGrid>
          <Fact label="MOQ" value={moq != null ? `${moq} ${unitWord(unit, moq)}` : null} />
          <Fact
            label="Lead time"
            value={version.terms.deliveryDays != null ? `${version.terms.deliveryDays} days` : null}
          />
          <Fact label={taxLabel(version)} value={formatMoney(version.totals.taxTotal)} />
          <Fact label="Shipping" value={shipping(version)} />
          <Fact
            label="Valid until"
            value={version.terms.validUntil ? shortDate(version.terms.validUntil) : null}
            wide
          />
        </FactGrid>

        {single ? <TermsList terms={version.terms} skipHeadline /> : <TermsBreakdown version={version} />}

        {published?.tierPrices?.length ? (
          <View style={{ gap: spacing.xs }}>
            <Overline>Published volume pricing</Overline>
            {published.tierPrices.map((tier) => (
              <SummaryRow
                key={`${tier.minQuantity}-${tier.maxQuantity ?? 'up'}`}
                label={tierRange(tier)}
                value={formatMoney(tier.unitPrice)}
              />
            ))}
          </View>
        ) : null}

        {version.message ? <Quote>{`“${version.message}”`}</Quote> : null}

        <AppText variant="caption" color={colors.muted}>
          Supplier:{' '}
          <AppText variant="caption" color={colors.inkSoft} style={{ fontWeight: '600' }}>
            {supplierLabel(counterparty)}
          </AppText>
        </AppText>
      </View>

      {children ? (
        <>
          <Divider />
          <View style={{ gap: spacing.sm }}>{children}</View>
        </>
      ) : null}
    </Card>
  );
}
