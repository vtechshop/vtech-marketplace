import React from 'react';
import { View } from 'react-native';
import type { UseQueryResult } from '@tanstack/react-query';
import { Alert, AppText, Button, Card, Divider, Row, colors, spacing } from '../ui';
import { formatMoney } from '../lib/money';
import { useOpenInvoice, type InvoiceSummary } from '../features/invoices/useInvoices';

/**
 * An order's invoices, each with View and Download — the website's
 * `InvoicesCard`, for a phone.
 *
 * One component for the customer, the seller and the administrator, so all of
 * them say the same things: still loading, not issued yet (in the server's own
 * words), the server's error, or the invoices. Nothing here decides whether an
 * invoice exists; that is the server's answer.
 */

function issued(value: string) {
  return new Date(value).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function InvoiceRow({ invoice, linkPath, testID }: { invoice: InvoiceSummary; linkPath: string; testID: string }) {
  const open = useOpenInvoice();
  const busy = open.isPending ? (open.variables?.download ? 'download' : 'view') : null;

  return (
    <View style={{ gap: spacing.sm }} testID={`${testID}-${invoice.id}`}>
      <Row justify="space-between" align="flex-start" gap={spacing.md}>
        <View style={{ flex: 1 }}>
          <AppText variant="bodyStrong" testID={`${testID}-number`}>
            {invoice.invoiceNumber}
          </AppText>
          <AppText variant="small" color={colors.muted}>
            {invoice.seller.businessName}
            {invoice.seller.gstNumber ? ` · GSTIN ${invoice.seller.gstNumber}` : ''}
          </AppText>
          <AppText variant="caption" color={colors.muted}>
            Issued {issued(invoice.issuedAt)}
          </AppText>
        </View>
        <AppText variant="bodyStrong">{formatMoney(invoice.totals.grandTotal)}</AppText>
      </Row>
      <Row gap={spacing.sm}>
        <Button
          title="View invoice"
          variant="secondary"
          size="sm"
          fullWidth={false}
          loading={busy === 'view'}
          disabled={open.isPending}
          onPress={() => open.mutate({ linkPath, download: false })}
          accessibilityHint={`Opens invoice ${invoice.invoiceNumber} as a PDF`}
          testID={`${testID}-view`}
        />
        <Button
          title="Download PDF"
          variant="secondary"
          size="sm"
          fullWidth={false}
          loading={busy === 'download'}
          disabled={open.isPending}
          onPress={() => open.mutate({ linkPath, download: true })}
          accessibilityHint={`Downloads invoice ${invoice.invoiceNumber}`}
          testID={`${testID}-download`}
        />
      </Row>
      {open.isError ? (
        <Alert tone="danger" testID={`${testID}-open-error`}>
          {(open.error as Error).message}
        </Alert>
      ) : null}
    </View>
  );
}

type Result = { available: boolean; reason: string | null };

export function InvoiceList<T extends Result>({
  query,
  invoicesOf,
  linkPathFor,
  testID = 'invoice',
}: {
  query: UseQueryResult<T>;
  invoicesOf: (data: T) => (InvoiceSummary | null)[];
  linkPathFor: (invoice: InvoiceSummary) => string;
  testID?: string;
}) {
  if (query.isPending) {
    return (
      <AppText variant="small" color={colors.muted} testID={`${testID}-loading`}>
        Loading the invoice…
      </AppText>
    );
  }
  if (query.isError) {
    return (
      <View style={{ gap: spacing.sm }}>
        <Alert tone="danger" title="Could not load the invoice" testID={`${testID}-error`}>
          {(query.error as Error).message}
        </Alert>
        <Button title="Try again" variant="ghost" size="sm" fullWidth={false} onPress={() => void query.refetch()} />
      </View>
    );
  }

  const invoices = query.data.available ? invoicesOf(query.data).filter((invoice): invoice is InvoiceSummary => Boolean(invoice)) : [];
  if (invoices.length === 0) {
    return (
      <AppText variant="small" color={colors.muted} testID={`${testID}-unavailable`}>
        {query.data.reason ?? 'No invoice has been issued for this order.'}
      </AppText>
    );
  }

  return (
    <View style={{ gap: spacing.md }}>
      {invoices.map((invoice, index) => (
        <View key={invoice.id} style={{ gap: spacing.md }}>
          {index > 0 ? <Divider /> : null}
          <InvoiceRow invoice={invoice} linkPath={linkPathFor(invoice)} testID={testID} />
        </View>
      ))}
    </View>
  );
}

/** The card on an order screen. */
export function OrderInvoices<T extends Result>({
  query,
  invoicesOf,
  linkPathFor,
  note,
  testID = 'order-invoices',
}: {
  query: UseQueryResult<T>;
  invoicesOf: (data: T) => (InvoiceSummary | null)[];
  linkPathFor: (invoice: InvoiceSummary) => string;
  note?: string;
  testID?: string;
}) {
  const count = query.data?.available ? invoicesOf(query.data).filter(Boolean).length : 0;
  return (
    <Card testID={testID} style={{ gap: spacing.sm }}>
      <AppText variant="heading" accessibilityRole="header">
        {count > 1 ? 'Invoices' : 'Invoice'}
      </AppText>
      {count > 1 ? (
        <AppText variant="small" color={colors.muted}>
          This order has items from more than one seller, so each seller issues its own invoice.
        </AppText>
      ) : note ? (
        <AppText variant="small" color={colors.muted}>
          {note}
        </AppText>
      ) : null}
      <InvoiceList query={query} invoicesOf={invoicesOf} linkPathFor={linkPathFor} testID="invoice" />
    </Card>
  );
}
