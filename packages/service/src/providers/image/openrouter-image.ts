/**
 * OpenRouterImageProvider — pictures through the person's OpenRouter account.
 *
 * OpenRouter runs dozens of image models that each take their own settings, so
 * a request carries only what the chosen model lists: the nearest shape and
 * size it offers, and source pictures only when it reads them.
 */
import { type ImageQuality, aspectRatioValue, createLogger } from '@bendyline/gezel';
import { readImageMeta } from '@bendyline/gezel-inference/internal/utils/image-meta';
import { OPENROUTER_API_ROOT } from '../openrouter/attribution.js';
import {
  type OpenRouterMedia,
  type OpenRouterMediaModel,
  settingValues,
} from '../openrouter/media.js';
import {
  type ImageEngineHealth,
  ImageGenerationCancelledError,
  type ImageGenerationInput,
  type ImageGenerationOutput,
  type ImageModelPullEvent,
  type ImageProvider,
  ImageSourceRequiredError,
  type InstalledImageModelInfo,
} from './types.js';

const log = createLogger('image');

/** Draws and edits, reads up to 14 source pictures, and letters text. */
export const DEFAULT_OPENROUTER_IMAGE_MODEL = 'google/gemini-nano-banana-2.1';

const RECOMMENDED = [
  DEFAULT_OPENROUTER_IMAGE_MODEL,
  'openai/gpt-image-2.6-flare',
  'black-forest-labs/flux-3-image',
  'qwen/qwen-image-2.1-turbo',
];

const LISTED_AT = '2026-12-29T00:00:00.000Z';
/** What OpenRouter takes when a model does not say. */
const MAX_SOURCES = 16;

/** Longest side in pixels of each size OpenRouter names. */
const SIZE_TIERS: ReadonlyArray<{ name: string; side: number }> = [
  { name: '512', side: 512 },
  { name: '768', side: 768 },
  { name: '1K', side: 1024 },
  { name: '1.5K', side: 1536 },
  { name: '2K', side: 2048 },
  { name: '4K', side: 4096 },
];

const QUALITY_SIDE: Record<ImageQuality, number> = { draft: 512, standard: 1024, high: 2048 };
const QUALITY_NAME: Record<ImageQuality, string> = {
  draft: 'low',
  standard: 'medium',
  high: 'high',
};

type Shape = Pick<ImageGenerationInput, 'width' | 'height' | 'aspectRatio' | 'quality'>;

const notManagedHere = () =>
  new Error('OpenRouter runs its own image models. Pick an on-device engine to download models.');

const actionable = (message: string) => Object.assign(new Error(message), { isActionable: true });

export interface OpenRouterImageProviderOptions {
  /** Asked before every job, so a new key needs no rebuild. Null while signed out. */
  media: () => Promise<OpenRouterMedia | null>;
}

export class OpenRouterImageProvider implements ImageProvider {
  readonly name = 'openrouter';
  private readonly media: () => Promise<OpenRouterMedia | null>;

  constructor(opts: OpenRouterImageProviderOptions) {
    this.media = opts.media;
  }

  async resolveDefaultModelId(): Promise<string> {
    const config = await (await this.media())?.config();
    return config?.defaultImageModel?.openrouter?.trim() || DEFAULT_OPENROUTER_IMAGE_MODEL;
  }

  async generate(input: ImageGenerationInput): Promise<ImageGenerationOutput> {
    const media = await this.media();
    if (!media) {
      throw actionable('Gezel is not signed in to OpenRouter. Sign in in Settings → OpenRouter.');
    }
    const modelId = input.model?.trim() || (await this.resolveDefaultModelId());
    const model = await media.model('image', modelId);
    const startedAt = Date.now();
    const notes: string[] = [];

    let sources = input.inputImages ?? [];
    const { min: fewest, max: most } = sourceLimits(model);
    if (sources.length < fewest) throw new ImageSourceRequiredError(model?.name ?? modelId);
    if (sources.length > 0 && most === 0) {
      throw actionable(
        `${model?.name ?? modelId} draws new pictures but can't change one. Pick a model that edits, such as ${DEFAULT_OPENROUTER_IMAGE_MODEL}.`,
      );
    }
    if (sources.length > most) {
      notes.push(`This model reads ${most} pictures at a time, so it used the first ${most}.`);
      sources = sources.slice(0, most);
    }

    const body = {
      model: modelId,
      prompt: input.prompt,
      ...openRouterImageShape(input, model),
      ...(input.seed !== undefined && model?.settings.seed ? { seed: input.seed } : {}),
      ...(settingValues(model, 'output_format').includes('png') ? { output_format: 'png' } : {}),
      ...(sources.length > 0
        ? {
            input_references: sources.map((source) => ({
              type: 'image_url',
              image_url: {
                url: `data:${source.mimeType || 'image/png'};base64,${source.data.toString('base64')}`,
              },
            })),
          }
        : {}),
    };

    let answer: { data?: Array<{ b64_json?: string }>; usage?: { cost?: number } };
    try {
      const res = await media.post('/images', body, input.signal);
      answer = (await res.json()) as typeof answer;
    } catch (err) {
      if (input.signal?.aborted) throw new ImageGenerationCancelledError();
      throw err;
    }
    const b64 = answer.data?.[0]?.b64_json;
    if (!b64)
      throw new Error(`"${modelId}" returned no picture. Try again, or pick another model.`);
    const png = Buffer.from(b64, 'base64');
    const size = readImageMeta(png);
    const costUsd = answer.usage?.cost;
    const durationMs = Date.now() - startedAt;
    log.info(
      `[openrouter-image] ${modelId} in ${durationMs} ms${costUsd === undefined ? '' : `, $${costUsd}`}`,
    );
    return {
      png,
      meta: {
        model: modelId,
        seed: input.seed ?? 0,
        steps: 0,
        widthPx: size?.width || input.width || 1024,
        heightPx: size?.height || input.height || 1024,
        durationMs,
        ...(typeof costUsd === 'number' ? { costUsd } : {}),
        ...(notes.length > 0 ? { settingsNotes: notes } : {}),
      },
    };
  }

  /**
   * What one picture will cost, when the model charges by the picture. Most
   * others charge by the token, and nobody knows that before it is drawn.
   */
  async estimateCostUsd(input: Shape & { model?: string }): Promise<number | undefined> {
    const media = await this.media();
    if (!media) return undefined;
    const modelId = input.model?.trim() || (await this.resolveDefaultModelId());
    const model = await media.model('image', modelId);
    const listed = await media.get(`/images/models/${modelId}/endpoints`);
    return perPictureCost(listed, openRouterImageShape(input, model).resolution);
  }

  async listInstalledModels(): Promise<InstalledImageModelInfo[]> {
    const media = await this.media();
    if (!media) return [];
    const models = (await media.models('image')).filter(drawsPixels);
    const rank = (id: string) => {
      const at = RECOMMENDED.indexOf(id);
      return at === -1 ? RECOMMENDED.length : at;
    };
    return models
      .map((model): InstalledImageModelInfo => {
        const { min, max } = sourceLimits(model);
        return {
          id: model.id,
          name: model.name,
          approxSizeBytes: 0,
          installedAt: LISTED_AT,
          supportsImg2Img: max > 0,
          ...(max > 0 ? { editMode: 'reference' as const, maxSourceImages: max } : {}),
          ...(min > 0 ? { editOnly: true } : {}),
        };
      })
      .sort((a, b) => rank(a.id) - rank(b.id));
  }

  // biome-ignore lint/correctness/useYield: a hosted engine has nothing to download.
  async *pullModel(): AsyncIterable<ImageModelPullEvent> {
    throw notManagedHere();
  }

  async deleteModel(): Promise<void> {
    throw notManagedHere();
  }

  async health(): Promise<ImageEngineHealth> {
    const baseUrl = OPENROUTER_API_ROOT;
    const media = await this.media();
    if (!media) {
      return { status: 'not-configured', baseUrl, error: 'Not signed in to OpenRouter.' };
    }
    try {
      await media.get('/key');
      return { status: 'ok', baseUrl };
    } catch (err) {
      return {
        status: 'unreachable',
        baseUrl,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async shutdown(): Promise<void> {}
}

/** Gezel shows and stores pictures as pixels; a model that only writes SVG is left out. */
function drawsPixels(model: OpenRouterMediaModel): boolean {
  const formats = settingValues(model, 'output_format');
  return formats.length === 0 || formats.some((format) => format !== 'svg');
}

function sourceLimits(model: OpenRouterMediaModel | undefined): { min: number; max: number } {
  if (!model) return { min: 0, max: MAX_SOURCES };
  const listed = model.settings.input_references;
  return { min: listed?.min ?? 0, max: listed ? (listed.max ?? MAX_SOURCES) : 0 };
}

/** The shape and size settings this model takes for what was asked. */
export function openRouterImageShape(
  input: Shape,
  model: OpenRouterMediaModel | undefined,
): { aspect_ratio?: string; resolution?: string; quality?: string } {
  const asked =
    input.width && input.height
      ? input.width / input.height
      : input.aspectRatio
        ? aspectRatioValue(input.aspectRatio)
        : undefined;
  const ratio =
    asked === undefined ? undefined : nearestRatio(asked, settingValues(model, 'aspect_ratio'));
  const side =
    input.width || input.height
      ? Math.max(input.width ?? 0, input.height ?? 0)
      : input.quality
        ? QUALITY_SIDE[input.quality]
        : undefined;
  const size = side === undefined ? undefined : sizeFor(side, settingValues(model, 'resolution'));
  const quality = input.quality ? QUALITY_NAME[input.quality] : undefined;
  return {
    ...(ratio ? { aspect_ratio: ratio } : {}),
    ...(size ? { resolution: size } : {}),
    ...(quality && settingValues(model, 'quality').includes(quality) ? { quality } : {}),
  };
}

function nearestRatio(asked: number, listed: readonly string[]): string | undefined {
  let best: string | undefined;
  let least = Number.POSITIVE_INFINITY;
  for (const name of listed) {
    const [w, h] = name.split(':').map(Number);
    if (!w || !h) continue;
    const distance = Math.abs(Math.log(w / h) - Math.log(asked));
    if (distance < least) {
      least = distance;
      best = name;
    }
  }
  return best;
}

/** The smallest listed size that covers `side`, or the largest there is. */
function sizeFor(side: number, listed: readonly string[]): string | undefined {
  const offered = SIZE_TIERS.filter((tier) => listed.includes(tier.name));
  return (offered.find((tier) => tier.side >= side) ?? offered.at(-1))?.name;
}

/** The dearest company's price: which one draws the picture is OpenRouter's choice. */
export function perPictureCost(
  listed: unknown,
  resolution: string | undefined,
): number | undefined {
  const endpoints = (listed as { endpoints?: unknown } | null)?.endpoints;
  if (!Array.isArray(endpoints) || endpoints.length === 0) return undefined;
  const size = (resolution ?? '1K').toLowerCase();
  let highest: number | undefined;
  for (const endpoint of endpoints as Array<{ pricing?: unknown }>) {
    const prices = (Array.isArray(endpoint.pricing) ? endpoint.pricing : []) as Array<{
      billable?: string;
      unit?: string;
      cost_usd?: number;
      variant?: string;
    }>;
    const drawn = prices.filter((price) => price.billable === 'output_image');
    const price =
      drawn.find((entry) => entry.variant?.toLowerCase() === size) ??
      drawn.find((entry) => entry.variant === undefined);
    if (price?.unit !== 'image' || typeof price.cost_usd !== 'number') return undefined;
    highest = Math.max(highest ?? 0, price.cost_usd);
  }
  return highest;
}
