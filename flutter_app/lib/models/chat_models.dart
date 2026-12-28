/// Strongly typed models mirroring the Z Chatbot FastAPI backend schemas.
library;

class FeatureFlags {
  const FeatureFlags({
    this.memory = false,
    this.documents = false,
    this.feedback = false,
    this.webSearch = false,
    this.voice = false,
    this.export = false,
  });

  final bool memory;
  final bool documents;
  final bool feedback;
  final bool webSearch;
  final bool voice;
  final bool export;

  factory FeatureFlags.fromJson(Map<String, dynamic>? json) {
    if (json == null) return const FeatureFlags();
    return FeatureFlags(
      memory: json['memory'] == true,
      documents: json['documents'] == true,
      feedback: json['feedback'] == true,
      webSearch: json['web_search'] == true,
      voice: json['voice'] == true,
      export: json['export'] == true,
    );
  }
}

class PublicProvider {
  const PublicProvider({
    required this.id,
    required this.label,
    required this.models,
  });

  final String id;
  final String label;
  final List<String> models;

  factory PublicProvider.fromJson(Map<String, dynamic> json) {
    final rawModels = json['models'];
    return PublicProvider(
      id: (json['id'] ?? '').toString(),
      label: (json['label'] ?? json['id'] ?? '').toString(),
      models: rawModels is List
          ? rawModels.map((e) => e.toString()).toList()
          : const <String>[],
    );
  }
}

class VoiceOption {
  const VoiceOption({
    required this.id,
    required this.name,
    required this.accent,
    this.gender,
    required this.description,
    required this.recommendedFor,
  });

  final String id;
  final String name;
  final String accent;
  final String? gender;
  final String description;
  final String recommendedFor;

  factory VoiceOption.fromJson(Map<String, dynamic> json) {
    return VoiceOption(
      id: (json['id'] ?? '').toString(),
      name: (json['name'] ?? '').toString(),
      accent: (json['accent'] ?? '').toString(),
      gender: json['gender']?.toString(),
      description: (json['description'] ?? '').toString(),
      recommendedFor: (json['recommended_for'] ?? '').toString(),
    );
  }
}

class PublicConfig {
  const PublicConfig({
    required this.appName,
    required this.defaultProvider,
    required this.defaultModel,
    required this.providers,
    required this.features,
    this.imageGenerationEnabled = false,
    this.defaultVoiceId = 'Xb7hH8MSUJpSbSDYk0k2',
    this.defaultVoiceLanguage = 'auto',
    this.defaultVoiceSpeed = 1.0,
    this.voiceLanguages = const <String>[],
    this.voiceOptions = const <VoiceOption>[],
  });

  final String appName;
  final String defaultProvider;
  final String defaultModel;
  final List<PublicProvider> providers;
  final FeatureFlags features;
  final bool imageGenerationEnabled;
  final String defaultVoiceId;
  final String defaultVoiceLanguage;
  final double defaultVoiceSpeed;
  final List<String> voiceLanguages;
  final List<VoiceOption> voiceOptions;

  factory PublicConfig.fromJson(Map<String, dynamic> json) {
    final rawProviders = json['providers'];
    final rawLangs = json['voice_languages'];
    final rawVoices = json['voice_options'];
    return PublicConfig(
      appName: (json['app_name'] ?? 'Z Chatbot').toString(),
      defaultProvider: (json['default_provider'] ?? '').toString(),
      defaultModel: (json['default_model'] ?? '').toString(),
      providers: rawProviders is List
          ? rawProviders
              .whereType<Map<String, dynamic>>()
              .map(PublicProvider.fromJson)
              .toList()
          : const <PublicProvider>[],
      features: FeatureFlags.fromJson(
        json['features'] is Map<String, dynamic>
            ? json['features'] as Map<String, dynamic>
            : null,
      ),
      imageGenerationEnabled: json['image_generation_enabled'] == true,
      defaultVoiceId:
          (json['default_voice_id'] ?? 'Xb7hH8MSUJpSbSDYk0k2').toString(),
      defaultVoiceLanguage: (json['default_voice_language'] ?? 'auto').toString(),
      defaultVoiceSpeed: _toDouble(json['default_voice_speed'], 1.0),
      voiceLanguages: rawLangs is List
          ? rawLangs.map((e) => e.toString()).toList()
          : const <String>[],
      voiceOptions: rawVoices is List
          ? rawVoices
              .whereType<Map<String, dynamic>>()
              .map(VoiceOption.fromJson)
              .toList()
          : const <VoiceOption>[],
    );
  }
}

class Conversation {
  const Conversation({
    required this.id,
    required this.userId,
    required this.title,
    required this.createdAt,
    required this.updatedAt,
  });

  final String id;
  final String userId;
  final String title;
  final DateTime createdAt;
  final DateTime updatedAt;

  factory Conversation.fromJson(Map<String, dynamic> json) {
    return Conversation(
      id: (json['id'] ?? '').toString(),
      userId: (json['user_id'] ?? '').toString(),
      title: (json['title'] ?? 'New Chat').toString(),
      createdAt: _parseDateTime(json['created_at']),
      updatedAt: _parseDateTime(json['updated_at']),
    );
  }

  Map<String, dynamic> toJson() => <String, dynamic>{
        'id': id,
        'user_id': userId,
        'title': title,
        'created_at': createdAt.toIso8601String(),
        'updated_at': updatedAt.toIso8601String(),
      };

  Conversation copyWith({String? title, DateTime? updatedAt}) {
    return Conversation(
      id: id,
      userId: userId,
      title: title ?? this.title,
      createdAt: createdAt,
      updatedAt: updatedAt ?? this.updatedAt,
    );
  }
}

class WebSearchSource {
  const WebSearchSource({
    required this.title,
    required this.url,
    this.snippet,
  });

  final String title;
  final String url;
  final String? snippet;

  factory WebSearchSource.fromJson(Map<String, dynamic> json) {
    final rawUrl = (json['url'] ?? '').toString();
    final rawTitle = (json['title'] ?? '').toString().trim();
    return WebSearchSource(
      title: rawTitle.isEmpty ? rawUrl : rawTitle,
      url: rawUrl,
      snippet: json['snippet']?.toString() ?? json['content']?.toString(),
    );
  }

  Map<String, dynamic> toJson() => <String, dynamic>{
        'title': title,
        'url': url,
        if (snippet != null) 'snippet': snippet,
      };
}

class DocumentCitation {
  const DocumentCitation({
    required this.documentId,
    required this.documentName,
    required this.page,
    required this.label,
    required this.similarity,
  });

  final String documentId;
  final String documentName;
  final int page;
  final String label;
  final double similarity;

  factory DocumentCitation.fromJson(Map<String, dynamic> json) {
    final name = (json['document_name'] ?? 'Document').toString();
    final pageNum = _toInt(json['page'], 1);
    final rawLabel = (json['label'] ?? '').toString().trim();
    return DocumentCitation(
      documentId: (json['document_id'] ?? '').toString(),
      documentName: name,
      page: pageNum,
      label: rawLabel.isEmpty ? '$name · p. $pageNum' : rawLabel,
      similarity: _toDouble(json['similarity'], 0.0),
    );
  }

  Map<String, dynamic> toJson() => <String, dynamic>{
        'document_id': documentId,
        'document_name': documentName,
        'page': page,
        'label': label,
        'similarity': similarity,
      };
}

class ChatMessage {
  const ChatMessage({
    required this.id,
    required this.conversationId,
    required this.userId,
    required this.role,
    required this.content,
    required this.status,
    this.model,
    this.webSources = const <WebSearchSource>[],
    this.searchStatus,
    this.documentCitations = const <DocumentCitation>[],
    this.metadata = const <String, dynamic>{},
    required this.createdAt,
    required this.updatedAt,
  });

  final String id;
  final String conversationId;
  final String userId;
  final String role; // 'user' | 'assistant' | 'system'
  final String content;
  final String status; // 'streaming' | 'completed' | 'stopped' | 'error'
  final String? model;
  final List<WebSearchSource> webSources;
  final String? searchStatus;
  final List<DocumentCitation> documentCitations;
  final Map<String, dynamic> metadata;
  final DateTime createdAt;
  final DateTime updatedAt;

  bool get isUser => role == 'user';
  bool get isAssistant => role == 'assistant';
  bool get isStreaming => status == 'streaming';

  factory ChatMessage.fromJson(Map<String, dynamic> json) {
    final rawMeta = json['metadata'];
    final meta = rawMeta is Map<String, dynamic>
        ? Map<String, dynamic>.from(rawMeta)
        : <String, dynamic>{};

    final sources = <WebSearchSource>[];
    String? searchStatus;
    final rawWeb = meta['web_search'];
    if (rawWeb is Map<String, dynamic>) {
      searchStatus = rawWeb['status']?.toString();
      final rawSources = rawWeb['sources'];
      if (rawSources is List) {
        for (final item in rawSources) {
          if (item is Map<String, dynamic>) {
            sources.add(WebSearchSource.fromJson(item));
          }
        }
      }
    }

    final citations = <DocumentCitation>[];
    final rawCitations = meta['document_citations'];
    if (rawCitations is List) {
      for (final item in rawCitations) {
        if (item is Map<String, dynamic>) {
          citations.add(DocumentCitation.fromJson(item));
        }
      }
    }

    return ChatMessage(
      id: (json['id'] ?? '').toString(),
      conversationId: (json['conversation_id'] ?? '').toString(),
      userId: (json['user_id'] ?? '').toString(),
      role: (json['role'] ?? 'assistant').toString(),
      content: (json['content'] ?? '').toString(),
      status: (json['status'] ?? 'completed').toString(),
      model: json['model']?.toString(),
      webSources: sources,
      searchStatus: searchStatus,
      documentCitations: citations,
      metadata: meta,
      createdAt: _parseDateTime(json['created_at']),
      updatedAt: _parseDateTime(json['updated_at']),
    );
  }

  Map<String, dynamic> toJson() => <String, dynamic>{
        'id': id,
        'conversation_id': conversationId,
        'user_id': userId,
        'role': role,
        'content': content,
        'status': status,
        if (model != null) 'model': model,
        'metadata': metadata,
        'created_at': createdAt.toIso8601String(),
        'updated_at': updatedAt.toIso8601String(),
      };

  ChatMessage copyWith({
    String? id,
    String? conversationId,
    String? content,
    String? status,
    String? model,
    List<WebSearchSource>? webSources,
    String? searchStatus,
    List<DocumentCitation>? documentCitations,
    Map<String, dynamic>? metadata,
    DateTime? updatedAt,
  }) {
    return ChatMessage(
      id: id ?? this.id,
      conversationId: conversationId ?? this.conversationId,
      userId: userId,
      role: role,
      content: content ?? this.content,
      status: status ?? this.status,
      model: model ?? this.model,
      webSources: webSources ?? this.webSources,
      searchStatus: searchStatus ?? this.searchStatus,
      documentCitations: documentCitations ?? this.documentCitations,
      metadata: metadata ?? this.metadata,
      createdAt: createdAt,
      updatedAt: updatedAt ?? this.updatedAt,
    );
  }
}

class ConversationDetail {
  const ConversationDetail({
    required this.conversation,
    required this.messages,
  });

  final Conversation conversation;
  final List<ChatMessage> messages;

  factory ConversationDetail.fromJson(Map<String, dynamic> json) {
    final convJson = json['conversation'] is Map<String, dynamic>
        ? json['conversation'] as Map<String, dynamic>
        : <String, dynamic>{};
    final rawMsgs = json['messages'];
    return ConversationDetail(
      conversation: Conversation.fromJson(convJson),
      messages: rawMsgs is List
          ? rawMsgs
              .whereType<Map<String, dynamic>>()
              .map(ChatMessage.fromJson)
              .toList()
          : const <ChatMessage>[],
    );
  }
}

class UserSettings {
  const UserSettings({
    required this.id,
    this.email,
    this.displayName,
    this.avatarUrl,
    this.theme = 'system',
    required this.provider,
    required this.model,
    this.temperature = 0.7,
    this.maxTokens = 2048,
    this.systemPrompt = '',
    this.webSearchEnabled = true,
    this.memoryEnabled = true,
    this.autoSpeak = false,
    this.preferredLanguage = 'auto',
    this.voiceEnabled = true,
    this.voiceId = 'Xb7hH8MSUJpSbSDYk0k2',
    this.voiceLanguage = 'auto',
    this.voiceSpeed = 1.0,
    this.voiceStability = 0.55,
    this.voiceStyle = 0.10,
    this.voiceSimilarityBoost = 0.80,
    this.voiceAutoDetect = true,
    this.features = const FeatureFlags(),
  });

  final String id;
  final String? email;
  final String? displayName;
  final String? avatarUrl;
  final String theme; // 'system' | 'light' | 'dark'
  final String provider;
  final String model;
  final double temperature;
  final int maxTokens;
  final String systemPrompt;
  final bool webSearchEnabled;
  final bool memoryEnabled;
  final bool autoSpeak;
  final String preferredLanguage;
  final bool voiceEnabled;
  final String voiceId;
  final String voiceLanguage;
  final double voiceSpeed;
  final double voiceStability;
  final double voiceStyle;
  final double voiceSimilarityBoost;
  final bool voiceAutoDetect;
  final FeatureFlags features;

  factory UserSettings.fromJson(Map<String, dynamic> json) {
    return UserSettings(
      id: (json['id'] ?? '').toString(),
      email: json['email']?.toString(),
      displayName: json['display_name']?.toString(),
      avatarUrl: json['avatar_url']?.toString(),
      theme: _normalizeTheme(json['theme']),
      provider: (json['provider'] ?? '').toString(),
      model: (json['model'] ?? '').toString(),
      temperature: _toDouble(json['temperature'], 0.7),
      maxTokens: _toInt(json['max_tokens'], 2048),
      systemPrompt: (json['system_prompt'] ?? '').toString(),
      webSearchEnabled: json['web_search_enabled'] != false,
      memoryEnabled: json['memory_enabled'] != false,
      autoSpeak: json['auto_speak'] == true,
      preferredLanguage: (json['preferred_language'] ?? 'auto').toString(),
      voiceEnabled: json['voice_enabled'] != false,
      voiceId: (json['voice_id'] ?? 'Xb7hH8MSUJpSbSDYk0k2').toString(),
      voiceLanguage: (json['voice_language'] ?? 'auto').toString(),
      voiceSpeed: _toDouble(json['voice_speed'], 1.0),
      voiceStability: _toDouble(json['voice_stability'], 0.55),
      voiceStyle: _toDouble(json['voice_style'], 0.10),
      voiceSimilarityBoost: _toDouble(json['voice_similarity_boost'], 0.80),
      voiceAutoDetect: json['voice_auto_detect'] != false,
      features: FeatureFlags.fromJson(
        json['features'] is Map<String, dynamic>
            ? json['features'] as Map<String, dynamic>
            : null,
      ),
    );
  }

  UserSettings copyWith({
    String? displayName,
    String? theme,
    String? provider,
    String? model,
    double? temperature,
    int? maxTokens,
    String? systemPrompt,
    bool? webSearchEnabled,
    bool? memoryEnabled,
    bool? autoSpeak,
    String? preferredLanguage,
    bool? voiceEnabled,
    String? voiceId,
    String? voiceLanguage,
    double? voiceSpeed,
    double? voiceStability,
    double? voiceStyle,
    double? voiceSimilarityBoost,
    bool? voiceAutoDetect,
  }) {
    return UserSettings(
      id: id,
      email: email,
      displayName: displayName ?? this.displayName,
      avatarUrl: avatarUrl,
      theme: theme ?? this.theme,
      provider: provider ?? this.provider,
      model: model ?? this.model,
      temperature: temperature ?? this.temperature,
      maxTokens: maxTokens ?? this.maxTokens,
      systemPrompt: systemPrompt ?? this.systemPrompt,
      webSearchEnabled: webSearchEnabled ?? this.webSearchEnabled,
      memoryEnabled: memoryEnabled ?? this.memoryEnabled,
      autoSpeak: autoSpeak ?? this.autoSpeak,
      preferredLanguage: preferredLanguage ?? this.preferredLanguage,
      voiceEnabled: voiceEnabled ?? this.voiceEnabled,
      voiceId: voiceId ?? this.voiceId,
      voiceLanguage: voiceLanguage ?? this.voiceLanguage,
      voiceSpeed: voiceSpeed ?? this.voiceSpeed,
      voiceStability: voiceStability ?? this.voiceStability,
      voiceStyle: voiceStyle ?? this.voiceStyle,
      voiceSimilarityBoost: voiceSimilarityBoost ?? this.voiceSimilarityBoost,
      voiceAutoDetect: voiceAutoDetect ?? this.voiceAutoDetect,
      features: features,
    );
  }
}

class MemoryItem {
  const MemoryItem({
    required this.id,
    required this.userId,
    required this.content,
    required this.category,
    required this.createdAt,
    required this.updatedAt,
  });

  final String id;
  final String userId;
  final String content;
  final String category;
  final DateTime createdAt;
  final DateTime updatedAt;

  factory MemoryItem.fromJson(Map<String, dynamic> json) {
    return MemoryItem(
      id: (json['id'] ?? '').toString(),
      userId: (json['user_id'] ?? '').toString(),
      content: (json['content'] ?? '').toString(),
      category: (json['category'] ?? 'general').toString(),
      createdAt: _parseDateTime(json['created_at']),
      updatedAt: _parseDateTime(json['updated_at']),
    );
  }
}

class DocumentItem {
  const DocumentItem({
    required this.id,
    required this.userId,
    required this.name,
    required this.mimeType,
    required this.sizeBytes,
    required this.status,
    this.errorMessage,
    this.pageCount,
    required this.createdAt,
  });

  final String id;
  final String userId;
  final String name;
  final String mimeType;
  final int sizeBytes;
  final String status;
  final String? errorMessage;
  final int? pageCount;
  final DateTime createdAt;

  factory DocumentItem.fromJson(Map<String, dynamic> json) {
    return DocumentItem(
      id: (json['id'] ?? '').toString(),
      userId: (json['user_id'] ?? '').toString(),
      name: (json['name'] ?? '').toString(),
      mimeType: (json['mime_type'] ?? '').toString(),
      sizeBytes: _toInt(json['size_bytes'], 0),
      status: (json['status'] ?? 'pending').toString(),
      errorMessage: json['error_message']?.toString(),
      pageCount: json['page_count'] == null ? null : _toInt(json['page_count'], 0),
      createdAt: _parseDateTime(json['created_at']),
    );
  }
}

class FeedbackItem {
  const FeedbackItem({
    required this.id,
    required this.messageId,
    required this.userId,
    required this.rating,
    this.comment,
  });

  final String id;
  final String messageId;
  final String userId;
  final int rating; // 1 or -1
  final String? comment;

  factory FeedbackItem.fromJson(Map<String, dynamic> json) {
    return FeedbackItem(
      id: (json['id'] ?? '').toString(),
      messageId: (json['message_id'] ?? '').toString(),
      userId: (json['user_id'] ?? '').toString(),
      rating: _toInt(json['rating'], 1),
      comment: json['comment']?.toString(),
    );
  }
}

class VoiceTranscribeResult {
  const VoiceTranscribeResult({
    required this.text,
    this.languageCode,
    this.languageProbability,
    this.audioDurationSecs,
    this.speechDetected = true,
  });

  final String text;
  final String? languageCode;
  final double? languageProbability;
  final double? audioDurationSecs;
  final bool speechDetected;

  factory VoiceTranscribeResult.fromJson(Map<String, dynamic> json) {
    return VoiceTranscribeResult(
      text: (json['text'] ?? '').toString(),
      languageCode: json['language_code']?.toString(),
      languageProbability: json['language_probability'] == null
          ? null
          : _toDouble(json['language_probability'], 0.0),
      audioDurationSecs: json['audio_duration_secs'] == null
          ? null
          : _toDouble(json['audio_duration_secs'], 0.0),
      speechDetected: json['speech_detected'] != false,
    );
  }
}

class ChatSseEvent {
  const ChatSseEvent({
    required this.event,
    required this.data,
  });

  /// Event name: `meta`, `document_citations`, `search_status`, `image_status`,
  /// `delta`, `retry`, `done`, or `error`.
  final String event;
  final Map<String, dynamic> data;
}

class ChatStopResult {
  const ChatStopResult({
    required this.messageId,
    required this.status,
    required this.content,
  });

  final String messageId;
  final String status;
  final String content;

  factory ChatStopResult.fromJson(Map<String, dynamic> json) {
    return ChatStopResult(
      messageId: (json['message_id'] ?? '').toString(),
      status: (json['status'] ?? 'stopped').toString(),
      content: (json['content'] ?? '').toString(),
    );
  }
}

DateTime _parseDateTime(Object? raw) {
  if (raw is String && raw.isNotEmpty) {
    return DateTime.tryParse(raw)?.toLocal() ?? DateTime.now();
  }
  return DateTime.now();
}

double _toDouble(Object? raw, double fallback) {
  if (raw is num) return raw.toDouble();
  if (raw is String) return double.tryParse(raw) ?? fallback;
  return fallback;
}

int _toInt(Object? raw, int fallback) {
  if (raw is int) return raw;
  if (raw is num) return raw.toInt();
  if (raw is String) return int.tryParse(raw) ?? fallback;
  return fallback;
}

String _normalizeTheme(Object? raw) {
  final value = (raw ?? 'system').toString().toLowerCase();
  if (value == 'dark' || value == 'light' || value == 'system') {
    return value;
  }
  return 'system';
}
