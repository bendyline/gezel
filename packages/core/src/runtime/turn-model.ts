import { llamaCppNativeChatConfig, resolveLlamaCppChatLaunch } from '../llama-cpp-launch.js';
import type { ActiveCraftbookStep } from '../local-loop/provider-contract.js';
import type { PortableSampling } from '../mobile/inference.js';
import { classifyModelTier } from '../model-profile/local-model-tier.js';
import { resolveProfile } from '../model-profile/registry.js';
import type { ResolvedModelProfile } from '../model-profile/types.js';
import { LEAN_PROFILE_REPLY_MAX_TOKENS, leanSession } from '../project-types/composition.js';
import { MINIMAL_FOOTPRINT_MAX_WINDOW } from '../prompt-footprint.js';
import type { BuiltInstructions } from '../prompt/instructions.js';
import type { GezelConfig } from '../schemas/api.js';
import type { ChatMessage, GezelDetail, ProviderName } from '../schemas/gezel.js';
import type { MobileInferenceBudget, MobileModelInventory } from '../schemas/mobile-provider.js';
import type { ProjectDetail } from '../schemas/project.js';
import type { ChatSession } from '../schemas/session.js';
import type { PortableCatalogModel } from './content.js';
import { HttpStatusError as ProductError } from './http/errors.js';
import { modelBudget } from './model-budget.js';
import { type PortableTurnRoute, serverModelParts } from './model-routing.js';
import { portableSampling, portableTuning } from './portable-sampling.js';
import type { PortablePairedServer } from './remote-servers.js';
import type { StructuredChatSettings } from './tool-loop.js';

/** The desktop's reply budget for a model on another device. */
const REMOTE_REPLY_MAX_TOKENS = 8_192;

export interface PortableTurnModel extends MobileInferenceBudget {
  modelId: string;
  sampling?: PortableSampling;
  structuredChat?: StructuredChatSettings & {
    history: readonly ChatMessage[];
    catalogId?: string;
    profile: ResolvedModelProfile;
    isMeester: boolean;
    /** The desktop builder's system prompt for this turn. */
    prompt?: BuiltInstructions;
    craftbookStep?: ActiveCraftbookStep;
  };
  /** The paired server that runs this turn's model, and its engine. */
  remote?: { server: PortablePairedServer; serverModel: string; engine?: ProviderName };
  /** Why this turn runs here although its conversation runs on a server. */
  notice?: string;
}

/** Resolve the model, budget and chat settings for this turn without changing the conversation. */
export function resolvePortableTurnModel(input: {
  route: PortableTurnRoute;
  config: GezelConfig;
  session: ChatSession;
  context: { project: ProjectDetail; gezel: GezelDetail };
  inventory?: MobileModelInventory;
  catalogModelFor(modelId: string): PortableCatalogModel | undefined;
  hasNativeChat: boolean;
  standalone?: boolean;
  /** A handoff has already saved the current message, so omit it from history. */
  messageAlreadySaved: boolean;
}): PortableTurnModel {
  const { route, config, session, context, inventory } = input;
  const { providerId } = route;
  // A turn that fell back from its server runs on this device's model and
  // leaves the conversation's own model alone, so the next turn returns.
  const modelId =
    route.kind === 'remote'
      ? route.modelId
      : route.notice
        ? (inventory?.selectedModelId ?? providerId)
        : (session.model ?? inventory?.selectedModelId ?? providerId);
  if (route.kind === 'local' && providerId !== 'llama-cpp' && modelId !== providerId)
    throw new ProductError(
      'The conversation model is not available from this on-device provider.',
      409,
    );
  if (inventory && !inventory.models.some((model) => model.id === modelId))
    throw new ProductError(
      'The model used by this conversation is no longer available. Import it again or start a conversation with another model.',
      409,
    );
  const gezelMaxTokens = context.gezel.parsed.frontmatter.tuning?.sampling?.maxTokens;
  const budget =
    route.kind === 'remote'
      ? {
          contextSize: route.contextWindow,
          maxTokens: Math.min(
            gezelMaxTokens ?? REMOTE_REPLY_MAX_TOKENS,
            Math.floor(route.contextWindow / 2),
          ),
        }
      : modelBudget(config, route.provider, inventory, modelId, gezelMaxTokens);
  // A game or chat room answers in a line or a move. On a system model
  // every token held back for the reply is one the conversation cannot
  // use, so a lean project holds back less. llama.cpp keeps its budget:
  // a reasoning model thinks before it calls a tool.
  const limits =
    leanSession(context.project, session) &&
    route.kind === 'local' &&
    providerId !== 'llama-cpp' &&
    gezelMaxTokens === undefined
      ? { ...budget, maxTokens: Math.min(budget.maxTokens, LEAN_PROFILE_REPLY_MAX_TOKENS) }
      : budget;
  const catalogModel = providerId === 'llama-cpp' ? input.catalogModelFor(modelId) : undefined;
  const tuningInput = {
    catalog: catalogModel,
    installDefault: config.modelTuning?.[modelId],
    override: context.gezel.parsed.frontmatter.tuning,
    tuningProfileId: context.gezel.parsed.frontmatter.tuningProfile,
    installDefaultProfileId: config.modelTuningProfile?.[modelId],
    suggestedProfileId: context.gezel.parsed.frontmatter.suggestedTuningProfile,
  };
  const sampling = providerId === 'llama-cpp' ? portableSampling(tuningInput) : undefined;
  // llama.cpp's own chat layer takes the request fields and launch
  // settings the desktop's llama-server does, from the same resolvers.
  // The desktop's prompt and tool definitions alone pass 4K, so a model held
  // to that window takes the short prompt the system models use, whose tool
  // listing narrows until it fits.
  const tuning = portableTuning(tuningInput);
  const serverModel = route.kind === 'remote' ? serverModelParts(route.serverModel) : undefined;
  const structuredChat: PortableTurnModel['structuredChat'] =
    route.kind === 'remote' ||
    (providerId === 'llama-cpp' &&
      route.provider.capabilities.structuredChat &&
      input.hasNativeChat &&
      limits.contextSize > MINIMAL_FOOTPRINT_MAX_WINDOW)
      ? {
          // A server renders the request with its own engine's settings.
          ...(route.kind === 'local'
            ? {
                config: llamaCppNativeChatConfig(resolveLlamaCppChatLaunch(catalogModel?.tuning)),
              }
            : {}),
          ...(tuning ? { tuning } : {}),
          // A standalone seed carries the whole state; earlier turns stay out.
          history: input.standalone
            ? []
            : input.messageAlreadySaved
              ? session.messages.slice(0, -1)
              : [...session.messages],
          ...(catalogModel
            ? { catalogId: catalogModel.source.catalogId }
            : serverModel
              ? { catalogId: serverModel.modelId }
              : {}),
          isMeester: config.meesterGezelId === session.gezelId,
          // The behaviors the desktop resolves for this catalog model; a
          // server's model is classed by its own provider and size.
          profile: resolveProfile({
            manifest: catalogModel
              ? {
                  id: catalogModel.source.catalogId,
                  ...(catalogModel.behaviors ? { behaviors: catalogModel.behaviors } : {}),
                  ...(catalogModel.style ? { style: catalogModel.style } : {}),
                }
              : undefined,
            tier: classifyModelTier({
              providerName: serverModel?.providerName ?? 'llama-cpp',
              modelId: serverModel?.modelId ?? modelId,
              parameterSize:
                route.kind === 'remote' ? route.parameterSize : catalogModel?.parameterSize,
            }),
            providerName: serverModel?.providerName ?? 'llama-cpp',
          }),
        }
      : undefined;
  return {
    modelId,
    ...limits,
    ...(sampling ? { sampling } : {}),
    ...(structuredChat ? { structuredChat } : {}),
    ...(route.kind === 'remote'
      ? {
          remote: {
            server: route.server,
            serverModel: route.serverModel,
            ...(serverModel && serverModel.providerName !== 'remote'
              ? { engine: serverModel.providerName }
              : {}),
          },
        }
      : {}),
    ...(route.kind === 'local' && route.notice ? { notice: route.notice } : {}),
  };
}
