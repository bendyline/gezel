import {
  GENERALIST_TEMPLATE_ID,
  type GezelConfig,
  type ProviderName,
  type Task,
  type TaskCraftbookStep,
  type TaskStrategy,
  createLogger,
  deriveTaskRequestRef,
  effectiveGeneralistModeSetting,
  executionModeForStrategy,
  parseTaskRef,
  resolveAutoTaskStrategy,
} from '@bendyline/gezel';
import type { CatalogService } from '@bendyline/gezel-catalog';
import type { PageLibraryManager } from '@bendyline/gezel-inference/internal/page-libraries/manager';
import type { ChatEventBus } from '../chat/events.js';
import type { ChatManager } from '../chat/manager.js';
import type { RoutedModelDecision } from '../chat/model-routing.js';
import { askAboutPlanTools } from '../craftbook/plan-approvals.js';
import type { Store } from '../fs/store.js';
import { resolveDefaultProviderName } from '../providers/default-provider.js';
import { ensureCommandApprovalQuestions } from '../workspace/scripts.js';
import { loadTaskOutputs } from './completion-wrapup.js';
import type {
  ExecutionModeResolution,
  ExecutionModeResolver,
  LightWork,
} from './execution-mode.js';
import { reviewTaskFigures } from './figure-review.js';
import { type TaskManager, stepOwnerGezelId } from './manager.js';
import { ownerStepQuestion } from './owner-step.js';
import { isOwnerStep } from './step-runtime.js';

const log = createLogger('service');

interface TaskCreationDependencies {
  home: string;
  store: Store;
  catalog: CatalogService;
  chat: ChatManager;
  chatEvents: ChatEventBus;
  tasks: TaskManager;
  /** Starts the page libraries a book's steps declare (docs/page-libraries.md). */
  pageLibraries?: PageLibraryManager;
}

export async function wireTaskCreation({
  home,
  store,
  catalog,
  chat,
  chatEvents,
  tasks,
  pageLibraries,
}: TaskCreationDependencies) {
  // Role auto-assignment: a craftbook step's `suggestedRole` resolves
  // to a concrete gezel id (roster match → gilde template → bespoke)
  // at step-activation time. Without this a /review craftbook
  // assigned to a Developer-template gezel keeps that Developer; with
  // it, the entry step pulls the Reviewer onto the project and hands
  // off cleanly. Errors are swallowed inside TaskManager — a
  // misconfigured wiring falls back to the task-level assignee.
  const { ensureGezel } = await import('../gezels/ensure.js');
  // Gezels the resolver hired (not reused) wait here until their first step
  // starts, when the owner's thread introduces them.
  const freshHires = new Set<string>();
  const introduceFreshHire = (task: Task, step: TaskCraftbookStep | undefined): void => {
    const gezelId = step ? stepOwnerGezelId(task, step) : undefined;
    if (!step || !gezelId || !freshHires.delete(gezelId)) return;
    void chat
      .postCrewIntroduction(task, gezelId, step, 'joined')
      .catch((err) =>
        log.warn(`[service] crew introduction failed for ${task.ref}: ${String(err)}`),
      );
  };
  // A task launched from a chat introduces its crew there as it starts:
  // whoever takes the entry step, and the lead when that is someone else.
  // A typed project's lead and a kickoff's voorman are not resolver hires,
  // so before this they arrived without a word.
  const introduceAtKickoff = (task: Task, step: TaskCraftbookStep | undefined): void => {
    const gezelId = step ? stepOwnerGezelId(task, step) : undefined;
    if (!step || !gezelId) return;
    const fresh = freshHires.delete(gezelId);
    if (!fresh && !task.launchSessionId) return;
    void chat
      .postCrewIntroduction(task, gezelId, step, 'kickoff')
      .catch((err) =>
        log.warn(`[service] crew introduction failed for ${task.ref}: ${String(err)}`),
      );
  };
  // Named so the craftbook command launcher (below) can reuse the exact
  // same role→gezel resolution the step-activation path uses.
  const roleResolverClosure = async (
    role: string,
    projectId: string,
  ): Promise<{ gezelId: string } | null> => {
    try {
      const res = await ensureGezel({
        opts: { jobTitle: role },
        store,
        catalog,
        chat,
        // Role resolution runs inside advance_task_step's HTTP/MCP request.
        // Never synchronously invoke the local model that is waiting for this
        // tool result; curated Gilde templates still win above this fallback.
        bespokeMode: 'static',
      });
      // Pull the resolved gezel onto the project roster so the step
      // assignee is actually a project member — without this the
      // handoff fires but the project sidebar doesn't show the
      // gezel, and `list_project_gezels` misses them.
      await store.addGezelToProject(projectId, res.gezelId, { source: 'task' }).catch(() => {
        /* roster add is best-effort */
      });
      if (res.action !== 'reused') freshHires.add(res.gezelId);
      return { gezelId: res.gezelId };
    } catch (err) {
      log.warn(
        `[tasks] ensureGezel failed for role="${role}":`,
        err instanceof Error ? err.message : err,
      );
      return null;
    }
  };
  tasks.setRoleResolver(roleResolverClosure);

  tasks.setRequestRefResolver((task) =>
    deriveTaskRequestRef(task, {
      task: async (ref) => {
        const parsed = parseTaskRef(ref);
        return parsed ? store.readTask(parsed.projectId, parsed.num) : null;
      },
      session: (id) => store.findSessionById(id),
    }),
  );

  // Strategy: decided once per task from the install settings and the model
  // that will actually run it, then stamped on the task. Under `auto` the
  // model's measured strategy (catalog `tuning.taskStrategy`) wins, else the
  // tier rule. An auto-assigned single-owner task gets the Generalist gezel
  // (one per install, reused by template id) pulled onto the project, and the
  // pick is re-read for the Generalist's own model; a task whose caller
  // pinned an owner keeps that owner. Errors fall back to stepwise inside
  // TaskManager, the behavior every task had before.
  //
  // Efficiency mode: a task whose every step is light runs on a lighter model
  // when one owner carries it, so `auto` reads the strategy for that model.
  // One decision per (owner, provider) per task, memoized so the strategy
  // pick and the stamped route cannot disagree.
  const routesFor = (lightWork: LightWork | undefined, nightShift: boolean) => {
    const memo = new Map<string, Promise<RoutedModelDecision | null>>();
    return (gezelId: string | undefined, providerName: ProviderName) => {
      if (!lightWork) return Promise.resolve(null);
      const key = `${gezelId ?? ''}\0${providerName}`;
      let decision = memo.get(key);
      if (!decision) {
        decision = chat.resolveEfficiencyRoute({
          ...(gezelId ? { gezelId } : {}),
          providerName,
          floor: lightWork.floor,
          ...(nightShift ? { nightShift: true } : {}),
        });
        memo.set(key, decision);
      }
      return decision;
    };
  };
  const autoFor = async (
    providerName: ProviderName,
    gezelId: string | undefined,
    generalistMode: ReturnType<typeof effectiveGeneralistModeSetting>,
    routedModel?: string,
  ) => {
    const model = await chat.executionModelProfile(
      providerName,
      gezelId,
      routedModel ? { model: routedModel } : {},
    );
    return {
      ...model,
      ...resolveAutoTaskStrategy({
        generalistMode,
        providerName,
        tier: model.tier,
        affinity: model.affinity,
      }),
    };
  };
  const pickStrategy = async (
    { projectId, assigneeGezelId, nightShift, requested }: Parameters<ExecutionModeResolver>[0],
    routeFor: ReturnType<typeof routesFor>,
  ): Promise<ExecutionModeResolution> => {
    const config = await store.readConfig();
    const setting = effectiveGeneralistModeSetting(config);
    const strategySetting =
      config.taskStrategy && config.taskStrategy !== 'auto' ? config.taskStrategy : undefined;
    let providerName: ProviderName | undefined;
    let auto: Awaited<ReturnType<typeof autoFor>> | undefined;
    let strategy: TaskStrategy;
    if (requested !== 'auto') {
      strategy = requested;
    } else if (strategySetting) {
      strategy = strategySetting;
    } else {
      providerName = assigneeGezelId
        ? await chat.providerForGezel(assigneeGezelId, { nightShift: Boolean(nightShift) })
        : resolveDefaultProviderName(config);
      auto = await autoFor(
        providerName,
        assigneeGezelId,
        setting,
        (await routeFor(assigneeGezelId, providerName))?.model,
      );
      strategy = auto.strategy;
    }
    const pick = (a: Awaited<ReturnType<typeof autoFor>>, provider: ProviderName) => ({
      strategy: a.strategy,
      ...(a.options ? { options: a.options } : {}),
      fallback: a.fallback,
      source: a.source,
      providerName: provider,
      tier: a.tier,
    });
    const base = {
      strategy,
      ...(strategySetting
        ? { setting: `taskStrategy:${strategySetting}` }
        : setting
          ? { setting }
          : {}),
      ...(auto && providerName ? pick(auto, providerName) : {}),
    };
    const mode = executionModeForStrategy(strategy);
    if (mode !== 'generalist' || assigneeGezelId) return { mode, ...base };
    const generalist = await ensureGezel({
      opts: { jobTitle: 'Generalist', templateId: GENERALIST_TEMPLATE_ID },
      store,
      catalog,
      chat,
      bespokeMode: 'static',
    });
    await store.addGezelToProject(projectId, generalist.gezelId, { source: 'task' }).catch(() => {
      /* roster add is best-effort */
    });
    // The Generalist may carry its own provider or model pin (a user parked
    // it on a local model). Under `auto` its model decides, not the install
    // default: running one owner on a model whose measurement says otherwise
    // is exactly what `auto` exists to avoid.
    if (auto && providerName) {
      const ownerProvider = await chat.providerForGezel(generalist.gezelId, {
        nightShift: Boolean(nightShift),
      });
      const owner = await autoFor(
        ownerProvider,
        generalist.gezelId,
        setting,
        (await routeFor(generalist.gezelId, ownerProvider))?.model,
      );
      if (ownerProvider !== providerName || owner.modelId !== auto.modelId) {
        if (executionModeForStrategy(owner.strategy) !== 'generalist') {
          log.info(
            `[tasks] generalist ${generalist.gezelId} runs ${ownerProvider}${owner.modelId ? `:${owner.modelId}` : ''} (${owner.tier}); running ${owner.strategy} under auto`,
          );
          return { mode: 'stepwise', ...base, ...pick(owner, ownerProvider) };
        }
        return {
          mode: 'generalist',
          ownerGezelId: generalist.gezelId,
          ...base,
          ...pick(owner, ownerProvider),
        };
      }
    }
    return { mode: 'generalist', ownerGezelId: generalist.gezelId, ...base };
  };
  const resolveStrategy: ExecutionModeResolver = async (args) => {
    const routeFor = routesFor(args.lightWork, Boolean(args.nightShift));
    const resolution = await pickStrategy(args, routeFor);
    if (!args.lightWork || resolution.mode !== 'generalist') return resolution;
    const owner = args.assigneeGezelId ?? resolution.ownerGezelId;
    const provider = owner
      ? await chat.providerForGezel(owner, { nightShift: Boolean(args.nightShift) })
      : resolveDefaultProviderName(await store.readConfig());
    const route = await routeFor(owner, provider);
    return route
      ? {
          ...resolution,
          modelRoute: { provider: route.provider, model: route.model, reason: route.reason },
        }
      : resolution;
  };
  tasks.setLightRouteResolver(async ({ gezelId, nightShift, floor }) => {
    const route = await chat.resolveEfficiencyRoute({
      ...(gezelId ? { gezelId } : {}),
      floor,
      ...(nightShift ? { nightShift: true } : {}),
    });
    return route ? { provider: route.provider, model: route.model, reason: route.reason } : null;
  });
  // An outcome task's review is read for the model its owner will run on,
  // whichever way the strategy was chosen. TaskManager applies it only when
  // the task really runs as an outcome and its book suits a review.
  tasks.setExecutionModeResolver(async (args) => {
    const resolution = await resolveStrategy(args);
    if ((resolution.strategy ?? resolution.mode) !== 'outcome') return resolution;
    try {
      const config = await store.readConfig();
      const reviewSetting = config.taskReview ?? 'auto';
      if (reviewSetting === 'off') return { ...resolution, reviewSetting };
      const owner = args.assigneeGezelId ?? resolution.ownerGezelId;
      const provider = owner
        ? await chat.providerForGezel(owner, { nightShift: Boolean(args.nightShift) })
        : resolveDefaultProviderName(config);
      const routedModel =
        resolution.modelRoute?.provider === provider ? resolution.modelRoute.model : undefined;
      const measured = (
        await chat.executionModelProfile(provider, owner, routedModel ? { model: routedModel } : {})
      ).affinity?.review;
      return { ...resolution, reviewSetting, ...(measured ? { measuredReview: measured } : {}) };
    } catch (err) {
      log.warn(
        `[tasks] could not read the owner's measured review; no review:`,
        err instanceof Error ? err.message : err,
      );
      return resolution;
    }
  });

  // Install a craftbook's bundled scripts into the project's scripts/
  // folder the first time a task is created from it. Idempotent — the
  // provenance marker comment makes re-installs no-ops when the
  // catalog version matches what's on disk. Without this hook the
  // bundledScripts list goes nowhere and onExit script refs error at
  // first call ("script not found").
  const { installCraftbookScripts, installLocalCraftbookScripts } = await import(
    '../scripts/install.js'
  );
  // Owner-step card: one unanswered card per (task, step), attributed to the
  // gezel whose work is under review so the card reads as their hand-over.
  const fileOwnerStepCard = async (
    task: Task,
    step: TaskCraftbookStep,
    reviewed: TaskCraftbookStep | undefined,
  ): Promise<void> => {
    // The trusted module `gezel do` launched owns a CLI workflow's steps and
    // completes them itself. Its card invited an Approve that force-completes
    // a step the module is still running, and a media collection left 3,771
    // of them pending, one per batch (tasks/service-card-withdrawal.ts).
    if (task.craftbook.cliWorkflow) return;
    const existing = await store.listProjectQuestions(task.projectId).catch(() => []);
    if (
      existing.some(
        (q) =>
          q.intent?.kind === 'step-awaits-owner' &&
          q.intent.taskRef === task.ref &&
          q.intent.stepId === step.id &&
          !q.answer,
      )
    ) {
      return;
    }
    const returnTo = reviewed && reviewed.id !== step.id ? reviewed : undefined;
    const config = await store.readConfig().catch(() => ({}) as GezelConfig);
    const asker =
      (returnTo ? stepOwnerGezelId(task, returnTo) : undefined) ?? config.meesterGezelId ?? '';
    const outputs = await loadTaskOutputs(store, task);
    const question = ownerStepQuestion({
      task,
      step,
      ...(returnTo ? { returnTo } : {}),
      askerGezelId: asker,
      outputs,
      figures: await reviewTaskFigures(store, task, outputs).catch(() => null),
    });
    await store.writeQuestion(question);
    chatEvents.publishProjectEvent(task.projectId, { type: 'question_asked', question });
    log.info(`[tasks] ${task.ref} step "${step.id}" waits for the owner; filed a card`);
  };
  tasks.setTaskCreatedHook(async ({ projectId, task, sources }) => {
    // A task that opens on an owner step (approve the plan first) never
    // passes through the activation hook, so its card is filed here.
    const entry = task.craftbook.steps.find((s) => s.id === task.activeStepId);
    if (task.status === 'active' && entry && isOwnerStep(entry)) {
      await fileOwnerStepCard(task, entry, undefined).catch((err) =>
        log.warn(`[service] owner-step card failed for ${task.ref}: ${String(err)}`),
      );
    }
    if (task.status === 'active') introduceAtKickoff(task, entry);
    // Libraries a step's page uses start downloading now, so the first look
    // at the page does not wait on one (docs/page-libraries.md). Gated like
    // any automatic download; the wait is zero and the downloads run on.
    const libraries = new Set(task.craftbook.steps.flatMap((s) => s.libraries ?? []));
    if (pageLibraries && libraries.size) {
      void pageLibraries
        .usableLines()
        .then((lines) =>
          pageLibraries.ensure(
            [...libraries].flatMap((id) => {
              const own = lines.filter((line) => line.library === id);
              const chosen =
                own.find((line) => line.module?.default) ??
                own.find((line) => line.classic?.default) ??
                own[0];
              return chosen ? [chosen] : [];
            }),
            { waitMs: 0 },
          ),
        )
        .catch((err) => log.warn(`[tasks] page libraries for ${task.ref}: ${String(err)}`));
    }
    // A book that verifies its work by running project commands
    // (`commandEvidence` gates) declares them as `commands` needs; raise
    // their first-use approval questions NOW so the user answers at
    // launch instead of the run stalling steps later. Fire-and-forget —
    // an unanswered question just means the mid-task path asks again.
    if (task.craftbook.commands && task.craftbook.commands.length > 0) {
      await ensureCommandApprovalQuestions({
        store,
        home,
        projectId,
        needs: task.craftbook.commands,
        requestedBy: `The "${task.craftbook.name}" craftbook (task ${task.ref})`,
      }).catch((err) => {
        log.warn(`[tasks] kickoff command approvals for ${task.ref} failed: ${String(err)}`);
      });
    }
    // A plan from the project folder may ask to use tools without asking.
    // The run goes on meanwhile; those tools ask until the person says yes.
    await askAboutPlanTools({ store, catalog, chatEvents }, projectId, sources).catch((err) => {
      log.warn(`[tasks] tool approvals for the plan of ${task.ref} failed: ${String(err)}`);
    });
    for (const src of sources) {
      // Local craftbooks (editor-authored) carry their scripts on disk —
      // copy from the local template dir rather than the bundled catalog.
      if (src.sourceId === 'local') {
        await installLocalCraftbookScripts(
          home,
          projectId,
          src.catalogId,
          src.version ?? '1.0.0',
        ).catch((err) => {
          log.warn(
            `[tasks] failed to install local craftbook scripts for ${src.catalogId}: ${err instanceof Error ? err.message : err}`,
          );
        });
        continue;
      }
      const detail = await catalog
        .get('craftbook-template', src.catalogId, src.sourceId, src.version)
        .catch(() => null);
      if (!detail || detail.manifest.kind !== 'craftbook-template') continue;
      await installCraftbookScripts(home, projectId, detail.manifest, catalog).catch((err) => {
        log.warn(
          `[tasks] failed to install craftbook scripts for ${src.catalogId}: ${err instanceof Error ? err.message : err}`,
        );
      });
    }
  });

  return { introduceFreshHire, fileOwnerStepCard, resolveRole: roleResolverClosure };
}
