import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// Persists the user's theme mode (`system` | `light` | `dark`) securely on device.
class ThemeController extends ChangeNotifier {
  ThemeController({FlutterSecureStorage? storage})
      : _storage = storage ?? const FlutterSecureStorage();

  static const String _themeKey = 'z_chatbot_theme_mode';

  final FlutterSecureStorage _storage;
  ThemeMode _mode = ThemeMode.dark;

  ThemeMode get mode => _mode;

  String get modeKey {
    switch (_mode) {
      case ThemeMode.light:
        return 'light';
      case ThemeMode.system:
        return 'system';
      case ThemeMode.dark:
        return 'dark';
    }
  }

  Future<void> load() async {
    try {
      final saved = await _storage.read(key: _themeKey);
      if (saved != null) {
        _mode = _parse(saved);
        notifyListeners();
      }
    } catch (_) {
      // Keep default dark Obsidian theme if secure storage is unavailable.
    }
  }

  Future<void> setModeFromKey(String key) async {
    final next = _parse(key);
    if (next == _mode) return;
    _mode = next;
    notifyListeners();
    try {
      await _storage.write(key: _themeKey, value: modeKey);
    } catch (_) {
      // Non-fatal persistence failure.
    }
  }

  static ThemeMode _parse(String value) {
    switch (value.toLowerCase()) {
      case 'light':
        return ThemeMode.light;
      case 'system':
        return ThemeMode.system;
      default:
        return ThemeMode.dark;
    }
  }
}
