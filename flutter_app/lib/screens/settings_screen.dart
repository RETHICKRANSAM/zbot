import 'dart:io';

import 'package:flutter/material.dart';
import 'package:just_audio/just_audio.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';

import '../config/app_config.dart';
import '../models/chat_models.dart';
import '../services/api_client.dart';
import '../services/theme_controller.dart';
import '../theme/z_theme.dart';

class SettingsScreen extends StatefulWidget {
  const SettingsScreen({
    super.key,
    required this.apiClient,
    required this.themeController,
    required this.initialSettings,
    required this.publicConfig,
    required this.onSettingsUpdated,
    required this.onLogout,
  });

  final ApiClient apiClient;
  final ThemeController themeController;
  final UserSettings? initialSettings;
  final PublicConfig? publicConfig;
  final ValueChanged<UserSettings> onSettingsUpdated;
  final Future<void> Function() onLogout;

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  final AudioPlayer _previewPlayer = AudioPlayer();

  late String _theme;
  late String _preferredLanguage;
  late String _voiceId;
  late String _voiceLanguage;
  late double _voiceSpeed;
  late double _voiceStability;
  late double _voiceStyle;
  late bool _voiceAutoDetect;
  late bool _autoSpeak;
  late bool _webSearchEnabled;
  late bool _memoryEnabled;

  List<VoiceOption> _voices = const <VoiceOption>[];
  bool _saving = false;
  bool _previewing = false;
  bool _exporting = false;
  bool _deleting = false;
  String? _statusMessage;

  @override
  void initState() {
    super.initState();
    final s = widget.initialSettings;
    _theme = s?.theme ?? widget.themeController.modeKey;
    _preferredLanguage = s?.preferredLanguage ?? 'auto';
    _voiceId = s?.voiceId ??
        widget.publicConfig?.defaultVoiceId ??
        'Xb7hH8MSUJpSbSDYk0k2';
    _voiceLanguage = s?.voiceLanguage ?? 'auto';
    _voiceSpeed = (s?.voiceSpeed ?? 1.0).clamp(0.7, 1.2);
    _voiceStability = (s?.voiceStability ?? 0.55).clamp(0.0, 1.0);
    _voiceStyle = (s?.voiceStyle ?? 0.10).clamp(0.0, 1.0);
    _voiceAutoDetect = s?.voiceAutoDetect ?? true;
    _autoSpeak = s?.autoSpeak ?? false;
    _webSearchEnabled = s?.webSearchEnabled ?? true;
    _memoryEnabled = s?.memoryEnabled ?? true;
    _voices = widget.publicConfig?.voiceOptions ?? const <VoiceOption>[];
    _loadVoicesIfNeeded();
  }

  Future<void> _loadVoicesIfNeeded() async {
    if (_voices.isNotEmpty) return;
    try {
      final fetched = await widget.apiClient.listVoices();
      if (mounted && fetched.isNotEmpty) {
        setState(() => _voices = fetched);
      }
    } catch (_) {
      // Non-fatal when voice feature is disabled.
    }
  }

  @override
  void dispose() {
    _previewPlayer.dispose();
    super.dispose();
  }

  Future<void> _saveSettings() async {
    setState(() {
      _saving = true;
      _statusMessage = null;
    });
    try {
      await widget.themeController.setModeFromKey(_theme);
      final updated = await widget.apiClient.updateSettings(<String, dynamic>{
        'theme': _theme,
        'preferred_language': _preferredLanguage,
        'voice_id': _voiceId,
        'voice_language': _voiceLanguage,
        'voice_speed': double.parse(_voiceSpeed.toStringAsFixed(2)),
        'voice_stability': double.parse(_voiceStability.toStringAsFixed(2)),
        'voice_style': double.parse(_voiceStyle.toStringAsFixed(2)),
        'voice_auto_detect': _voiceAutoDetect,
        'auto_speak': _autoSpeak,
        'web_search_enabled': _webSearchEnabled,
        'memory_enabled': _memoryEnabled,
      });
      widget.onSettingsUpdated(updated);
      if (mounted) {
        setState(() => _statusMessage = 'Settings saved.');
      }
    } catch (err) {
      if (mounted) {
        setState(() => _statusMessage = 'Failed to save settings: $err');
      }
    } finally {
      if (mounted) {
        setState(() => _saving = false);
      }
    }
  }

  Future<void> _previewVoice() async {
    setState(() {
      _previewing = true;
      _statusMessage = null;
    });
    try {
      final bytes = await widget.apiClient.previewVoice(
        voiceId: _voiceId,
        voiceLanguage: _voiceLanguage,
        speed: _voiceSpeed,
      );
      final dir = await getTemporaryDirectory();
      final file = File('${dir.path}/z_voice_preview.mp3');
      await file.writeAsBytes(bytes, flush: true);
      await _previewPlayer.setFilePath(file.path);
      await _previewPlayer.play();
    } catch (err) {
      if (mounted) {
        setState(() => _statusMessage = 'Voice preview unavailable: $err');
      }
    } finally {
      if (mounted) {
        setState(() => _previewing = false);
      }
    }
  }

  Future<void> _exportData(String format) async {
    setState(() {
      _exporting = true;
      _statusMessage = null;
    });
    try {
      final content = await widget.apiClient.exportAccountData(format: format);
      final ext = format == 'markdown' ? 'md' : 'json';
      final dir = await getTemporaryDirectory();
      final file = File('${dir.path}/z-chatbot-export.$ext');
      await file.writeAsString(content);
      await Share.shareXFiles(
        <XFile>[XFile(file.path)],
        text: 'Z Chatbot Account Export ($format)',
      );
    } catch (err) {
      if (mounted) {
        setState(() => _statusMessage = 'Export failed: $err');
      }
    } finally {
      if (mounted) {
        setState(() => _exporting = false);
      }
    }
  }

  Future<void> _confirmDeleteAccountData() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Delete all account data?'),
        content: const Text(
          'This permanently deletes your conversations, messages, memories, '
          'documents, feedback, and profile data on the server.',
        ),
        actions: <Widget>[
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Cancel'),
          ),
          TextButton(
            style: TextButton.styleFrom(foregroundColor: ZPalette.danger),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Delete Data'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;

    setState(() {
      _deleting = true;
      _statusMessage = null;
    });
    try {
      await widget.apiClient.deleteAccountData();
      await widget.onLogout();
      if (mounted) {
        Navigator.of(context).popUntil((route) => route.isFirst);
      }
    } catch (err) {
      if (mounted) {
        setState(() => _statusMessage = 'Delete failed: $err');
      }
    } finally {
      if (mounted) {
        setState(() => _deleting = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final languages = widget.publicConfig?.voiceLanguages.isNotEmpty == true
        ? widget.publicConfig!.voiceLanguages
        : AppConfig.supportedLanguages;

    final voiceOptions = _voices;
    final hasCurrentVoice = voiceOptions.any((v) => v.id == _voiceId);
    final effectiveVoiceId = hasCurrentVoice
        ? _voiceId
        : (voiceOptions.isNotEmpty ? voiceOptions.first.id : null);

    return Scaffold(
      appBar: AppBar(
        title: const Text('Settings'),
        actions: <Widget>[
          TextButton(
            onPressed: _saving ? null : _saveSettings,
            child: _saving
                ? const SizedBox(
                    width: 16,
                    height: 16,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  )
                : const Text('Save'),
          ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: <Widget>[
          if (_statusMessage != null) ...<Widget>[
            Container(
              padding: const EdgeInsets.all(12),
              margin: const EdgeInsets.only(bottom: 14),
              decoration: ZTheme.glassDecoration(context, radius: 12),
              child: Text(_statusMessage!, style: const TextStyle(fontSize: 13)),
            ),
          ],
          _SectionCard(
            title: 'Appearance',
            child: SegmentedButton<String>(
              segments: const <ButtonSegment<String>>[
                ButtonSegment<String>(
                  value: 'dark',
                  label: Text('Obsidian'),
                  icon: Icon(Icons.dark_mode_outlined),
                ),
                ButtonSegment<String>(
                  value: 'light',
                  label: Text('Pearl'),
                  icon: Icon(Icons.light_mode_outlined),
                ),
                ButtonSegment<String>(
                  value: 'system',
                  label: Text('System'),
                  icon: Icon(Icons.brightness_auto_outlined),
                ),
              ],
              selected: <String>{_theme},
              onSelectionChanged: (values) {
                if (values.isNotEmpty) {
                  setState(() => _theme = values.first);
                  widget.themeController.setModeFromKey(values.first);
                }
              },
            ),
          ),
          const SizedBox(height: 14),
          _SectionCard(
            title: 'Intelligence & Search',
            child: Column(
              children: <Widget>[
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('Web Search'),
                  subtitle: const Text(
                    'Ground answers with live web results when relevant.',
                  ),
                  value: _webSearchEnabled,
                  onChanged: (v) => setState(() => _webSearchEnabled = v),
                ),
                const Divider(),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('Long-Term Memory'),
                  subtitle: const Text(
                    'Use your saved memories for personalized context.',
                  ),
                  value: _memoryEnabled,
                  onChanged: (v) => setState(() => _memoryEnabled = v),
                ),
              ],
            ),
          ),
          const SizedBox(height: 14),
          _SectionCard(
            title: 'Language (15 Supported)',
            child: Column(
              children: <Widget>[
                DropdownButtonFormField<String>(
                  value: languages.contains(_preferredLanguage)
                      ? _preferredLanguage
                      : 'auto',
                  decoration: const InputDecoration(
                    labelText: 'Preferred Chat Language',
                  ),
                  items: languages
                      .map(
                        (lang) => DropdownMenuItem<String>(
                          value: lang,
                          child: Text(AppConfig.formatLanguageLabel(lang)),
                        ),
                      )
                      .toList(),
                  onChanged: (value) {
                    if (value != null) {
                      setState(() => _preferredLanguage = value);
                    }
                  },
                ),
                const SizedBox(height: 14),
                DropdownButtonFormField<String>(
                  value: languages.contains(_voiceLanguage)
                      ? _voiceLanguage
                      : 'auto',
                  decoration: const InputDecoration(
                    labelText: 'Voice Speech Language',
                  ),
                  items: languages
                      .map(
                        (lang) => DropdownMenuItem<String>(
                          value: lang,
                          child: Text(AppConfig.formatLanguageLabel(lang)),
                        ),
                      )
                      .toList(),
                  onChanged: (value) {
                    if (value != null) {
                      setState(() => _voiceLanguage = value);
                    }
                  },
                ),
              ],
            ),
          ),
          const SizedBox(height: 14),
          _SectionCard(
            title: 'Voice & Audio',
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: <Widget>[
                if (voiceOptions.isNotEmpty) ...<Widget>[
                  DropdownButtonFormField<String>(
                    value: effectiveVoiceId,
                    decoration: const InputDecoration(labelText: 'Voice'),
                    items: voiceOptions
                        .map(
                          (v) => DropdownMenuItem<String>(
                            value: v.id,
                            child: Text('${v.name} · ${v.accent}'),
                          ),
                        )
                        .toList(),
                    onChanged: (value) {
                      if (value != null) {
                        setState(() => _voiceId = value);
                      }
                    },
                  ),
                  const SizedBox(height: 14),
                ],
                _SliderRow(
                  label: 'Speed',
                  value: _voiceSpeed,
                  min: 0.7,
                  max: 1.2,
                  display: '${_voiceSpeed.toStringAsFixed(2)}x',
                  onChanged: (v) => setState(() => _voiceSpeed = v),
                ),
                _SliderRow(
                  label: 'Stability',
                  value: _voiceStability,
                  min: 0.0,
                  max: 1.0,
                  display: _voiceStability.toStringAsFixed(2),
                  onChanged: (v) => setState(() => _voiceStability = v),
                ),
                _SliderRow(
                  label: 'Style',
                  value: _voiceStyle,
                  min: 0.0,
                  max: 1.0,
                  display: _voiceStyle.toStringAsFixed(2),
                  onChanged: (v) => setState(() => _voiceStyle = v),
                ),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('Auto-Speak Replies'),
                  subtitle: const Text(
                    'Read newly completed assistant messages aloud automatically.',
                  ),
                  value: _autoSpeak,
                  onChanged: (v) => setState(() => _autoSpeak = v),
                ),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('Auto-Detect Spoken Language'),
                  value: _voiceAutoDetect,
                  onChanged: (v) => setState(() => _voiceAutoDetect = v),
                ),
                const SizedBox(height: 8),
                OutlinedButton.icon(
                  onPressed: _previewing ? null : _previewVoice,
                  icon: _previewing
                      ? const SizedBox(
                          width: 16,
                          height: 16,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : const Icon(Icons.volume_up_outlined),
                  label: const Text('Preview Voice'),
                ),
              ],
            ),
          ),
          const SizedBox(height: 14),
          _SectionCard(
            title: 'Account & Privacy',
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: <Widget>[
                if (widget.initialSettings?.email != null) ...<Widget>[
                  Text(
                    widget.initialSettings!.displayName?.isNotEmpty == true
                        ? widget.initialSettings!.displayName!
                        : 'Signed-in User',
                    style: theme.textTheme.titleSmall?.copyWith(
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  Text(
                    widget.initialSettings!.email!,
                    style: theme.textTheme.bodySmall,
                  ),
                  const SizedBox(height: 12),
                ],
                Row(
                  children: <Widget>[
                    Expanded(
                      child: OutlinedButton.icon(
                        onPressed:
                            _exporting ? null : () => _exportData('json'),
                        icon: const Icon(Icons.download_outlined),
                        label: const Text('Export JSON'),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: OutlinedButton.icon(
                        onPressed:
                            _exporting ? null : () => _exportData('markdown'),
                        icon: const Icon(Icons.description_outlined),
                        label: const Text('Export MD'),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 10),
                OutlinedButton.icon(
                  onPressed: _deleting ? null : _confirmDeleteAccountData,
                  style: OutlinedButton.styleFrom(
                    foregroundColor: ZPalette.danger,
                    side: const BorderSide(color: ZPalette.danger),
                  ),
                  icon: const Icon(Icons.delete_outline),
                  label: Text(_deleting ? 'Deleting...' : 'Delete Account Data'),
                ),
                const SizedBox(height: 10),
                ElevatedButton.icon(
                  onPressed: () async {
                    await widget.onLogout();
                    if (context.mounted) {
                      Navigator.of(context).popUntil((route) => route.isFirst);
                    }
                  },
                  icon: const Icon(Icons.logout),
                  label: const Text('Log Out'),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _SectionCard extends StatelessWidget {
  const _SectionCard({
    required this.title,
    required this.child,
  });

  final String title;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: ZTheme.glassDecoration(context, radius: 16),
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: <Widget>[
          Text(
            title,
            style: Theme.of(context).textTheme.titleSmall?.copyWith(
                  fontWeight: FontWeight.w700,
                ),
          ),
          const SizedBox(height: 12),
          child,
        ],
      ),
    );
  }
}

class _SliderRow extends StatelessWidget {
  const _SliderRow({
    required this.label,
    required this.value,
    required this.min,
    required this.max,
    required this.display,
    required this.onChanged,
  });

  final String label;
  final double value;
  final double min;
  final double max;
  final String display;
  final ValueChanged<double> onChanged;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: <Widget>[
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: <Widget>[
            Text(label, style: const TextStyle(fontSize: 13)),
            Text(display, style: const TextStyle(fontSize: 12)),
          ],
        ),
        Slider(
          value: value.clamp(min, max),
          min: min,
          max: max,
          onChanged: onChanged,
        ),
      ],
    );
  }
}
