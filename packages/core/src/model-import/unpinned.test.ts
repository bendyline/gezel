import { describe, expect, it } from 'vitest';
import { importedChatModelId, localFileChatModelId } from './manifest.js';
import { isImportedChatModelId, unpinnedChatModel } from './unpinned.js';

describe('isImportedChatModelId', () => {
  it('recognizes Hugging Face and local-file imports and nothing curated', () => {
    expect(isImportedChatModelId(importedChatModelId('Qwen/Qwen2.5-7B-Instruct-GGUF', 'q4'))).toBe(
      true,
    );
    expect(isImportedChatModelId(localFileChatModelId('model.gguf', 'a'.repeat(64)))).toBe(true);
    expect(isImportedChatModelId('qwen3.8-27b-q4')).toBe(false);
  });
});

describe('unpinnedChatModel', () => {
  it('takes the first listed catalog model, skipping imports listed before it', () => {
    // The 2026-12-13 machine engine listing, in its own order.
    const listed = [
      { id: 'hf-qwen2.5-7b-instruct-q4-k-m-cir4di' },
      { id: 'qwen3.5-2b-q4' },
      { id: 'qwen3.8-27b-q4' },
    ];
    expect(unpinnedChatModel(listed)?.id).toBe('qwen3.5-2b-q4');
  });

  it('uses an import only when nothing else is downloaded', () => {
    expect(unpinnedChatModel([{ id: 'hf-a-q4-abc123' }, { id: 'local-b-def456' }])?.id).toBe(
      'hf-a-q4-abc123',
    );
    expect(unpinnedChatModel([])).toBeUndefined();
  });
});
