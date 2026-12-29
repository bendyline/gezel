import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * A folder of speech models an app ships, in the layout Gezel's phone plugin
 * also reads: `<root>/<model id>/installed.json` lists the files, and each
 * voice is `voices/<id>.bin`. `@bendyline/gezel-speech/staging` writes it.
 */

export const KOKORO_MODEL_ID = 'kokoro-82m-v1.0';
export const KOKORO_MARKER = 'installed.json';

export interface StagedKokoro {
  readonly modelFile: string;
  /** Voice ids, sorted. */
  readonly voices: readonly string[];
  /** The voice's file, or null for a voice this folder does not carry. */
  voiceFile(voice: string): string | null;
}

const VOICE = /^voices\/([a-z]{2}_[a-z]+)\.bin$/;

/** The Kokoro model under `root`, or null when it is absent or incomplete. */
export function readStagedKokoro(root: string): StagedKokoro | null {
  const folder = path.join(root, KOKORO_MODEL_ID);
  let names: string[];
  try {
    const marker = JSON.parse(readFileSync(path.join(folder, KOKORO_MARKER), 'utf8')) as {
      files?: Record<string, unknown>;
    };
    names = Object.keys(marker.files ?? {});
  } catch {
    return null;
  }
  const model = names.find((name) => /^onnx\/[a-z_]+\.onnx$/.test(name));
  const voices = names.flatMap((name) => VOICE.exec(name)?.[1] ?? []).sort();
  if (!model || voices.length === 0) return null;
  const files = [model, ...voices.map((voice) => `voices/${voice}.bin`)];
  if (!files.every((name) => existsSync(path.join(folder, name)))) return null;
  return {
    modelFile: path.join(folder, model),
    voices,
    voiceFile: (voice) =>
      voices.includes(voice) ? path.join(folder, 'voices', `${voice}.bin`) : null,
  };
}
