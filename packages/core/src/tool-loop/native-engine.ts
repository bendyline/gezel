/**
 * A {@link ToolLoopEngine} on a phone's in-app llama.cpp engine.
 *
 * It is the desktop's llama.cpp loop (`LlamaCppSession`) reaching the engine
 * through `nativeChatFetch`, exactly as Gezel's own phone turns reach it
 * (`runSharedLoopTurn`), so an app's turn on a phone meets the same template
 * handling, salvage, watchdogs and tool grammar as one on a desktop. The
 * Capacitor transport serves `/v1/turns` on it.
 */

import { llamaCppNativeChatConfig, resolveLlamaCppChatLaunch } from '../llama-cpp-launch.js';
import {
  LlamaCppSession,
  constrainedToolNoSignalMsForModel,
} from '../local-loop/llama-cpp-session.js';
import type { PortableInference } from '../mobile/inference.js';
import { profileForCallerOwnedInference } from '../model-profile/caller-owned.js';
import { classifyModelTier } from '../model-profile/local-model-tier.js';
import { resolveProfile } from '../model-profile/registry.js';
import type { PortableCatalogModel } from '../runtime/content.js';
import {
  LOCAL_TURN_TIMEOUT_MS,
  NATIVE_ENGINE_BASE_URL,
  NATIVE_LOOP_WATCHDOGS,
  PortableEngineHost,
  nativeChatFetch,
} from '../runtime/local-loop-host.js';
import { portableTuning } from '../runtime/portable-sampling.js';
import type { MobileEnginePhaseEvent } from '../schemas/mobile-provider.js';
import type { ChatModelTuning } from '../schemas/model-tuning.js';
import type { ToolLoopEngine } from './contract.js';

/** The fields of a catalog entry a phone turn is tuned from. */
export type NativeToolLoopCatalogEntry = Pick<
  PortableCatalogModel,
  'source' | 'tuning' | 'reasoningFormat' | 'style' | 'behaviors' | 'parameterSize'
>;

export interface NativeToolLoopEngineOptions {
  inference: PortableInference;
  /** The id the app chose, `llama-cpp:<model>`. */
  model: string;
  /** The installed model's id in the app's library. */
  modelId: string;
  /** The window this model runs with on this device, in tokens. */
  contextWindow: number;
  /** The catalog entry the model was downloaded from; an imported file has none. */
  catalog?: NativeToolLoopCatalogEntry;
  /** Native loading and prompt-processing progress. */
  onPhase?(event: MobileEnginePhaseEvent): void;
}

/**
 * The engine an app's turn runs on, on a phone. The caller holds the engine
 * for the whole turn: each round of the model is its own native request, and
 * nothing here stops another request from taking the engine between them.
 */
export function nativeToolLoopEngine(options: NativeToolLoopEngineOptions): ToolLoopEngine {
  const { inference, catalog, modelId, contextWindow } = options;
  const catalogId = catalog?.source.catalogId;
  const profile = profileForCallerOwnedInference(
    resolveProfile({
      manifest: catalogId
        ? {
            id: catalogId,
            ...(catalog?.behaviors ? { behaviors: catalog.behaviors } : {}),
            ...(catalog?.style ? { style: catalog.style } : {}),
          }
        : undefined,
      tier: classifyModelTier({
        providerName: 'llama-cpp',
        modelId: catalogId ?? modelId,
        parameterSize: catalog?.parameterSize,
      }),
      providerName: 'llama-cpp',
    }),
  );
  // What llama-server takes from its launch flags on the desktop.
  const chatConfig = llamaCppNativeChatConfig(resolveLlamaCppChatLaunch(catalog?.tuning));
  const host = new PortableEngineHost();
  return {
    model: options.model,
    contextWindow,
    transcript: 'wire',
    profile,
    constrainedDevice: true,
    // The host is never queued on: the caller already holds the engine.
    send: { timeoutMs: LOCAL_TURN_TIMEOUT_MS, queue: { lane: 'interactive', bypassQueue: true } },
    async openSession(init) {
      const sampling: NonNullable<ChatModelTuning['sampling']> = {
        ...(init.temperature !== undefined ? { temperature: init.temperature } : {}),
        ...(init.maxOutputTokens !== undefined ? { maxTokens: init.maxOutputTokens } : {}),
      };
      const tuning = portableTuning({
        ...(catalog ? { catalog } : {}),
        ...(Object.keys(sampling).length > 0 ? { override: { sampling } } : {}),
      });
      // What llama-server prints to stdout on the desktop, where the provider
      // publishes it the same way; the turn's progress events come from it.
      // Phases arrive only during a request, after the session exists.
      const onPhase = (event: MobileEnginePhaseEvent) => {
        options.onPhase?.(event);
        session.publishEnginePhase(
          event.phase === 'cooling'
            ? { provider: 'llama-cpp', phase: 'starting', engineQueue: { state: 'waiting' } }
            : {
                provider: 'llama-cpp',
                phase: event.phase,
                ...(event.progress !== undefined ? { progress: event.progress } : {}),
                ...(event.outputTokens !== undefined ? { outputTokens: event.outputTokens } : {}),
                ...(event.tokensPerSec !== undefined ? { tokensPerSec: event.tokensPerSec } : {}),
              },
        );
      };
      const session = new LlamaCppSession({
        resolveBaseUrl: async () => NATIVE_ENGINE_BASE_URL,
        markUsed: () => {},
        fetchImpl: nativeChatFetch({
          inference,
          modelId,
          contextSize: contextWindow,
          ...(Object.keys(chatConfig).length > 0 ? { chatConfig } : {}),
          requestId: () => crypto.randomUUID(),
          onPhase,
        }),
        model: modelId,
        numCtx: contextWindow,
        disableThinkingRequestShape: 'chat-template',
        reasoningEffortRequestShape: 'none',
        systemMessage: init.systemMessage,
        ...(init.volatileContext ? { volatileContext: init.volatileContext } : {}),
        ...(init.systemPromptLayers ? { systemPromptLayers: init.systemPromptLayers } : {}),
        priorMessages: init.priorMessages,
        bridges: init.executor,
        ...(init.terminalToolPolicy ? { terminalToolPolicy: init.terminalToolPolicy } : {}),
        ...(init.activeCraftbookStep ? { activeCraftbookStep: init.activeCraftbookStep } : {}),
        queue: host.queue,
        provider: host,
        ...NATIVE_LOOP_WATCHDOGS,
        constrainedToolNoSignalMs: constrainedToolNoSignalMsForModel(catalogId ?? modelId),
        ...(tuning ? { tuning } : {}),
        profile,
      });
      return session;
    },
  };
}
