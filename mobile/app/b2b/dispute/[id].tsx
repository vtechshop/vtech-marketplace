import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useDispute, useRespondToDispute, useWithdrawDispute } from '../../../src/features/b2b/useB2B';
import { REASON_LABELS, dateTime, disputeTone, statusLabel } from '../../../src/features/b2b/display';
import { Overline, fieldError } from '../../../src/components/b2b/bits';
import { formatMoney } from '../../../src/lib/money';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Divider,
  ErrorState,
  Input,
  Loading,
  Row,
  colors,
  radius,
  spacing,
} from '../../../src/ui';

/**
 * ==========================================================================
 *  ONE DISPUTE
 * ==========================================================================
 *
 * The case, as the buyer sees it — the phone's `/b2b/disputes/:id`. Buyer and
 * supplier see the same case: a dispute one side can read differently from the
 * other is not a process, it is two arguments.
 *
 * WORDS ONLY. The server accepts no evidence file on a dispute or on a
 * response — there is no evidence upload route, and `respondToDisputeSchema`
 * refuses any. Evidence already on the case shows its filename and who added
 * it, never a link, exactly as on the website: the files are stored privately.
 *
 * Whether the case can still be answered or withdrawn is `isLive`, which the
 * server works out. The buyer sends a response; a proposed resolution is the
 * supplier's field, so there is none here.
 */
export default function BuyerDisputeDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();

  const query = useDispute(id);
  const respond = useRespondToDispute();
  const withdraw = useWithdrawDispute();

  const [body, setBody] = useState('');
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);

  if (query.isPending) return <Loading label="Loading the dispute…" />;

  if (query.isError) {
    const error = query.error;
    return (
      <ErrorState
        title="Could not load this dispute"
        message={error.status === 404 ? 'This dispute does not exist, or it is not yours.' : error.message}
        onRetry={error.isRetryable ? () => void query.refetch() : undefined}
      />
    );
  }

  const { dispute } = query.data;

  const send = () => {
    const text = body.trim();
    if (!text || respond.isPending) return;

    // Cleared BEFORE the request so a second tap cannot resend the same text;
    // put back if it fails, rather than losing what they typed.
    setBody('');
    respond.mutate({ disputeId: dispute.id, body: text }, { onError: () => setBody(text) });
  };

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <Stack.Screen options={{ title: dispute.disputeNumber }} />

      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xxxl }}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={query.isRefetching}
            onRefresh={() => void query.refetch()}
            tintColor={colors.primary}
          />
        }
        testID="dispute-detail"
      >
        <Card>
          <AppText variant="title" accessibilityRole="header">
            {dispute.disputeNumber}
          </AppText>
          <AppText variant="caption" color={colors.muted}>
            Raised {dateTime(dispute.openedAt)}
          </AppText>

          <Row gap={spacing.xs} style={{ flexWrap: 'wrap', marginVertical: spacing.md }}>
            <Badge label={statusLabel(dispute.status)} tone={disputeTone(dispute.status)} testID="dispute-status" />
            <Badge label={REASON_LABELS[dispute.reason] ?? statusLabel(dispute.reason)} />
            {dispute.claimedAmount != null ? (
              <Badge label={`${formatMoney(dispute.claimedAmount)} claimed`} tone="warning" />
            ) : null}
          </Row>

          <AppText variant="small">{dispute.description}</AppText>

          <View style={{ marginTop: spacing.md }}>
            <Button
              title="Open the order"
              variant="secondary"
              size="sm"
              fullWidth={false}
              onPress={() => router.push(`/b2b/order/${dispute.orderId}`)}
              testID="dispute-open-order"
            />
          </View>

          {dispute.evidence.length > 0 ? (
            <>
              <Divider />
              <Overline>Evidence</Overline>
              {dispute.evidence.map((item) => (
                <AppText key={item.id} variant="small" style={{ marginTop: spacing.xs }}>
                  {item.filename ?? 'Attachment'}
                  <AppText variant="caption" color={colors.muted}>
                    {' '}
                    · added by the {item.addedByType.toLowerCase()}
                  </AppText>
                </AppText>
              ))}
            </>
          ) : null}

          {dispute.resolution ? (
            <View style={{ marginTop: spacing.md }}>
              <Alert
                tone={dispute.resolution.outcome === 'SELLER_FAVOURED' ? 'info' : 'success'}
                testID="dispute-resolution"
              >
                <AppText variant="small" color={colors.inkSoft}>
                  {statusLabel(dispute.resolution.outcome)}
                  {dispute.resolution.refundAmount
                    ? ` · ${formatMoney(dispute.resolution.refundAmount)} refunded`
                    : ''}
                </AppText>
                {dispute.resolution.note ? (
                  <AppText variant="small" color={colors.inkSoft}>
                    {dispute.resolution.note}
                  </AppText>
                ) : null}
              </Alert>
            </View>
          ) : null}
        </Card>

        <Card testID="dispute-correspondence">
          <AppText variant="heading" accessibilityRole="header">
            Correspondence
          </AppText>
          <AppText variant="caption" color={colors.muted}>
            Every message is kept. Nothing can be edited.
          </AppText>
          <Divider />

          {dispute.responses.length === 0 ? (
            <AppText variant="small" color={colors.muted}>
              The supplier has not responded yet.
            </AppText>
          ) : null}

          <View style={{ gap: spacing.sm }}>
            {dispute.responses.map((response) => {
              const mine = response.authorType === 'BUYER';
              return (
                <View
                  key={response.id}
                  testID={`dispute-response-${response.id}`}
                  style={[styles.response, mine ? styles.mine : styles.theirs]}
                >
                  <AppText variant="small" color={mine ? colors.primaryDeep : colors.ink}>
                    {response.body}
                  </AppText>
                  {response.proposedResolution ? (
                    <AppText variant="caption" color={colors.inkSoft} style={styles.proposal}>
                      Proposed: {response.proposedResolution}
                    </AppText>
                  ) : null}
                  <AppText variant="caption" color={colors.muted}>
                    {response.authorType.toLowerCase()} · {dateTime(response.at)}
                  </AppText>
                </View>
              );
            })}
          </View>

          {respond.isError && !fieldError(respond.error, 'body') ? (
            <View style={{ marginTop: spacing.md }}>
              <Alert tone="danger">{respond.error.message}</Alert>
            </View>
          ) : null}
          {withdraw.isError ? (
            <View style={{ marginTop: spacing.md }}>
              <Alert tone="danger">{withdraw.error.message}</Alert>
            </View>
          ) : null}

          {/* Offered only while the server says the case is still live. */}
          {dispute.isLive ? (
            <>
              <Divider />
              <Input
                label="Your response"
                value={body}
                onChangeText={setBody}
                multiline
                maxLength={4000}
                error={fieldError(respond.error, 'body')}
                testID="dispute-response-input"
              />
              <View style={{ gap: spacing.sm }}>
                <Button
                  title="Send"
                  onPress={send}
                  loading={respond.isPending}
                  disabled={!body.trim() || withdraw.isPending}
                  testID="dispute-response-send"
                />
                <Button
                  title="Withdraw the dispute"
                  variant="secondary"
                  onPress={() => setConfirmWithdraw(true)}
                  loading={withdraw.isPending}
                  disabled={respond.isPending}
                  testID="dispute-withdraw"
                />
              </View>
            </>
          ) : null}
        </Card>
      </ScrollView>

      {/* The website withdraws on one click; the phone asks first, because it closes the case. */}
      <ConfirmDialog
        open={confirmWithdraw}
        title="Withdraw the dispute?"
        message="This closes the case and the order goes back to where it stood. A dispute cannot be raised on this order again."
        confirmLabel="Withdraw the dispute"
        cancelLabel="Keep it open"
        destructive
        loading={withdraw.isPending}
        onCancel={() => setConfirmWithdraw(false)}
        onConfirm={() =>
          withdraw.mutate({ disputeId: dispute.id }, { onSettled: () => setConfirmWithdraw(false) })
        }
        testID="dispute-withdraw-dialog"
      />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  response: {
    maxWidth: '92%',
    borderRadius: radius.lg,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    gap: 2,
  },
  mine: { alignSelf: 'flex-end', backgroundColor: colors.brandSurface },
  theirs: { alignSelf: 'flex-start', backgroundColor: colors.surfaceMuted },
  proposal: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: spacing.xs, marginTop: spacing.xs },
});
