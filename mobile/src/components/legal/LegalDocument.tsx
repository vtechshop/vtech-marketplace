import React, { useRef } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import * as Linking from 'expo-linking';
import { APP_NAME, legal, whatsappUrl } from '../../features/legal/config';
import type { Block, LegalSection, Run } from '../../features/legal/types';
import { AppText, Button, Card, colors, radius, spacing, typography } from '../../ui';

/**
 * ==========================================================================
 *  A LEGAL OR HELP PAGE, DRAWN NATIVELY
 * ==========================================================================
 *
 * The website's Terms, Privacy Policy, order policies and Contact pages
 * share one layout: a heading, a contents list, and a card of
 * numbered sections. This is that layout in native text — headings, paragraphs
 * and bulleted lists that scroll, can be selected, and respect the reader's
 * text size — with the words supplied as data (`features/legal/content`).
 *
 * PUBLIC. Anybody may read these before they have an account, so nothing here
 * asks who is signed in or calls the server.
 *
 * A link in the text names the WEBSITE's page; `ROUTES` says where the same
 * thing lives in this app.
 */

/** The website's path → this app's route for the same page. */
const ROUTES: Record<string, string> = {
  '/': '/(tabs)',
  '/terms': '/legal/terms',
  '/privacy': '/legal/privacy',
  '/return-replacement-policy': '/legal/return-replacement-policy',
  '/refund-policy': '/legal/refund-policy',
  '/cancellation-policy': '/legal/cancellation-policy',
  '/shipping-policy': '/legal/shipping-policy',
  '/seller-terms': '/legal/seller-terms',
  '/about': '/legal/about',
  '/account-deletion': '/legal/account-deletion',
  '/contact': '/contact',
  '/orders': '/(tabs)/orders',
  '/b2b/rfqs': '/b2b/rfqs',
  '/b2b/orders': '/b2b/orders',
  '/b2b/disputes': '/b2b/disputes',
  '/vendor': '/vendor',
};

/** The digits and the plus sign: what a dialler takes. The website does the same. */
const dialable = (phone: string) => phone.replace(/[^\d+]/g, '');

/**
 * Hand a mail or phone link to the system. A phone with no mail app or no
 * dialler refuses it; the address and the number are on screen and can be
 * selected, so there is nothing further to say.
 */
const open = (url: string) => {
  Linking.openURL(url).catch(() => undefined);
};

function Runs({ runs, onLink }: { runs: Run[]; onLink: (to: string) => void }) {
  return (
    <>
      {runs.map((run, index) => {
        if (typeof run === 'string') return <Text key={index}>{run}</Text>;
        if ('b' in run) {
          return (
            <Text key={index} style={styles.term}>
              {run.b}
            </Text>
          );
        }
        return (
          <Text
            key={index}
            style={styles.link}
            accessibilityRole="link"
            onPress={() => onLink(run.to)}
            testID={`legal-link-${run.to.replace(/^\//, '').replace(/\//g, '-') || 'home'}`}
          >
            {run.link}
          </Text>
        );
      })}
    </>
  );
}

/** Email and phone as lines of an address block, each one opening its app. */
function ContactLines({ withChannels }: { withChannels: boolean }) {
  return (
    <View style={{ gap: spacing.xs }}>
      {legal.entityName ? (
        <AppText variant="smallStrong" selectable>
          {legal.entityName}
          {!withChannels && legal.entityName !== APP_NAME ? (
            <Text style={styles.plain}> — operator of {APP_NAME}</Text>
          ) : null}
        </AppText>
      ) : null}
      {legal.address ? (
        <AppText variant="small" color={colors.inkSoft} selectable>
          {legal.address}
        </AppText>
      ) : null}
      {legal.gstin ? (
        <AppText variant="small" color={colors.inkSoft} selectable testID="legal-contact-gstin">
          GSTIN: {legal.gstin}
        </AppText>
      ) : null}
      {withChannels && legal.supportEmail ? (
        <AppText variant="small" color={colors.inkSoft} selectable>
          Email:{' '}
          <Text
            style={styles.link}
            accessibilityRole="link"
            onPress={() => open(`mailto:${legal.supportEmail}`)}
            testID="legal-contact-email"
          >
            {legal.supportEmail}
          </Text>
        </AppText>
      ) : null}
      {withChannels && legal.supportPhone ? (
        <AppText variant="small" color={colors.inkSoft} selectable>
          Phone:{' '}
          <Text
            style={styles.link}
            accessibilityRole="link"
            onPress={() => open(`tel:${dialable(legal.supportPhone as string)}`)}
            testID="legal-contact-phone"
          >
            {legal.supportPhone}
          </Text>
          {whatsappUrl ? (
            <>
              {' (also on '}
              <Text
                style={styles.link}
                accessibilityRole="link"
                onPress={() => open(whatsappUrl as string)}
                testID="legal-contact-whatsapp"
              >
                WhatsApp
              </Text>
              {')'}
            </>
          ) : null}
        </AppText>
      ) : null}
      {withChannels && legal.supportHours ? (
        <AppText variant="small" color={colors.inkSoft} selectable>
          Support hours: {legal.supportHours}
        </AppText>
      ) : null}
    </View>
  );
}

/** One supplied contact detail: what it is, and the detail itself. */
function Detail({
  label,
  value,
  url,
  hint,
  testID,
}: {
  label: string;
  value: string;
  /** Where a tap goes. Without one the detail is plain text, as support hours are. */
  url?: string;
  hint?: string;
  testID: string;
}) {
  if (!url) {
    return (
      <View style={styles.box} testID={testID} accessible accessibilityLabel={`${label}: ${value}`}>
        <AppText variant="overline" color={colors.muted}>
          {label.toUpperCase()}
        </AppText>
        <AppText variant="smallStrong" color={colors.ink} selectable>
          {value}
        </AppText>
      </View>
    );
  }
  return (
    <Pressable
      onPress={() => open(url)}
      accessibilityRole="link"
      accessibilityLabel={`${label}: ${value}`}
      accessibilityHint={hint}
      testID={testID}
      style={({ pressed }) => [styles.box, pressed && { opacity: 0.85 }]}
    >
      <AppText variant="overline" color={colors.muted}>
        {label.toUpperCase()}
      </AppText>
      <AppText variant="smallStrong" color={colors.primary} selectable>
        {value}
      </AppText>
    </Pressable>
  );
}

function BlockView({ block, onLink }: { block: Block; onLink: (to: string) => void }) {
  if ('p' in block) {
    return (
      <AppText variant="small" color={colors.inkSoft} selectable style={styles.reading}>
        <Runs runs={block.p} onLink={onLink} />
      </AppText>
    );
  }

  if ('list' in block) {
    return (
      <View style={{ gap: spacing.sm }} accessibilityRole="list">
        {block.list.map((item, index) => (
          <View key={index} style={styles.item}>
            <AppText variant="small" color={colors.muted} style={styles.reading}>
              {'•'}
            </AppText>
            <AppText variant="small" color={colors.inkSoft} selectable style={[styles.reading, { flex: 1 }]}>
              <Runs runs={item} onLink={onLink} />
            </AppText>
          </View>
        ))}
      </View>
    );
  }

  if ('note' in block) {
    return (
      <View style={styles.box}>
        <AppText variant="small" color={colors.inkSoft} selectable style={styles.reading}>
          <Runs runs={block.note} onLink={onLink} />
        </AppText>
      </View>
    );
  }

  if ('button' in block) {
    return (
      <View style={{ alignSelf: 'flex-start' }}>
        <Button title={block.button} onPress={() => open(block.url)} fullWidth={false} testID={block.testID} />
      </View>
    );
  }

  if (block.contact === 'channels') {
    return (
      <View style={{ gap: spacing.md }}>
        {legal.supportEmail ? (
          <Detail
            label="Email"
            value={legal.supportEmail}
            url={`mailto:${legal.supportEmail}`}
            hint="Opens your mail app"
            testID="contact-email"
          />
        ) : null}
        {legal.supportPhone ? (
          <Detail
            label="Phone"
            value={legal.supportPhone}
            url={`tel:${dialable(legal.supportPhone)}`}
            hint="Opens the phone dialler"
            testID="contact-phone"
          />
        ) : null}
        {whatsappUrl ? (
          <Detail
            label="WhatsApp"
            value={legal.supportPhone ?? `+${legal.whatsappNumber}`}
            url={whatsappUrl}
            hint="Opens WhatsApp"
            testID="contact-whatsapp"
          />
        ) : null}
        {legal.supportHours ? (
          <Detail label="Support hours" value={legal.supportHours} testID="contact-hours" />
        ) : null}
      </View>
    );
  }

  return <ContactLines withChannels={block.contact === 'full'} />;
}

export function LegalDocument({
  eyebrow,
  title,
  description,
  lastUpdated,
  intro,
  sections,
  numbered = true,
  contents = true,
  aside,
  testID,
}: {
  /** The small label above the title: "Legal", "Help". */
  eyebrow: string;
  title: string;
  description: string;
  /** Printed only when the business has said when the page last changed. */
  lastUpdated?: string | null;
  /** A paragraph between the heading and the sections. */
  intro?: string;
  sections: LegalSection[];
  /** The legal pages number their sections; the contact page does not. */
  numbered?: boolean;
  /** The "On this page" list. A tap scrolls to that section. */
  contents?: boolean;
  /** Something of the screen's own, after the intro: Contact's "Ask AI". */
  aside?: React.ReactNode;
  testID?: string;
}) {
  const router = useRouter();
  const scroll = useRef<ScrollView>(null);
  // Where the card of sections starts, and where each section starts inside it.
  const articleTop = useRef(0);
  const sectionTops = useRef<Record<string, number>>({});

  const follow = (to: string) => {
    const route = ROUTES[to];
    if (!route) return;
    // The storefront is where the reader came from, not one more screen on top.
    if (to === '/') router.replace(route as never);
    else router.push(route as never);
  };

  const jumpTo = (id: string) => {
    const top = sectionTops.current[id];
    if (top === undefined) return;
    scroll.current?.scrollTo({ y: articleTop.current + top, animated: true });
  };

  return (
    <ScrollView
      ref={scroll}
      style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xxxl }}
      testID={testID}
    >
      <View style={{ gap: spacing.xs }}>
        <AppText variant="overline" color={colors.primary}>
          {eyebrow.toUpperCase()}
        </AppText>
        <AppText variant="display" accessibilityRole="header">
          {title}
        </AppText>
        <AppText variant="small" color={colors.muted}>
          {description}
        </AppText>
      </View>

      {lastUpdated ? (
        <AppText variant="small" color={colors.muted} testID="legal-last-updated">
          Last updated: <Text style={styles.term}>{lastUpdated}</Text>
        </AppText>
      ) : null}

      {intro ? (
        <AppText variant="small" color={colors.inkSoft} selectable style={styles.reading}>
          {intro}
        </AppText>
      ) : null}

      {aside ?? null}

      {contents ? (
        <Card testID="legal-contents">
          <AppText variant="overline" color={colors.muted} accessibilityRole="header">
            ON THIS PAGE
          </AppText>
          <View style={{ marginTop: spacing.sm }}>
            {sections.map((section, index) => (
              <Pressable
                key={section.id}
                onPress={() => jumpTo(section.id)}
                accessibilityRole="link"
                accessibilityLabel={`${index + 1}. ${section.title}`}
                accessibilityHint="Scrolls to this section"
                testID={`legal-contents-${section.id}`}
                style={({ pressed }) => [styles.contentsRow, pressed && { opacity: 0.7 }]}
              >
                <AppText variant="small" color={colors.muted} style={styles.contentsNumber}>
                  {index + 1}.
                </AppText>
                <AppText variant="smallStrong" color={colors.primary} style={{ flex: 1 }}>
                  {section.title}
                </AppText>
              </Pressable>
            ))}
          </View>
        </Card>
      ) : null}

      <View
        onLayout={(event) => {
          articleTop.current = event.nativeEvent.layout.y;
        }}
      >
        <Card style={{ padding: 0 }}>
          {sections.map((section, index) => (
            <View
              key={section.id}
              testID={`legal-section-${section.id}`}
              onLayout={(event) => {
                sectionTops.current[section.id] = event.nativeEvent.layout.y;
              }}
              style={[styles.section, index > 0 && styles.sectionDivider]}
            >
              <AppText variant="heading" accessibilityRole="header">
                {numbered ? <Text style={styles.number}>{index + 1}. </Text> : null}
                {section.title}
              </AppText>
              {section.blocks.map((block, blockIndex) => (
                <BlockView key={blockIndex} block={block} onLink={follow} />
              ))}
            </View>
          ))}
        </Card>
      </View>

      <Pressable
        onPress={() => follow('/')}
        accessibilityRole="link"
        hitSlop={12}
        testID="legal-back-to-storefront"
        style={{ alignSelf: 'flex-start', paddingVertical: spacing.sm }}
      >
        <AppText variant="smallStrong" color={colors.primary}>
          Back to the storefront
        </AppText>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  // A little more air between lines than a label needs: this is text to read.
  reading: { lineHeight: 22 },
  // The semibold face by NAME as well as by weight: a loaded typeface does not
  // change weight on `fontWeight` alone.
  term: {
    fontFamily: typography.smallStrong.fontFamily,
    fontWeight: typography.smallStrong.fontWeight,
    color: colors.ink,
  },
  link: {
    fontFamily: typography.smallStrong.fontFamily,
    fontWeight: typography.smallStrong.fontWeight,
    color: colors.primary,
  },
  number: { color: colors.muted, fontVariant: ['tabular-nums'] },
  plain: { fontFamily: typography.small.fontFamily, fontWeight: typography.small.fontWeight, color: colors.inkSoft },
  item: { flexDirection: 'row', gap: spacing.sm, paddingLeft: spacing.xs },
  box: {
    gap: 2,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceMuted,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  contentsRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    minHeight: 44,
    paddingVertical: spacing.sm,
  },
  contentsNumber: { minWidth: 24, fontVariant: ['tabular-nums'] },
  section: { gap: spacing.md, paddingHorizontal: spacing.lg, paddingVertical: spacing.xl },
  sectionDivider: { borderTopWidth: 1, borderTopColor: colors.border },
});

export default LegalDocument;
