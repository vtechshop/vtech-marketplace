import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { usePathname, useRouter } from 'expo-router';
import { useAuth } from '../../auth/AuthProvider';
import type { SessionUser } from '../../auth/session';
import {
  ADMIN_GROUPS,
  ADMIN_SECTIONS,
  type AdminGroupKey,
  type AdminSection,
  sectionShown,
} from '../../features/admin/permissions';
import { AppText, Sheet, colors, radius, spacing } from '../../ui';
import { usePlatformFeatures } from '../../features/platform/usePlatformFeatures';
import { ProfileIcon } from '../profile';

/**
 * ==========================================================================
 *  THE CONSOLE'S NAVIGATION — the website's console sidebar
 * ==========================================================================
 *
 * Every console screen under the heading the website files it under, as an
 * accordion: on the console's own page (below the figures) and in the sheet
 * that the "Console" button opens on every other console screen.
 *
 * A section is listed only when the account holds the permission its screen's
 * endpoints require, and a group with nothing left in it is not drawn. That is
 * presentation, not protection: each screen is gated again (`AdminGate`) and
 * every request it makes is authorised again by the server.
 */

export interface ConsoleGroup {
  key: AdminGroupKey;
  label: string;
  sections: AdminSection[];
}

/**
 * The groups this account may open something in, each with only its permitted
 * sections. `features` (the platform switches) hides a section whose switch is
 * off (SaaS S5); unknown counts as off.
 */
export function consoleGroups(
  user: SessionUser | null | undefined,
  features?: Record<string, boolean>,
): ConsoleGroup[] {
  return ADMIN_GROUPS.filter((group) => group.key !== 'overview')
    .map((group) => ({
      ...group,
      sections: ADMIN_SECTIONS.filter((section) => section.group === group.key && sectionShown(user, section, features)),
    }))
    .filter((group) => group.sections.length > 0);
}

/**
 * The console section a path belongs to. A detail screen counts as its list:
 * `/admin/seller/abc` is Sellers, `/admin/payout/xyz` is Payouts.
 */
const DETAIL_OF: Record<string, string> = {
  ad: '/admin/ads',
  affiliate: '/admin/affiliates',
  'business-buyer': '/admin/business-buyers',
  dispute: '/admin/disputes',
  payout: '/admin/payouts',
  product: '/admin/products',
  replacement: '/admin/replacements',
  seller: '/admin/sellers',
  store: '/admin/stores',
};

export function sectionForPath(pathname: string): string | null {
  const [, root, first] = pathname.split('/');
  if (root !== 'admin' || !first) return null;
  const list = `/admin/${first}`;
  if (ADMIN_SECTIONS.some((section) => section.to === list)) return list;
  return DETAIL_OF[first] ?? null;
}

const slug = (to: string) => to.replace('/admin/', '');

/**
 * The groups as an accordion. `open` is the group shown expanded at first;
 * the rest are collapsed to one line naming their screens.
 */
export function ConsoleSections({
  groups,
  onSelect,
  current = null,
  initiallyOpen,
  testID,
}: {
  groups: ConsoleGroup[];
  onSelect: (section: AdminSection) => void;
  /** The section on screen now, marked as such. */
  current?: string | null;
  initiallyOpen?: AdminGroupKey;
  testID: string;
}) {
  const first = initiallyOpen && groups.some((group) => group.key === initiallyOpen) ? initiallyOpen : groups[0]?.key;
  const [open, setOpen] = useState<Partial<Record<AdminGroupKey, boolean>>>(() => (first ? { [first]: true } : {}));

  if (groups.length === 0) return null;

  return (
    <View style={styles.frame}>
      {groups.map((group, index) => {
        const expanded = Boolean(open[group.key]);
        const count = group.sections.length;
        return (
          <View key={group.key} style={index > 0 && styles.groupDivider} testID={`${testID}-${group.key}`}>
            <Pressable
              onPress={() => setOpen((was) => ({ ...was, [group.key]: !was[group.key] }))}
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              accessibilityLabel={`${group.label}, ${count} ${count === 1 ? 'screen' : 'screens'}`}
              testID={`${testID}-${group.key}-toggle`}
              style={({ pressed }) => [styles.groupHead, expanded && styles.groupHeadOpen, pressed && { backgroundColor: colors.surfaceSunken }]}
            >
              <AppText variant="bodyStrong" style={styles.groupLabel}>
                {group.label}
              </AppText>
              {expanded ? (
                <AppText variant="caption" color={colors.muted} style={{ flex: 1 }}>
                  {`${count} ${count === 1 ? 'screen' : 'screens'}`}
                </AppText>
              ) : (
                <AppText
                  variant="caption"
                  color={colors.muted}
                  numberOfLines={1}
                  style={{ flex: 1 }}
                  testID={`${testID}-${group.key}-summary`}
                >
                  {group.sections.map((section) => section.label).join(', ')}
                </AppText>
              )}
              <ProfileIcon name={expanded ? 'collapse' : 'expand'} size={18} color={colors.muted} />
            </Pressable>

            {expanded ? (
              <View style={styles.sectionGrid}>
                {group.sections.map((section) => {
                  const here = section.to === current;
                  return (
                    <Pressable
                      key={section.to}
                      onPress={() => onSelect(section)}
                      accessibilityRole="link"
                      accessibilityLabel={here ? `${section.label}, current screen` : section.label}
                      accessibilityState={{ selected: here }}
                      testID={`admin-nav-${slug(section.to)}`}
                      style={({ pressed }) => [
                        styles.section,
                        here && styles.sectionHere,
                        pressed && { backgroundColor: colors.surfaceMuted },
                      ]}
                    >
                      <AppText
                        variant={here ? 'bodyStrong' : 'body'}
                        color={here ? colors.primaryDeep : colors.ink}
                        numberOfLines={1}
                        style={{ flex: 1 }}
                      >
                        {section.label}
                      </AppText>
                      {here ? (
                        <AppText variant="overline" color={colors.primary}>
                          Here
                        </AppText>
                      ) : (
                        <ProfileIcon name="chevron" size={14} color={colors.muted} />
                      )}
                    </Pressable>
                  );
                })}
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

/**
 * "Console" in the header of every console screen but the console's own page:
 * a sheet of the screens this account may open, to move between them without
 * going back to `/admin` first.
 *
 * Choosing a screen pushes it, so Android's back returns to the screen the
 * sheet was opened on; choosing the screen already shown, or closing the sheet
 * (back, the scrim, "Close"), just closes it.
 */
export function AdminConsoleButton() {
  const router = useRouter();
  const pathname = usePathname();
  const { user } = useAuth();
  const { data: features } = usePlatformFeatures();
  const [open, setOpen] = useState(false);

  const groups = consoleGroups(user, features);
  if (pathname === '/admin' || groups.length === 0) return null;

  const current = sectionForPath(pathname);
  const currentGroup = ADMIN_SECTIONS.find((section) => section.to === current)?.group;

  const choose = (section: AdminSection) => {
    setOpen(false);
    if (section.to !== current) router.push(section.to as never);
  };

  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel="Console sections"
        accessibilityHint="Lists the console screens you can open"
        testID="header-admin-console"
        style={({ pressed }) => [styles.button, pressed && { backgroundColor: colors.primaryPressed }]}
      >
        <ProfileIcon name="grid" size={18} color={colors.onPrimary} />
        <AppText variant="smallStrong" color={colors.onPrimary}>
          Console
        </AppText>
      </Pressable>
      <Sheet open={open} onClose={() => setOpen(false)} title="Console" testID="admin-console-sheet">
        {/* Mounted with the sheet, so it opens on the group of the screen behind it. */}
        {open ? (
          <ConsoleSections
            groups={groups}
            current={current}
            initiallyOpen={currentGroup === 'overview' ? undefined : currentGroup}
            onSelect={choose}
            testID="admin-console-sheet-group"
          />
        ) : null}
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  frame: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    overflow: 'hidden',
  },
  groupDivider: { borderTopWidth: 1, borderTopColor: colors.border },
  groupHead: {
    minHeight: 52,
    paddingHorizontal: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  groupHeadOpen: { backgroundColor: colors.surfaceMuted, borderBottomWidth: 1, borderBottomColor: colors.border },
  groupLabel: { minWidth: 96 },
  sectionGrid: { flexDirection: 'row', flexWrap: 'wrap' },
  section: {
    width: '50%',
    minHeight: 48,
    paddingHorizontal: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    borderBottomWidth: 1,
    borderBottomColor: colors.surfaceSunken,
  },
  sectionHere: { backgroundColor: colors.brandSurface },
  button: {
    height: 36,
    paddingHorizontal: spacing.sm,
    marginRight: spacing.xs,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.primaryDeepLine,
  },
});
