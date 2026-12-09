import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MessageList } from '../components/MessageList';
import { detectImageGenerationIntent } from '../lib/imageIntent';
import type { ChatMessage, ImageRecord } from '../types/api';

function makeImageRecord(overrides: Partial<ImageRecord> = {}): ImageRecord {
  return {
    id: 'img-1111-2222-3333-444444444444',
    user_id: 'user-1',
    conversation_id: 'conv-1',
    parent_image_id: null,
    original_image_id: null,
    prompt: 'Create an image of a beautiful natural landscape with mountains, a lake and a misty sunrise.',
    model: 'gemini-2.5-flash-image',
    image_type: 'generated',
    aspect_ratio: '1:1',
    mime_type: 'image/png',
    storage_path: 'user-1/img-1111.png',
    signed_url: 'https://mock.supabase.co/storage/v1/object/sign/z-generated-images/user-1/img.png?token=xyz',
    download_url: 'https://mock.supabase.co/storage/v1/object/sign/z-generated-images/user-1/img.png?token=xyz&download=z-image.png',
    created_at: '2026-12-07T00:00:00Z',
    updated_at: '2026-12-07T00:00:00Z',
    ...overrides,
  };
}

describe('detectImageGenerationIntent', () => {
  it('routes natural-language image prompts to the image generation flow', () => {
    expect(detectImageGenerationIntent('create a image of a natural scenary')).toBe(true);
    expect(
      detectImageGenerationIntent(
        'Create an image of a beautiful natural landscape with mountains, a lake and a misty sunrise.'
      )
    ).toBe(true);
    expect(detectImageGenerationIntent('Generate a picture of a futuristic cybernetic owl')).toBe(true);
    expect(detectImageGenerationIntent('Draw a mountain cabin at dusk')).toBe(true);
    expect(detectImageGenerationIntent('Make an illustration of a glass prism on navy Velvet')).toBe(true);
  });

  it('keeps coding, technical, and conceptual questions on the text LLM flow', () => {
    expect(detectImageGenerationIntent('Write a simple Python program')).toBe(false);
    expect(detectImageGenerationIntent('Create a Docker image for FastAPI')).toBe(false);
    expect(detectImageGenerationIntent('Explain how PNG image compression works')).toBe(false);
    expect(detectImageGenerationIntent('What is a container image?')).toBe(false);
  });
});

describe('MessageList inline generated image rendering', () => {
  it('displays an explicit loading banner while image generation is running', () => {
    const messages: ChatMessage[] = [
      {
        id: 'u-1',
        conversation_id: 'conv-1',
        user_id: 'user-1',
        role: 'user',
        content: 'Create an image of a misty sunrise',
        status: 'completed',
        model: null,
        metadata: {},
        created_at: '2026-12-07T00:00:00Z',
        updated_at: '2026-12-07T00:00:00Z',
      },
      {
        id: 'a-1',
        conversation_id: 'conv-1',
        user_id: 'user-1',
        role: 'assistant',
        content: '',
        status: 'streaming',
        model: 'gemini-2.5-flash-image',
        metadata: {
          image_generation: {
            status: 'generating',
            prompt: 'Create an image of a misty sunrise',
          },
        },
        created_at: '2026-12-07T00:00:01Z',
        updated_at: '2026-12-07T00:00:01Z',
      },
    ];

    render(
      <MessageList
        messages={messages}
        loading={false}
        error={null}
        isStreaming={true}
        retryNotice={null}
        onRetryLoad={vi.fn()}
        onSelectPrompt={vi.fn()}
        onRegenerate={vi.fn()}
      />
    );

    expect(screen.getByText(/Generating image with Gemini/i)).toBeInTheDocument();
    expect(screen.queryByText(/Generating response/i)).not.toBeInTheDocument();
  });

  it('renders generated image with Download, Regenerate, and Edit actions inside chat bubble', async () => {
    const img = makeImageRecord();
    const onRegenerate = vi.fn();
    const onEditImage = vi.fn();
    const onDownloadImage = vi.fn();

    const messages: ChatMessage[] = [
      {
        id: 'u-1',
        conversation_id: 'conv-1',
        user_id: 'user-1',
        role: 'user',
        content: img.prompt,
        status: 'completed',
        model: null,
        metadata: {},
        created_at: '2026-12-07T00:00:00Z',
        updated_at: '2026-12-07T00:00:00Z',
      },
      {
        id: 'a-1',
        conversation_id: 'conv-1',
        user_id: 'user-1',
        role: 'assistant',
        content: '',
        status: 'completed',
        model: img.model,
        metadata: { generated_image: img },
        created_at: '2026-12-07T00:00:02Z',
        updated_at: '2026-12-07T00:00:02Z',
      },
    ];

    render(
      <MessageList
        messages={messages}
        loading={false}
        error={null}
        isStreaming={false}
        retryNotice={null}
        onRetryLoad={vi.fn()}
        onSelectPrompt={vi.fn()}
        onRegenerate={onRegenerate}
        onEditImage={onEditImage}
        onDownloadImage={onDownloadImage}
      />
    );

    const renderedImg = screen.getByRole('img', { name: img.prompt }) as HTMLImageElement;
    expect(renderedImg.src).toContain('/storage/v1/object/sign/z-generated-images/');
    expect(screen.getByText('gemini-2.5-flash-image')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Download generated image/i }));
    await waitFor(() => {
      expect(onDownloadImage).toHaveBeenCalledWith(img);
    });

    fireEvent.click(screen.getByRole('button', { name: /Edit generated image/i }));
    expect(onEditImage).toHaveBeenCalledWith(img);

    fireEvent.click(screen.getByRole('button', { name: /Regenerate response/i }));
    expect(onRegenerate).toHaveBeenCalledWith('a-1');
  });

  it('displays actual image error clearly without unrelated web-search error text', () => {
    const onRegenerate = vi.fn();
    const messages: ChatMessage[] = [
      {
        id: 'u-err',
        conversation_id: 'conv-1',
        user_id: 'user-1',
        role: 'user',
        content: 'Create an image of mountains',
        status: 'completed',
        model: null,
        metadata: {},
        created_at: '2026-12-07T00:00:00Z',
        updated_at: '2026-12-07T00:00:00Z',
      },
      {
        id: 'a-err',
        conversation_id: 'conv-1',
        user_id: 'user-1',
        role: 'assistant',
        content: '',
        status: 'error',
        model: 'gemini-2.5-flash-image',
        metadata: {
          image_generation: {
            status: 'error',
            prompt: 'Create an image of mountains',
            error: 'Gemini image generation quota exhausted.',
          },
          error_message: 'Gemini image generation quota exhausted.',
        },
        created_at: '2026-12-07T00:00:01Z',
        updated_at: '2026-12-07T00:00:01Z',
      },
    ];

    render(
      <MessageList
        messages={messages}
        loading={false}
        error={null}
        isStreaming={false}
        retryNotice={null}
        onRetryLoad={vi.fn()}
        onSelectPrompt={vi.fn()}
        onRegenerate={onRegenerate}
      />
    );

    expect(screen.getByText('Gemini image generation quota exhausted.')).toBeInTheDocument();
    expect(screen.queryByText(/Web search temporarily unavailable/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Retry/i }));
    expect(onRegenerate).toHaveBeenCalledWith('a-err');
  });
});
