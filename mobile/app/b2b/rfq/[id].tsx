import React, { useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  b2bKeys,
  useAcceptQuotation,
  useAnswerClarification,
  useCounterQuotation,
  useRejectQuotation,
  useRfq,
  useSubmitRfq,
  useWithdrawRfq,
} from '../../../src/features/b2b/useB2B';
import {
  LIVE_QUOTATION,
  relativeTime,
  requestTitle,
  shortDate,
  supplierLabel,
} from '../../../src/features/b2b/display';
import type { AcceptResult } from '../../../src/features/b2b/types';
import { AttentionBanner, Overline, StageBadge, Thumb } from '../../../src/components/b2b/bits';
import { ConversationPanel } from '../../../src/components/b2b/ConversationPanel';
import { QuotationCard } from '../../../src/components/b2b/QuotationTerms';
import { AcceptQuoteForm, CounterOfferForm, ReasonForm } from '../../../src/components/b2b/RfqForms';
import { RfqTimeline } from '../../../src/components/b2b/RfqTimeline';
import { ContactDetailsNotice, ContactDetailsErrors } from '../../../src/components/b2b/ContactDetailsNotice';
import {
  Alert,
  AppText,
  Button,
  Card,
  Divider,
  ErrorState,
  Input,
  Loading,
  Row,
  colors,
  spacing,
} from '../../../src/ui';

/**
 * ==========================================================================
 *  ONE REQUEST, ONE SCREEN
 * ==========================================================================
 *
 * The whole negotiation — the phone's `/b2b/rfqs/:id`. Top to bottom, the order
 * of the questions a buyer arrives with:
 *
 *   1. What is this?            the product, its picture, SKU and RFQ number
 *   2. Where does it stand?     the stage, and who needs to act, in words
 *   3. What is on the table?    the current quotation, with the actions on it
 *   4. How did we get here?     the negotiation, every move in order
 *   5. Anything to say?         the conversation thread
 *
 * WHAT THE BUTTONS MAY DO is decided by the server; this screen only offers
 * what the current state allows — read exactly as the website reads it — and
 * shows the server's refusal if it says no.
 *
 *   Accept quote   the supplier's terms are on the table and still valid.
 *                  Creates the order — the form says so, and asks where to
 *                  deliver.
 *   Counter offer  the supplier's terms are on the table and are not final.
 *   Reject         any live quotation.
 *
 * Another buyer's RFQ answers 404, not 403 — the server refuses to confirm that
 * it exists at all.
 */
type Dialog = 'accept' | 'counter' | 'reject' | 'withdraw' | null;

export default function BuyerRfqDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();

  const rfq = useRfq(id);
  const accept = useAcceptQuotation();
  const reject = useRejectQuotation();
  const counter = useCounterQuotation();
  const withdraw = useWithdrawRfq();
  const submit = useSubmitRfq();

  const [dialog, setDialog] = useState<Dialog>(null);
  const [accepted, setAccepted] = useState<AcceptResult | null>(null);

  if (rfq.isPending) return <Loading label="Loading your request…" />;

  if (rfq.isError) {
    const error = rfq.error;
    return (
      <ErrorState
        error={error}
        title={error.status === 404 ? 'Request not found' : 'Could not load this request'}
        message={error.status === 404 ? 'This request does not exist, or it is not yours.' : error.message}
        onRetry={error.isRetryable ? () => void rfq.refetch() : undefined}
      />
    );
  }

  const { rfq: item, thread, conversationId } = rfq.data;
  const primary = thread.quotations.find((entry) => entry.quotation.id === thread.primaryQuotationId) ?? null;
  const quotation = primary?.quotation ?? null;
  const current = primary?.versions.length ? primary.versions[primary.versions.length - 1] : null;

  // The website's reading of the state. None of it is the decision: the server
  // makes that again on every action.
  const live = Boolean(quotation && LIVE_QUOTATION.includes(quotation.status));
  const supplierMove = current?.authorType === 'SELLER';
  const lapsed = thread.progress.key === 'QUOTE_LAPSED';
  const canAccept = live && supplierMove && !lapsed;
  const canCounter = live && supplierMove && !quotation?.isFinal;
  const canReject = live;
  const canWithdraw = !item.isTerminal && !live;

  const close = () => {
    setDialog(null);
    accept.reset();
    reject.reset();
    counter.reset();
    withdraw.reset();
  };

  /* ---------------------------------------------------------------- forms */

  if (dialog === 'accept' && current && quotation) {
    return (
      <AcceptQuoteForm
        version={current}
        isPending={accept.isPending}
        error={accept.error}
        onCancel={close}
        onAccept={(shippingAddressId) =>
          accept.mutate(
            { quotationId: quotation.id, shippingAddressId },
            {
              onSuccess: (result) => {
                setAccepted(result);
                setDialog(null);
              },
            },
          )
        }
      />
    );
  }

  if (dialog === 'counter' && current && quotation) {
    return (
      <CounterOfferForm
        current={current}
        isPending={counter.isPending}
        error={counter.error}
        onCancel={close}
        onSubmit={(payload) =>
          counter.mutate({ quotationId: quotation.id, ...payload }, { onSuccess: () => setDialog(null) })
        }
      />
    );
  }

  if (dialog === 'reject' && quotation) {
    return (
      <ReasonForm
        title="Reject this quotation?"
        description={`The supplier will be told you are not going ahead with ${requestTitle(item.lines)}. This closes the request.`}
        confirmLabel="Reject quotation"
        contactWarning
        isPending={reject.isPending}
        error={reject.error}
        onCancel={close}
        onConfirm={(reason) =>
          reject.mutate({ quotationId: quotation.id, reason }, { onSuccess: () => setDialog(null) })
        }
        testID="reject-quotation-form"
      />
    );
  }

  if (dialog === 'withdraw') {
    return (
      <ReasonForm
        title="Withdraw this request?"
        description="The supplier will no longer be able to quote. This cannot be undone."
        confirmLabel="Withdraw request"
        isPending={withdraw.isPending}
        error={withdraw.error}
        onCancel={close}
        onConfirm={(reason) =>
          withdraw.mutate({ rfqId: item.id, reason }, { onSuccess: () => setDialog(null) })
        }
        testID="withdraw-rfq-form"
      />
    );
  }

  /* ---------------------------------------------------------------- the request */

  const first = item.lines[0];
  const busy = accept.isPending || reject.isPending || counter.isPending || withdraw.isPending || submit.isPending;
  const failure = accept.error ?? reject.error ?? counter.error ?? withdraw.error ?? submit.error;

  const actions = (
    <>
      {canAccept ? (
        <Button
          title="Accept quote"
          onPress={() => setDialog('accept')}
          disabled={busy}
          testID="accept-quotation"
          accessibilityHint="Asks where to deliver, then creates a wholesale order at these terms"
        />
      ) : null}
      {canCounter ? (
        <Button
          title="Counter offer"
          variant="secondary"
          onPress={() => setDialog('counter')}
          disabled={busy}
          testID="counter-quotation"
        />
      ) : null}
      {canReject ? (
        <Button
          title="Reject"
          variant="ghost"
          onPress={() => setDialog('reject')}
          disabled={busy}
          testID="reject-quotation"
        />
      ) : null}
      {live && !supplierMove ? (
        <AppText variant="small" color={colors.inkSoft}>
          Your counter-offer is with the supplier. You can accept once they reply.
        </AppText>
      ) : null}
      {quotation?.isFinal && live && supplierMove ? (
        <AppText variant="caption" color={colors.muted}>
          This is the supplier’s final offer — it can be accepted or rejected, not countered.
        </AppText>
      ) : null}
      {lapsed && live ? (
        <AppText variant="caption" color={colors.muted}>
          This quote’s validity has passed, so it can no longer be accepted.
        </AppText>
      ) : null}
    </>
  );

  return (
    <ScrollView
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xxxl }}
      keyboardShouldPersistTaps="handled"
      refreshControl={
        <RefreshControl
          refreshing={rfq.isRefetching}
          onRefresh={() => {
            void rfq.refetch();
            // The conversation is part of what is on this screen: it is read again with it.
            if (conversationId) void queryClient.invalidateQueries({ queryKey: b2bKeys.messages(conversationId) });
          }}
          tintColor={colors.primary}
        />
      }
      testID="rfq-detail"
    >
      <Stack.Screen options={{ title: item.rfqNumber }} />

      {/* 1 — what is this? */}
      <Row align="flex-start" gap={spacing.md}>
        <Thumb src={first?.image} size={72} />
        <View style={{ flex: 1, minWidth: 0, gap: spacing.xs }}>
          <AppText variant="caption" color={colors.muted} style={{ fontWeight: '600' }}>
            {item.rfqNumber}
          </AppText>
          <AppText variant="title" accessibilityRole="header">
            {requestTitle(item.lines)}
          </AppText>
          <AppText variant="caption" color={colors.muted}>
            {first?.sku ? `SKU ${first.sku} · ` : ''}
            Supplier: {supplierLabel(thread.counterparty)} · Created {shortDate(item.submittedAt ?? item.createdAt)}{' '}
            · Updated {relativeTime(item.updatedAt)}
          </AppText>
          <StageBadge progress={thread.progress} testID="rfq-stage" />
        </View>
      </Row>

      {/* 2 — where does it stand? */}
      <AttentionBanner progress={thread.progress} />

      {accepted ? (
        <Alert
          tone="success"
          title={accepted.alreadyAccepted ? 'Already accepted' : 'Quotation accepted — order created'}
          testID="rfq-accepted"
        >
          <AppText variant="small" color={colors.inkSoft}>
            {accepted.alreadyAccepted
              ? 'This quotation had already been accepted. Here is the order it became.'
              : 'Your order has been created at the agreed terms and the stock is reserved.'}
          </AppText>
          <View style={{ gap: spacing.sm, marginTop: spacing.sm }}>
            <Button
              title="Continue to payment"
              size="sm"
              onPress={() => router.push({ pathname: '/checkout/payment', params: { orderId: accepted.orderId } })}
              testID="rfq-continue-to-payment"
            />
            <Button
              title="View order"
              size="sm"
              variant="secondary"
              onPress={() => router.push(`/b2b/order/${accepted.orderId}`)}
              testID="rfq-view-order"
            />
          </View>
        </Alert>
      ) : null}

      {failure ? <Alert tone="danger">{failure.message}</Alert> : null}

      {/* 3 — what is on the table? */}
      {current ? (
        <QuotationCard
          version={current}
          rfq={item}
          publishedTerms={thread.publishedTerms}
          counterparty={thread.counterparty}
          eyebrow={live ? 'Current quotation' : 'Last quotation'}
        >
          {live ? (
            actions
          ) : thread.order ? (
            <Button
              title={`View order ${thread.order.orderNumber}`}
              onPress={() => router.push(`/b2b/order/${thread.order?.id}`)}
              testID="rfq-outcome-order"
            />
          ) : (
            <AppText variant="small" color={colors.inkSoft}>
              {thread.progress.message}
            </AppText>
          )}
        </QuotationCard>
      ) : (
        <Card testID="rfq-next-step">
          <Overline color={colors.trade}>What happens next</Overline>
          <AppText variant="heading" accessibilityRole="header">
            {item.isTerminal
              ? 'This request is closed'
              : thread.progress.attention === 'REQUIRED'
                ? thread.progress.label
                : 'Waiting for the supplier'}
          </AppText>
          <AppText variant="small" color={colors.inkSoft} style={{ marginTop: spacing.sm }}>
            {item.isTerminal
              ? thread.progress.message
              : item.status === 'DRAFT'
                ? thread.progress.message
                : thread.progress.attention === 'REQUIRED'
                  ? `${thread.progress.message} Your answer goes under the question in the negotiation.`
                  : 'The supplier will reply with a quotation here. You will be notified as soon as they do.'}
          </AppText>

          {item.status === 'DRAFT' ? (
            <>
              <Divider />
              <Button
                title="Send to suppliers"
                onPress={() => submit.mutate(item.id)}
                loading={submit.isPending}
                disabled={busy}
                testID="submit-rfq"
              />
            </>
          ) : null}

          {/* Not over, and no offer on the table — the website's rule, and the server re-checks. */}
          {canWithdraw ? (
            <>
              <Divider />
              <Button
                title="Withdraw request"
                variant="secondary"
                onPress={() => setDialog('withdraw')}
                disabled={busy}
                testID="withdraw-rfq"
              />
            </>
          ) : null}
        </Card>
      )}

      {/* An offer that has gone, on a request still open: it may still be withdrawn. */}
      {current && canWithdraw ? (
        <Button
          title="Withdraw request"
          variant="secondary"
          onPress={() => setDialog('withdraw')}
          disabled={busy}
          testID="withdraw-rfq"
        />
      ) : null}

      {thread.quotations.length > 0 ? (
        <Button
          title="Compare quotations"
          variant="ghost"
          onPress={() => router.push(`/b2b/rfq/compare/${item.id}` as never)}
          testID="rfq-compare"
        />
      ) : null}

      {/* 4 — how did we get here? */}
      <RfqTimeline
        events={thread.events}
        rfq={item}
        renderAfter={(event) =>
          event.kind === 'QUESTION' &&
          event.actor === 'SUPPLIER' &&
          !event.answered &&
          !item.isTerminal &&
          event.clarificationId ? (
            <AnswerForm rfqId={item.id} clarificationId={event.clarificationId} />
          ) : null
        }
      />

      {/* 5 — anything to say? */}
      {conversationId ? <ConversationPanel conversationId={conversationId} /> : null}
    </ScrollView>
  );
}

/** The buyer's answer, under the supplier's question. */
function AnswerForm({ rfqId, clarificationId }: { rfqId: string; clarificationId: string }) {
  const answer = useAnswerClarification();
  const [text, setText] = useState('');

  const send = () => {
    const value = text.trim();
    if (!value || answer.isPending) return;
    answer.mutate({ rfqId, clarificationId, answer: value }, { onSuccess: () => setText('') });
  };

  return (
    <View style={{ marginTop: spacing.md }}>
      <ContactDetailsNotice testID={`clarification-contact-warning-${clarificationId}`} />
      <Input
        label="Your answer"
        value={text}
        onChangeText={setText}
        multiline
        maxLength={2000}
        error={answer.isError ? answer.error.message : undefined}
        testID={`clarification-answer-${clarificationId}`}
      />
      {answer.isError ? <ContactDetailsErrors error={answer.error} /> : null}
      <Button
        title="Send answer"
        size="sm"
        fullWidth={false}
        onPress={send}
        loading={answer.isPending}
        disabled={!text.trim() || answer.isPending}
        testID={`clarification-send-${clarificationId}`}
      />
    </View>
  );
}
