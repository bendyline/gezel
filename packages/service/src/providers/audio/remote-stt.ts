/**
 * RemoteSttProvider — Device A's speech-to-text provider backed by a paired
 * server's whisper engine. `transcribe()` sends the audio bytes to
 * `B/v1/remote/audio/transcribe`.
 */

import type {
  AudioEngineHealth,
  AudioModelPullEvent,
  InstalledAudioModelInfo,
  SpeechToTextProvider,
  TranscribeInput,
  TranscribeOutput,
} from '@bendyline/gezel-inference/internal/providers/audio/types';
import { parseRemoteModelId } from '../remote/model-id.js';

export interface RemoteSttProviderOpts {
  remoteId: string;
  label: string;
  baseUrl: string;
  token: string;
  fetch: typeof fetch;
}

export class RemoteSttProvider implements SpeechToTextProvider {
  readonly name: string;

  constructor(private readonly opts: RemoteSttProviderOpts) {
    this.name = `remote:${opts.label}`;
  }

  private headers(): Record<string, string> {
    return { 'Content-Type': 'application/json', Authorization: `Bearer ${this.opts.token}` };
  }

  async transcribe(input: TranscribeInput): Promise<TranscribeOutput> {
    const model = input.model
      ? (parseRemoteModelId(input.model)?.modelId ?? input.model)
      : undefined;
    const res = await this.opts.fetch(`${this.opts.baseUrl}/v1/remote/audio/transcribe`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        audio: { data: input.audio.data.toString('base64'), mimeType: input.audio.mimeType },
        ...(model ? { model } : {}),
        ...(input.language ? { language: input.language } : {}),
        ...(input.prompt ? { prompt: input.prompt } : {}),
        ...(input.timestamps ? { timestamps: true } : {}),
      }),
    });
    if (!res.ok) {
      throw new Error(
        `[remote-stt] transcribe failed HTTP ${res.status} ${await res.text().catch(() => '')}`.trim(),
      );
    }
    return (await res.json()) as TranscribeOutput;
  }

  async listInstalledModels(): Promise<InstalledAudioModelInfo[]> {
    const res = await this.opts.fetch(`${this.opts.baseUrl}/v1/remote/audio/stt/models`, {
      headers: this.headers(),
    });
    if (!res.ok) return [];
    const body = (await res.json()) as { models?: InstalledAudioModelInfo[] };
    return body.models ?? [];
  }

  // biome-ignore lint/correctness/useYield: nothing to pull — remote servers manage their own weights, so this generator only rejects.
  async *pullModel(_id: string): AsyncIterable<AudioModelPullEvent> {
    throw new Error('Remote servers manage their own STT models — install on the server directly.');
  }

  async deleteModel(): Promise<void> {
    throw new Error('Remote servers manage their own STT models.');
  }

  async health(): Promise<AudioEngineHealth> {
    try {
      const res = await this.opts.fetch(`${this.opts.baseUrl}/v1/remote/audio/stt/health`, {
        headers: this.headers(),
      });
      if (!res.ok) {
        return { status: 'unreachable', baseUrl: this.opts.baseUrl, error: `HTTP ${res.status}` };
      }
      return (await res.json()) as AudioEngineHealth;
    } catch (err) {
      return {
        status: 'unreachable',
        baseUrl: this.opts.baseUrl,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
