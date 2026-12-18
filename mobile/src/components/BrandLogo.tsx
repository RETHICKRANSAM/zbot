import { useId } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Circle, Defs, LinearGradient, Path, Stop } from 'react-native-svg';

import { colors } from '@/theme/tokens';

export type BrandLogoSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

export interface BrandLogoProps {
  size?: BrandLogoSize;
  glow?: boolean;
  style?: StyleProp<ViewStyle>;
}

const CONTAINER_METRICS: Record<
  BrandLogoSize,
  { box: number; radius: number; icon: number }
> = {
  xs: { box: 28, radius: 8, icon: 14 },
  sm: { box: 34, radius: 11, icon: 17 },
  md: { box: 42, radius: 13, icon: 21 },
  lg: { box: 52, radius: 16, icon: 26 },
  xl: { box: 64, radius: 20, icon: 32 },
};

export function BrandLogo({ size = 'md', glow = false, style }: BrandLogoProps) {
  const rawId = useId();
  const gradId = `z-grad-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const metrics = CONTAINER_METRICS[size];

  return (
    <View style={[styles.wrapper, style]}>
      {glow ? (
        <View
          pointerEvents="none"
          style={[
            styles.glowHalo,
            {
              width: metrics.box + 18,
              height: metrics.box + 18,
              borderRadius: metrics.radius + 8,
            },
          ]}
        />
      ) : null}

      <View
        style={[
          styles.badge,
          {
            width: metrics.box,
            height: metrics.box,
            borderRadius: metrics.radius,
          },
        ]}
      >
        <View pointerEvents="none" style={styles.innerSheen} />
        <Svg width={metrics.icon} height={metrics.icon} viewBox="0 0 24 24" fill="none">
          <Defs>
            <LinearGradient
              id={gradId}
              x1="4"
              y1="6"
              x2="20"
              y2="18"
              gradientUnits="userSpaceOnUse"
            >
              <Stop offset="0%" stopColor={colors.white} />
              <Stop offset="55%" stopColor={colors.silver} />
              <Stop offset="100%" stopColor="#999999" />
            </LinearGradient>
          </Defs>
          <Path
            d="M6.25 7H17.75L6.5 17H17.75"
            stroke={`url(#${gradId})`}
            strokeWidth={2.4}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <Circle cx={17.75} cy={7} r={1.35} fill={colors.white} />
          <Circle cx={6.5} cy={17} r={1.15} fill="#999999" />
        </Svg>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    position: 'relative',
    alignItems: 'center',
    justifyContent: 'center',
  },
  glowHalo: {
    position: 'absolute',
    backgroundColor: 'rgba(200, 200, 200, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(200, 200, 200, 0.12)',
  },
  badge: {
    position: 'relative',
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.graphite,
    borderWidth: 1,
    borderColor: 'rgba(200, 200, 200, 0.25)',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.6,
    shadowRadius: 14,
    elevation: 8,
  },
  innerSheen: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: '48%',
    backgroundColor: 'rgba(200, 200, 200, 0.08)',
  },
});
