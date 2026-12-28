/// Runtime configuration injected strictly via `--dart-define`.
///
/// NEVER place Gemini, Tavily, ElevenLabs, or Supabase service-role secrets
/// in this file or anywhere under `flutter_app/`.
class AppConfig {
  const AppConfig._();

  static const String apiBaseUrl = String.fromEnvironment(
    'API_BASE_URL',
    defaultValue: 'https://zbot-backend.onrender.com',
  );

  static const String supabaseUrl = String.fromEnvironment(
    'SUPABASE_URL',
    defaultValue: '',
  );

  static const String supabaseAnonKey = String.fromEnvironment(
    'SUPABASE_ANON_KEY',
    defaultValue: '',
  );

  static const String oauthRedirectUri = 'io.zbot.chat://login-callback';

  static String get normalizedApiBaseUrl {
    final trimmed = apiBaseUrl.trim();
    if (trimmed.endsWith('/')) {
      return trimmed.substring(0, trimmed.length - 1);
    }
    return trimmed;
  }

  static bool get isSupabaseConfigured =>
      supabaseUrl.trim().isNotEmpty && supabaseAnonKey.trim().isNotEmpty;

  static bool get isApiConfigured => normalizedApiBaseUrl.isNotEmpty;

  /// Matches backend `SUPPORTED_VOICE_LANGUAGES` (15 options including `auto`).
  static const List<String> supportedLanguages = <String>[
    'auto',
    'english',
    'tamil',
    'tanglish',
    'hindi',
    'telugu',
    'malayalam',
    'kannada',
    'bengali',
    'marathi',
    'gujarati',
    'punjabi',
    'odia',
    'assamese',
    'urdu',
  ];

  static String formatLanguageLabel(String code) {
    switch (code.toLowerCase()) {
      case 'auto':
        return 'Auto-detect';
      case 'tanglish':
        return 'Tanglish';
      default:
        if (code.isEmpty) return 'Auto-detect';
        return code[0].toUpperCase() + code.substring(1).toLowerCase();
    }
  }
}
