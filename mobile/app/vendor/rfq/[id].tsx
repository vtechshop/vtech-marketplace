import React, { useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import {
  sellerRfqKeys,
  requestTitle,
  useAcceptCounter,
  useAskClarification,
  useCreateQuotation,
  useDeclineQuotation,
  useRejectRfq,
  useReviseQuotation,
  useSellerRfq,
  useSubmitQuotation,
  useWithdrawQuotation,
} from '../../../src/features/vendor/sellerQuotations';
import { relativeTime, shortDate } from '../../../src/features/vendor/sellerFormat';
import {
  RfqAttentionBanner,
  RfqNextStepPanel,
  RfqQuotationCard,
  RfqStageBadge,
  RfqThumb,
  RfqTimeline,
} from '../../../src/components/vendor/RfqThread';
import {
  RfqQuestionForm,
  RfqQuoteForm,
  RfqReasonForm,
  type QuoteSeed,
} from '../../../src/components/vendor/RfqComposer';
import { RfqConversation } from '../../../src/components/vendor/RfqConversation';
import { useQueryClient } from '@tanstack/react-query';
import { formatMoney } from '../../../src/lib/money';
import {
  Alert,
  AppText,
  Button,
  ConfirmDialog,
  ErrorState,
  Loading,
  Row,
  colors,
  spacing,
  KeyboardScreen,
} from '../../../src/ui';
import { ApiError } from '../../../src/api/client';

/**
 * ==========================================================================
 *  ONE REQUEST, SUPPLIER SIDE — `pages/vendor/VendorRfqDetail.jsx`
 * ==========================================================================
 *
 * Read it, quote it and negotiate it on one screen: the request, where it
 * stands, the terms on the table with the move that is the supplier's to make,
 * every move so far, and the conversation.
 *
 * What that move is depends on where the request stands:
 *
 *   New or under review   Send quotation · Ask for clarification · Reject request
 *   Counter-offer in      Accept · Counter offer · Reject
 *   Quote with the buyer  Revise (unless final) · Decline to continue
 *   Draft not sent        Send to buyer · Discard draft
 *
 * Which of those is OFFERED follows the same reading of the thread the website
 * makes. Whether it is ALLOWED is the server's decision on the request itself —
 * a counter to a final offer, a revision after the buyer has accepted — and its
 * refusal is shown in its own words. Nothing here is a second state machine.
 *
 * Accepting a counter-offer makes the buyer's terms the supplier's final offer;
 * the buyer then accepts it, which is what creates the order — against the
 * buyer's delivery address, which only the buyer can choose.
 */

/** Quotation states in which it is on the table (`Quotation.LIVE`), and those it has ended in. */
const LIVE = ['SUBMITTED', 'VIEWED', 'NEGOTIATING', 'REVISED'];
const ENDED = ['WITHDRAWN', 'EXPIRED', 'REJECTED'];

type Dialog =
  | 'create'
  | 'counter'
  | 'revise'
  | 'ask'
  | 'reject-request'
  | 'decline'
  | 'discard'
  | 'accept-counter'
  | null;

export default function VendorRfqDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const query = useSellerRfq(id);

  const ask = useAskClarification();
  const rejectRequest = useRejectRfq();
  const create = useCreateQuotation();
  const submit = useSubmitQuotation();
  const revise = useReviseQuotation();
  const withdraw = useWithdrawQuotation();
  const acceptCounter = useAcceptCounter();
  const decline = useDeclineQuotation();

  const [dialog, setDialog] = useState<Dialog>(null);

  // Only a pull shows the spinner: a background re-read must not flash it.
  const [refreshing, setRefreshing] = useState(false);
  const refresh = () => {
    setRefreshing(true);
    void query.refetch().finally(() => setRefreshing(false));
    // The conversation is part of what is on this screen: it is read again with it.
    const conversation = query.data?.conversationId;
    if (conversation) void queryClient.invalidateQueries({ queryKey: sellerRfqKeys.messages(conversation) });
  };

  /** Open a form with a clean slate: a refusal from the last attempt is not this one's. */
  const open = (next: Exclude<Dialog, null>) => {
    [ask, rejectRequest, create, revise, withdraw, acceptCounter, decline].forEach((mutation) => mutation.reset());
    setDialog(next);
  };
  const close = () => setDialog(null);

  if (query.isPending) {
    return (
      <>
        <Stack.Screen options={{ title: 'Request' }} />
        <Loading label="Loading the request…" />
      </>
    );
  }

  if (query.isError) {
    const error = query.error as ApiError;
    return (
      <>
        <Stack.Screen options={{ title: 'Request' }} />
        <ErrorState
          title={error.status === 404 ? 'Request not found' : 'Could not load this request'}
          message={error.status === 404 ? 'This request does not exist, or it was not sent to you.' : error.message}
          onRetry={error.isRetryable ? () => void query.refetch() : undefined}
          testID="vendor-rfq-error"
        />
      </>
    );
  }

  const { rfq, thread, conversationId } = query.data;
  const primary = thread.quotations.find((entry) => entry.quotation.id === thread.primaryQuotationId) ?? null;
  const quotation = primary?.quotation ?? null;
  const versions = primary?.versions ?? [];
  const current = versions.length > 0 ? versions[versions.length - 1] : null;
  const lastOwn = [...versions].reverse().find((version) => version.authorType === 'SELLER') ?? null;

  const isOpen = !rfq.isTerminal;
  const live = Boolean(quotation && LIVE.includes(quotation.status));
  const draft = quotation?.status === 'DRAFT';
  const counterIn = live && current?.authorType === 'BUYER';
  const withBuyer = live && current?.authorType === 'SELLER';
  const canQuote = isOpen && (!quotation || ENDED.includes(quotation.status));
  const lapsed = thread.progress.key === 'QUOTE_LAPSED' && live;

  /** The request's own lines, as a first quotation starts from them — no price assumed. */
  const requestSeed: QuoteSeed = {
    lines: rfq.lines.map((line) => ({
      id: line.id,
      productId: line.productId,
      name: line.name,
      unit: line.moqUnit,
      quantity: line.quantity,
      unitPrice: null,
      targetUnitPrice: line.targetUnitPrice,
    })),
    terms: {},
    totals: {},
  };

  /** A counter or revision starts from what is on the table, with the supplier's own last terms. */
  const tableSeed: QuoteSeed | null = current
    ? {
        lines: current.lines,
        terms: {
          ...(lastOwn?.terms ?? {}),
          ...(Object.fromEntries(
            Object.entries(current.terms ?? {}).filter(([, value]) => value != null && value !== 0),
          ) as QuoteSeed['terms']),
        },
        totals: lastOwn?.totals ?? current.totals,
      }
    : null;

  /* ---------------------------------------------------------------------- *
   * The forms. Each takes the whole screen; see `RfqComposer`.
   * ---------------------------------------------------------------------- */

  if (dialog === 'create') {
    return (
      <RfqQuoteForm
        mode="create"
        seed={requestSeed}
        pending={create.isPending}
        error={create.error as ApiError | null}
        onCancel={close}
        onSubmit={(payload) => {
          // `final` belongs to a revision; a first quotation is sent without it.
          create.mutate(
            {
              rfqId: rfq.id,
              lines: payload.lines,
              terms: payload.terms,
              deliveryTotal: payload.deliveryTotal,
              message: payload.message,
            },
            { onSuccess: close },
          );
        }}
      />
    );
  }

  if ((dialog === 'counter' || dialog === 'revise') && tableSeed && quotation) {
    return (
      <RfqQuoteForm
        mode={dialog}
        seed={tableSeed}
        answering={current}
        pending={revise.isPending}
        error={revise.error as ApiError | null}
        onCancel={close}
        onSubmit={(payload) => revise.mutate({ quotationId: quotation.id, ...payload }, { onSuccess: close })}
      />
    );
  }

  if (dialog === 'ask') {
    return (
      <RfqQuestionForm
        pending={ask.isPending}
        error={ask.error as ApiError | null}
        onCancel={close}
        onSubmit={(question) => ask.mutate({ rfqId: rfq.id, question }, { onSuccess: close })}
      />
    );
  }

  if (dialog === 'reject-request') {
    return (
      <RfqReasonForm
        title="Reject this request?"
        description="The buyer will be told you will not be quoting. This cannot be undone."
        confirmLabel="Reject request"
        pending={rejectRequest.isPending}
        error={rejectRequest.error as ApiError | null}
        onCancel={close}
        onConfirm={(reason) => rejectRequest.mutate({ rfqId: rfq.id, reason }, { onSuccess: close })}
      />
    );
  }

  if (dialog === 'decline' && quotation) {
    return (
      <RfqReasonForm
        title={counterIn ? 'Reject the counter-offer?' : 'Decline to continue?'}
        description="This ends the negotiation: your quotation is withdrawn and the request is closed. The buyer is notified."
        confirmLabel={counterIn ? 'Reject and close' : 'Decline and close'}
        pending={decline.isPending}
        error={decline.error as ApiError | null}
        onCancel={close}
        onConfirm={(reason) => decline.mutate({ quotationId: quotation.id, reason }, { onSuccess: close })}
      />
    );
  }

  if (dialog === 'discard' && quotation) {
    return (
      <RfqReasonForm
        title="Discard this draft?"
        description="The draft is withdrawn without ever being sent. You can send a new quotation afterwards."
        confirmLabel="Discard draft"
        pending={withdraw.isPending}
        error={withdraw.error as ApiError | null}
        onCancel={close}
        onConfirm={(reason) => withdraw.mutate({ quotationId: quotation.id, reason }, { onSuccess: close })}
      />
    );
  }

  /* ---------------------------------------------------------------------- *
   * The request itself
   * ---------------------------------------------------------------------- */

  let actions: React.ReactNode = null;

  if (counterIn && quotation) {
    actions = (
      <>
        <Button title="Accept counter-offer" onPress={() => open('accept-counter')} testID="rfq-accept-counter" />
        {quotation.isFinal ? null : (
          <Button title="Counter offer" variant="secondary" onPress={() => open('counter')} testID="rfq-counter" />
        )}
        <Button title="Reject" variant="ghost" onPress={() => open('decline')} testID="rfq-decline" />
      </>
    );
  } else if (withBuyer && quotation) {
    actions = (
      <>
        {lapsed ? (
          <Button title="Send updated terms" onPress={() => open('revise')} testID="rfq-revise" />
        ) : (
          <AppText variant="small" color={colors.inkSoft}>
            {thread.progress.key === 'COUNTER_ACCEPTED'
              ? 'You agreed to the buyer’s price. The order is created when the buyer confirms it.'
              : 'Your quotation is with the buyer. You will be notified when they respond.'}
          </AppText>
        )}
        {!quotation.isFinal && !lapsed ? (
          <Button title="Revise quotation" variant="secondary" onPress={() => open('revise')} testID="rfq-revise" />
        ) : null}
        <Button title="Decline to continue" variant="ghost" onPress={() => open('decline')} testID="rfq-decline" />
      </>
    );
  } else if (draft && quotation) {
    actions = (
      <>
        <Button
          title="Send to buyer"
          loading={submit.isPending}
          onPress={() => submit.mutate({ quotationId: quotation.id })}
          testID="rfq-send-draft"
        />
        <Button
          title="Discard draft"
          variant="ghost"
          disabled={submit.isPending}
          onPress={() => open('discard')}
          testID="rfq-discard-draft"
        />
      </>
    );
  }

  const requestActions = canQuote ? (
    <>
      <Button title="Send quotation" onPress={() => open('create')} testID="rfq-send-quotation" />
      <Button title="Ask for clarification" variant="secondary" onPress={() => open('ask')} testID="rfq-ask" />
      <Button title="Reject request" variant="ghost" onPress={() => open('reject-request')} testID="rfq-reject-request" />
    </>
  ) : null;

  const order = thread.order;
  const first = rfq.lines[0];
  const submitError = submit.error as ApiError | null;
  const acceptError = acceptCounter.error as ApiError | null;

  const panel =
    current && (live || draft || rfq.isTerminal) ? (
      <RfqQuotationCard
        version={current}
        rfq={rfq}
        publishedTerms={thread.publishedTerms}
        eyebrow={draft ? 'Draft — not sent' : live ? 'Current quotation' : 'Last quotation'}
      >
        {actions ??
          (order ? (
            <Button
              title={`View order ${order.orderNumber}`}
              onPress={() => router.push(`/vendor/order/${order.id}`)}
              testID="rfq-view-order"
            />
          ) : (
            <AppText variant="small" color={colors.inkSoft}>
              {thread.progress.message}
            </AppText>
          ))}
      </RfqQuotationCard>
    ) : (
      <RfqNextStepPanel
        title={
          rfq.isTerminal
            ? 'This request is closed'
            : thread.progress.key === 'QUESTION_SENT'
              ? 'Waiting for the buyer’s answer'
              : 'Respond to this request'
        }
        actions={requestActions}
      >
        <AppText variant="small" color={colors.inkSoft}>
          {rfq.isTerminal
            ? thread.progress.message
            : 'Send a quotation with your price and terms, ask the buyer a question if you cannot price it yet, or reject the request.'}
        </AppText>
        {first?.targetUnitPrice != null && isOpen ? (
          <AppText variant="small" color={colors.inkSoft}>
            Buyer’s target:{' '}
            <AppText variant="smallStrong" style={{ fontVariant: ['tabular-nums'] }}>
              {formatMoney(first.targetUnitPrice)}
            </AppText>{' '}
            per unit
          </AppText>
        ) : null}
      </RfqNextStepPanel>
    );

  const single = current?.lines.length === 1;

  return (
    <KeyboardScreen
      style={{ flex: 1, backgroundColor: colors.background }}
    >
      <Stack.Screen options={{ title: `RFQ ${rfq.rfqNumber}` }} />

      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
      >
        <Row align="flex-start" gap={spacing.md}>
          <RfqThumb uri={first?.image} size={64} />
          <View style={{ flex: 1, gap: spacing.xs }}>
            <AppText variant="caption" color={colors.muted} testID="rfq-number">
              {rfq.rfqNumber}
            </AppText>
            <AppText variant="title" accessibilityRole="header">
              {requestTitle(rfq.lines)}
            </AppText>
            <AppText variant="caption" color={colors.muted}>
              {first?.sku ? `SKU ${first.sku} · ` : ''}From a business buyer · Created{' '}
              {shortDate(rfq.submittedAt ?? rfq.createdAt)} · Updated {relativeTime(rfq.updatedAt)}
            </AppText>
            <RfqStageBadge progress={thread.progress} />
          </View>
        </Row>

        <RfqAttentionBanner progress={thread.progress} />

        {submitError ? (
          <Alert tone="danger" testID="rfq-action-error">
            {submitError.message}
          </Alert>
        ) : null}

        {panel}

        <RfqTimeline events={thread.events} rfq={rfq} onOpenOrder={(orderId) => router.push(`/vendor/order/${orderId}`)} />

        {conversationId ? <RfqConversation conversationId={conversationId} /> : null}
      </ScrollView>

      {/*
        Agreeing to the buyer's price — and what that does, and does not, do.
        A refusal keeps the dialog open with the server's reason in it.
      */}
      <ConfirmDialog
        open={dialog === 'accept-counter' && Boolean(current)}
        title="Accept the counter-offer?"
        message={
          current
            ? `${
                acceptError ? `${acceptError.message}\n\n` : ''
              }${
                single
                  ? `You agree to ${formatMoney(current.lines[0].unitPrice)} per unit for ${current.lines[0].quantity} units`
                  : `You agree to the buyer’s prices on all ${current.lines.length} products`
              }, ${formatMoney(current.totals.grandTotal)} in total.\n\nIt is sent as your final offer. The buyer then confirms it with their delivery address, which creates the order.`
            : undefined
        }
        confirmLabel="Accept counter-offer"
        loading={acceptCounter.isPending}
        onCancel={close}
        onConfirm={() => {
          if (!quotation) return;
          acceptCounter.mutate({ quotationId: quotation.id }, { onSuccess: close });
        }}
        testID="rfq-accept-counter-dialog"
      />
    </KeyboardScreen>
  );
}
