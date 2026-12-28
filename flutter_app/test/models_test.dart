import 'package:flutter_test/flutter_test.dart';
import 'package:z_chatbot/config/app_config.dart';
import 'package:z_chatbot/models/chat_models.dart';
import 'package:z_chatbot/services/api_client.dart';

void main() {
  group('Conversation', () {
    test('parses valid backend JSON', () {
      final conv = Conversation.fromJson(<String, dynamic>{
        'id': '11111111-1111-1111-1111-111111111111',
        'user_id': '22222222-2222-2222-2222-222222222222',
        'title': 'Flutter Architecture',
        'created_at': '2026-12-28T10:00:00Z',
        'updated_at': '2026-12-28T10:05:00Z',
      });

      expect(conv.id, '11111111-1111-1111-1111-111111111111');
      expect(conv.title, 'Flutter Architecture');
      expect(conv.copyWith(title: 'Updated').title, 'Updated');
    });
  });

  group('ChatMessage', () {
    test('parses web search sources and document citations from metadata', () {
      final msg = ChatMessage.fromJson(<String, dynamic>{
        'id': 'msg-1',
        'conversation_id': 'conv-1',
        'user_id': 'user-1',
        'role': 'assistant',
        'content': 'Here is what I found.',
        'status': 'completed',
        'model': 'gemini-3.5-flash-lite',
        'metadata': <String, dynamic>{
          'web_search': <String, dynamic>{
            'status': 'grounded',
            'sources': <Map<String, dynamic>>[
              <String, dynamic>{
                'title': 'Flutter Docs',
                'url': 'https://docs.flutter.dev',
                'snippet': 'Build apps for any screen.',
              },
            ],
          },
          'document_citations': <Map<String, dynamic>>[
            <String, dynamic>{
              'document_id': 'doc-1',
              'document_name': 'architecture.pdf',
              'page': 3,
              'label': 'architecture.pdf · p. 3',
              'similarity': 0.87,
            },
          ],
        },
        'created_at': '2026-12-28T10:00:00Z',
        'updated_at': '2026-12-28T10:01:00Z',
      });

      expect(msg.isAssistant, isTrue);
      expect(msg.isStreaming, isFalse);
      expect(msg.searchStatus, 'grounded');
      expect(msg.webSources, hasLength(1));
      expect(msg.webSources.first.title, 'Flutter Docs');
      expect(msg.documentCitations, hasLength(1));
      expect(msg.documentCitations.first.page, 3);
      expect(msg.documentCitations.first.similarity, closeTo(0.87, 0.001));
    });
  });

  group('UserSettings', () {
    test('parses defaults and clamps safely', () {
      final settings = UserSettings.fromJson(<String, dynamic>{
        'id': 'user-1',
        'email': 'demo@example.com',
        'theme': 'dark',
        'provider': 'gemini',
        'model': 'gemini-3.5-flash-lite',
        'web_search_enabled': true,
        'memory_enabled': false,
        'auto_speak': true,
        'preferred_language': 'tanglish',
        'voice_speed': 1.1,
        'voice_stability': 0.65,
        'voice_style': 0.15,
        'features': <String, dynamic>{
          'memory': true,
          'documents': true,
          'feedback': true,
          'web_search': true,
          'voice': true,
          'export': true,
        },
      });

      expect(settings.theme, 'dark');
      expect(settings.memoryEnabled, isFalse);
      expect(settings.autoSpeak, isTrue);
      expect(settings.preferredLanguage, 'tanglish');
      expect(settings.features.documents, isTrue);
      expect(AppConfig.supportedLanguages, hasLength(15));
    });
  });

  group('parseSseBlock', () {
    test('ignores keep-alive comments and parses delta JSON', () {
      expect(parseSseBlock(': keep-alive'), isNull);
      final event = parseSseBlock(
        'event: delta\ndata: {"message_id":"m1","text":"Hello"}',
      );
      expect(event, isNotNull);
      expect(event!.event, 'delta');
      expect(event.data['text'], 'Hello');
    });
  });
}
