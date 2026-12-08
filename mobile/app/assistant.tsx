import React, { useEffect, useRef, useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { ApiError } from '../src/api/client';
import { useAuth } from '../src/auth/AuthProvider';
import { formatMoney } from '../src/lib/money';
import { legal, whatsappUrl } from '../src/features/legal/config';
import { useAssistantConversation } from '../src/features/assistant/AssistantChatProvider';
import {
  QUESTION_LIMIT,
  useAssistantStatus,
  type AssistantMessage,
  type AssistantOrderCard,
  type AssistantProductCard,
} from '../src/features/assistant/useAssistant';
import { AppText, Button, KeyboardScreen, Loading, colors, fonts, humanise, radius, spacing, touchTarget } from '../src/ui';

/**
 * ==========================================================================
 *  ASK AI — `client/src/features/assistant/AssistantPanel.jsx`
 * ==========================================================================
 *
 * The website's panel as a screen: the conversation, the questions to start
 * with, and the box to ask in. A reply can carry the products and orders it is
 * about, as cards that open them. Every answer is marked as the AI's, and a
 * person is always offered — WhatsApp and email, from the operator's published
 * details — because an AI's answer can be wrong.
 *
 * The conversation lives above the screens (`AssistantChatProvider`), so
 * closing this and opening it again finds it where it was.
 */

function ProductCards({ products, onOpen }: { products?: AssistantProductCard[]; onOpen: (id: string) => void }) {
  if (!products?.length) return null;
  return (
    <View style={{ gap: spacing.sm }}>
      {products.map((product) => (
        <Pressable
          key={product.id}
          onPress={() => onOpen(product.id)}
          accessibilityRole="link"
          accessibilityLabel={`${product.name}${product.price != null ? `, ${formatMoney(product.price)}` : ''}`}
          style={({ pressed }) => [styles.card, pressed && { borderColor: colors.primary }]}
          testID={`assistant-product-${product.id}`}
        >
          <View style={styles.thumb}>
            {product.image ? (
              <Image source={{ uri: product.image }} style={StyleSheet.absoluteFill} contentFit="contain" />
            ) : null}
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <AppText variant="smallStrong" numberOfLines={1}>
              {product.name}
            </AppText>
            {product.price != null ? (
              <AppText variant="small" color={colors.inkSoft}>
                {formatMoney(product.price)}
                {product.mrp && product.mrp > product.price ? (
                  <AppText variant="caption" color={colors.muted} style={{ textDecorationLine: 'line-through' }}>
                    {`  ${formatMoney(product.mrp)}`}
                  </AppText>
                ) : null}
              </AppText>
            ) : null}
          </View>
        </Pressable>
      ))}
    </View>
  );
}

function OrderCards({ orders, onOpen }: { orders?: AssistantOrderCard[]; onOpen: (order: AssistantOrderCard) => void }) {
  if (!orders?.length) return null;
  return (
    <View style={{ gap: spacing.sm }}>
      {orders.map((order) => (
        <Pressable
          key={order.id}
          onPress={() => onOpen(order)}
          accessibilityRole="link"
          accessibilityLabel={`Order ${order.orderNumber}, ${humanise(order.status)}`}
          style={({ pressed }) => [styles.card, pressed && { borderColor: colors.primary }]}
          testID={`assistant-order-${order.id}`}
        >
          <View style={{ flex: 1, minWidth: 0 }}>
            <AppText variant="smallStrong" numberOfLines={1}>
              {order.orderNumber}
            </AppText>
            <AppText variant="caption" color={colors.muted}>
              {`${order.itemCount} ${order.itemCount === 1 ? 'item' : 'items'}`}
              {order.grandTotal != null ? ` · ${formatMoney(order.grandTotal)}` : ''}
            </AppText>
          </View>
          <View style={styles.status}>
            <AppText variant="caption" color={colors.inkSoft}>
              {humanise(order.status)}
            </AppText>
          </View>
        </Pressable>
      ))}
    </View>
  );
}

function Bubble({
  message,
  onProduct,
  onOrder,
}: {
  message: AssistantMessage;
  onProduct: (id: string) => void;
  onOrder: (order: AssistantOrderCard) => void;
}) {
  const mine = message.role === 'user';
  return (
    <View style={{ gap: spacing.sm, alignItems: mine ? 'flex-end' : 'flex-start' }} testID={`assistant-message-${message.role}`}>
      <View
        style={[styles.bubble, mine ? styles.mine : styles.theirs]}
        accessibilityLabel={mine ? `You: ${message.text}` : `Ask AI: ${message.text}`}
      >
        <AppText variant="body" color={mine ? colors.onPrimary : colors.ink} selectable>
          {message.text}
        </AppText>
      </View>
      {!mine ? (
        <View style={{ width: '88%', gap: spacing.sm }}>
          <ProductCards products={message.products} onOpen={onProduct} />
          <OrderCards orders={message.orders} onOpen={onOrder} />
        </View>
      ) : null}
    </View>
  );
}

function Contacts() {
  const email = legal.supportEmail;
  if (!whatsappUrl && !email) return null;
  return (
    <View style={styles.contacts}>
      <AppText variant="caption" color={colors.muted}>
        Need a person?
      </AppText>
      {whatsappUrl ? (
        <Pressable onPress={() => void Linking.openURL(whatsappUrl as string)} accessibilityRole="link" hitSlop={8} testID="assistant-whatsapp">
          <AppText variant="caption" color={colors.primary} style={{ fontFamily: fonts.sansBold }}>
            WhatsApp
          </AppText>
        </Pressable>
      ) : null}
      {email ? (
        <Pressable onPress={() => void Linking.openURL(`mailto:${email}`)} accessibilityRole="link" hitSlop={8} testID="assistant-email">
          <AppText variant="caption" color={colors.primary} style={{ fontFamily: fonts.sansBold }}>
            Email
          </AppText>
        </Pressable>
      ) : null}
    </View>
  );
}

/**
 * The status could not be read — which is NOT the same as "switched off".
 *
 * A 403 means this account may not use it (Ask AI is for shoppers: customers
 * and wholesale buyers). Anything else — no connection, a timeout while the
 * server wakes up, a server error — can pass, so it says so and offers a retry.
 */
function StatusProblem({
  error,
  retrying,
  onRetry,
  onContact,
}: {
  error: unknown;
  retrying: boolean;
  onRetry: () => void;
  onContact: () => void;
}) {
  const forbidden = error instanceof ApiError && error.isForbidden;
  return (
    <View style={{ gap: spacing.sm }} testID={forbidden ? 'assistant-forbidden' : 'assistant-unreachable'}>
      <AppText variant="heading">
        {forbidden ? 'Ask AI is for shopper accounts.' : 'Could not reach Ask AI.'}
      </AppText>
      <AppText variant="body" color={colors.inkSoft}>
        {forbidden
          ? 'Sign in with a customer or wholesale buyer account to use it. For anything else, please contact support.'
          : 'Check your connection and try again. The server may take a few seconds to wake up.'}
      </AppText>
      {forbidden ? null : (
        <Button
          title={retrying ? 'Trying again…' : 'Try again'}
          onPress={onRetry}
          loading={retrying}
          disabled={retrying}
          testID="assistant-retry"
        />
      )}
      <Pressable onPress={onContact} accessibilityRole="link" hitSlop={8}>
        <AppText variant="bodyStrong" color={colors.primary}>
          Contact Us
        </AppText>
      </Pressable>
    </View>
  );
}

export default function AssistantScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const chat = useAssistantConversation();
  const status = useAssistantStatus();
  const [draft, setDraft] = useState('');
  const scroll = useRef<ScrollView>(null);

  const enabled = status.data?.enabled === true;
  const remaining = status.data?.remainingToday ?? null;
  const outOfQuestions = enabled && remaining === 0;
  const canType = enabled && !outOfQuestions && !chat.isAsking;

  // The newest message stays in view.
  useEffect(() => {
    const timer = setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 50);
    return () => clearTimeout(timer);
  }, [chat.messages.length, chat.isAsking]);

  const send = (text: string) => {
    if (!canType || !text.trim()) return;
    chat.ask(text);
    setDraft('');
  };

  const openProduct = (id: string) => router.push(`/product/${id}`);
  const openOrder = (order: AssistantOrderCard) =>
    router.push(order.channel === 'B2B' ? `/b2b/order/${order.id}` : `/order/${order.id}`);

  const errorCode = (chat.error as { code?: string } | null)?.code;

  return (
    <KeyboardScreen style={{ flex: 1, backgroundColor: colors.surface }} testID="assistant">
      <ScrollView
        ref={scroll}
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}
        keyboardShouldPersistTaps="handled"
      >
        {status.isPending ? (
          <Loading label="Loading…" />
        ) : status.isError ? (
          <StatusProblem
            error={status.error}
            retrying={status.isRefetching}
            onRetry={() => status.refetch()}
            onContact={() => router.push('/contact')}
          />
        ) : !enabled ? (
          <View style={{ gap: spacing.sm }} testID="assistant-off">
            <AppText variant="heading">Ask AI is not switched on yet.</AppText>
            <AppText variant="body" color={colors.inkSoft}>
              For help with an order, a refund or anything else, please contact support.
            </AppText>
            <Pressable onPress={() => router.push('/contact')} accessibilityRole="link" hitSlop={8}>
              <AppText variant="bodyStrong" color={colors.primary}>
                Contact Us
              </AppText>
            </Pressable>
          </View>
        ) : chat.messages.length === 0 ? (
          <View style={{ gap: spacing.md }} testID="assistant-welcome">
            <View style={styles.titleRow}>
              <SymbolView
                name={{ ios: 'sparkles', android: 'auto_awesome', web: 'auto_awesome' }}
                size={24}
                tintColor={colors.primary}
                fallback={<View style={{ width: 24, height: 24 }} />}
              />
              <AppText variant="title" style={{ flex: 1 }}>
                {`Hi${user?.firstName ? ` ${user.firstName}` : ''}, how can I help you today?`}
              </AppText>
            </View>
            <AppText variant="small" color={colors.inkSoft}>
              Ask about products, your orders, delivery, refunds or anything else about shopping here.
            </AppText>
            <View style={{ gap: spacing.sm, alignItems: 'flex-start' }}>
              {(status.data?.suggestions ?? []).map((suggestion) => (
                <Pressable
                  key={suggestion}
                  onPress={() => send(suggestion)}
                  disabled={!canType}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.suggestion, pressed && { backgroundColor: colors.brandSurface }]}
                  testID={`assistant-suggestion-${suggestion}`}
                >
                  <AppText variant="smallStrong" color={colors.primaryPressed}>
                    {suggestion}
                  </AppText>
                </Pressable>
              ))}
            </View>
          </View>
        ) : (
          <View style={{ gap: spacing.lg }}>
            {chat.messages.map((message) => (
              <Bubble key={message.id} message={message} onProduct={openProduct} onOrder={openOrder} />
            ))}
            {chat.isAsking ? (
              <View style={[styles.bubble, styles.theirs]} testID="assistant-thinking">
                <AppText variant="small" color={colors.muted}>
                  Looking that up…
                </AppText>
              </View>
            ) : null}
          </View>
        )}

        {chat.error && !chat.isAsking ? (
          <View style={styles.error} accessibilityRole="alert" testID="assistant-error">
            <AppText variant="small">{(chat.error as Error).message}</AppText>
            {errorCode !== 'ASSISTANT_DAILY_LIMIT' && errorCode !== 'ASSISTANT_OFF' ? (
              <Pressable onPress={chat.retry} accessibilityRole="button" hitSlop={8} testID="assistant-retry">
                <AppText variant="smallStrong" color={colors.primary}>
                  Try again
                </AppText>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </ScrollView>

      <View style={styles.footer}>
        <View style={styles.inputRow}>
          <TextInput
            value={draft}
            onChangeText={setDraft}
            editable={canType}
            maxLength={QUESTION_LIMIT}
            multiline
            placeholder={outOfQuestions ? 'No questions left today' : 'Ask AI'}
            placeholderTextColor={colors.muted}
            accessibilityLabel="Ask AI"
            style={styles.input}
            testID="assistant-input"
          />
          <Pressable
            onPress={() => send(draft)}
            disabled={!canType || !draft.trim()}
            accessibilityRole="button"
            accessibilityLabel="Send"
            accessibilityState={{ disabled: !canType || !draft.trim() }}
            style={[styles.send, (!canType || !draft.trim()) && { opacity: 0.4 }]}
            testID="assistant-send"
          >
            <SymbolView
              name={{ ios: 'paperplane.fill', android: 'send', web: 'send' }}
              size={20}
              tintColor={colors.onPrimary}
              fallback={<AppText color={colors.onPrimary}>↑</AppText>}
            />
          </Pressable>
        </View>
        <AppText variant="caption" color={colors.muted} style={{ textAlign: 'center' }}>
          AI-generated answers may not always be correct.
          {enabled && remaining != null ? ` ${remaining} ${remaining === 1 ? 'question' : 'questions'} left today.` : ''}
        </AppText>
        <Contacts />
      </View>
    </KeyboardScreen>
  );
}

const styles = StyleSheet.create({
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  suggestion: {
    borderWidth: 1,
    borderColor: colors.brandBorder,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm + 2,
    minHeight: 40,
    justifyContent: 'center',
  },
  bubble: { maxWidth: '88%', borderRadius: 18, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm + 2 },
  mine: { backgroundColor: colors.primary, borderBottomRightRadius: 6 },
  theirs: { backgroundColor: colors.surfaceMuted, borderBottomLeftRadius: 6, alignSelf: 'flex-start' },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    padding: spacing.sm,
    minHeight: touchTarget,
  },
  thumb: { width: 48, height: 48, borderRadius: radius.md, overflow: 'hidden', backgroundColor: colors.surfaceMuted },
  status: { borderRadius: radius.pill, backgroundColor: colors.surfaceMuted, paddingHorizontal: spacing.sm, paddingVertical: 2 },
  error: {
    gap: spacing.xs,
    borderWidth: 1,
    borderColor: colors.dangerBorder,
    backgroundColor: colors.dangerSurface,
    borderRadius: radius.lg,
    padding: spacing.md,
  },
  footer: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
    gap: spacing.sm,
    backgroundColor: colors.surface,
  },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm },
  input: {
    flex: 1,
    minHeight: touchTarget,
    maxHeight: 120,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: 24,
    paddingHorizontal: spacing.lg,
    paddingTop: 13,
    paddingBottom: 13,
    fontFamily: fonts.sans,
    fontSize: 16,
    color: colors.ink,
    backgroundColor: colors.surface,
  },
  send: {
    width: touchTarget,
    height: touchTarget,
    borderRadius: touchTarget / 2,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  contacts: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: spacing.md },
});
