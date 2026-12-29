/**
 * What images, speech and transcription through OpenRouter share: the signed-in
 * fetch, the person's privacy choices, and the lists of models that can do it.
 *
 * These calls do not pass through the chat provider, whose build is where the
 * security level is checked, so every request checks it here.
 */
import { type GezelConfig, createLogger } from '@bendyline/gezel';
import { OPENROUTER_API_ROOT } from './attribution.js';
import { openRouterErrorNeedsPerson } from './errors.js';
import { createOpenRouterFetch } from './fetch.js';
import { assertOpenRouterAllowed, openRouterPrivacy } from './request.js';

const log = createLogger('openrouter');

const LIST_TTL_MS = 30 * 60_000;
const LIST_TIMEOUT_MS = 20_000;

/** A setting a media model takes, as OpenRouter's lists describe it. */
interface Descriptor {
  type?: string;
  values?: unknown;
  min?: number;
  max?: number;
}

export interface OpenRouterMediaModel {
  id: string;
  name: string;
  description?: string;
  settings: Record<string, Descriptor>;
}

export type OpenRouterMediaKind = 'image' | 'speech' | 'transcription';

const LIST_PATHS: Record<OpenRouterMediaKind, string> = {
  image: '/images/models',
  speech: '/audio/speech/models',
  transcription: '/audio/transcriptions/models',
};

/** Values a listed setting takes; empty when the model does not list it. */
export function settingValues(model: OpenRouterMediaModel | undefined, name: string): string[] {
  const values = model?.settings[name]?.values;
  return Array.isArray(values) ? values.filter((v): v is string => typeof v === 'string') : [];
}

export function parseOpenRouterMediaModels(body: unknown): OpenRouterMediaModel[] {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return [];
  return data.flatMap((entry: Record<string, unknown> | null): OpenRouterMediaModel[] => {
    if (typeof entry?.id !== 'string') return [];
    // Image models list their settings at the top; audio models under the output.
    const output = Array.isArray(entry.output_modalities) ? entry.output_modalities[0] : undefined;
    const settings =
      entry.supported_parameters ??
      (output as { supported_parameters?: unknown } | undefined)?.supported_parameters;
    return [
      {
        id: entry.id,
        name: typeof entry.name === 'string' ? entry.name : entry.id,
        ...(typeof entry.description === 'string' ? { description: entry.description } : {}),
        settings:
          typeof settings === 'object' && settings !== null && !Array.isArray(settings)
            ? (settings as Record<string, Descriptor>)
            : {},
      },
    ];
  });
}

export interface OpenRouterMediaOptions {
  apiKey: string;
  readConfig: () => Promise<GezelConfig>;
  baseFetch?: typeof fetch;
}

export class OpenRouterMedia {
  private readonly send: typeof fetch;
  private readonly lists = new Map<
    OpenRouterMediaKind,
    { at: number; models: OpenRouterMediaModel[] }
  >();

  constructor(private readonly opts: OpenRouterMediaOptions) {
    this.send = createOpenRouterFetch({
      apiKey: opts.apiKey,
      ...(opts.baseFetch ? { baseFetch: opts.baseFetch } : {}),
    });
  }

  async config(): Promise<GezelConfig> {
    const config = await this.opts.readConfig();
    assertOpenRouterAllowed(config);
    return config;
  }

  /** Send one job. The person's security level and privacy choices apply to each. */
  async post(
    path: string,
    body: { model: string } & Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Response> {
    const config = await this.config();
    return this.send(`${OPENROUTER_API_ROOT}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...body,
        provider: openRouterPrivacy(body.model, config.openrouter),
      }),
      ...(signal ? { signal } : {}),
    });
  }

  async get(path: string): Promise<unknown> {
    await this.config();
    const res = await this.send(`${OPENROUTER_API_ROOT}${path}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
    });
    return res.json();
  }

  async models(kind: OpenRouterMediaKind): Promise<OpenRouterMediaModel[]> {
    const last = this.lists.get(kind);
    if (last && Date.now() - last.at < LIST_TTL_MS) return last.models;
    const models = parseOpenRouterMediaModels(await this.get(LIST_PATHS[kind]));
    this.lists.set(kind, { at: Date.now(), models });
    return models;
  }

  /**
   * One model's listed settings. Undefined when the list cannot be read, which
   * leaves the job to run on the model's own defaults rather than failing it.
   */
  async model(kind: OpenRouterMediaKind, id: string): Promise<OpenRouterMediaModel | undefined> {
    try {
      return (await this.models(kind)).find((model) => model.id === id);
    } catch (err) {
      if (openRouterErrorNeedsPerson(err)) throw err;
      log.warn(`[openrouter] ${kind} models could not be listed: ${String(err)}`);
      return undefined;
    }
  }
}
