import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import {
  DISPUTE_REASON_LABELS,
  DISPUTE_STATUS_TONES,
  useRespondToDispute,
  useSellerDispute,
} from '../../../src/features/vendor/sellerDisputes';
import { dateTime, errorLines, fieldError } from '../../../src/features/vendor/sellerFormat';
import { formatMoney } from '../../../src/lib/money';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  Divider,
  ErrorState,
  Input,
  Loading,
  Row,
  colors,
  humanise,
  radius,
  spacing,
} from '../../../src/ui';
import { ApiError } from '../../../src/api/client';

/**
 * ==========================================================================
 *  ONE DISPUTE, SUPPLIER SIDE — `features/b2b/DisputeThread.jsx`
 * ==========================================================================
 *
 * The buyer and the supplier see the same case: a dispute one side can read
 * differently from the other is not a process, it is two arguments.
 *
 * The seller's part is to answer — a reply, and optionally a proposed
 * resolution that binds nobody until agreed. Every reply is kept and none can
 * be edited. The seller cannot withdraw or decide a dispute; the server has no
 * route for either.
 *
 * EVIDENCE IS A FILENAME, NEVER A FILE. The server accepts no evidence on a
 * reply and has no upload route for one, so nothing can be attached here, as
 * nothing can on the website. What a case already carries is listed by name.
 */
export default function VendorDisputeDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();

  const query = useSellerDispute(id);
  const respond = useRespondToDispute();

  const [body, setBody] = useState('');
  const [proposal, setProposal] = useState('');

  // Only a pull shows the spinner: a background re-read must not flash it.
  const [refreshing, setRefreshing] = useState(false);
  const refresh = () => {
    setRefreshing(true);
    void query.refetch().finally(() => setRefreshing(false));
  };

  if (query.isPending) {
    return (
      <>
        <Stack.Screen options={{ title: 'Dispute' }} />
        <Loading label="Loading the dispute…" />
      </>
    );
  }

  if (query.isError) {
    const error = query.error as ApiError;
    return (
      <>
        <Stack.Screen options={{ title: 'Dispute' }} />
        <ErrorState
          title="Could not load this dispute"
          message={error.status === 404 ? 'This dispute does not exist, or it is not yours.' : error.message}
          onRetry={error.isRetryable ? () => void query.refetch() : undefined}
          testID="vendor-dispute-error"
        />
      </>
    );
  }

  const { dispute } = query.data;
  const sendError = respond.error as ApiError | null;

  const submit = () => {
    const text = body.trim();
    if (!text || respond.isPending || !id) return;

    // Cleared before the request so a second tap cannot resend the same text.
    const proposedResolution = proposal.trim();
    setBody('');
    setProposal('');

    respond.mutate(
      { disputeId: id, body: text, ...(proposedResolution ? { proposedResolution } : {}) },
      {
        // Put both back rather than losing what was typed.
        onError: () => {
          setBody(text);
          setProposal(proposedResolution);
        },
      },
    );
  };

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <Stack.Screen options={{ title: dispute.disputeNumber }} />

      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
      >
        <Card style={{ gap: spacing.md }}>
          <View>
            <AppText variant="heading" accessibilityRole="header" testID="vendor-dispute-number">
              {dispute.disputeNumber}
            </AppText>
            <AppText variant="caption" color={colors.muted}>
              Raised {dateTime(dispute.openedAt)}
            </AppText>
          </View>

          <Row gap={spacing.xs} style={{ flexWrap: 'wrap' }}>
            <Badge
              label={dispute.status}
              tone={DISPUTE_STATUS_TONES[dispute.status] ?? 'neutral'}
              testID="vendor-dispute-status"
            />
            <Badge label={DISPUTE_REASON_LABELS[dispute.reason] ?? dispute.reason} />
            {dispute.claimedAmount != null ? (
              <Badge label={`${formatMoney(dispute.claimedAmount)} claimed`} tone="warning" />
            ) : null}
          </Row>

          <AppText variant="small">{dispute.description}</AppText>

          <Button
            title="Open the order"
            variant="secondary"
            size="sm"
            fullWidth={false}
            onPress={() => router.push(`/vendor/order/${dispute.orderId}`)}
            testID="vendor-dispute-open-order"
          />

          {dispute.evidence.length > 0 ? (
            <View>
              <Divider />
              <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }}>
                Evidence
              </AppText>
              {dispute.evidence.map((item) => (
                <AppText key={item.id} variant="small" style={{ marginTop: spacing.xs }}>
                  {item.filename ?? 'Attachment'}{' '}
                  <AppText variant="caption" color={colors.muted}>
                    · added by the {item.addedByType.toLowerCase()}
                  </AppText>
                </AppText>
              ))}
            </View>
          ) : null}

          {dispute.resolution ? (
            <Alert tone={dispute.resolution.outcome === 'SELLER_FAVOURED' ? 'info' : 'success'}>
              <AppText variant="smallStrong" color={colors.inkSoft}>
                {humanise(dispute.resolution.outcome)}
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
          ) : null}
        </Card>

        <Card style={{ gap: spacing.md }}>
          <View>
            <AppText variant="heading" accessibilityRole="header">
              Correspondence
            </AppText>
            <AppText variant="caption" color={colors.muted}>
              Every message is kept. Nothing can be edited.
            </AppText>
          </View>

          {dispute.responses.length === 0 ? (
            <AppText variant="small" color={colors.muted}>
              No response from you yet.
            </AppText>
          ) : null}

          {dispute.responses.map((response) => {
            const mine = response.authorType === 'SELLER';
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
                <AppText variant="caption" color={colors.muted} style={{ marginTop: 2 }}>
                  {response.authorType.toLowerCase()} · {dateTime(response.at)}
                </AppText>
              </View>
            );
          })}

          {sendError ? (
            <Alert tone="danger" testID="dispute-response-error">
              {errorLines(sendError, ['body', 'proposedResolution']).join('\n')}
            </Alert>
          ) : null}

          {dispute.isLive ? (
            <View>
              <Divider />
              <Input
                label="Your response"
                value={body}
                onChangeText={setBody}
                multiline
                maxLength={4000}
                error={fieldError(sendError, 'body')}
                testID="dispute-response-body"
              />
              <Input
                label="Proposed resolution"
                value={proposal}
                onChangeText={setProposal}
                multiline
                maxLength={1000}
                hint="Optional. A replacement, a credit note, a partial refund — it binds nobody until agreed."
                error={fieldError(sendError, 'proposedResolution')}
                testID="dispute-response-proposal"
              />
              <Button
                title="Send"
                onPress={submit}
                disabled={!body.trim()}
                loading={respond.isPending}
                testID="dispute-response-send"
              />
            </View>
          ) : null}
        </Card>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  response: {
    maxWidth: '90%',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
  },
  mine: { alignSelf: 'flex-end', backgroundColor: colors.brandSurface },
  theirs: { alignSelf: 'flex-start', backgroundColor: colors.surfaceMuted },
  proposal: {
    marginTop: spacing.xs,
    paddingTop: spacing.xs,
    borderTopWidth: 1,
    borderColor: colors.border,
  },
});
