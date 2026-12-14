import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { resolveOnDeviceProvider } from '@bendyline/gezel/native';
import { gezelPaths } from '@bendyline/gezel/paths';
import { providerFlag } from './model-choice.js';

/** A chat `warning` event, as far as this module reads it. */
export interface WarningEvent {
  message: string;
  action?: { kind: 'settings'; section: 'llamaCpp' | 'mlx' | 'ds4'; modelId?: string };
}

const ENGINE_FOR_SECTION = { llamaCpp: 'llama-cpp', mlx: 'mlx', ds4: 'ds4' } as const;

/** How long a model's update notice stays quiet once shown. */
export const MODEL_UPDATE_NOTICE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * The terminal wording of a "newer version available" warning, or null when
 * the warning is about something else.
 *
 * WHY: every `gezel run` printed "Warning: A newer version of Qwen 3.8 (27B,
 * Q4) is available. You can download it in Settings." Settings is a screen in
 * the desktop app, and "Warning:" on every command read as something wrong
 * (2026-12-11 and 2026-12-13 npm ship audits).
 */
export function modelUpdateNoticeText(
  event: WarningEvent,
  platformDefault: 'llama-cpp' | 'mlx' = resolveOnDeviceProvider(process.platform, process.arch),
): string | null {
  const modelId = event.action?.modelId;
  if (!event.action || !modelId) return null;
  const engine = ENGINE_FOR_SECTION[event.action.section];
  const lead = event.message.replace(/\s*You can download it in Settings\.?\s*$/, '').trim();
  return `${lead} Get it with \`gezel model pull ${modelId}${providerFlag(engine, platformDefault)}\`.`;
}

interface NoticeState {
  modelUpdates?: Record<string, string>;
}

/** `<home>/cli/notices.json`: when each notice was last shown. The CLI's own folder. */
export function noticeStatePath(home: string = gezelPaths().root): string {
  return join(home, 'cli', 'notices.json');
}

/**
 * Whether to show `modelId`'s update notice now, recording it as shown when
 * it is. Once a day per model per home: a notice repeated on every run is
 * noise. Any trouble with the file shows the notice, as before.
 */
export async function claimModelUpdateNotice(
  modelId: string,
  options: { file?: string; now?: number } = {},
): Promise<boolean> {
  const file = options.file ?? noticeStatePath();
  const now = options.now ?? Date.now();
  let state: NoticeState = {};
  try {
    state = JSON.parse(await readFile(file, 'utf8')) as NoticeState;
  } catch {
    state = {};
  }
  const last = Date.parse(state.modelUpdates?.[modelId] ?? '');
  if (Number.isFinite(last) && now - last < MODEL_UPDATE_NOTICE_INTERVAL_MS) return false;
  try {
    await mkdir(dirname(file), { recursive: true });
    const next: NoticeState = {
      ...state,
      modelUpdates: { ...state.modelUpdates, [modelId]: new Date(now).toISOString() },
    };
    await writeFile(file, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  } catch {
    /* shown again next time: better than never */
  }
  return true;
}
