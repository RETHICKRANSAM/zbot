import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_markdown/flutter_markdown.dart';
import 'package:http/http.dart' as http;
import 'package:just_audio/just_audio.dart';
import 'package:path_provider/path_provider.dart';
import 'package:record/record.dart';
import 'package:share_plus/share_plus.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import 'package:url_launcher/url_launcher.dart' as launcher;

import '../models/chat_models.dart';
import '../services/api_client.dart';
import '../services/theme_controller.dart';
import '../theme/z_theme.dart';
import 'settings_screen.dart';

class ChatScreen extends StatefulWidget {
  const ChatScreen({
    super.key,
    required this.themeController,
  });

  final ThemeController themeController;

  @override
  State<ChatScreen> createState() => _ChatScreenState();
}

class _ChatScreenState extends State<ChatScreen> {
  static const int _pageSize = 50;

  late final ApiClient _apiClient;
  final TextEditingController _composerController = TextEditingController();
  final TextEditingController _searchController = TextEditingController();
  final ScrollController _scrollController = ScrollController();
  final AudioRecorder _audioRecorder = AudioRecorder();
  final AudioPlayer _audioPlayer = AudioPlayer();

  PublicConfig? _publicConfig;
  UserSettings? _settings;
  List<Conversation> _conversations = <Conversation>[];
  bool _hasMoreConversations = false;
  bool _loadingConversations = false;
  String? _activeConversationId;
  List<ChatMessage> _messages = <ChatMessage>[];
  final Map<String, int> _feedbackByMessageId = <String, int>{};

  bool _isStreaming = false;
  String? _streamingMessageId;
  http.Client? _activeStreamClient;

  bool _isRecording = false;
  bool _isTranscribing = false;
  String? _speakingMessageId;

  String? _statusBanner;
  Timer? _searchDebounce;

  @override
  void initState() {
    super.initState();
    _apiClient = ApiClient(
      tokenProvider: () =>
          Supabase.instance.client.auth.currentSession?.accessToken,
    );
    _bootstrap();
  }

  @override
  void dispose() {
    _searchDebounce?.cancel();
    _activeStreamClient?.close();
    _composerController.dispose();
    _searchController.dispose();
    _scrollController.dispose();
    _audioRecorder.dispose();
    _audioPlayer.dispose();
    _apiClient.dispose();
    super.dispose();
  }

  Future<void> _bootstrap() async {
    await Future.wait(<Future<void>>[
      _loadConfig(),
      _loadSettings(),
      _loadConversations(reset: true),
    ]);
  }

  Future<void> _loadConfig() async {
    try {
      final cfg = await _apiClient.getPublicConfig();
      if (mounted) setState(() => _publicConfig = cfg);
    } catch (_) {
      // Non-fatal; app still functions with defaults.
    }
  }

  Future<void> _loadSettings() async {
    try {
      final settings = await _apiClient.getSettings();
      if (mounted) {
        setState(() => _settings = settings);
        await widget.themeController.setModeFromKey(settings.theme);
      }
    } catch (_) {
      // Non-fatal on initial load.
    }
  }

  Future<void> _loadConversations({bool reset = false}) async {
    if (_loadingConversations) return;
    setState(() => _loadingConversations = true);
    try {
      final offset = reset ? 0 : _conversations.length;
      final fetched = await _apiClient.listConversations(
        query: _searchController.text,
        limit: _pageSize,
        offset: offset,
      );
      if (mounted) {
        setState(() {
          if (reset) {
            _conversations = fetched;
          } else {
            final existingIds = _conversations.map((c) => c.id).toSet();
            _conversations = <Conversation>[
              ..._conversations,
              ...fetched.where((c) => !existingIds.contains(c.id)),
            ];
          }
          _hasMoreConversations = fetched.length == _pageSize;
        });
      }
    } catch (err) {
      if (mounted) {
        setState(() => _statusBanner = 'Could not load conversations: $err');
      }
    } finally {
      if (mounted) {
        setState(() => _loadingConversations = false);
      }
    }
  }

  Future<void> _selectConversation(String conversationId) async {
    if (_isStreaming) await _stopStream();
    try {
      final detail = await _apiClient.getConversation(conversationId);
      if (mounted) {
        setState(() {
          _activeConversationId = detail.conversation.id;
          _messages = detail.messages;
          _statusBanner = null;
        });
        _scrollToBottom();
      }
    } catch (err) {
      if (mounted) {
        setState(() => _statusBanner = 'Could not open chat: $err');
      }
    }
  }

  void _startNewChat() {
    if (_isStreaming) _stopStream();
    setState(() {
      _activeConversationId = null;
      _messages = <ChatMessage>[];
      _statusBanner = null;
    });
  }

  Future<void> _renameConversationDialog(Conversation conv) async {
    final controller = TextEditingController(text: conv.title);
    final newTitle = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Rename Chat'),
        content: TextField(
          controller: controller,
          autofocus: true,
          maxLength: 120,
          decoration: const InputDecoration(hintText: 'Conversation title'),
        ),
        actions: <Widget>[
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(),
            child: const Text('Cancel'),
          ),
          ElevatedButton(
            onPressed: () => Navigator.of(ctx).pop(controller.text.trim()),
            child: const Text('Save'),
          ),
        ],
      ),
    );
    controller.dispose();
    if (newTitle == null || newTitle.isEmpty || newTitle == conv.title) return;

    try {
      final updated = await _apiClient.renameConversation(conv.id, newTitle);
      if (mounted) {
        setState(() {
          _conversations = _conversations
              .map((c) => c.id == updated.id ? updated : c)
              .toList();
        });
      }
    } catch (err) {
      if (mounted) {
        setState(() => _statusBanner = 'Rename failed: $err');
      }
    }
  }

  Future<void> _deleteConversation(Conversation conv) async {
    try {
      await _apiClient.deleteConversation(conv.id);
      if (mounted) {
        setState(() {
          _conversations.removeWhere((c) => c.id == conv.id);
          if (_activeConversationId == conv.id) {
            _activeConversationId = null;
            _messages = <ChatMessage>[];
          }
        });
      }
    } catch (err) {
      if (mounted) {
        setState(() => _statusBanner = 'Delete failed: $err');
      }
    }
  }

  Future<void> _exportActiveConversationMarkdown() async {
    if (_messages.isEmpty) return;
    final conv = _conversations.firstWhere(
      (c) => c.id == _activeConversationId,
      orElse: () => Conversation(
        id: 'chat',
        userId: '',
        title: 'Z Chatbot Conversation',
        createdAt: DateTime.now(),
        updatedAt: DateTime.now(),
      ),
    );
    final buffer = StringBuffer()..writeln('# ${conv.title}\n');
    for (final msg in _messages) {
      final label = msg.isUser ? 'User' : 'Assistant';
      buffer
        ..writeln('## $label')
        ..writeln()
        ..writeln(msg.content)
        ..writeln();
    }
    await Share.share(buffer.toString(), subject: conv.title);
  }

  Future<void> _sendMessage({
    String? overrideContent,
    bool voiceMode = false,
    String? sttLanguageCode,
    double? sttLanguageProbability,
  }) async {
    final text = (overrideContent ?? _composerController.text).trim();
    if (text.isEmpty || _isStreaming) return;
    if (overrideContent == null) {
      _composerController.clear();
    }

    final stream = _apiClient.streamChat(
      conversationId: _activeConversationId,
      content: text,
      webSearch: _settings?.webSearchEnabled,
      voiceMode: voiceMode,
      voiceLanguage: _settings?.voiceLanguage,
      sttLanguageCode: sttLanguageCode,
      sttLanguageProbability: sttLanguageProbability,
      streamClient: _newStreamClient(),
    );
    await _consumeChatStream(stream);
  }

  Future<void> _regenerateAssistantMessage(ChatMessage assistantMessage) async {
    final convId = _activeConversationId;
    if (convId == null || _isStreaming) return;
    final stream = _apiClient.regenerateMessage(
      conversationId: convId,
      targetMessageId: assistantMessage.id,
      webSearch: _settings?.webSearchEnabled,
      streamClient: _newStreamClient(),
    );
    await _consumeChatStream(stream);
  }

  Future<void> _editUserMessageDialog(ChatMessage userMessage) async {
    final convId = _activeConversationId;
    if (convId == null || _isStreaming) return;
    final controller = TextEditingController(text: userMessage.content);
    final updated = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Edit Message'),
        content: TextField(
          controller: controller,
          maxLines: 5,
          minLines: 2,
          decoration: const InputDecoration(hintText: 'Update your prompt...'),
        ),
        actions: <Widget>[
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(),
            child: const Text('Cancel'),
          ),
          ElevatedButton(
            onPressed: () => Navigator.of(ctx).pop(controller.text.trim()),
            child: const Text('Save & Resend'),
          ),
        ],
      ),
    );
    controller.dispose();
    if (updated == null || updated.isEmpty) return;

    final stream = _apiClient.editMessageStream(
      conversationId: convId,
      messageId: userMessage.id,
      content: updated,
      webSearch: _settings?.webSearchEnabled,
      streamClient: _newStreamClient(),
    );
    await _consumeChatStream(stream);
  }

  http.Client _newStreamClient() {
    _activeStreamClient?.close();
    final client = http.Client();
    _activeStreamClient = client;
    return client;
  }

  Future<void> _consumeChatStream(Stream<ChatSseEvent> stream) async {
    setState(() {
      _isStreaming = true;
      _statusBanner = null;
    });

    ChatMessage? completedAssistant;

    try {
      await for (final event in stream) {
        if (!mounted) break;
        switch (event.event) {
          case 'meta':
            _handleMetaEvent(event.data);
          case 'document_citations':
            _handleDocCitationsEvent(event.data);
          case 'search_status':
            _handleSearchStatusEvent(event.data);
          case 'delta':
            _handleDeltaEvent(event.data);
          case 'done':
            completedAssistant = _handleDoneEvent(event.data);
          case 'error':
            final msg = (event.data['message'] ?? 'Stream error occurred.').toString();
            setState(() => _statusBanner = msg);
        }
      }
    } on http.ClientException {
      // Expected when the user explicitly stops the stream.
    } catch (err) {
      if (mounted) {
        setState(() => _statusBanner = 'Chat failed: $err');
      }
    } finally {
      _activeStreamClient?.close();
      _activeStreamClient = null;
      if (mounted) {
        setState(() {
          _isStreaming = false;
          _streamingMessageId = null;
        });
      }
    }

    if (completedAssistant != null &&
        (_settings?.autoSpeak ?? false) &&
        completedAssistant.content.trim().isNotEmpty &&
        completedAssistant.status == 'completed') {
      await _speakMessage(completedAssistant);
    }
  }

  void _handleMetaEvent(Map<String, dynamic> data) {
    final convRaw = data['conversation'];
    final userRaw = data['user_message'];
    final asstRaw = data['assistant_message'];

    setState(() {
      if (convRaw is Map<String, dynamic>) {
        final conv = Conversation.fromJson(convRaw);
        _activeConversationId = conv.id;
        _conversations.removeWhere((c) => c.id == conv.id);
        _conversations.insert(0, conv);
      }
      if (userRaw is Map<String, dynamic>) {
        _upsertMessage(ChatMessage.fromJson(userRaw));
      }
      if (asstRaw is Map<String, dynamic>) {
        final asst = ChatMessage.fromJson(asstRaw);
        _streamingMessageId = asst.id;
        _upsertMessage(asst);
      }
    });
    _scrollToBottom();
  }

  void _handleDocCitationsEvent(Map<String, dynamic> data) {
    final messageId = data['message_id']?.toString();
    final rawList = data['citations'];
    if (messageId == null || rawList is! List) return;
    final citations = rawList
        .whereType<Map<String, dynamic>>()
        .map(DocumentCitation.fromJson)
        .toList();
    setState(() {
      final index = _messages.indexWhere((m) => m.id == messageId);
      if (index != -1) {
        _messages[index] = _messages[index].copyWith(
          documentCitations: citations,
        );
      }
    });
  }

  void _handleSearchStatusEvent(Map<String, dynamic> data) {
    final messageId = data['message_id']?.toString();
    if (messageId == null) return;
    final rawSources = data['sources'];
    final sources = rawSources is List
        ? rawSources
            .whereType<Map<String, dynamic>>()
            .map(WebSearchSource.fromJson)
            .toList()
        : const <WebSearchSource>[];
    final status = data['status']?.toString();
    setState(() {
      final index = _messages.indexWhere((m) => m.id == messageId);
      if (index != -1) {
        _messages[index] = _messages[index].copyWith(
          webSources: sources.isNotEmpty ? sources : _messages[index].webSources,
          searchStatus: status,
        );
      }
    });
  }

  void _handleDeltaEvent(Map<String, dynamic> data) {
    final messageId = data['message_id']?.toString() ?? _streamingMessageId;
    final text = (data['text'] ?? '').toString();
    if (messageId == null || text.isEmpty) return;

    setState(() {
      final index = _messages.indexWhere((m) => m.id == messageId);
      if (index != -1) {
        final current = _messages[index];
        _messages[index] = current.copyWith(
          content: current.content + text,
          status: 'streaming',
        );
      }
    });
    _scrollToBottom();
  }

  ChatMessage? _handleDoneEvent(Map<String, dynamic> data) {
    final raw = data['message'];
    if (raw is! Map<String, dynamic>) return null;
    final saved = ChatMessage.fromJson(raw);
    setState(() {
      _upsertMessage(saved);
    });
    _scrollToBottom();
    return saved;
  }

  void _upsertMessage(ChatMessage msg) {
    final index = _messages.indexWhere((m) => m.id == msg.id);
    if (index == -1) {
      _messages.add(msg);
    } else {
      _messages[index] = msg;
    }
  }

  Future<void> _stopStream() async {
    final convId = _activeConversationId;
    final msgId = _streamingMessageId;
    _activeStreamClient?.close();
    _activeStreamClient = null;
    if (mounted) {
      setState(() {
        _isStreaming = false;
        _streamingMessageId = null;
      });
    }
    if (convId != null && msgId != null) {
      try {
        final result = await _apiClient.stopChat(
          conversationId: convId,
          messageId: msgId,
        );
        if (mounted) {
          setState(() {
            final idx = _messages.indexWhere((m) => m.id == msgId);
            if (idx != -1) {
              _messages[idx] = _messages[idx].copyWith(
                content: result.content,
                status: result.status,
              );
            }
          });
        }
      } catch (_) {
        // Non-fatal stop error.
      }
    }
  }

  Future<void> _submitFeedback(ChatMessage message, int rating) async {
    setState(() => _feedbackByMessageId[message.id] = rating);
    try {
      await _apiClient.submitFeedback(messageId: message.id, rating: rating);
    } catch (err) {
      if (mounted) {
        setState(() => _statusBanner = 'Feedback failed: $err');
      }
    }
  }

  Future<void> _toggleVoiceRecording() async {
    if (_isTranscribing) return;
    if (_isRecording) {
      setState(() {
        _isRecording = false;
        _isTranscribing = true;
      });
      try {
        final path = await _audioRecorder.stop();
        if (path != null) {
          final result = await _apiClient.transcribeVoice(
            filePath: path,
            voiceLanguage: _settings?.voiceLanguage,
            autoDetect: _settings?.voiceAutoDetect,
          );
          if (result.text.trim().isNotEmpty && mounted) {
            await _sendMessage(
              overrideContent: result.text.trim(),
              voiceMode: true,
              sttLanguageCode: result.languageCode,
              sttLanguageProbability: result.languageProbability,
            );
          }
        }
      } catch (err) {
        if (mounted) {
          setState(() => _statusBanner = 'Voice transcription failed: $err');
        }
      } finally {
        if (mounted) setState(() => _isTranscribing = false);
      }
      return;
    }

    final hasPerm = await _audioRecorder.hasPermission();
    if (!hasPerm) {
      if (mounted) {
        setState(() => _statusBanner = 'Microphone permission is required for voice input.');
      }
      return;
    }
    final dir = await getTemporaryDirectory();
    final path = '${dir.path}/z_voice_input.m4a';
    await _audioRecorder.start(
      const RecordConfig(encoder: AudioEncoder.aacLc),
      path: path,
    );
    if (mounted) {
      setState(() => _isRecording = true);
    }
  }

  Future<void> _speakMessage(ChatMessage message) async {
    if (_speakingMessageId == message.id) {
      await _audioPlayer.stop();
      if (mounted) setState(() => _speakingMessageId = null);
      return;
    }
    setState(() => _speakingMessageId = message.id);
    try {
      final bytes = await _apiClient.synthesizeVoice(
        text: message.content,
        voiceId: _settings?.voiceId,
        voiceLanguage: _settings?.voiceLanguage,
        speed: _settings?.voiceSpeed,
        stability: _settings?.voiceStability,
        similarityBoost: _settings?.voiceSimilarityBoost,
        style: _settings?.voiceStyle,
      );
      final dir = await getTemporaryDirectory();
      final file = File('${dir.path}/z_tts_${message.id}.mp3');
      await file.writeAsBytes(bytes, flush: true);
      await _audioPlayer.setFilePath(file.path);
      await _audioPlayer.play();
    } catch (err) {
      if (mounted) {
        setState(() => _statusBanner = 'Audio playback failed: $err');
      }
    } finally {
      if (mounted && _speakingMessageId == message.id) {
        setState(() => _speakingMessageId = null);
      }
    }
  }

  Future<void> _logout() async {
    await _audioPlayer.stop();
    await Supabase.instance.client.auth.signOut();
  }

  void _openSettings() {
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => SettingsScreen(
          apiClient: _apiClient,
          themeController: widget.themeController,
          initialSettings: _settings,
          publicConfig: _publicConfig,
          onSettingsUpdated: (updated) {
            if (mounted) setState(() => _settings = updated);
          },
          onLogout: _logout,
        ),
      ),
    );
  }

  void _scrollToBottom() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!_scrollController.hasClients) return;
      _scrollController.animateTo(
        _scrollController.position.maxScrollExtent,
        duration: const Duration(milliseconds: 220),
        curve: Curves.easeOut,
      );
    });
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final activeTitle = _activeConversationId == null
        ? 'Z Chatbot'
        : _conversations
            .firstWhere(
              (c) => c.id == _activeConversationId,
              orElse: () => Conversation(
                id: '',
                userId: '',
                title: 'Chat',
                createdAt: DateTime.now(),
                updatedAt: DateTime.now(),
              ),
            )
            .title;

    return Scaffold(
      appBar: AppBar(
        title: Text(
          activeTitle,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
        ),
        actions: <Widget>[
          if (_messages.isNotEmpty)
            IconButton(
              tooltip: 'Export Markdown',
              icon: const Icon(Icons.ios_share_outlined),
              onPressed: _exportActiveConversationMarkdown,
            ),
          IconButton(
            tooltip: 'New Chat',
            icon: const Icon(Icons.add_comment_outlined),
            onPressed: _startNewChat,
          ),
          IconButton(
            tooltip: 'Settings',
            icon: const Icon(Icons.tune),
            onPressed: _openSettings,
          ),
        ],
      ),
      drawer: _buildHistoryDrawer(context),
      body: Column(
        children: <Widget>[
          if (_statusBanner != null)
            Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
              color: isDark
                  ? const Color(0x33D9534F)
                  : const Color(0x1AD9534F),
              child: Row(
                children: <Widget>[
                  Expanded(
                    child: Text(
                      _statusBanner!,
                      style: const TextStyle(fontSize: 12),
                    ),
                  ),
                  IconButton(
                    icon: const Icon(Icons.close, size: 16),
                    onPressed: () => setState(() => _statusBanner = null),
                  ),
                ],
              ),
            ),
          Expanded(
            child: _messages.isEmpty
                ? _buildEmptyState(context)
                : ListView.builder(
                    controller: _scrollController,
                    padding: const EdgeInsets.fromLTRB(14, 12, 14, 18),
                    itemCount: _messages.length,
                    itemBuilder: (ctx, index) {
                      final msg = _messages[index];
                      return _MessageBubble(
                        message: msg,
                        feedbackRating: _feedbackByMessageId[msg.id],
                        isSpeaking: _speakingMessageId == msg.id,
                        onCopy: () {
                          Clipboard.setData(ClipboardData(text: msg.content));
                          ScaffoldMessenger.of(context).showSnackBar(
                            const SnackBar(
                              content: Text('Copied to clipboard'),
                              duration: Duration(seconds: 1),
                            ),
                          );
                        },
                        onEdit: msg.isUser
                            ? () => _editUserMessageDialog(msg)
                            : null,
                        onRegenerate: msg.isAssistant && !msg.isStreaming
                            ? () => _regenerateAssistantMessage(msg)
                            : null,
                        onSpeak: msg.isAssistant && !msg.isStreaming
                            ? () => _speakMessage(msg)
                            : null,
                        onFeedback: msg.isAssistant && !msg.isStreaming
                            ? (rating) => _submitFeedback(msg, rating)
                            : null,
                      );
                    },
                  ),
          ),
          _buildComposer(context),
        ],
      ),
    );
  }

  Widget _buildEmptyState(BuildContext context) {
    final theme = Theme.of(context);
    final isDark = theme.brightness == Brightness.dark;
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(28),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            Container(
              width: 60,
              height: 60,
              decoration: ZTheme.glassDecoration(context, radius: 18),
              alignment: Alignment.center,
              child: Text(
                'Z',
                style: theme.textTheme.headlineMedium?.copyWith(
                  fontWeight: FontWeight.w800,
                ),
              ),
            ),
            const SizedBox(height: 16),
            Text(
              'How can I help today?',
              style: theme.textTheme.titleMedium?.copyWith(
                fontWeight: FontWeight.w600,
              ),
            ),
            const SizedBox(height: 6),
            Text(
              'Ask anything, dictate in 15 languages, or browse grounded citations.',
              textAlign: TextAlign.center,
              style: theme.textTheme.bodySmall?.copyWith(
                color: isDark
                    ? ZPalette.darkTextSecondary
                    : ZPalette.lightTextSecondary,
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildHistoryDrawer(BuildContext context) {
    return Drawer(
      child: SafeArea(
        child: Column(
          children: <Widget>[
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
              child: Row(
                children: <Widget>[
                  const Expanded(
                    child: Text(
                      'Conversations',
                      style: TextStyle(
                        fontSize: 18,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                  IconButton(
                    tooltip: 'New Chat',
                    icon: const Icon(Icons.add),
                    onPressed: () {
                      Navigator.of(context).pop();
                      _startNewChat();
                    },
                  ),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
              child: TextField(
                controller: _searchController,
                decoration: const InputDecoration(
                  hintText: 'Search chats...',
                  prefixIcon: Icon(Icons.search, size: 20),
                  isDense: true,
                ),
                onChanged: (_) {
                  _searchDebounce?.cancel();
                  _searchDebounce = Timer(
                    const Duration(milliseconds: 300),
                    () => _loadConversations(reset: true),
                  );
                },
              ),
            ),
            const Divider(),
            Expanded(
              child: ListView.builder(
                itemCount:
                    _conversations.length + (_hasMoreConversations ? 1 : 0),
                itemBuilder: (ctx, index) {
                  if (index == _conversations.length) {
                    return Padding(
                      padding: const EdgeInsets.all(12),
                      child: OutlinedButton(
                        onPressed: _loadingConversations
                            ? null
                            : () => _loadConversations(reset: false),
                        child: Text(
                          _loadingConversations ? 'Loading...' : 'Load more',
                        ),
                      ),
                    );
                  }
                  final conv = _conversations[index];
                  final selected = conv.id == _activeConversationId;
                  return ListTile(
                    selected: selected,
                    title: Text(
                      conv.title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                    onTap: () {
                      Navigator.of(context).pop();
                      _selectConversation(conv.id);
                    },
                    trailing: PopupMenuButton<String>(
                      onSelected: (action) {
                        if (action == 'rename') {
                          _renameConversationDialog(conv);
                        } else if (action == 'delete') {
                          _deleteConversation(conv);
                        }
                      },
                      itemBuilder: (_) => const <PopupMenuEntry<String>>[
                        PopupMenuItem<String>(
                          value: 'rename',
                          child: Text('Rename'),
                        ),
                        PopupMenuItem<String>(
                          value: 'delete',
                          child: Text('Delete'),
                        ),
                      ],
                    ),
                  );
                },
              ),
            ),
            const Divider(),
            ListTile(
              leading: const Icon(Icons.settings_outlined),
              title: const Text('Settings'),
              onTap: () {
                Navigator.of(context).pop();
                _openSettings();
              },
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildComposer(BuildContext context) {
    return SafeArea(
      top: false,
      child: Container(
        margin: const EdgeInsets.fromLTRB(12, 6, 12, 10),
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
        decoration: ZTheme.glassDecoration(context, radius: 18, elevated: true),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.end,
          children: <Widget>[
            IconButton(
              tooltip: _isRecording ? 'Stop Recording' : 'Voice Input',
              icon: _isTranscribing
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : Icon(
                      _isRecording ? Icons.stop_circle : Icons.mic_none_outlined,
                      color: _isRecording ? ZPalette.danger : null,
                    ),
              onPressed: _isStreaming ? null : _toggleVoiceRecording,
            ),
            Expanded(
              child: TextField(
                controller: _composerController,
                minLines: 1,
                maxLines: 5,
                textInputAction: TextInputAction.send,
                onSubmitted: (_) => _sendMessage(),
                decoration: const InputDecoration(
                  hintText: 'Message Z...',
                  border: InputBorder.none,
                  enabledBorder: InputBorder.none,
                  focusedBorder: InputBorder.none,
                  filled: false,
                  contentPadding: EdgeInsets.symmetric(vertical: 10),
                ),
              ),
            ),
            if (_isStreaming)
              IconButton(
                tooltip: 'Stop',
                icon: const Icon(Icons.stop_circle_outlined),
                onPressed: _stopStream,
              )
            else
              IconButton(
                tooltip: 'Send',
                icon: const Icon(Icons.arrow_upward_rounded),
                onPressed: () => _sendMessage(),
              ),
          ],
        ),
      ),
    );
  }
}

class _MessageBubble extends StatelessWidget {
  const _MessageBubble({
    required this.message,
    required this.feedbackRating,
    required this.isSpeaking,
    required this.onCopy,
    this.onEdit,
    this.onRegenerate,
    this.onSpeak,
    this.onFeedback,
  });

  final ChatMessage message;
  final int? feedbackRating;
  final bool isSpeaking;
  final VoidCallback onCopy;
  final VoidCallback? onEdit;
  final VoidCallback? onRegenerate;
  final VoidCallback? onSpeak;
  final ValueChanged<int>? onFeedback;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final isDark = theme.brightness == Brightness.dark;
    final isUser = message.isUser;

    return Align(
      alignment: isUser ? Alignment.centerRight : Alignment.centerLeft,
      child: Container(
        margin: const EdgeInsets.symmetric(vertical: 6),
        constraints: BoxConstraints(
          maxWidth: MediaQuery.of(context).size.width * 0.86,
        ),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
        decoration: isUser
            ? BoxDecoration(
                color: isDark
                    ? ZPalette.darkSurfaceElevated
                    : ZPalette.lightAccent,
                borderRadius: BorderRadius.circular(16),
                border: Border.all(
                  color: isDark ? ZPalette.darkBorder : ZPalette.lightAccent,
                ),
              )
            : ZTheme.glassDecoration(context, radius: 16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            if (isUser)
              SelectableText(
                message.content,
                style: TextStyle(
                  color: isDark ? ZPalette.darkTextPrimary : Colors.white,
                  fontSize: 15,
                  height: 1.45,
                ),
              )
            else if (message.content.isEmpty && message.isStreaming)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 4),
                child: SizedBox(
                  width: 18,
                  height: 18,
                  child: CircularProgressIndicator(strokeWidth: 2),
                ),
              )
            else
              MarkdownBody(
                data: message.content,
                selectable: true,
                onTapLink: (_, href, __) {
                  if (href == null) return;
                  final uri = Uri.tryParse(href);
                  if (uri != null) {
                    launcher.launchUrl(
                      uri,
                      mode: launcher.LaunchMode.externalApplication,
                    );
                  }
                },
              ),
            if (message.webSources.isNotEmpty) ...<Widget>[
              const SizedBox(height: 10),
              _SourcesExpansion(
                title: 'Web Sources (${message.webSources.length})',
                icon: Icons.public,
                children: message.webSources
                    .map(
                      (s) => ListTile(
                        dense: true,
                        contentPadding: EdgeInsets.zero,
                        title: Text(
                          s.title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(fontSize: 12),
                        ),
                        subtitle: Text(
                          s.url,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(fontSize: 11),
                        ),
                        onTap: () {
                          final uri = Uri.tryParse(s.url);
                          if (uri != null) {
                            launcher.launchUrl(
                              uri,
                              mode: launcher.LaunchMode.externalApplication,
                            );
                          }
                        },
                      ),
                    )
                    .toList(),
              ),
            ],
            if (message.documentCitations.isNotEmpty) ...<Widget>[
              const SizedBox(height: 8),
              _SourcesExpansion(
                title: 'Document Citations (${message.documentCitations.length})',
                icon: Icons.menu_book_outlined,
                children: message.documentCitations
                    .map(
                      (c) => ListTile(
                        dense: true,
                        contentPadding: EdgeInsets.zero,
                        title: Text(
                          c.label,
                          style: const TextStyle(fontSize: 12),
                        ),
                        subtitle: Text(
                          'Similarity ${(c.similarity * 100).toStringAsFixed(0)}%',
                          style: const TextStyle(fontSize: 11),
                        ),
                      ),
                    )
                    .toList(),
              ),
            ],
            const SizedBox(height: 6),
            Wrap(
              spacing: 4,
              children: <Widget>[
                _ActionIcon(
                  icon: Icons.copy_outlined,
                  tooltip: 'Copy',
                  onTap: onCopy,
                ),
                if (onEdit != null)
                  _ActionIcon(
                    icon: Icons.edit_outlined,
                    tooltip: 'Edit',
                    onTap: onEdit!,
                  ),
                if (onSpeak != null)
                  _ActionIcon(
                    icon: isSpeaking
                        ? Icons.stop_circle_outlined
                        : Icons.volume_up_outlined,
                    tooltip: isSpeaking ? 'Stop audio' : 'Read aloud',
                    onTap: onSpeak!,
                  ),
                if (onRegenerate != null)
                  _ActionIcon(
                    icon: Icons.refresh,
                    tooltip: 'Regenerate',
                    onTap: onRegenerate!,
                  ),
                if (onFeedback != null) ...<Widget>[
                  _ActionIcon(
                    icon: feedbackRating == 1
                        ? Icons.thumb_up
                        : Icons.thumb_up_outlined,
                    tooltip: 'Good response',
                    onTap: () => onFeedback!(1),
                  ),
                  _ActionIcon(
                    icon: feedbackRating == -1
                        ? Icons.thumb_down
                        : Icons.thumb_down_outlined,
                    tooltip: 'Poor response',
                    onTap: () => onFeedback!(-1),
                  ),
                ],
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _SourcesExpansion extends StatelessWidget {
  const _SourcesExpansion({
    required this.title,
    required this.icon,
    required this.children,
  });

  final String title;
  final IconData icon;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return Theme(
      data: Theme.of(context).copyWith(dividerColor: Colors.transparent),
      child: ExpansionTile(
        tilePadding: EdgeInsets.zero,
        childrenPadding: EdgeInsets.zero,
        leading: Icon(icon, size: 16),
        title: Text(
          title,
          style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600),
        ),
        children: children,
      ),
    );
  }
}

class _ActionIcon extends StatelessWidget {
  const _ActionIcon({
    required this.icon,
    required this.tooltip,
    required this.onTap,
  });

  final IconData icon;
  final String tooltip;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return IconButton(
      tooltip: tooltip,
      onPressed: onTap,
      iconSize: 16,
      visualDensity: VisualDensity.compact,
      padding: const EdgeInsets.all(4),
      constraints: const BoxConstraints(minWidth: 28, minHeight: 28),
      icon: Icon(icon),
    );
  }
}
