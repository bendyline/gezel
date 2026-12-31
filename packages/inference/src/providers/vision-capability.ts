import type { ProviderName } from '@bendyline/gezel';

/**
 * Can this model actually see the image the user just pasted, and if not, what
 * should we do about it?
 *
 * This is the first real capability gate in the codebase. Before it existed,
 * `send()` hydrated every embedded image to base64 and shipped it to whatever
 * provider was active — so a screenshot pasted at ds4 became megabytes of
 * payload that ds4-server discards, followed by a confident answer about an
 * image the model never saw.
 *
 * Split deliberately into two pure functions:
 *
 *   - {@link resolveVisionCapability} — capability only. "Can it see?"
 *   - {@link applyRecognitionPolicy}  — policy only. "Given that, what do we do?"
 *
 * Keeping them apart means ~40 combinations are exhaustively table-testable
 * without constructing a config for each, and the reason strings stay honest
 * about which layer made the call.
 */

/**
 * How a turn's images should be delivered.
 *
 *   - `native`        — the model reads pixels. Ship the bytes, inject nothing.
 *   - `preprocess`    — describe locally, inject text, and do NOT ship bytes.
 *   - `unavailable`   — nobody can see it. Static metadata plus an honest note.
 */
export type VisionVerdict = 'native' | 'preprocess' | 'unavailable';

export interface VisionPlan {
  verdict: VisionVerdict;
  /** Human-readable justification, surfaced in logs and session telemetry. */
  reason: string;
}

/**
 * Per-provider vision support.
 *
 * A total `Record` rather than a `switch` on purpose: adding an arm to
 * `ProviderNameSchema` fails typecheck here until someone classifies it, so a
 * new provider can never silently inherit "assume it can see" and start
 * dropping user images on the floor. Same trick as `ENGINE_ENV_VAR` in
 * `engines/resolver.ts`.
 */
const VISION_NATIVE: Record<ProviderName, 'always' | 'never' | 'per-model'> = {
  copilot: 'always',
  openai: 'always',
  anthropic: 'always',
  // Both drive a CLI over stdin/stdout with no attachment channel of their own.
  'anthropic-cli': 'never',
  'codex-cli': 'never',
  /**
   * Shape is right on the wire, but there's no reliable per-tag capability
   * signal without an extra `/api/show` round-trip. Conservative until there
   * is; cheap to flip.
   */
  ollama: 'never',
  'llama-cpp': 'per-model',
  'apple-foundation-models': 'never',
  'android-mlkit': 'never',
  mlx: 'per-model',
  /**
   * ds4 accepts OpenAI image content only when its model-matched encoder was
   * installed and the supervised server was launched with `--vision`.
   */
  ds4: 'per-model',
  /** The far side's capability is unknown, and text is cheaper to relay. */
  remote: 'never',
  /**
   * Per model: the person's setting, else the server's model list. A text
   * model given an image fails the whole request, so silence is off. The
   * bound session reports the answer (`supportsImageInput`).
   */
  'openai-compatible': 'per-model',
  /** OpenRouter's list says which models take images; the bound session reports it. */
  openrouter: 'per-model',
};

export interface VisionCapabilityInput {
  provider: ProviderName;
  modelId?: string;
  /**
   * Resolved projector path for the *installed* model, i.e. exactly what
   * decides whether `--mmproj` reaches the llama-server command line.
   *
   * This is authoritative and catalog tags are not: 16 gilde chat models carry
   * a `vision`/`multimodal` tag while only a couple ship a projector, so the
   * majority install text-only. A model whose server was launched without
   * `--mmproj` is blind no matter what its weights could do.
   */
  mmprojPath?: string;
  /** Resolved ds4 encoder path that decides whether launch receives `--vision`. */
  visionEncoderPath?: string;
  /** Whether the user opted this model into native vision. */
  nativeVisionEnabled?: boolean;
  mlxVisionAvailable?: boolean;
}

/**
 * Whether native vision is on for `modelId`, given `config.nativeVision`.
 *
 * **Absent means ON.** The projector is downloaded with the model, memory
 * planning already prices it in, and a model that ships one can see — so
 * having to discover a hidden switch before your screenshot works was the
 * wrong default. `false` is an explicit opt-OUT, and it buys something
 * concrete: the projector's bytes leave the memory budget, which on a tight
 * card is more context (see `mmprojBudgetBytes`).
 *
 * Every reader of `config.nativeVision` must go through here or through
 * {@link nativeVisionPreferenceFor}. Three call sites already decide this —
 * the engine launch, the per-turn image plan, and the model list the UI
 * renders — and a default that lives in three expressions is a default that
 * will disagree with itself.
 *
 * MLX is the exception to "absent means ON": its vision tower slows every
 * text turn, so an unset preference there means "load it when an image
 * arrives" (see `mlx/vision-mode.ts`), and only an explicit `true` keeps it
 * loaded.
 */
export function nativeVisionEnabledFor(
  nativeVision: Record<string, boolean> | undefined,
  modelId: string | undefined,
): boolean {
  if (!modelId) return false;
  return nativeVisionPreferenceFor(nativeVision, modelId) !== 'off';
}

/** The explicit per-model choice in `config.nativeVision`, or `default` when there is none. */
export type NativeVisionPreference = 'on' | 'off' | 'default';

export function nativeVisionPreferenceFor(
  nativeVision: Record<string, boolean> | undefined,
  modelId: string | undefined,
): NativeVisionPreference {
  const choice = modelId ? nativeVision?.[modelId] : undefined;
  return choice === true ? 'on' : choice === false ? 'off' : 'default';
}

/**
 * Projector bytes to charge against the memory budget.
 *
 * Zero when vision is off, because the launch then omits `--mmproj` and the
 * weights genuinely are not resident. Reserving for a file we chose not to
 * load would silently shrink the context window the user could otherwise
 * have had — which is exactly the trade someone turns vision off to make.
 */
export function mmprojBudgetBytes(
  mmprojSizeBytes: number | undefined,
  visionEnabled: boolean,
): number {
  return visionEnabled ? (mmprojSizeBytes ?? 0) : 0;
}

export function resolveVisionCapability(input: VisionCapabilityInput): {
  native: boolean;
  reason: string;
} {
  const mode = VISION_NATIVE[input.provider];
  if (mode === 'always') return { native: true, reason: `${input.provider} accepts images` };
  if (mode === 'never') return { native: false, reason: `${input.provider} cannot accept images` };

  if (input.provider === 'openai-compatible') {
    const model = input.modelId ?? 'this model';
    return input.nativeVisionEnabled
      ? { native: true, reason: `${model} takes images on its model server` }
      : {
          native: false,
          reason: `${model} is not set to take images on its model server`,
        };
  }
  if (input.provider === 'openrouter') {
    const model = input.modelId ?? 'this model';
    return input.nativeVisionEnabled
      ? { native: true, reason: `${model} takes images on OpenRouter` }
      : { native: false, reason: `${model} takes only text on OpenRouter` };
  }
  if (input.provider === 'mlx') {
    return input.mlxVisionAvailable && input.nativeVisionEnabled
      ? { native: true, reason: 'the bound MLX engine loads its vision tower for images' }
      : { native: false, reason: 'the bound MLX engine has no enabled vision tower' };
  }
  const visionSidecarPath = input.provider === 'ds4' ? input.visionEncoderPath : input.mmprojPath;
  if (!visionSidecarPath) {
    return {
      native: false,
      reason: input.modelId
        ? `${input.modelId} is installed without a ${input.provider === 'ds4' ? 'vision encoder' : 'vision projector'}`
        : `no ${input.provider === 'ds4' ? 'vision encoder' : 'vision projector'} is installed for this model`,
    };
  }
  if (!input.nativeVisionEnabled) {
    return {
      native: false,
      reason: 'native image support is off for this model',
    };
  }
  return {
    native: true,
    reason: `${input.modelId ?? 'this model'} runs with a ${input.provider === 'ds4' ? 'vision encoder' : 'vision projector'}`,
  };
}

export type RecognitionMode = 'auto' | 'always' | 'off';

export interface RecognitionPolicy {
  /** Effective mode after the per-gezel override has been layered on config. */
  mode: RecognitionMode;
  /** Whether a recognition model is installed and its engine is usable. */
  recognitionAvailable: boolean;
}

export function applyRecognitionPolicy(
  capability: { native: boolean; reason: string },
  policy: RecognitionPolicy,
): VisionPlan {
  // An explicit `always` outranks native support — that's the whole point of
  // the lever. A local pass costs a few seconds and keeps pixels on the
  // machine; a frontier model's vision tokens cost money on every turn.
  if (policy.mode === 'always' && policy.recognitionAvailable) {
    return { verdict: 'preprocess', reason: 'local image scanning is set to always' };
  }
  if (capability.native) {
    return { verdict: 'native', reason: capability.reason };
  }
  if (policy.mode === 'off') {
    return { verdict: 'unavailable', reason: `${capability.reason}; local scanning is off` };
  }
  if (policy.recognitionAvailable) {
    return { verdict: 'preprocess', reason: capability.reason };
  }
  return {
    verdict: 'unavailable',
    reason: `${capability.reason}, and no local image reader is installed`,
  };
}

/** Convenience for the chat path, which always has both halves to hand. */
export function resolveImageStrategy(
  input: VisionCapabilityInput,
  policy: RecognitionPolicy,
): VisionPlan {
  return applyRecognitionPolicy(resolveVisionCapability(input), policy);
}
