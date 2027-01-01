import { join } from 'node:path';
import type { LlamaCppInstallEvent } from '@bendyline/gezel-client';
import { describe, expect, it } from 'vitest';
import {
  type ModelPullClient,
  type SharedModelClient,
  findSharedModel,
  pullChatModel,
} from './model-pull.js';

const SHARED = join('C:', 'Users', 'me', '.gezel-dev', 'engines', 'llama-cpp', 'models');

function client(models: {
  llama?: Array<Record<string, unknown>>;
  mlx?: Array<Record<string, unknown>>;
}): SharedModelClient {
  return {
    listLlamaCppModels: async () => ({ models: models.llama ?? [] }),
    listDs4Models: async () => ({ models: [] }),
    listMlxModels: async () => ({ models: models.mlx ?? [] }),
  } as unknown as SharedModelClient;
}

describe('findSharedModel', () => {
  it('finds a verified copy in a shared store and says where it is', async () => {
    const shared = client({
      llama: [
        {
          id: 'qwen3.5-2b-q4',
          readOnly: true,
          weightsPath: join(SHARED, 'qwen3.5-2b-q4', 'Qwen3.5-2B-Q4_K_M.gguf'),
        },
      ],
    });
    await expect(findSharedModel(shared, 'llama-cpp', 'qwen3.5-2b-q4')).resolves.toEqual({
      location: join(SHARED, 'qwen3.5-2b-q4'),
      updateAvailable: false,
    });
  });

  it('reports a newer catalog build of a shared MLX copy', async () => {
    const shared = client({
      mlx: [{ id: 'qwen3.5-2b-4bit', readOnly: true, modelDir: '/srv/mlx', updateAvailable: true }],
    });
    await expect(findSharedModel(shared, 'mlx', 'qwen3.5-2b-4bit')).resolves.toEqual({
      location: '/srv/mlx',
      updateAvailable: true,
    });
  });

  it('leaves a model in this home, or one not downloaded at all, to the download', async () => {
    const own = client({
      llama: [{ id: 'qwen3.5-2b-q4', weightsPath: join('home', 'qwen3.5-2b-q4', 'w.gguf') }],
    });
    await expect(findSharedModel(own, 'llama-cpp', 'qwen3.5-2b-q4')).resolves.toBeNull();
    await expect(findSharedModel(own, 'llama-cpp', 'gemma4-e2b-q4')).resolves.toBeNull();
    await expect(findSharedModel(own, 'ds4', 'qwen3.5-2b-q4')).resolves.toBeNull();
  });
});

describe('pullChatModel', () => {
  const GB = 1e9;
  const reader = (bytes: number, error?: string): LlamaCppInstallEvent => ({
    type: 'companion',
    kind: 'image-recognition',
    id: 'granite-vision-4.1-4b-q4',
    name: 'Granite Vision 4.1 (4B)',
    bytesWritten: bytes,
    totalBytes: 3.26 * GB,
    ...(error ? { error } : {}),
  });

  async function pull(events: LlamaCppInstallEvent[], options?: { skipImageReader?: boolean }) {
    let output = '';
    const sent: unknown[] = [];
    const fake = {
      installLlamaCppModel: async (
        _id: string,
        onEvent: (event: LlamaCppInstallEvent) => void,
        _signal?: AbortSignal,
        request?: unknown,
      ) => {
        sent.push(request);
        for (const event of events) onEvent(event);
      },
    } as unknown as ModelPullClient;
    const write = (text: string) => {
      output += text;
    };
    await pullChatModel(fake, 'llama-cpp', 'qwen3.5-2b-q4', write, options);
    return { lines: output.split(/[\r\n]+/).map((line) => line.trimEnd()), sent };
  }

  it('names the image reader and its size before it downloads, then shows its progress', async () => {
    const { lines } = await pull([
      reader(0),
      reader(1.63 * GB),
      reader(3.26 * GB),
      { type: 'done', id: 'qwen3.5-2b-q4' },
    ]);
    const intro = lines.findIndex((line) => line.includes('image reader: Granite Vision 4.1 (4B)'));
    expect(lines[intro - 1]).toBe('downloaded qwen3.5-2b-q4 (llama-cpp)');
    expect(lines[intro]).toContain('3.26 GB');
    expect(lines[intro]).toContain('--no-image-reader');
    expect(lines).toContain('downloading Granite Vision 4.1 (4B):  50%  1.63/3.26 GB');
    expect(lines.at(-2)).toBe('downloaded Granite Vision 4.1 (4B)');
  });

  it('keeps the model when only the image reader fails', async () => {
    const { lines } = await pull([
      reader(0),
      reader(0, 'network unreachable'),
      { type: 'done', id: 'qwen3.5-2b-q4' },
    ]);
    expect(lines).toContain('downloaded qwen3.5-2b-q4 (llama-cpp)');
    expect(lines.at(-2)).toContain('could not be downloaded: network unreachable');
  });

  it('asks the daemon to leave the image reader out only when told to', async () => {
    const done: LlamaCppInstallEvent = { type: 'done', id: 'qwen3.5-2b-q4' };
    expect((await pull([done], { skipImageReader: true })).sent).toEqual([{ skipCompanion: true }]);
    const plain = await pull([done]);
    expect(plain.sent).toEqual([{ skipCompanion: false }]);
    expect(plain.lines.filter(Boolean)).toEqual(['downloaded qwen3.5-2b-q4 (llama-cpp)']);
  });
});
