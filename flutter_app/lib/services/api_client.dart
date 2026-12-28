import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;

import '../config/app_config.dart';
import '../models/chat_models.dart';

class ApiException implements Exception {
  ApiException({
    required this.statusCode,
    required this.message,
    this.code,
  });

  final int statusCode;
  final String message;
  final String? code;

  @override
  String toString() => 'ApiException($statusCode${code != null ? ', $code' : ''}): $message';
}

/// Parses a single Server-Sent Events frame block into a [ChatSseEvent].
///
/// Returns `null` for keep-alive comments (`: keep-alive`) or empty blocks.
ChatSseEvent? parseSseBlock(String block) {
  String eventName = 'message';
  final dataLines = <String>[];

  for (final rawLine in block.split('\n')) {
    final line = rawLine.endsWith('\r')
        ? rawLine.substring(0, rawLine.length - 1)
        : rawLine;
    if (line.isEmpty || line.startsWith(':')) {
      continue;
    }
    if (line.startsWith('event:')) {
      eventName = line.substring(6).trim();
    } else if (line.startsWith('data:')) {
      final value = line.substring(5);
      dataLines.add(value.startsWith(' ') ? value.substring(1) : value);
    }
  }

  if (dataLines.isEmpty) return null;
  final joined = dataLines.join('\n').trim();
  if (joined.isEmpty) return null;

  try {
    final decoded = jsonDecode(joined);
    if (decoded is Map<String, dynamic>) {
      return ChatSseEvent(event: eventName, data: decoded);
    }
    return ChatSseEvent(event: eventName, data: <String, dynamic>{'value': decoded});
  } catch (_) {
    return ChatSseEvent(event: eventName, data: <String, dynamic>{'raw': joined});
  }
}

/// FastAPI client for the Z Chatbot backend.
///
/// Sends the authenticated Supabase JWT as `Authorization: Bearer <token>` on
/// all protected endpoints. Holds zero provider secrets.
class ApiClient {
  ApiClient({
    required String? Function() tokenProvider,
    String? baseUrl,
    http.Client? httpClient,
  })  : _tokenProvider = tokenProvider,
        _baseUrl = (baseUrl ?? AppConfig.normalizedApiBaseUrl).replaceAll(RegExp(r'/$'), ''),
        _client = httpClient ?? http.Client();

  final String? Function() _tokenProvider;
  final String _baseUrl;
  final http.Client _client;

  Uri _uri(String path, [Map<String, String>? queryParameters]) {
    final full = '$_baseUrl$path';
    final uri = Uri.parse(full);
    if (queryParameters == null || queryParameters.isEmpty) return uri;
    return uri.replace(queryParameters: queryParameters);
  }

  Map<String, String> _headers({bool jsonBody = false, bool requireAuth = true}) {
    final headers = <String, String>{
      'Accept': 'application/json',
    };
    if (jsonBody) {
      headers['Content-Type'] = 'application/json';
    }
    if (requireAuth) {
      final token = _tokenProvider();
      if (token != null && token.isNotEmpty) {
        headers['Authorization'] = 'Bearer $token';
      }
    }
    return headers;
  }

  void _ensureSuccess(http.Response response) {
    if (response.statusCode >= 200 && response.statusCode < 300) return;
    String message = 'Request failed (${response.statusCode})';
    String? code;
    try {
      final body = jsonDecode(response.body);
      if (body is Map<String, dynamic>) {
        final err = body['error'];
        if (err is Map<String, dynamic>) {
          message = (err['message'] ?? message).toString();
          code = err['code']?.toString();
        } else if (body['detail'] != null) {
          message = body['detail'].toString();
        } else if (body['message'] != null) {
          message = body['message'].toString();
        }
      }
    } catch (_) {
      if (response.body.isNotEmpty) {
        message = response.body;
      }
    }
    throw ApiException(statusCode: response.statusCode, message: message, code: code);
  }

  // ---------------------------------------------------------------------------
  // System / Config
  // ---------------------------------------------------------------------------

  Future<Map<String, dynamic>> health() async {
    final res = await _client.get(_uri('/api/health'), headers: _headers(requireAuth: false));
    _ensureSuccess(res);
    return jsonDecode(res.body) as Map<String, dynamic>;
  }

  Future<PublicConfig> getPublicConfig() async {
    final res = await _client.get(_uri('/api/config'), headers: _headers(requireAuth: false));
    _ensureSuccess(res);
    return PublicConfig.fromJson(jsonDecode(res.body) as Map<String, dynamic>);
  }

  // ---------------------------------------------------------------------------
  // Settings
  // ---------------------------------------------------------------------------

  Future<UserSettings> getSettings() async {
    final res = await _client.get(_uri('/api/settings'), headers: _headers());
    _ensureSuccess(res);
    return UserSettings.fromJson(jsonDecode(res.body) as Map<String, dynamic>);
  }

  Future<UserSettings> updateSettings(Map<String, dynamic> updates) async {
    final res = await _client.patch(
      _uri('/api/settings'),
      headers: _headers(jsonBody: true),
      body: jsonEncode(updates),
    );
    _ensureSuccess(res);
    return UserSettings.fromJson(jsonDecode(res.body) as Map<String, dynamic>);
  }

  // ---------------------------------------------------------------------------
  // Conversations CRUD + Pagination
  // ---------------------------------------------------------------------------

  Future<List<Conversation>> listConversations({
    String? query,
    int limit = 50,
    int offset = 0,
  }) async {
    final params = <String, String>{
      'limit': '$limit',
      'offset': '$offset',
    };
    final trimmed = query?.trim();
    if (trimmed != null && trimmed.isNotEmpty) {
      params['q'] = trimmed;
    }
    final res = await _client.get(
      _uri('/api/conversations', params),
      headers: _headers(),
    );
    _ensureSuccess(res);
    final list = jsonDecode(res.body) as List<dynamic>;
    return list
        .whereType<Map<String, dynamic>>()
        .map(Conversation.fromJson)
        .toList();
  }

  Future<Conversation> createConversation({String title = 'New Chat'}) async {
    final res = await _client.post(
      _uri('/api/conversations'),
      headers: _headers(jsonBody: true),
      body: jsonEncode(<String, dynamic>{'title': title}),
    );
    _ensureSuccess(res);
    return Conversation.fromJson(jsonDecode(res.body) as Map<String, dynamic>);
  }

  Future<ConversationDetail> getConversation(String conversationId) async {
    final res = await _client.get(
      _uri('/api/conversations/$conversationId'),
      headers: _headers(),
    );
    _ensureSuccess(res);
    return ConversationDetail.fromJson(jsonDecode(res.body) as Map<String, dynamic>);
  }

  Future<Conversation> renameConversation(String conversationId, String title) async {
    final res = await _client.patch(
      _uri('/api/conversations/$conversationId'),
      headers: _headers(jsonBody: true),
      body: jsonEncode(<String, dynamic>{'title': title.trim()}),
    );
    _ensureSuccess(res);
    return Conversation.fromJson(jsonDecode(res.body) as Map<String, dynamic>);
  }

  Future<void> deleteConversation(String conversationId) async {
    final res = await _client.delete(
      _uri('/api/conversations/$conversationId'),
      headers: _headers(),
    );
    _ensureSuccess(res);
  }

  // ---------------------------------------------------------------------------
  // Chat SSE Streaming, Stop, Regenerate, Edit
  // ---------------------------------------------------------------------------

  Stream<ChatSseEvent> _postSse(
    String path,
    Map<String, dynamic> payload, {
    http.Client? streamClient,
  }) async* {
    final client = streamClient ?? _client;
    final request = http.Request('POST', _uri(path));
    request.headers.addAll(_headers(jsonBody: true));
    request.headers['Accept'] = 'text/event-stream';
    request.body = jsonEncode(payload);

    final response = await client.send(request);
    if (response.statusCode < 200 || response.statusCode >= 300) {
      final body = await response.stream.bytesToString();
      throw ApiException(
        statusCode: response.statusCode,
        message: body.isNotEmpty ? body : 'Stream request failed (${response.statusCode})',
      );
    }

    var buffer = '';
    await for (final chunk in response.stream.transform(utf8.decoder)) {
      buffer += chunk.replaceAll('\r\n', '\n');
      while (true) {
        final sepIndex = buffer.indexOf('\n\n');
        if (sepIndex == -1) break;
        final block = buffer.substring(0, sepIndex);
        buffer = buffer.substring(sepIndex + 2);
        final event = parseSseBlock(block);
        if (event != null) {
          yield event;
        }
      }
    }

    if (buffer.trim().isNotEmpty) {
      final event = parseSseBlock(buffer);
      if (event != null) {
        yield event;
      }
    }
  }

  Stream<ChatSseEvent> streamChat({
    String? conversationId,
    String? content,
    bool regenerate = false,
    String? targetMessageId,
    bool? webSearch,
    bool voiceMode = false,
    String? voiceLanguage,
    String? sttLanguageCode,
    double? sttLanguageProbability,
    String? clientMessageId,
    Map<String, dynamic>? modelOverrides,
    http.Client? streamClient,
  }) {
    final payload = <String, dynamic>{
      if (conversationId != null) 'conversation_id': conversationId,
      if (content != null) 'content': content,
      'regenerate': regenerate,
      if (targetMessageId != null) 'target_message_id': targetMessageId,
      if (webSearch != null) 'web_search': webSearch,
      'voice_mode': voiceMode,
      if (voiceLanguage != null) 'voice_language': voiceLanguage,
      if (sttLanguageCode != null) 'stt_language_code': sttLanguageCode,
      if (sttLanguageProbability != null) 'stt_language_probability': sttLanguageProbability,
      if (clientMessageId != null) 'client_message_id': clientMessageId,
      if (modelOverrides != null) 'model_overrides': modelOverrides,
    };
    return _postSse('/api/chat/stream', payload, streamClient: streamClient);
  }

  Stream<ChatSseEvent> regenerateMessage({
    required String conversationId,
    required String targetMessageId,
    bool? webSearch,
    http.Client? streamClient,
  }) {
    return streamChat(
      conversationId: conversationId,
      regenerate: true,
      targetMessageId: targetMessageId,
      webSearch: webSearch,
      streamClient: streamClient,
    );
  }

  Stream<ChatSseEvent> editMessageStream({
    required String conversationId,
    required String messageId,
    required String content,
    bool? webSearch,
    http.Client? streamClient,
  }) {
    final payload = <String, dynamic>{
      'conversation_id': conversationId,
      'message_id': messageId,
      'content': content.trim(),
      if (webSearch != null) 'web_search': webSearch,
    };
    return _postSse('/api/chat/edit', payload, streamClient: streamClient);
  }

  Future<ChatStopResult> stopChat({
    required String conversationId,
    required String messageId,
  }) async {
    final res = await _client.post(
      _uri('/api/chat/stop'),
      headers: _headers(jsonBody: true),
      body: jsonEncode(<String, dynamic>{
        'conversation_id': conversationId,
        'message_id': messageId,
      }),
    );
    _ensureSuccess(res);
    return ChatStopResult.fromJson(jsonDecode(res.body) as Map<String, dynamic>);
  }

  // ---------------------------------------------------------------------------
  // Feedback
  // ---------------------------------------------------------------------------

  Future<FeedbackItem> submitFeedback({
    required String messageId,
    required int rating,
    String? comment,
  }) async {
    final res = await _client.post(
      _uri('/api/feedback'),
      headers: _headers(jsonBody: true),
      body: jsonEncode(<String, dynamic>{
        'message_id': messageId,
        'rating': rating,
        if (comment != null && comment.trim().isNotEmpty) 'comment': comment.trim(),
      }),
    );
    _ensureSuccess(res);
    return FeedbackItem.fromJson(jsonDecode(res.body) as Map<String, dynamic>);
  }

  Future<List<FeedbackItem>> listFeedback({
    String? messageId,
    int limit = 50,
    int offset = 0,
  }) async {
    final params = <String, String>{
      'limit': '$limit',
      'offset': '$offset',
      if (messageId != null) 'message_id': messageId,
    };
    final res = await _client.get(_uri('/api/feedback', params), headers: _headers());
    _ensureSuccess(res);
    final list = jsonDecode(res.body) as List<dynamic>;
    return list
        .whereType<Map<String, dynamic>>()
        .map(FeedbackItem.fromJson)
        .toList();
  }

  // ---------------------------------------------------------------------------
  // Memories
  // ---------------------------------------------------------------------------

  Future<List<MemoryItem>> listMemories({
    String? category,
    int limit = 100,
    int offset = 0,
  }) async {
    final params = <String, String>{
      'limit': '$limit',
      'offset': '$offset',
      if (category != null && category.isNotEmpty) 'category': category,
    };
    final res = await _client.get(_uri('/api/memories', params), headers: _headers());
    _ensureSuccess(res);
    final list = jsonDecode(res.body) as List<dynamic>;
    return list
        .whereType<Map<String, dynamic>>()
        .map(MemoryItem.fromJson)
        .toList();
  }

  Future<MemoryItem> createMemory({
    required String content,
    String category = 'general',
  }) async {
    final res = await _client.post(
      _uri('/api/memories'),
      headers: _headers(jsonBody: true),
      body: jsonEncode(<String, dynamic>{
        'content': content.trim(),
        'category': category,
      }),
    );
    _ensureSuccess(res);
    return MemoryItem.fromJson(jsonDecode(res.body) as Map<String, dynamic>);
  }

  Future<MemoryItem> updateMemory({
    required String memoryId,
    String? content,
    String? category,
  }) async {
    final res = await _client.patch(
      _uri('/api/memories/$memoryId'),
      headers: _headers(jsonBody: true),
      body: jsonEncode(<String, dynamic>{
        if (content != null) 'content': content.trim(),
        if (category != null) 'category': category,
      }),
    );
    _ensureSuccess(res);
    return MemoryItem.fromJson(jsonDecode(res.body) as Map<String, dynamic>);
  }

  Future<void> deleteMemory(String memoryId) async {
    final res = await _client.delete(
      _uri('/api/memories/$memoryId'),
      headers: _headers(),
    );
    _ensureSuccess(res);
  }

  // ---------------------------------------------------------------------------
  // Documents (RAG)
  // ---------------------------------------------------------------------------

  Future<List<DocumentItem>> listDocuments({
    int limit = 50,
    int offset = 0,
  }) async {
    final params = <String, String>{
      'limit': '$limit',
      'offset': '$offset',
    };
    final res = await _client.get(_uri('/api/documents', params), headers: _headers());
    _ensureSuccess(res);
    final list = jsonDecode(res.body) as List<dynamic>;
    return list
        .whereType<Map<String, dynamic>>()
        .map(DocumentItem.fromJson)
        .toList();
  }

  Future<DocumentItem> uploadDocument({
    required String filePath,
    required String filename,
  }) async {
    final request = http.MultipartRequest('POST', _uri('/api/documents'));
    final token = _tokenProvider();
    if (token != null && token.isNotEmpty) {
      request.headers['Authorization'] = 'Bearer $token';
    }
    request.files.add(await http.MultipartFile.fromPath('file', filePath, filename: filename));
    final streamed = await _client.send(request);
    final res = await http.Response.fromStream(streamed);
    _ensureSuccess(res);
    return DocumentItem.fromJson(jsonDecode(res.body) as Map<String, dynamic>);
  }

  Future<List<DocumentCitation>> searchDocuments({
    required String query,
    String? documentId,
    int? topK,
  }) async {
    final res = await _client.post(
      _uri('/api/documents/search'),
      headers: _headers(jsonBody: true),
      body: jsonEncode(<String, dynamic>{
        'query': query.trim(),
        if (documentId != null) 'document_id': documentId,
        if (topK != null) 'top_k': topK,
      }),
    );
    _ensureSuccess(res);
    final body = jsonDecode(res.body) as Map<String, dynamic>;
    final raw = body['citations'];
    return raw is List
        ? raw
            .whereType<Map<String, dynamic>>()
            .map(DocumentCitation.fromJson)
            .toList()
        : const <DocumentCitation>[];
  }

  Future<DocumentItem> getDocument(String docId) async {
    final res = await _client.get(_uri('/api/documents/$docId'), headers: _headers());
    _ensureSuccess(res);
    return DocumentItem.fromJson(jsonDecode(res.body) as Map<String, dynamic>);
  }

  Future<void> deleteDocument(String docId) async {
    final res = await _client.delete(_uri('/api/documents/$docId'), headers: _headers());
    _ensureSuccess(res);
  }

  // ---------------------------------------------------------------------------
  // Voice (STT + TTS)
  // ---------------------------------------------------------------------------

  Future<List<VoiceOption>> listVoices() async {
    final res = await _client.get(_uri('/api/voice/voices'), headers: _headers());
    _ensureSuccess(res);
    final body = jsonDecode(res.body) as Map<String, dynamic>;
    final raw = body['voices'];
    return raw is List
        ? raw.whereType<Map<String, dynamic>>().map(VoiceOption.fromJson).toList()
        : const <VoiceOption>[];
  }

  Future<VoiceTranscribeResult> transcribeVoice({
    required String filePath,
    String? voiceLanguage,
    bool? autoDetect,
  }) async {
    final request = http.MultipartRequest('POST', _uri('/api/voice/transcribe'));
    final token = _tokenProvider();
    if (token != null && token.isNotEmpty) {
      request.headers['Authorization'] = 'Bearer $token';
    }
    if (voiceLanguage != null && voiceLanguage.isNotEmpty) {
      request.fields['voice_language'] = voiceLanguage;
    }
    if (autoDetect != null) {
      request.fields['auto_detect'] = autoDetect.toString();
    }
    request.files.add(await http.MultipartFile.fromPath('file', filePath));
    final streamed = await _client.send(request);
    final res = await http.Response.fromStream(streamed);
    _ensureSuccess(res);
    return VoiceTranscribeResult.fromJson(jsonDecode(res.body) as Map<String, dynamic>);
  }

  Future<Uint8List> synthesizeVoice({
    required String text,
    String? voiceId,
    String? voiceLanguage,
    double? speed,
    double? stability,
    double? similarityBoost,
    double? style,
  }) async {
    final res = await _client.post(
      _uri('/api/voice/synthesize'),
      headers: _headers(jsonBody: true),
      body: jsonEncode(<String, dynamic>{
        'text': text.trim(),
        if (voiceId != null) 'voice_id': voiceId,
        if (voiceLanguage != null) 'voice_language': voiceLanguage,
        if (speed != null) 'speed': speed,
        if (stability != null) 'stability': stability,
        if (similarityBoost != null) 'similarity_boost': similarityBoost,
        if (style != null) 'style': style,
      }),
    );
    _ensureSuccess(res);
    return res.bodyBytes;
  }

  Future<Uint8List> previewVoice({
    String? voiceId,
    String voiceLanguage = 'auto',
    double? speed,
  }) async {
    final res = await _client.post(
      _uri('/api/voice/preview'),
      headers: _headers(jsonBody: true),
      body: jsonEncode(<String, dynamic>{
        if (voiceId != null) 'voice_id': voiceId,
        'voice_language': voiceLanguage,
        if (speed != null) 'speed': speed,
      }),
    );
    _ensureSuccess(res);
    return res.bodyBytes;
  }

  // ---------------------------------------------------------------------------
  // Account Export & Delete
  // ---------------------------------------------------------------------------

  Future<String> exportAccountData({String format = 'json'}) async {
    final res = await _client.get(
      _uri('/api/account/export', <String, String>{'format': format}),
      headers: _headers(),
    );
    _ensureSuccess(res);
    return res.body;
  }

  Future<Map<String, dynamic>> deleteAccountData() async {
    final res = await _client.delete(_uri('/api/account'), headers: _headers());
    _ensureSuccess(res);
    return jsonDecode(res.body) as Map<String, dynamic>;
  }

  void dispose() {
    _client.close();
  }
}
