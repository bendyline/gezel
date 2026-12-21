import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { type DesktopEmbeddingConnection, connectDesktopEmbedding } from './desktop-embedding.js';

/** The smallest GGUF that passes Gezel's checks: a header, one tensor and some bytes. */
function tinyGguf(): Buffer {
  const u32 = (value: number) => {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32LE(value);
    return bytes;
  };
  const u64 = (value: number) => {
    const bytes = Buffer.alloc(8);
    bytes.writeBigUInt64LE(BigInt(value));
    return bytes;
  };
  const text = (value: string) =>
    Buffer.concat([u64(Buffer.byteLength(value)), Buffer.from(value)]);
  const template =
    '{%- if tools %}{{ tools | tojson }}{% endif %}{% for m in messages %}<|im_start|>{{ m.role }}\n{{ m.content }}<|im_end|>{% endfor %}';
  const facts: [string, string | number][] = [
    ['general.architecture', 'qwen3'],
    ['general.name', 'My Reader'],
    ['general.file_type', 15],
    ['qwen3.context_length', 32_768],
    ['qwen3.block_count', 1],
    ['qwen3.embedding_length', 64],
    ['tokenizer.ggml.model', 'gpt2'],
    ['tokenizer.chat_template', template],
  ];
  const header = Buffer.concat([
    Buffer.from('GGUF'),
    u32(3),
    u64(1),
    u64(facts.length),
    ...facts.flatMap(([key, value]) => [
      text(key),
      ...(typeof value === 'string' ? [u32(8), text(value)] : [u32(4), u32(value)]),
    ]),
    ...[text('token_embd.weight'), u32(1), u64(32), u32(12), u64(0)],
  ]);
  return Buffer.concat([header, Buffer.alloc(32 - (header.length % 32)), Buffer.alloc(4096, 7)]);
}

let home: string;
let connection: DesktopEmbeddingConnection;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-imports-'));
  connection = await connectDesktopEmbedding(
    {
      appId: 'fixture',
      appName: 'Fixture',
      adoptUserDaemon: false,
      host: { home: join(home, 'g') },
    },
    { interactive: false },
  );
});
afterEach(async () => {
  await connection.close();
  await rm(home, { recursive: true, force: true });
});

it('adds a GGUF file of this computer, lists it like any model, and removes it', async () => {
  const { models } = connection;
  const path = join(home, 'My-Reader-Q4_K_M.gguf');
  await writeFile(path, tinyGguf());
  const review = await models.imports?.reviewFiles([path]);
  expect(review?.checks.filter(({ status }) => status === 'fail')).toEqual([]);
  expect(review).toMatchObject({ engine: 'llama-cpp', blocked: false, alreadyInstalled: false });
  if (!review) return;
  const before = await models.list();
  expect(before.some((model) => model.source === 'file')).toBe(false);

  const id = await models.imports?.confirm(review);
  expect(id).toMatch(/^llama-cpp:local-my-reader/);
  expect(await models.inspect(id ?? '')).toMatchObject({
    availability: 'available',
    source: 'file',
    runs_on: 'this-computer',
    removable: true,
    shared: false,
  });

  await models.remove?.(id ?? '');
  expect(await models.inspect(id ?? '')).toBeNull();
});

it('refuses what is not a model, and keeps nothing of it', async () => {
  const path = join(home, 'notes.gguf');
  await writeFile(path, 'not a model');
  const { imports } = connection.models;
  const review = await imports?.reviewFiles([path]).catch((error: Error) => error);
  if (review && !(review instanceof Error)) {
    expect(review.blocked).toBe(true);
    await expect(imports?.confirm(review)).rejects.toThrow();
    await imports?.discard(review);
    await expect(imports?.confirm(review)).rejects.toThrow();
  } else expect(review).toBeInstanceOf(Error);
  await expect(imports?.reviewFiles([join(home, 'missing.gguf')])).rejects.toThrow();
});
