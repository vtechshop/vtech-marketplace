import React from 'react';
import { Redirect, useLocalSearchParams } from 'expo-router';
import { useQuotation } from '../../../src/features/b2b/useB2B';
import { ErrorState, Loading } from '../../../src/ui';

/**
 * `/b2b/quotation/:id` — kept as an address, no longer a screen of its own.
 *
 * A quotation is one part of a request's negotiation, and the request screen
 * shows all of it: every offer, the current terms and the actions on them —
 * Accept, Counter offer, Reject. So, exactly as the website does, this reads
 * the quotation (scoped to the buyer by the server) and replaces itself with
 * its request. Links already sent — in a notification, on an order, from the
 * comparison — keep working.
 *
 * Reading it also marks the quotation as opened, which is the server's doing
 * (`getQuotation`), as it always was.
 */
export default function QuotationDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const quotation = useQuotation(id);

  if (quotation.isPending) return <Loading label="Opening the quotation…" />;

  if (quotation.isError) {
    const error = quotation.error;
    return (
      <ErrorState
        error={error}
        title={error.status === 404 ? 'Quotation not found' : 'Could not load this quotation'}
        message={error.status === 404 ? 'This quotation does not exist, or it is not yours.' : error.message}
        onRetry={error.isRetryable ? () => void quotation.refetch() : undefined}
      />
    );
  }

  return <Redirect href={`/b2b/rfq/${quotation.data.quotation.rfqId}`} />;
}
