import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MODEL_UPDATE_NOTICE_INTERVAL_MS,
  claimModelUpdateNotice,
  modelUpdateNoticeText,
} from './model-update-notice.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('modelUpdateNoticeText', () => {
  const update = {
    message: 'A newer version of Qwen 3.8 (27B, Q4) is available. You can download it in Settings.',
    action: { kind: 'settings' as const, section: 'llamaCpp' as const, modelId: 'qwen3.8-27b-q4' },
  };

  it('names the command instead of the desktop Settings screen', () => {
    expect(modelUpdateNoticeText(update, 'llama-cpp')).toBe(
      'A newer version of Qwen 3.8 (27B, Q4) is available. Get it with `gezel model pull qwen3.8-27b-q4`.',
    );
  });

  it('adds --provider when the engine is not the platform default', () => {
    expect(modelUpdateNoticeText(update, 'mlx')).toContain(
      '`gezel model pull qwen3.8-27b-q4 --provider llama-cpp`',
    );
  });

  it('leaves other warnings alone', () => {
    expect(modelUpdateNoticeText({ message: 'Context is nearly full.' }, 'llama-cpp')).toBeNull();
    // An older service sends the Settings action without the model.
    expect(
      modelUpdateNoticeText(
        { message: update.message, action: { kind: 'settings', section: 'llamaCpp' } },
        'llama-cpp',
      ),
    ).toBeNull();
  });
});

describe('claimModelUpdateNotice', () => {
  it('shows a model once a day, and each model on its own clock', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gezel-notices-'));
    dirs.push(dir);
    const file = join(dir, 'cli', 'notices.json');
    const start = Date.parse('2026-12-13T18:00:00.000Z');

    expect(await claimModelUpdateNotice('qwen3.8-27b-q4', { file, now: start })).toBe(true);
    expect(await claimModelUpdateNotice('qwen3.8-27b-q4', { file, now: start + 60_000 })).toBe(
      false,
    );
    expect(await claimModelUpdateNotice('gemma4-e4b-q4', { file, now: start + 60_000 })).toBe(true);
    expect(
      await claimModelUpdateNotice('qwen3.8-27b-q4', {
        file,
        now: start + MODEL_UPDATE_NOTICE_INTERVAL_MS,
      }),
    ).toBe(true);
    expect(JSON.parse(await readFile(file, 'utf8')).modelUpdates).toHaveProperty('gemma4-e4b-q4');
  });

  it('shows the notice when the file cannot be read', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gezel-notices-'));
    dirs.push(dir);
    expect(
      await claimModelUpdateNotice('qwen3.8-27b-q4', { file: join(dir, 'missing', 'x.json') }),
    ).toBe(true);
  });
});
