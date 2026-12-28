# Z Chatbot — Flutter Android Client

Standalone Flutter Android client for the Z Chatbot FastAPI backend and Supabase Auth.
This directory does **not** replace or modify the existing React Native (`mobile/`), web (`frontend/`), or Python (`backend/`) apps.

## Security Model

No Gemini, Tavily, ElevenLabs, or Supabase service-role secrets are ever stored in this app.
Only public client configuration is supplied at build/run time via `--dart-define`:

- `API_BASE_URL` — FastAPI backend base URL (e.g., `https://zbot-backend.onrender.com`)
- `SUPABASE_URL` — Supabase project URL
- `SUPABASE_ANON_KEY` — Supabase public anonymous/publishable key

All protected requests send the authenticated user's Supabase JWT as `Authorization: Bearer <token>`.

## Prerequisites

- Flutter SDK `>= 3.22.0` (Dart `>= 3.4.0`)
- Android Studio / Android SDK (API 34+ recommended)

## Setup & Commands

```bash
cd flutter_app
flutter pub get
```

Run in debug mode on a connected Android device or emulator:

```bash
flutter run \
  --dart-define=API_BASE_URL=https://zbot-backend.onrender.com \
  --dart-define=SUPABASE_URL=https://YOUR_PROJECT.supabase.co \
  --dart-define=SUPABASE_ANON_KEY=YOUR_SUPABASE_ANON_KEY
```

> **Note:** For a local backend on an Android emulator, use `http://10.0.2.2:8000` (and temporarily allow cleartext traffic in debug manifest only).

Build a release APK:

```bash
flutter build apk --release \
  --dart-define=API_BASE_URL=https://zbot-backend.onrender.com \
  --dart-define=SUPABASE_URL=https://YOUR_PROJECT.supabase.co \
  --dart-define=SUPABASE_ANON_KEY=YOUR_SUPABASE_ANON_KEY
```

Run static analysis and unit tests:

```bash
flutter analyze
flutter test
```

## Android Permissions & OAuth Redirect

`android/app/src/main/AndroidManifest.xml` declares:

- `android.permission.INTERNET` — FastAPI + Supabase HTTPS requests & SSE streaming
- `android.permission.RECORD_AUDIO` — optional voice dictation uploaded to `/api/voice/transcribe`
- Deep-link intent filter for `io.zbot.chat://login-callback`

In your **Supabase Dashboard -> Authentication -> URL Configuration -> Redirect URLs**, add:

```
io.zbot.chat://login-callback
```

## Architecture

- `lib/config/app_config.dart` — `--dart-define` placeholders & supported 15 voice languages
- `lib/theme/z_theme.dart` — Obsidian Monochrome Glass (dark) & Pearl-White Glass (light)
- `lib/models/chat_models.dart` — strongly typed Dart models & SSE event wrapper
- `lib/services/api_client.dart` — FastAPI client (health/config, settings, conversations CRUD/pagination, SSE `/api/chat/stream`, `/api/chat/stop`, `/api/chat/edit`, regenerate, feedback, memories, documents, voice STT/TTS, account export/delete)
- `lib/services/theme_controller.dart` — persistent theme mode (`flutter_secure_storage`)
- `lib/screens/auth_screen.dart` — email/password + Google OAuth (`supabase_flutter`)
- `lib/screens/chat_screen.dart` — drawer history (search/load-more/rename/delete/export), Markdown bubbles, web & document citations, voice record/playback, stop/regenerate/edit/copy/feedback
- `lib/screens/settings_screen.dart` — theme, 15 languages, voice controls, auto-speak, web search toggle, memory toggle, privacy export/delete, logout
- `test/models_test.dart` — model & SSE parsing unit tests
