import React, { useState } from 'react';
import { View } from 'react-native';
import { Image } from 'expo-image';
import type { UseMutationResult } from '@tanstack/react-query';
import { Alert, AppText, Badge, Button, Card, Divider, Input, Row, colors, radius, spacing } from '../../ui';
import { LineThumb } from '../customer/LineBits';
import {
  LIMITS,
  REPLACEMENT_COPY,
  actionLabel,
  actorLabel,
  isConcurrentChange,
  istDate,
  istDateTime,
  notAllowedMessage,
  replacementReasonLabel,
  replacementStatusLabel,
  replacementStatusTone,
  serverFieldError,
  validateStatusChange,
  windowUntilText,
} from '../../features/replacements/replacementDisplay';
import type { Replacement, StatusChangeInput } from '../../features/replacements/useReplacements';

/**
 * ==========================================================================
 *  ONE REPLACEMENT REQUEST — the pieces every audience's screen is built of
 * ==========================================================================
 *
 * The customer, the seller and the administrator read the same request: the
 * same summary, the same photos, the same history. Only the actions differ,
 * and those are the server's `allowedTransitions` for whoever is asking.
 */

export function ReplacementStatusBadge({ status, testID }: { status: string; testID?: string }) {
  return <Badge label={replacementStatusLabel(status)} tone={replacementStatusTone(status)} testID={testID} />;
}

function Line({ label, value, testID }: { label: string; value: React.ReactNode; testID?: string }) {
  return (
    <View style={{ gap: 2 }}>
      <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }}>
        {label}
      </AppText>
      {typeof value === 'string' || typeof value === 'number' ? (
        <AppText variant="small" testID={testID}>
          {String(value)}
        </AppText>
      ) : (
        value
      )}
    </View>
  );
}

/** What was asked for, about which line of which order, and the window it was asked in. */
export function ReplacementSummary({
  replacement,
  orderAction,
}: {
  replacement: Replacement;
  /** A button to the order, where the audience has a screen for it. */
  orderAction?: React.ReactNode;
}) {
  return (
    <Card style={{ gap: spacing.md }} testID="replacement-summary">
      <View style={{ gap: spacing.xs }}>
        <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
          <AppText variant="heading" accessibilityRole="header" testID="replacement-number">
            {replacement.requestNumber}
          </AppText>
          <ReplacementStatusBadge status={replacement.status} testID="replacement-status" />
        </Row>
        <AppText variant="caption" color={colors.muted}>
          Sent {istDateTime(replacement.createdAt) ?? ''}
        </AppText>
      </View>

      {replacement.status === 'REJECTED' && replacement.rejectionReason ? (
        <Alert tone="danger" title="Reason for rejecting" testID="replacement-rejection">
          {replacement.rejectionReason}
        </Alert>
      ) : null}

      <Row gap={spacing.md} align="flex-start">
        <LineThumb uri={replacement.product.image} size={56} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <AppText variant="smallStrong" testID="replacement-product">
            {replacement.product.name ?? 'Item'}
          </AppText>
          {replacement.product.sku ? (
            <AppText variant="caption" color={colors.muted}>
              SKU {replacement.product.sku}
            </AppText>
          ) : null}
        </View>
      </Row>

      <Line label="Order" value={replacement.orderNumber} testID="replacement-order-number" />
      {orderAction}
      <Line label="Quantity" value={replacement.quantity} testID="replacement-quantity-value" />
      <Line label="Reason" value={replacementReasonLabel(replacement.reason)} testID="replacement-reason-value" />
      <Line label="Description" value={replacement.description} testID="replacement-description-value" />
      <Line
        label="Replacement window"
        value={`Delivered ${istDate(replacement.deliveredAt) ?? '—'} · requests accepted until ${istDate(replacement.windowEndsAt) ?? '—'}`}
        testID="replacement-window"
      />
    </Card>
  );
}

/**
 * The customer's photos. A link lasts five minutes and comes only with a
 * single request's read; one that could not be signed is said, not hidden.
 */
export function ReplacementPhotos({ evidence }: { evidence: Replacement['evidence'] }) {
  if (evidence.length === 0) return null;
  return (
    <Card style={{ gap: spacing.sm }} testID="replacement-photos">
      <AppText variant="heading" accessibilityRole="header">
        Photos
      </AppText>
      <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
        {evidence.map((photo, index) =>
          photo.url ? (
            <Image
              key={photo.publicId}
              source={{ uri: photo.url }}
              accessibilityLabel={`Photo ${index + 1}`}
              style={{ width: 96, height: 96, borderRadius: radius.md, backgroundColor: colors.surfaceMuted }}
              contentFit="cover"
              testID={`replacement-photo-${index}`}
            />
          ) : (
            <View
              key={photo.publicId}
              style={{
                width: 96,
                height: 96,
                borderRadius: radius.md,
                backgroundColor: colors.surfaceMuted,
                alignItems: 'center',
                justifyContent: 'center',
                padding: spacing.xs,
              }}
              testID={`replacement-photo-${index}`}
            >
              <AppText variant="caption" color={colors.muted} style={{ textAlign: 'center' }}>
                Photo {index + 1} cannot be shown right now
              </AppText>
            </View>
          ),
        )}
      </Row>
    </Card>
  );
}

/** Every change, oldest first, with who made it and what they said. */
export function ReplacementHistory({
  history,
  viewer,
}: {
  history: Replacement['history'];
  /** Whose screen this is: their own changes read "You". */
  viewer: 'customer' | 'vendor' | 'admin';
}) {
  return (
    <Card style={{ gap: spacing.sm }} testID="replacement-history">
      <AppText variant="heading" accessibilityRole="header">
        History
      </AppText>
      <Divider />
      {history.map((entry, index) => (
        <View key={`${entry.status}-${entry.at}-${index}`} style={{ gap: 2 }} testID={`replacement-history-${index}`}>
          <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
            <ReplacementStatusBadge status={entry.status} />
            <AppText variant="caption" color={colors.muted}>
              {actorLabel(entry.byType, viewer)} · {istDateTime(entry.at) ?? ''}
            </AppText>
          </Row>
          {entry.reason ? (
            <AppText variant="small" color={colors.inkSoft}>
              Reason: {entry.reason}
            </AppText>
          ) : null}
          {entry.note ? (
            <AppText variant="small" color={colors.inkSoft}>
              Note: {entry.note}
            </AppText>
          ) : null}
        </View>
      ))}
    </Card>
  );
}

/* ========================================================================== *
 * Actions — the seller's and the administrator's
 * ========================================================================== */

/**
 * The buttons are the server's `allowedTransitions` and nothing else.
 *
 * A move is chosen, then confirmed: Reject asks for its reason, and for an
 * administrator every move is an override and asks for a note. When somebody
 * else changed the request first, the server refuses (409
 * REPLACEMENT_CHANGED_CONCURRENTLY); that is said, and the request is read
 * again so the buttons are the ones that now apply.
 */
export function ReplacementActions({
  replacement,
  mutation,
  refetch,
  noteRequired,
}: {
  replacement: Replacement;
  mutation: UseMutationResult<{ replacement: Replacement }, Error, StatusChangeInput>;
  refetch: () => unknown;
  /** The administrator's rule: a note on every change. */
  noteRequired: boolean;
}) {
  const [pending, setPending] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [checked, setChecked] = useState<Partial<Record<'reason' | 'note', string>>>({});
  const [notice, setNotice] = useState<'concurrent' | 'done' | null>(null);
  const [doneLabel, setDoneLabel] = useState('');

  const allowed = replacement.allowedTransitions ?? [];
  const serverError = mutation.error;
  const concurrent = notice === 'concurrent';

  const choose = (status: string) => {
    mutation.reset();
    setNotice(null);
    setChecked({});
    setPending(status);
  };

  const close = () => {
    mutation.reset();
    setPending(null);
    setReason('');
    setNote('');
    setChecked({});
  };

  const confirm = () => {
    if (!pending || mutation.isPending) return;
    const problems = validateStatusChange({ status: pending, reason, note, noteRequired });
    setChecked(problems);
    if (Object.keys(problems).length > 0) return;

    const target = pending;
    mutation.mutate(
      { id: replacement.id, status: target, reason, note },
      {
        onSuccess: () => {
          close();
          setDoneLabel(replacementStatusLabel(target));
          setNotice('done');
        },
        onError: (error) => {
          if (isConcurrentChange(error)) {
            setPending(null);
            setNotice('concurrent');
            void refetch();
          } else if ((error as { code?: string }).code === 'REPLACEMENT_TRANSITION_NOT_ALLOWED') {
            void refetch();
          }
        },
      },
    );
  };

  const reasonError = checked.reason ?? serverFieldError(serverError, 'reason');
  const noteError = checked.note ?? serverFieldError(serverError, 'note');
  const otherError =
    serverError && !concurrent && !serverFieldError(serverError, 'reason') && !serverFieldError(serverError, 'note')
      ? serverError.message
      : null;

  return (
    <Card style={{ gap: spacing.sm }} testID="replacement-actions">
      <AppText variant="heading" accessibilityRole="header">
        Update this request
      </AppText>

      {concurrent ? (
        <Alert tone="warning" testID="replacement-concurrent">
          {REPLACEMENT_COPY.concurrent}
        </Alert>
      ) : null}

      {notice === 'done' ? (
        <Alert tone="success" testID="replacement-action-done">
          {`Status changed to ${doneLabel}.`}
        </Alert>
      ) : null}

      {allowed.length === 0 ? (
        <AppText variant="small" color={colors.muted} testID="replacement-no-actions">
          No actions are available from this status.
        </AppText>
      ) : null}

      {noteRequired && allowed.length > 0 ? (
        <AppText variant="caption" color={colors.muted}>
          Status changes here are an override and always need a note.
        </AppText>
      ) : null}

      {pending === null
        ? allowed.map((status) => (
            <Button
              key={status}
              title={actionLabel(status)}
              variant={status === 'REJECTED' ? 'danger' : 'secondary'}
              onPress={() => choose(status)}
              testID={`replacement-action-${status}`}
            />
          ))
        : null}

      {pending !== null ? (
        <View style={{ gap: spacing.sm }} testID="replacement-confirm-panel">
          <AppText variant="bodyStrong">{`Change status to “${replacementStatusLabel(pending)}”`}</AppText>
          {pending === 'REJECTED' ? (
            <Input
              label="Reason for rejecting"
              value={reason}
              onChangeText={setReason}
              multiline
              maxLength={LIMITS.rejectReasonMax}
              hint="Required. The customer sees it."
              error={reasonError}
              testID="replacement-reject-reason"
            />
          ) : null}
          <Input
            label={noteRequired ? 'Override note' : 'Note to the customer (optional)'}
            value={note}
            onChangeText={setNote}
            multiline
            maxLength={LIMITS.noteMax}
            hint={
              noteRequired
                ? `Required. At least ${LIMITS.adminNoteMin} characters. Shown to the customer and the seller.`
                : 'For example, how and when the product will be collected.'
            }
            error={noteError}
            testID="replacement-note"
          />
          {otherError ? (
            <Alert tone="danger" testID="replacement-action-error">
              {otherError}
            </Alert>
          ) : null}
          <Button
            title="Confirm"
            variant={pending === 'REJECTED' ? 'danger' : 'primary'}
            onPress={confirm}
            loading={mutation.isPending}
            testID="replacement-confirm"
          />
          <Button
            title="Cancel"
            variant="ghost"
            onPress={close}
            disabled={mutation.isPending}
            testID="replacement-action-cancel"
          />
        </View>
      ) : null}
    </Card>
  );
}

/* ========================================================================== *
 * On the customer's order — one line's replacement, and the order's reason
 * ========================================================================== */

/**
 * Under one line of a retail order: "Request replacement" while the server
 * says the line may be asked for (with the deadline), or the status of the
 * request it already has, linked to it. Nothing otherwise.
 */
export function OrderLineReplacement({
  entry,
  windowEndsAt,
  onRequest,
  onOpen,
}: {
  entry: { itemId: string; canRequest: boolean; requestId: string | null; status: string | null } | undefined;
  windowEndsAt: string | null;
  onRequest: (itemId: string) => void;
  onOpen: (requestId: string) => void;
}) {
  if (!entry) return null;

  if (entry.requestId) {
    const requestId = entry.requestId;
    return (
      <Row gap={spacing.sm} style={{ flexWrap: 'wrap', marginTop: spacing.xs }}>
        <ReplacementStatusBadge status={entry.status ?? ''} testID={`replacement-line-status-${entry.itemId}`} />
        <Button
          title="View request"
          variant="ghost"
          size="sm"
          fullWidth={false}
          onPress={() => onOpen(requestId)}
          testID={`replacement-line-open-${entry.itemId}`}
        />
      </Row>
    );
  }

  if (!entry.canRequest) return null;

  const until = windowUntilText(windowEndsAt);
  return (
    <View style={{ gap: spacing.xs, marginTop: spacing.xs, alignItems: 'flex-start' }}>
      <Button
        title={REPLACEMENT_COPY.requestButton}
        variant="secondary"
        size="sm"
        fullWidth={false}
        onPress={() => onRequest(entry.itemId)}
        testID={`request-replacement-${entry.itemId}`}
      />
      {until ? (
        <AppText variant="caption" color={colors.muted} testID={`replacement-window-${entry.itemId}`}>
          {until}
        </AppText>
      ) : null}
    </View>
  );
}

/** Why no line of this order can be put up for replacement, in the server's words. */
export function OrderReplacementNote({ reason }: { reason: string | null }) {
  const message = notAllowedMessage(reason);
  if (!message) return null;
  return (
    <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.md }} testID="replacement-not-allowed">
      {message}
    </AppText>
  );
}
