import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ImageStudio } from '../components/ImageStudio';
import type { ImageRecord, PublicConfig } from '../types/api';

const mockGenerateImage = vi.fn();
const mockEditImage = vi.fn();
const mockListImageHistory = vi.fn();
const mockDownloadProtectedImage = vi.fn();

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    generateImage: (...args: unknown[]) => mockGenerateImage(...args),
    editImage: (...args: unknown[]) => mockEditImage(...args),
    listImageHistory: (...args: unknown[]) => mockListImageHistory(...args),
    downloadProtectedImage: (...args: unknown[]) => mockDownloadProtectedImage(...args),
  };
});

const CONFIG: PublicConfig = {
  app_name: 'Z Chatbot API',
  default_provider: 'gemini',
  default_model: 'gemini-3.5-flash-lite',
  default_temperature: 0.4,
  default_max_tokens: 2048,
  default_system_prompt: 'Helpful',
  providers: [],
  features: {
    memory: false,
    documents: false,
    feedback: false,
    web_search: true,
    voice: false,
    export: false,
  },
  image_generation_enabled: true,
  default_image_model: 'gemini-2.5-flash-image',
  image_models: ['gemini-2.5-flash-image', 'gemini-3.1-flash-lite-image'],
  image_aspect_ratios: ['1:1', '16:9', '9:16', '4:3', '3:4'],
};

function makeImg(overrides: Partial<ImageRecord>): ImageRecord {
  return {
    id: '11111111-1111-1111-1111-111111111111',
    user_id: 'user-1',
    conversation_id: null,
    parent_image_id: null,
    original_image_id: null,
    prompt: 'A neon blue prism',
    model: 'gemini-2.5-flash-image',
    image_type: 'generated',
    aspect_ratio: '16:9',
    mime_type: 'image/png',
    storage_path: 'user-1/img.png',
    signed_url: 'https://mock.supabase.co/storage/v1/object/sign/z-generated-images/user-1/img.png?token=abc',
    download_url: 'https://mock.supabase.co/storage/v1/object/sign/z-generated-images/user-1/img.png?token=abc&download=img.png',
    created_at: '2026-12-07T00:00:00Z',
    updated_at: '2026-12-07T00:00:00Z',
    ...overrides,
  };
}

describe('ImageStudio UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListImageHistory.mockResolvedValue([]);
    URL.createObjectURL = vi.fn(() => 'blob:mock-preview');
    URL.revokeObjectURL = vi.fn();
  });

  it('generates an image with aspect ratio, downloads it, and supports chained edits while preserving original', async () => {
    const generated = makeImg({});
    const uploaded = makeImg({
      id: '22222222-2222-2222-2222-222222222222',
      image_type: 'uploaded',
      prompt: 'Original uploaded image',
    });
    const edited1 = makeImg({
      id: '33333333-3333-3333-3333-333333333333',
      image_type: 'edited',
      prompt: 'Add sunset sky',
      parent_image_id: uploaded.id,
      original_image_id: uploaded.id,
    });
    const edited2 = makeImg({
      id: '44444444-4444-4444-4444-444444444444',
      image_type: 'edited',
      prompt: 'Add rain reflections',
      parent_image_id: edited1.id,
      original_image_id: uploaded.id,
    });

    mockGenerateImage.mockResolvedValueOnce(generated);
    mockEditImage
      .mockResolvedValueOnce({ image: edited1, source_image: uploaded, original_image: uploaded })
      .mockResolvedValueOnce({ image: edited2, source_image: edited1, original_image: uploaded });

    render(
      <ImageStudio
        token="jwt-token"
        publicConfig={CONFIG}
        activeConversationId={null}
        onSessionExpired={() => {}}
      />
    );

    // 1. Text-to-image generation with aspect ratio 16:9
    fireEvent.click(screen.getByRole('button', { name: '16:9' }));
    fireEvent.change(screen.getByLabelText('Image prompt'), {
      target: { value: 'A neon blue prism on dark glass' },
    });
    fireEvent.click(screen.getByRole('button', { name: /generate image/i }));

    await waitFor(() => {
      expect(mockGenerateImage).toHaveBeenCalledWith('jwt-token', {
        prompt: 'A neon blue prism on dark glass',
        aspect_ratio: '16:9',
        conversation_id: null,
        model: 'gemini-2.5-flash-image',
      });
    });

    expect((await screen.findAllByText('A neon blue prism')).length).toBeGreaterThanOrEqual(2);

    // 2. Download works
    fireEvent.click(screen.getAllByRole('button', { name: /^download$/i })[0]);
    expect(mockDownloadProtectedImage).toHaveBeenCalledWith('jwt-token', generated);

    // 3. Switch to Edit Image, reject invalid file, upload valid PNG, and run consecutive edit
    fireEvent.click(screen.getByRole('tab', { name: /edit image/i }));
    const fileInput = screen.getByLabelText('Upload image for editing') as HTMLInputElement;

    const badFile = new File(['hello'], 'doc.txt', { type: 'text/plain' });
    fireEvent.change(fileInput, { target: { files: [badFile] } });
    expect(screen.getByRole('alert')).toHaveTextContent(/unsupported file format/i);

    const goodFile = new File([new Uint8Array([137, 80, 78, 71])], 'sample.png', { type: 'image/png' });
    fireEvent.change(fileInput, { target: { files: [goodFile] } });

    fireEvent.change(screen.getByLabelText('Image prompt'), { target: { value: 'Add sunset sky' } });
    fireEvent.click(screen.getByRole('button', { name: /apply edit/i }));

    await waitFor(() => {
      expect(mockEditImage).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText('Preserved Original')).toBeInTheDocument();

    // 4. Consecutive edit automatically uses latest edited image (edited1.id) as source_image_id
    fireEvent.change(screen.getByLabelText('Image prompt'), { target: { value: 'Add rain reflections' } });
    fireEvent.click(screen.getByRole('button', { name: /apply edit/i }));

    await waitFor(() => {
      expect(mockEditImage).toHaveBeenLastCalledWith('jwt-token', expect.objectContaining({
        prompt: 'Add rain reflections',
        source_image_id: edited1.id,
        file: null,
      }));
    });
  });

  it('displays clear API quota errors cleanly without showing a fake image', async () => {
    mockGenerateImage.mockRejectedValueOnce(new Error('Gemini image generation quota exhausted (free tier limit is 0).'));

    render(
      <ImageStudio
        token="jwt-token"
        publicConfig={CONFIG}
        activeConversationId={null}
        onSessionExpired={() => {}}
      />
    );

    fireEvent.change(screen.getByLabelText('Image prompt'), { target: { value: 'Neon robot' } });
    fireEvent.click(screen.getByRole('button', { name: /generate image/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/quota exhausted/i);
    expect(screen.queryByRole('img')).toBeNull();
  });
});
