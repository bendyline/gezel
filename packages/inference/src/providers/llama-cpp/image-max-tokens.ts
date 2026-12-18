import { readGgufSummaryAsync } from './gguf-metadata-async.js';

/**
 * Each vision projector's own per-image token limit, for the projectors that
 * llama.cpp v1.2.0 (native 0.1.68) caps below it by default.
 *
 * v1.2.0 reserves the image encoder's buffers at load for the largest image
 * it will accept (mtmd's no_realloc, ggml-org/llama.cpp#33377), and to keep
 * that reservation small it caps dynamic-resolution projectors at 46x46
 * merged tokens, Muse Glimmer and Inkling at 32x32 and Gemma 4 at its
 * processor's 280, unless the launch passes `--image-max-tokens`. Through
 * native 0.1.66 (v1.1.1) each projector ran at its own limit, the values
 * below. Left at the new default, a 7.7 MP text page reached Qwen 3.5 as
 * 2,110 image tokens instead of 4,058, and its small print went from legible
 * to unread (2026-12-17).
 *
 * A custom value replaces the projector's limit rather than being clamped to
 * it (`set_limit_image_tokens`), so a number above what the model was trained
 * for is accepted as given. That is why this is a table of each projector's
 * own limit, copied from tools/mtmd/mtmd-model.cpp at the pinned commit, and
 * not one number for every model. A projector whose limit comes from its file,
 * or whose default cap is not below its limit, is left out and keeps the
 * engine default. Re-read that file when the llama.cpp pin moves.
 */
export const PROJECTOR_IMAGE_MAX_TOKENS: Readonly<Record<string, number>> = {
  qwen2vl_merger: 4096,
  'qwen2.5vl_merger': 4096,
  qwen3vl_merger: 4096,
  ling3vl: 4096,
  glm4v: 4096,
  kimik25: 4096,
  kimik31: 4096,
  hy_v4_flash: 4096,
  inkling2v: 4096,
  'muse-glimmer': 4096,
  gemma4v: 1120,
  gemma4uv: 1120,
};

export function imageMaxTokensForProjector(projectorType: string | undefined): number | undefined {
  if (!projectorType || !Object.hasOwn(PROJECTOR_IMAGE_MAX_TOKENS, projectorType)) return undefined;
  return PROJECTOR_IMAGE_MAX_TOKENS[projectorType];
}

/**
 * `--image-max-tokens` for a llama-server launch that passes `--mmproj`: the
 * projector's own limit, or nothing when the projector is not in the table,
 * the projector's header cannot be read, or `launchArgs` already set the flag
 * (`llamaCppExtraArgs`, whose value then stands).
 */
export async function imageMaxTokensArgs(
  mmprojPath: string,
  launchArgs: readonly string[] = [],
): Promise<string[]> {
  if (launchArgs.includes('--image-max-tokens')) return [];
  let projectorType: string | undefined;
  try {
    projectorType = (await readGgufSummaryAsync(mmprojPath)).projectorType;
  } catch {
    return [];
  }
  const limit = imageMaxTokensForProjector(projectorType);
  return limit === undefined ? [] : ['--image-max-tokens', String(limit)];
}
