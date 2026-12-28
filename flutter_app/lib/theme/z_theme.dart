import 'package:flutter/material.dart';

/// Z Chatbot design tokens:
/// - Obsidian Monochrome Glass (dark): #080808 / #111111 / #C8C8C8 / #F5F5F5
/// - Pearl-White Glass (light): #F8F9FC / #20232B
class ZPalette {
  const ZPalette._();

  // Dark — Obsidian Monochrome Glass
  static const Color darkBackground = Color(0xFF080808);
  static const Color darkSurface = Color(0xFF111111);
  static const Color darkSurfaceElevated = Color(0xFF181818);
  static const Color darkBorder = Color(0xFF262626);
  static const Color darkAccent = Color(0xFFC8C8C8);
  static const Color darkTextPrimary = Color(0xFFF5F5F5);
  static const Color darkTextSecondary = Color(0xFFA3A3A3);

  // Light — Pearl-White Glass
  static const Color lightBackground = Color(0xFFF8F9FC);
  static const Color lightSurface = Color(0xFFFFFFFF);
  static const Color lightSurfaceElevated = Color(0xFFF1F3F8);
  static const Color lightBorder = Color(0xFFDDE2EC);
  static const Color lightAccent = Color(0xFF20232B);
  static const Color lightTextPrimary = Color(0xFF20232B);
  static const Color lightTextSecondary = Color(0xFF5A6270);

  static const Color danger = Color(0xFFD9534F);
  static const Color success = Color(0xFF4CAF50);
}

class ZTheme {
  const ZTheme._();

  static ThemeData dark() {
    const colorScheme = ColorScheme.dark(
      primary: ZPalette.darkTextPrimary,
      onPrimary: ZPalette.darkBackground,
      secondary: ZPalette.darkAccent,
      onSecondary: ZPalette.darkBackground,
      surface: ZPalette.darkSurface,
      onSurface: ZPalette.darkTextPrimary,
      error: ZPalette.danger,
      onError: Colors.white,
    );

    return ThemeData(
      useMaterial3: true,
      brightness: Brightness.dark,
      colorScheme: colorScheme,
      scaffoldBackgroundColor: ZPalette.darkBackground,
      canvasColor: ZPalette.darkSurface,
      dividerColor: ZPalette.darkBorder,
      appBarTheme: const AppBarTheme(
        backgroundColor: Color(0xE6080808),
        foregroundColor: ZPalette.darkTextPrimary,
        elevation: 0,
        surfaceTintColor: Colors.transparent,
      ),
      drawerTheme: const DrawerThemeData(
        backgroundColor: ZPalette.darkSurface,
        surfaceTintColor: Colors.transparent,
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: ZPalette.darkSurfaceElevated,
        hintStyle: const TextStyle(color: ZPalette.darkTextSecondary),
        labelStyle: const TextStyle(color: ZPalette.darkAccent),
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(14),
          borderSide: const BorderSide(color: ZPalette.darkBorder),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(14),
          borderSide: const BorderSide(color: ZPalette.darkBorder),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(14),
          borderSide: const BorderSide(color: ZPalette.darkAccent, width: 1.2),
        ),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: ZPalette.darkTextPrimary,
          foregroundColor: ZPalette.darkBackground,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(12),
          ),
          padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 13),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: ZPalette.darkTextPrimary,
          side: const BorderSide(color: ZPalette.darkBorder),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(12),
          ),
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
        ),
      ),
      dividerTheme: const DividerThemeData(
        color: ZPalette.darkBorder,
        thickness: 1,
      ),
      switchTheme: SwitchThemeData(
        thumbColor: WidgetStateProperty.resolveWith((states) {
          if (states.contains(WidgetState.selected)) {
            return ZPalette.darkBackground;
          }
          return ZPalette.darkAccent;
        }),
        trackColor: WidgetStateProperty.resolveWith((states) {
          if (states.contains(WidgetState.selected)) {
            return ZPalette.darkTextPrimary;
          }
          return ZPalette.darkSurfaceElevated;
        }),
      ),
      sliderTheme: const SliderThemeData(
        activeTrackColor: ZPalette.darkTextPrimary,
        thumbColor: ZPalette.darkTextPrimary,
        inactiveTrackColor: ZPalette.darkBorder,
      ),
    );
  }

  static ThemeData light() {
    const colorScheme = ColorScheme.light(
      primary: ZPalette.lightAccent,
      onPrimary: Colors.white,
      secondary: ZPalette.lightTextSecondary,
      onSecondary: Colors.white,
      surface: ZPalette.lightSurface,
      onSurface: ZPalette.lightTextPrimary,
      error: ZPalette.danger,
      onError: Colors.white,
    );

    return ThemeData(
      useMaterial3: true,
      brightness: Brightness.light,
      colorScheme: colorScheme,
      scaffoldBackgroundColor: ZPalette.lightBackground,
      canvasColor: ZPalette.lightSurface,
      dividerColor: ZPalette.lightBorder,
      appBarTheme: const AppBarTheme(
        backgroundColor: Color(0xEBF8F9FC),
        foregroundColor: ZPalette.lightTextPrimary,
        elevation: 0,
        surfaceTintColor: Colors.transparent,
      ),
      drawerTheme: const DrawerThemeData(
        backgroundColor: ZPalette.lightSurface,
        surfaceTintColor: Colors.transparent,
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: ZPalette.lightSurface,
        hintStyle: const TextStyle(color: ZPalette.lightTextSecondary),
        labelStyle: const TextStyle(color: ZPalette.lightTextPrimary),
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(14),
          borderSide: const BorderSide(color: ZPalette.lightBorder),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(14),
          borderSide: const BorderSide(color: ZPalette.lightBorder),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(14),
          borderSide: const BorderSide(color: ZPalette.lightAccent, width: 1.2),
        ),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: ZPalette.lightAccent,
          foregroundColor: Colors.white,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(12),
          ),
          padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 13),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: ZPalette.lightTextPrimary,
          side: const BorderSide(color: ZPalette.lightBorder),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(12),
          ),
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
        ),
      ),
      dividerTheme: const DividerThemeData(
        color: ZPalette.lightBorder,
        thickness: 1,
      ),
      switchTheme: SwitchThemeData(
        thumbColor: WidgetStateProperty.resolveWith((states) {
          if (states.contains(WidgetState.selected)) {
            return Colors.white;
          }
          return ZPalette.lightTextSecondary;
        }),
        trackColor: WidgetStateProperty.resolveWith((states) {
          if (states.contains(WidgetState.selected)) {
            return ZPalette.lightAccent;
          }
          return ZPalette.lightSurfaceElevated;
        }),
      ),
      sliderTheme: const SliderThemeData(
        activeTrackColor: ZPalette.lightAccent,
        thumbColor: ZPalette.lightAccent,
        inactiveTrackColor: ZPalette.lightBorder,
      ),
    );
  }

  /// Subtle monochrome glass card decoration that adapts to dark/light mode.
  static BoxDecoration glassDecoration(
    BuildContext context, {
    double radius = 16,
    bool elevated = false,
  }) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    if (isDark) {
      return BoxDecoration(
        color: elevated
            ? const Color(0xCC181818)
            : const Color(0xB3111111),
        borderRadius: BorderRadius.circular(radius),
        border: Border.all(
          color: elevated
              ? const Color(0x3DC8C8C8)
              : const Color(0x24C8C8C8),
        ),
      );
    }
    return BoxDecoration(
      color: elevated
          ? const Color(0xF5FFFFFF)
          : const Color(0xE8FFFFFF),
      borderRadius: BorderRadius.circular(radius),
      border: Border.all(color: ZPalette.lightBorder),
      boxShadow: const <BoxShadow>[
        BoxShadow(
          color: Color(0x0D20232B),
          blurRadius: 16,
          offset: Offset(0, 6),
        ),
      ],
    );
  }
}
