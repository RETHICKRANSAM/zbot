import { useRef, type ComponentRef, type ComponentType } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { BlurTargetView } from 'expo-blur';
import { useRouter } from 'expo-router';
import { ArrowLeft } from 'lucide-react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BrandLogo } from '@/components/BrandLogo';
import { GlassCard } from '@/components/GlassCard';
import { colors, radii, spacing, typography } from '@/theme/tokens';

export interface PhasePlaceholderProps {
  badge: string;
  title: string;
  routePath: string;
  description: string;
  plannedItems: readonly string[];
  icon: ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;
}

export function PhasePlaceholder({
  badge,
  title,
  routePath,
  description,
  plannedItems,
  icon: Icon,
}: PhasePlaceholderProps) {
  const router = useRouter();
  const backdropRef = useRef<ComponentRef<typeof View>>(null);

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace('/');
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <BlurTargetView ref={backdropRef} style={[StyleSheet.absoluteFill, styles.backdrop]}>
        <View pointerEvents="none" style={styles.orbTop} />
        <View pointerEvents="none" style={styles.orbBottom} />
      </BlurTargetView>

      <View style={styles.container}>
        <View style={styles.topBar}>
          <Pressable
            onPress={handleBack}
            style={({ pressed }) => [
              styles.backButton,
              pressed ? styles.backButtonPressed : null,
            ]}
          >
            <ArrowLeft size={16} color={colors.white} strokeWidth={2} />
            <Text style={styles.backLabel}>Diagnostics</Text>
          </Pressable>
          <BrandLogo size="sm" />
        </View>

        <GlassCard variant="elevated" blurTarget={backdropRef} style={styles.card}>
          <View style={styles.badgeRow}>
            <View style={styles.iconCircle}>
              <Icon size={18} color={colors.white} strokeWidth={1.9} />
            </View>
            <View style={styles.badgePill}>
              <Text style={styles.badgeText}>{badge}</Text>
            </View>
          </View>

          <Text style={styles.title}>{title}</Text>
          <Text style={styles.routeText}>{routePath}</Text>
          <Text style={styles.description}>{description}</Text>

          <View style={styles.divider} />

          <Text style={styles.sectionLabel}>Planned Scope</Text>
          <View style={styles.list}>
            {plannedItems.map((item) => (
              <View key={item} style={styles.listItem}>
                <View style={styles.bullet} />
                <Text style={styles.listText}>{item}</Text>
              </View>
            ))}
          </View>
        </GlassCard>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.obsidian,
  },
  backdrop: {
    overflow: 'hidden',
  },
  orbTop: {
    position: 'absolute',
    top: -80,
    right: -60,
    width: 240,
    height: 240,
    borderRadius: 120,
    backgroundColor: 'rgba(200, 200, 200, 0.08)',
  },
  orbBottom: {
    position: 'absolute',
    bottom: -90,
    left: -70,
    width: 260,
    height: 260,
    borderRadius: 130,
    backgroundColor: 'rgba(48, 48, 48, 0.45)',
  },
  container: {
    flex: 1,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    paddingBottom: spacing.xxl,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.xxl,
  },
  backButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.pill,
    backgroundColor: colors.graphite,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  backButtonPressed: {
    backgroundColor: colors.charcoal,
  },
  backLabel: {
    color: colors.white,
    fontSize: typography.captionSize,
    fontWeight: '600',
  },
  card: {
    marginTop: spacing.sm,
  },
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.lg,
  },
  iconCircle: {
    width: 38,
    height: 38,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.charcoal,
    borderWidth: 1,
    borderColor: colors.borderMedium,
  },
  badgePill: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radii.pill,
    backgroundColor: colors.highlightSoft,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  badgeText: {
    color: colors.silver,
    fontSize: typography.microSize,
    fontWeight: '600',
    letterSpacing: 0.5,
    textTransform: 'uppercase',
  },
  title: {
    color: colors.white,
    fontSize: typography.titleSize,
    lineHeight: typography.titleLineHeight,
    fontWeight: '700',
  },
  routeText: {
    marginTop: spacing.xs,
    color: colors.textMuted,
    fontSize: typography.captionSize,
    fontFamily: 'monospace',
  },
  description: {
    marginTop: spacing.md,
    color: colors.silver,
    fontSize: typography.bodySize,
    lineHeight: typography.bodyLineHeight,
  },
  divider: {
    height: 1,
    backgroundColor: colors.borderSubtle,
    marginVertical: spacing.lg,
  },
  sectionLabel: {
    color: colors.white,
    fontSize: typography.captionSize,
    fontWeight: '700',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    marginBottom: spacing.sm,
  },
  list: {
    gap: spacing.sm,
  },
  listItem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
  },
  bullet: {
    width: 6,
    height: 6,
    borderRadius: 3,
    marginTop: 7,
    backgroundColor: colors.silver,
  },
  listText: {
    flex: 1,
    color: colors.silver,
    fontSize: typography.bodySize,
    lineHeight: typography.bodyLineHeight,
  },
});
