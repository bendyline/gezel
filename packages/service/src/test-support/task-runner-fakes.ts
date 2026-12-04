import type { TaskCraftbook, TaskCraftbookStep } from '@bendyline/gezel';
import type { ProviderQueue } from '@bendyline/gezel-inference/internal/providers/queue';
import type {
  LLMProvider,
  ProviderName,
} from '@bendyline/gezel-inference/internal/providers/types';
import type { TaskRunnerDispatcher } from '../tasks/runner.js';

/** Build a fixture craftbook from inline step records — keeps tests terse. */
export function fixtureCraftbook(steps: TaskCraftbookStep[]): TaskCraftbook {
  const now = new Date().toISOString();
  return {
    id: 'cb-test',
    name: 'test',
    steps,
    entryStepId: steps[0]!.id,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Minimal stand-in for ChatManager + provider registry that
 * TaskRunner depends on. Records dispatches for assertion.
 */
export class FakeDispatcher {
  readonly dispatches: Array<{
    gezelId: string;
    projectId: string;
    taskRef: string;
    stepId: string;
    lane?: 'interactive' | 'background';
    nightShift?: boolean;
    kind?: 'handoff' | 'entry' | 'retry';
    roleBasedNameOnlyMode?: boolean;
    capabilityFloor?: string;
    lightWork?: boolean;
    bookCatalogId?: string;
    resumeExisting?: boolean;
  }> = [];
  readonly providers = new Map<ProviderName, LLMProvider>();
  readonly activeSessionIds = new Set<string>();
  readonly cancelledSessionIds: string[] = [];
  ensureProvider?: (name: ProviderName) => Promise<LLMProvider>;
  getPooledProviderQueueSummary?: TaskRunnerDispatcher['getPooledProviderQueueSummary'];

  constructor(
    private readonly gezelProvider: Map<string, ProviderName>,
    private readonly beforeDispatch?: () => Promise<void>,
  ) {}

  async startHandoffSession(args: {
    gezelId: string;
    projectId: string;
    taskRef: string;
    stepId: string;
    fromGezelName?: string;
    lane?: 'interactive' | 'background';
    nightShift?: boolean;
    kind?: 'handoff' | 'entry' | 'retry';
    roleBasedNameOnlyMode?: boolean;
    capabilityFloor?: string;
    lightWork?: boolean;
    bookCatalogId?: string;
    resumeExisting?: boolean;
  }): Promise<{ sessionId: string }> {
    await this.beforeDispatch?.();
    this.dispatches.push({
      gezelId: args.gezelId,
      projectId: args.projectId,
      taskRef: args.taskRef,
      stepId: args.stepId,
      ...(args.lane ? { lane: args.lane } : {}),
      ...(args.nightShift ? { nightShift: true } : {}),
      ...(args.kind ? { kind: args.kind } : {}),
      ...(args.roleBasedNameOnlyMode !== undefined
        ? { roleBasedNameOnlyMode: args.roleBasedNameOnlyMode }
        : {}),
      ...(args.capabilityFloor ? { capabilityFloor: args.capabilityFloor } : {}),
      ...(args.lightWork ? { lightWork: true } : {}),
      ...(args.bookCatalogId ? { bookCatalogId: args.bookCatalogId } : {}),
      ...(args.resumeExisting ? { resumeExisting: true } : {}),
    });
    // In production, startHandoffSession returns before the async
    // send actually acquires a queue slot. Mirror that — don't
    // acquire here. Tests simulate slot pressure manually via
    // queue.acquire() on the setup path.
    const sessionId = `session-${this.dispatches.length}`;
    this.activeSessionIds.add(sessionId);
    return { sessionId };
  }

  async cancelHandoffSession(sessionId: string): Promise<{ cancelled: boolean }> {
    const cancelled = this.activeSessionIds.delete(sessionId);
    if (cancelled) this.cancelledSessionIds.push(sessionId);
    return { cancelled };
  }

  isHandoffSessionActive(sessionId: string): boolean {
    return this.activeSessionIds.has(sessionId);
  }

  async resolveProviderName(
    gezelId: string,
    _opts?: { nightShift?: boolean },
  ): Promise<ProviderName> {
    return this.gezelProvider.get(gezelId) ?? 'copilot';
  }

  getProvider(name: ProviderName): LLMProvider | null {
    return this.providers.get(name) ?? null;
  }

  setProvider(name: ProviderName, queue: ProviderQueue): void {
    this.providers.set(name, {
      name,
      initialize: async () => {},
      shutdown: async () => {},
      createSession: async () => {
        throw new Error('not used in runner tests');
      },
      listModels: async () => [],
      queue,
    });
  }
}
