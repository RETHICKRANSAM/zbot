import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { BlurTargetView } from 'expo-blur';
import { Link, type Href } from 'expo-router';
import {
  ChevronRight,
  LogIn,
  MessageSquare,
  RefreshCw,
  Server,
  Settings,
  ShieldCheck,
} from 'lucide-react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BrandLogo } from '@/components/BrandLogo';
import { GlassCard } from '@/components/GlassCard';
import { env } from '@/config/env';
import { useAuthSession } from '@/hooks/useAuthSession';
import { fetchHealth, fetchPublicConfig } from '@/services/api';
import { getAuthRedirectUri } from '@/services/supabase';
import { colors, radii, spacing, typography } from '@/theme/tokens';
import type { HealthResponse, PublicConfig } from '@/types/api';

type DiagnosticsStatus = 'idle' | 'checking' | 'online' | 'offline';

interface DiagnosticsState {
  status: DiagnosticsStatus;
  health: HealthResponse | null;
  config: PublicConfig | null;
  errorMessage: string | null;
  checkedAt: string | null;
}

interface RouteLinkItem {
  href: Href;
  title: string;
  subtitle: string;
  routeLabel: string;
  icon: typeof LogIn;
}

const SKELETON_ROUTES: readonly RouteLinkItem[] = [
  {
    href: '/(auth)',
    title: 'Authentication',
    subtitle: 'Supabase PKCE sign-in & OAuth stub',
    routeLabel: '/(auth)',
    icon: LogIn,
  },
  {
    href: '/(app)',
    title: 'Chat Workspace',
    subtitle: 'Conversations, SSE streaming & studio stub',
    routeLabel: '/(app)',
    icon: MessageSquare,
  },
  {
    href: '/settings',
    title: 'Settings',
    subtitle: 'Profile, provider, model & feature stub',
    routeLabel: '/settings',
    icon: Settings,
  },
];

function summarizeEnabledFeatures(config: PublicConfig): string {
  const active: string[] = [];
  if (config.features.web_search) active.push('search');
  if (config.features.voice) active.push('voice');
  if (config.image_generation_enabled) active.push('images');
  if (config.features.export) active.push('export');
  return active.length > 0 ? active.join(' · ') : 'none enabled';
}

export default function DiagnosticsEntryScreen() {
  const backdropRef = useRef<ComponentRef<typeof View>>(null);
  const auth = useAuthSession();
  const redirectUri = getAuthRedirectUri();

  const [diagnostics, setDiagnostics] = useState<DiagnosticsState>({
    status: 'idle',
    health: null,
    config: null,
    errorMessage: null,
    checkedAt: null,
  });

  const runDiagnostics = useCallback(async (signal?: AbortSignal) => {
    setDiagnostics((prev) => ({
      ...prev,
      status: 'checking',
      errorMessage: null,
    }));

    const timeoutController = new AbortController();
    const onExternalAbort = () => timeoutController.abort();
    if (signal) {
      if (signal.aborted) {
        return;
      }
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const timeoutId = setTimeout(() => timeoutController.abort(), 6000);

    try {
      const [healthRes, configRes] = await Promise.allSettled([
        fetchHealth(timeoutController.signal),
        fetchPublicConfig(timeoutController.signal),
      ]);

      if (signal?.aborted) {
        return;
      }

      const health = healthRes.status === 'fulfilled' ? healthRes.value : null;
      const config = configRes.status === 'fulfilled' ? configRes.value : null;

      let errorMessage: string | null = null;
      if (healthRes.status === 'rejected') {
        errorMessage =
          healthRes.reason instanceof Error
            ? healthRes.reason.message
            : 'Backend health check failed.';
      } else if (configRes.status === 'rejected') {
        errorMessage =
          configRes.reason instanceof Error
            ? configRes.reason.message
            : 'Public config fetch failed.';
      }

      setDiagnostics({
        status: health ? 'online' : 'offline',
        health,
        config,
        errorMessage,
        checkedAt: new Date().toLocaleTimeString(),
      });
    } finally {
      clearTimeout(timeoutId);
      if (signal) {
        signal.removeEventListener('abort', onExternalAbort);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void runDiagnostics(controller.signal);
    return () => {
      controller.abort();
    };
  }, [runDiagnostics]);

  const authSummary = auth.isLoading
    ? 'Checking stored session...'
    : !auth.isConfigured
      ? 'Supabase env not configured'
      : auth.user
        ? `Signed in (${auth.user.email ?? auth.user.id})`
        : 'Ready (no active session)';

  return (
    <SafeAreaView style={styles.safeArea}>
      <BlurTargetView ref={backdropRef} style={[StyleSheet.absoluteFill, styles.backdrop]}>
        <View pointerEvents="none" style={styles.orbTopRight} />
        <View pointerEvents="none" style={styles.orbBottomLeft} />
      </BlurTargetView>

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.hero}>
          <BrandLogo size="xl" glow />
          <Text style={styles.heroTitle}>Z Chatbot</Text>
          <Text style={styles.heroSubtitle}>
            Phase 1 Foundation & Connectivity Diagnostics
          </Text>
          <View style={styles.heroBadge}>
            <Text style={styles.heroBadgeText}>MONOCHROME GLASS SHELL</Text>
          </View>
        </View>

        <GlassCard variant="elevated" blurTarget={backdropRef}>
          <View style={styles.cardHeader}>
            <View style={styles.cardTitleGroup}>
              <ShieldCheck size={16} color={colors.white} strokeWidth={2} />
              <Text style={styles.cardTitle}>Runtime Configuration</Text>
            </View>
            <View style={styles.statusChip}>
              <Text style={styles.statusChipText}>
                {env.isSupabaseConfigured ? 'AUTH READY' : 'ENV PENDING'}
              </Text>
            </View>
          </View>

          <View style={styles.kvList}>
            <View style={styles.kvRow}>
              <Text style={styles.kvLabel}>API Base URL</Text>
              <Text style={styles.kvValueMono} numberOfLines={1}>
                {env.apiBaseUrl}
              </Text>
            </View>
            <View style={styles.kvRow}>
              <Text style={styles.kvLabel}>API Source</Text>
              <Text style={styles.kvValue}>
                {env.hasCustomApiUrl ? 'EXPO_PUBLIC_API_BASE_URL' : 'Platform Default'}
              </Text>
            </View>
            <View style={styles.kvRow}>
              <Text style={styles.kvLabel}>Redirect URI</Text>
              <Text style={styles.kvValueMono} numberOfLines={1}>
                {redirectUri}
              </Text>
            </View>
            <View style={styles.kvRow}>
              <Text style={styles.kvLabel}>Auth Session</Text>
              <Text style={styles.kvValue} numberOfLines={1}>
                {authSummary}
              </Text>
            </View>
          </View>
        </GlassCard>

        <GlassCard blurTarget={backdropRef}>
          <View style={styles.cardHeader}>
            <View style={styles.cardTitleGroup}>
              <Server size={16} color={colors.white} strokeWidth={2} />
              <Text style={styles.cardTitle}>Backend Diagnostics</Text>
            </View>

            <Pressable
              onPress={() => void runDiagnostics()}
              disabled={diagnostics.status === 'checking'}
              style={({ pressed }) => [
                styles.refreshButton,
                pressed ? styles.refreshButtonPressed : null,
              ]}
            >
              {diagnostics.status === 'checking' ? (
                <ActivityIndicator size="small" color={colors.white} />
              ) : (
                <RefreshCw size={14} color={colors.white} strokeWidth={2} />
              )}
              <Text style={styles.refreshLabel}>
                {diagnostics.status === 'checking' ? 'Checking' : 'Recheck'}
              </Text>
            </Pressable>
          </View>

          <View style={styles.kvList}>
            <View style={styles.kvRow}>
              <Text style={styles.kvLabel}>GET /api/health</Text>
              <Text style={styles.kvValue}>
                {diagnostics.status === 'checking' && !diagnostics.health
                  ? 'Probing backend...'
                  : diagnostics.health
                    ? `${diagnostics.health.status.toUpperCase()} · ${diagnostics.health.app} v${diagnostics.health.version}`
                    : 'Unreachable'}
              </Text>
            </View>

            <View style={styles.kvRow}>
              <Text style={styles.kvLabel}>GET /api/config</Text>
              <Text style={styles.kvValue}>
                {diagnostics.config
                  ? `${diagnostics.config.default_provider} / ${diagnostics.config.default_model}`
                  : diagnostics.status === 'checking'
                    ? 'Loading...'
                    : 'Unavailable'}
              </Text>
            </View>

            {diagnostics.config ? (
              <View style={styles.kvRow}>
                <Text style={styles.kvLabel}>Active Features</Text>
                <Text style={styles.kvValue}>
                  {summarizeEnabledFeatures(diagnostics.config)}
                </Text>
              </View>
            ) : null}

            {diagnostics.errorMessage ? (
              <View style={styles.noticeBox}>
                <Text style={styles.noticeText}>
                  {diagnostics.errorMessage} — verify FastAPI is running on{' '}
                  {env.apiBaseUrl}
                </Text>
              </View>
            ) : null}

            {diagnostics.checkedAt ? (
              <Text style={styles.timestampText}>
                Last probe: {diagnostics.checkedAt}
              </Text>
            ) : null}
          </View>
        </GlassCard>

        <GlassCard blurTarget={backdropRef}>
          <View style={styles.cardHeader}>
            <Text style={styles.cardTitle}>Router Skeleton</Text>
            <Text style={styles.routeCount}>{SKELETON_ROUTES.length} routes</Text>
          </View>

          <View style={styles.routeList}>
            {SKELETON_ROUTES.map((item) => {
              const Icon = item.icon;
              return (
                <Link key={item.routeLabel} href={item.href} asChild>
                  <Pressable
                    style={({ pressed }) => [
                      styles.routeRow,
                      pressed ? styles.routeRowPressed : null,
                    ]}
                  >
                    <View style={styles.routeIconWrap}>
                      <Icon size={16} color={colors.white} strokeWidth={1.9} />
                    </View>
                    <View style={styles.routeMeta}>
                      <Text style={styles.routeTitle}>{item.title}</Text>
                      <Text style={styles.routeSubtitle}>{item.subtitle}</Text>
                    </View>
                    <ChevronRight size={16} color={colors.silver} strokeWidth={1.9} />
                  </Pressable>
                </Link>
              );
            })}
          </View>
        </GlassCard>
      </ScrollView>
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
  orbTopRight: {
    position: 'absolute',
    top: -110,
    right: -80,
    width: 280,
    height: 280,
    borderRadius: 140,
    backgroundColor: 'rgba(200, 200, 200, 0.08)',
  },
  orbBottomLeft: {
    position: 'absolute',
    bottom: -120,
    left: -90,
    width: 300,
    height: 300,
    borderRadius: 150,
    backgroundColor: 'rgba(48, 48, 48, 0.42)',
  },
  scrollContent: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.xl,
    paddingBottom: spacing.xxxl,
    gap: spacing.lg,
  },
  hero: {
    alignItems: 'center',
    marginBottom: spacing.sm,
  },
  heroTitle: {
    marginTop: spacing.md,
    color: colors.white,
    fontSize: typography.heroSize,
    lineHeight: typography.heroLineHeight,
    fontWeight: '700',
    letterSpacing: -0.4,
  },
  heroSubtitle: {
    marginTop: spacing.xs,
    color: colors.silver,
    fontSize: typography.bodySize,
    lineHeight: typography.bodyLineHeight,
    textAlign: 'center',
  },
  heroBadge: {
    marginTop: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radii.pill,
    backgroundColor: colors.highlightSoft,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  heroBadgeText: {
    color: colors.silver,
    fontSize: typography.microSize,
    fontWeight: '600',
    letterSpacing: 1,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.md,
  },
  cardTitleGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  cardTitle: {
    color: colors.white,
    fontSize: typography.subtitleSize,
    fontWeight: '700',
  },
  statusChip: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
    borderRadius: radii.pill,
    backgroundColor: colors.charcoal,
    borderWidth: 1,
    borderColor: colors.borderMedium,
  },
  statusChipText: {
    color: colors.white,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.7,
  },
  kvList: {
    gap: spacing.sm,
  },
  kvRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  kvLabel: {
    color: colors.textMuted,
    fontSize: typography.captionSize,
  },
  kvValue: {
    flex: 1,
    textAlign: 'right',
    color: colors.white,
    fontSize: typography.captionSize,
    fontWeight: '500',
  },
  kvValueMono: {
    flex: 1,
    textAlign: 'right',
    color: colors.silver,
    fontSize: typography.captionSize,
    fontFamily: 'monospace',
  },
  refreshButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.charcoal,
    borderWidth: 1,
    borderColor: colors.borderMedium,
  },
  refreshButtonPressed: {
    backgroundColor: colors.surfaceGlassPressed,
  },
  refreshLabel: {
    color: colors.white,
    fontSize: typography.captionSize,
    fontWeight: '600',
  },
  noticeBox: {
    marginTop: spacing.xs,
    padding: spacing.md,
    borderRadius: radii.sm,
    backgroundColor: 'rgba(9, 9, 9, 0.45)',
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  noticeText: {
    color: colors.silver,
    fontSize: typography.captionSize,
    lineHeight: 18,
  },
  timestampText: {
    marginTop: 2,
    color: colors.textMuted,
    fontSize: typography.microSize,
  },
  routeCount: {
    color: colors.textMuted,
    fontSize: typography.captionSize,
  },
  routeList: {
    gap: spacing.sm,
  },
  routeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: radii.md,
    backgroundColor: 'rgba(9, 9, 9, 0.36)',
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  routeRowPressed: {
    backgroundColor: colors.charcoal,
    borderColor: colors.borderMedium,
  },
  routeIconWrap: {
    width: 34,
    height: 34,
    borderRadius: radii.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.charcoal,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  routeMeta: {
    flex: 1,
  },
  routeTitle: {
    color: colors.white,
    fontSize: typography.bodySize,
    fontWeight: '600',
  },
  routeSubtitle: {
    marginTop: 2,
    color: colors.textMuted,
    fontSize: typography.captionSize,
  },
});
