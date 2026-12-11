/**
 * What a lookout's actions reach in the product daemon: the phone channel,
 * on-device speech, a mail connector's send, a gezel's reply, and craftbook
 * runs. Kept out of product-service.ts so the boot sequence only names the
 * pieces it hands over.
 */

import type { ChannelManager } from '../channels/manager.js';
import type { ChatManager } from '../chat/manager.js';
import type { ConnectorActionManager } from '../connectors/actions.js';
import type { Store } from '../fs/store.js';
import type { TextToSpeechProviderManager } from '../providers/audio/tts-manager.js';
import {
  type CraftbookRunDeps,
  resolveCraftbookOwner,
  startCraftbookRun,
} from '../tasks/craftbook-run.js';
import type { TaskManager } from '../tasks/manager.js';
import type { LookoutActionDeps } from './manager.js';

export interface LookoutProductDeps {
  store: Pick<Store, 'getProject' | 'getGezel'>;
  channels: Pick<ChannelManager, 'send' | 'list'>;
  tts: Pick<TextToSpeechProviderManager, 'providerForModel'>;
  connectorActions: Pick<ConnectorActionManager, 'draft' | 'commit'>;
  chat: Pick<ChatManager, 'deliverReaction' | 'providerForGezel' | 'gezelRunsOnThisComputer'>;
  tasks: Pick<TaskManager, 'list'>;
  craftbookRun: CraftbookRunDeps;
}

export function lookoutActionDeps(deps: LookoutProductDeps): LookoutActionDeps {
  const { store, channels, tts, connectorActions, chat, tasks, craftbookRun } = deps;
  const resolver = craftbookRun.craftbookResolver;
  return {
    push: (text) => channels.send(text, { source: 'lookout' }),
    pushConfigured: async () => (await channels.list()).some((c) => c.configured),
    speak: async (text, signal) =>
      (await (await tts.providerForModel(undefined)).synthesize({ text, signal })).wav,
    email: async ({ projectId, bindingId, recipients, subject, body }) => {
      const project = await store.getProject(projectId);
      if (!project) throw new Error(`project not found: ${projectId}`);
      const { draftId } = await connectorActions.draft(project, {
        bindingId,
        action: 'send',
        input: { to: recipients, subject, body },
      });
      const result = await connectorActions.commit(project, draftId, {
        standingRecipients: recipients,
      });
      return result.status === 'committed' ? 'sent' : 'queued';
    },
    deliverReaction: (args) => chat.deliverReaction(args),
    providerForGezel: (gezelId) => chat.providerForGezel(gezelId),
    gezelRunsOnThisComputer: (gezelId) => chat.gezelRunsOnThisComputer(gezelId),
    gezelName: async (gezelId) =>
      (await store.getGezel(gezelId).catch(() => null))?.parsed.frontmatter.name,
    craftbookOwner: async (projectId, craftbookId) => {
      const resolved = await resolver.resolve(craftbookId, { projectId }).catch(() => null);
      if (!resolved) return undefined;
      const m = resolved.craftbook;
      const role = m.steps.find((step) => step.id === m.entryStepId)?.suggestedRole;
      const owner = await resolveCraftbookOwner(craftbookRun, projectId, role);
      return owner.kind === 'gezel' ? owner.gezelId : undefined;
    },
    craftbookExists: async (projectId, craftbookId) =>
      Boolean(await resolver.resolve(craftbookId, { projectId }).catch(() => null)),
    craftbookInputParam: async (projectId, craftbookId) => {
      const resolved = await resolver.resolve(craftbookId, { projectId }).catch(() => null);
      const props = (
        resolved?.craftbook.paramSchema as { properties?: Record<string, unknown> } | undefined
      )?.properties;
      return Object.entries(props ?? {}).find(
        ([, schema]) => !!schema && typeof schema === 'object' && 'input' in (schema as object),
      )?.[0];
    },
    craftbookParamNames: async (projectId, craftbookId) => {
      const resolved = await resolver.resolve(craftbookId, { projectId }).catch(() => null);
      const props = (
        resolved?.craftbook.paramSchema as { properties?: Record<string, unknown> } | undefined
      )?.properties;
      return resolved ? Object.keys(props ?? {}) : undefined;
    },
    runCraftbook: async (input) => ({
      taskRef: (await startCraftbookRun(craftbookRun, input)).task.ref,
    }),
    liveRunFor: async (projectId, lookoutId) => {
      for (const status of ['active', 'paused'] as const) {
        const live = await tasks.list({ projectId, status }).catch(() => []);
        if (live.some((t) => t.origin?.kind === 'lookout' && t.origin.lookoutId === lookoutId)) {
          return true;
        }
      }
      return false;
    },
  };
}
