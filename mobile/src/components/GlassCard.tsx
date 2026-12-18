import type { PropsWithChildren } from 'react';
import {
  Platform,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { BlurView, type BlurViewProps } from 'expo-blur';

import { colors, glass, radii, spacing } from '@/theme/tokens';

export interface GlassCardProps extends PropsWithChildren {
  variant?: 'default' | 'elevated';
  intensity?: number;
  blurTarget?: BlurViewProps['blurTarget'];
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  noPadding?: boolean;
}

export function GlassCard({
  children,
  variant = 'default',
  intensity,
  blurTarget,
  style,
  contentStyle,
  noPadding = false,
}: GlassCardProps) {
  const isElevated = variant === 'elevated';
  const resolvedIntensity =
    intensity ?? (isElevated ? glass.blurIntensityElevated : glass.blurIntensityDefault);

  const flatStyle = StyleSheet.flatten(style);
  const resolvedRadius =
    typeof flatStyle?.borderRadius === 'number' ? flatStyle.borderRadius : radii.lg;

  const blurMethod: BlurViewProps['blurMethod'] =
    Platform.OS === 'android'
      ? blurTarget
        ? 'dimezisBlurViewSdk31Plus'
        : 'none'
      : undefined;

  return (
    <View
      style={[
        styles.outer,
        isElevated ? styles.outerElevated : styles.outerDefault,
        style,
      ]}
    >
      <BlurView
        tint={glass.blurTint}
        intensity={resolvedIntensity}
        blurTarget={blurTarget}
        blurMethod={blurMethod}
        style={[StyleSheet.absoluteFill, { borderRadius: resolvedRadius }]}
      />
      <View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          isElevated ? styles.tintElevated : styles.tintDefault,
        ]}
      />
      <View pointerEvents="none" style={styles.topSpecularLine} />
      <View style={[noPadding ? undefined : styles.contentPadding, contentStyle]}>
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  outer: {
    position: 'relative',
    overflow: 'hidden',
    backgroundColor: 'transparent',
    borderRadius: radii.lg,
    borderWidth: 1,
    ...Platform.select({
      ios: {
        shadowColor: '#000000',
        shadowOffset: { width: 0, height: 12 },
        shadowOpacity: 0.55,
        shadowRadius: 24,
      },
      default: {
        elevation: 0,
      },
    }),
  },
  outerDefault: {
    borderColor: colors.borderSubtle,
  },
  outerElevated: {
    borderColor: colors.borderMedium,
  },
  tintDefault: {
    backgroundColor: colors.surfaceGlass,
  },
  tintElevated: {
    backgroundColor: colors.surfaceGlassElevated,
  },
  topSpecularLine: {
    position: 'absolute',
    top: 0,
    left: 16,
    right: 16,
    height: 1,
    backgroundColor: 'rgba(245, 245, 245, 0.12)',
  },
  contentPadding: {
    padding: spacing.lg,
  },
});
