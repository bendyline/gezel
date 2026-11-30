/**
 * A trial gezeld serving one model through its own /v1, the route a product (DocBlocks' hosted
 * mode, a page asking for a model) uses: the catalog's sampling and thinking tuning apply as the
 * product applies them. Moved from docbench's runner so meshbench stands up the same daemon.
 *
 * What it deliberately does not do: send requests straight to the supervised llama-server, or
 * override `modelTuning`. Either would measure a model the product never runs.
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTrustingFetch } from '@bendyline/gezel-client/node';
import { appleFmHelperPath } from '../providers.ts';
import { shutdownTrialDaemon, spawnTrialDaemon } from '../spawn.ts';

export interface TrialEndpointOptions {
  readonly home: string;
  readonly provider: 'llama-cpp' | 'apple-foundation-models';
  readonly modelId: string;
  /** The context each engine slot is launched with (`GEZEL_LLAMA_NUM_CTX`). */
  readonly launchContext: number;
  /** The llama-server binary; required for llama.cpp models only. */
  readonly llamaBin?: string;
  readonly daemonLogPath: string;
  readonly extraEnv?: Readonly<Record<string, string>>;
  readonly log: (line: string) => void;
}

export interface TrialEndpoint {
  /** The base URL, ending in `/v1`. */
  readonly endpoint: string;
  /** The `<provider>:<model>` id the endpoint serves. */
  readonly model: string;
  readonly token: string;
  /** PEM file of the daemon's per-launch certificate, when it serves TLS. */
  readonly caFile?: string;
  close(): Promise<void>;
}

/** Stand up a trial daemon serving one model, warm it, and hand back its /v1. */
export async function startTrialEndpoint(options: TrialEndpointOptions): Promise<TrialEndpoint> {
  const daemon = await spawnTrialDaemon({
    home: options.home,
    ...(options.llamaBin ? { llamaBin: options.llamaBin } : {}),
    stderrLogPath: options.daemonLogPath,
    extraEnv: {
      GEZEL_LLAMA_NUM_CTX: String(options.launchContext),
      // Routing would move work off the model under test.
      GEZEL_MODEL_ROUTING: 'off',
      ...(options.provider === 'apple-foundation-models'
        ? { GEZEL_APPLE_FM_BIN: appleFmHelperPath() ?? '' }
        : {}),
      ...options.extraEnv,
    },
  });
  try {
    await daemon.client.updateConfig({
      provider: options.provider,
      defaultModel: { [options.provider]: options.modelId },
      firstRunCompleted: true,
      // One request at a time: what a laptop does, and what makes a seed reproducible.
      providerConcurrency: { [options.provider]: 1 },
      // The daemon installs a Meester oversight task at boot, and inside the
      // night window the night shift runs it on the model under test, taking
      // engine turns between the pack's requests (as `runner.ts` notes for
      // every trial). A benchmark round must not depend on the wall clock.
      nightShift: { enabled: false },
    });

    const endpoint = `${daemon.baseUrl}/v1`;
    const model = `${options.provider}:${options.modelId}`;
    const caFile = daemon.cert ? join(options.home, 'daemon-ca.pem') : undefined;
    if (caFile && daemon.cert) writeFileSync(caFile, daemon.cert);

    // Load the model before the clock starts on any case, and fail fast if it cannot load.
    const doFetch = daemon.cert ? createTrustingFetch({ cert: daemon.cert }) : fetch;
    const warmup = await doFetch(`${endpoint}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${daemon.token}` },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: 'Reply with exactly: OK' }],
        reasoning_effort: 'none',
        max_tokens: 8,
        stream: false,
      }),
    });
    if (!warmup.ok) {
      throw new Error(
        `the model did not load: HTTP ${String(warmup.status)} ${(await warmup.text()).slice(0, 300)}`,
      );
    }
    options.log('loaded');
    return {
      endpoint,
      model,
      token: daemon.token,
      ...(caFile ? { caFile } : {}),
      close: () => shutdownTrialDaemon(daemon),
    };
  } catch (error) {
    await shutdownTrialDaemon(daemon);
    throw error;
  }
}
