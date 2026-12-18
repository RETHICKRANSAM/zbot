import 'react-native-gesture-handler';

import { useCallback, useEffect, useState } from 'react';
import { StyleSheet } from 'react-native';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { colors } from '@/theme/tokens';

void SplashScreen.preventAutoHideAsync().catch(() => undefined);

try {
  SplashScreen.setOptions({
    duration: 250,
    fade: true,
  });
} catch {
  // Ignore on runtimes where splash animation options are unsupported.
}

export default function RootLayout() {
  const [isLayoutReady, setIsLayoutReady] = useState(false);

  const handleLayoutRootView = useCallback(() => {
    setIsLayoutReady(true);
  }, []);

  useEffect(() => {
    if (!isLayoutReady) {
      return;
    }
    void SplashScreen.hideAsync().catch(() => undefined);
  }, [isLayoutReady]);

  // Safety timeout ensures splash never stays pinned if an embedding host skips onLayout.
  useEffect(() => {
    const timer = setTimeout(() => {
      void SplashScreen.hideAsync().catch(() => undefined);
    }, 1500);
    return () => clearTimeout(timer);
  }, []);

  return (
    <GestureHandlerRootView style={styles.root} onLayout={handleLayoutRootView}>
      <SafeAreaProvider>
        <StatusBar style="light" />
        <Stack
          screenOptions={{
            headerShown: false,
            contentStyle: { backgroundColor: colors.obsidian },
            animation: 'fade',
          }}
        >
          <Stack.Screen name="index" />
          <Stack.Screen name="(auth)/index" />
          <Stack.Screen name="(app)/index" />
          <Stack.Screen name="settings" />
        </Stack>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.obsidian,
  },
});
