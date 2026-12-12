import type {
  MeesterStatusResponse,
  NightShiftReviewResponse,
  Poppetje as PoppetjeStruct,
  Project,
  Question,
  StartupHomeSnapshot,
  Task,
} from '@bendyline/gezel';
import { isReadyQuestion } from '@bendyline/gezel';
import type { ConfigResponse } from '@bendyline/gezel-client';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { api } from '../../api.js';
import { EverydayJobs, ResumeDraft } from '../../components/EverydayJobs.js';
import { PendingQuestionCard } from '../../components/PendingQuestionCard.js';
import { type ActivityState, useActivitySelector } from '../../components/activity-context.js';
import { sameJson } from '../../components/chat-timeline-helpers.js';
import { navigateToTab, openUpdates } from '../../components/nav-actions.js';
import { useAllChatEvents } from '../../components/use-chat-events.js';
import { runtimeCapabilities } from '../../runtime-capabilities.js';
import {
  connectStartupHome,
  restoreStartupFocus,
  saveStartupDraft,
} from '../../startup/handoff.js';
import { FolderOnboardingStep, shouldOfferFolderStep } from './FolderOnboardingStep.js';
import { GreetingBand, type HomeGreetingTab } from './GreetingBand.js';
import { MakeSomething } from './MakeSomething.js';
import { MeesterConversation } from './MeesterConversation.js';
import type { WelcomeSetup } from './MeesterWelcome.js';
import { RecentWork } from './RecentWork.js';
import { startupHandover } from './StartupReadingOverlay.js';
import {
  type HomeChip,
  type HomeNavView,
  deriveActiveProjectId,
  deriveLaunchProjectId,
  freshStatusReport,
  isFreshStatus,
} from './utils.js';

/**
 * Home greets once per launch. Coming back from Settings reopened the band
 * over a conversation whose last turn had failed, and its Retry could not be
 * reached (2026-10-11). Module state, so it lasts as long as the window does.
 * The morning card opens the band once per card the same way: Home unmounts
 * on every navigation, so a per-mount latch reopened it on each return.
 */
const homeVisit: { greeted: boolean; leftAt: string | null; openedMorningFor: string | null } = {
  greeted: false,
  leftAt: null,
  openedMorningFor: null,
};

/**
 * The part of activity Home shows: the questions and how much waits on the
 * person. Null outside the provider; `questions` is null until the first
 * snapshot. Compared by value, so a poll that changes nothing here leaves
 * Home alone.
 */
function selectHomeActivity(state: ActivityState | null) {
  if (!state) return null;
  const snapshot = state.snapshot;
  return {
    questions: snapshot?.questions ?? null,
    needsYou: snapshot
      ? snapshot.items
          .filter((item) => item.section === 'needs-you')
          .reduce((sum, item) => sum + Math.max(1, item.questionIds.length), 0)
      : null,
  };
}

/** Test seam: a fresh launch. */
export function resetHomeVisit(): void {
  homeVisit.greeted = false;
  homeVisit.leftAt = null;
  homeVisit.openedMorningFor = null;
}

/**
 * The onboarded "workshop" home: a full-width greeting band over the meester
 * conversation. Owns its Home data fetching and the greeting's local UI state.
 */
export function HomeWorkshop({
  config,
  projects,
  meesterGezelId,
  meesterName,
  meesterIcon,
  meesterPoppetje,
  meesterIconOverride,
  banner,
  setup = null,
  justReady = false,
  onNavigate,
}: {
  config: ConfigResponse | null;
  projects: Project[];
  meesterGezelId?: string;
  meesterName: string;
  meesterIcon: string | null;
  meesterPoppetje: PoppetjeStruct | null;
  meesterIconOverride: boolean;
  /**
   * Service-health banner from HomeView, rendered above the greeting band.
   * It has to be threaded through rather than left in HomeView's own JSX:
   * once the user is configured, HomeView returns this component and never
   * reaches the markup where the banner used to live, so every degraded
   * service notice was invisible to everyone past first-run setup.
   */
  banner?: ReactNode;
  /** First run: what the meester still needs, asked for in their welcome. */
  setup?: WelcomeSetup | null;
  /** First run ended during this visit. */
  justReady?: boolean;
  onNavigate?: (view: HomeNavView) => void;
}) {
  // While the meester is welcoming someone new, the welcome is the whole
  // front door: the greeting band would greet them a second time, and the
  // folder question waits until there is something finished to show for it.
  const welcoming = setup !== null || justReady;
  // Collapsed state is a persisted preference (server config, so it
  // survives Electron's per-launch port shuffle). Seed from config, then
  // reconcile once when it first arrives; toggles write through.
  const [collapsed, setCollapsed] = useState(
    homeVisit.greeted || (config?.homeGreetingCollapsed ?? true),
  );
  // Once this launch has greeted, the saved preference no longer reopens it.
  const reconciledCollapse = useRef(homeVisit.greeted);
  // A manual toggle is authoritative: if the user collapses/expands before
  // config has loaded, the late-arriving reconcile must not clobber their
  // choice back to the persisted value. Latch on first toggle and bail.
  const userToggledCollapse = useRef(false);
  useEffect(() => {
    if (reconciledCollapse.current || userToggledCollapse.current || !config) return;
    reconciledCollapse.current = true;
    setCollapsed(config.homeGreetingCollapsed !== false);
  }, [config]);
  const toggleCollapse = useCallback(() => {
    userToggledCollapse.current = true;
    setCollapsed((v) => {
      const next = !v;
      void api.updateConfig({ homeGreetingCollapsed: next }).catch(() => {});
      return next;
    });
  }, []);
  const conversationRef = useRef<HTMLElement>(null);
  const returnToChat = (target: 'conversation' | 'composer' = 'conversation') => {
    userToggledCollapse.current = true;
    setCollapsed(true);
    void api.updateConfig({ homeGreetingCollapsed: true }).catch(() => {});
    window.requestAnimationFrame(() => {
      const editor =
        target === 'composer'
          ? conversationRef.current?.querySelector<HTMLElement>(
              '[data-testid="chat-composer"] [contenteditable="true"]',
            )
          : null;
      (editor ?? conversationRef.current)?.focus({ preventScroll: true });
    });
  };
  // Once the person is talking, or the meester's introduction fills the empty
  // conversation, the greeting steps aside for this visit: at full height it
  // squeezed the conversation to a third of the window, and on a phone's
  // first run it pushed the introduction below the fold. Not persisted, and a
  // manual toggle always wins. It latches the reconcile too: when the first
  // message beats the reconcile effect, that effect would reopen the band as
  // soon as it flushed.
  const collapseForConversation = useCallback(() => {
    homeVisit.greeted = true;
    if (userToggledCollapse.current) return;
    reconciledCollapse.current = true;
    setCollapsed(true);
  }, []);
  // A failed turn, or a reply that arrived since the person was last here,
  // is what Home should open on.
  const onAttentionChange = useCallback(
    ({ failedTurn, latestReplyAt }: { failedTurn: boolean; latestReplyAt: string | null }) => {
      const unread =
        latestReplyAt !== null && homeVisit.leftAt !== null && latestReplyAt > homeVisit.leftAt;
      if (failedTurn || unread) collapseForConversation();
    },
    [collapseForConversation],
  );
  useEffect(() => {
    if (!collapsed && !welcoming) homeVisit.greeted = true;
  }, [collapsed, welcoming]);
  useEffect(
    () => () => {
      homeVisit.leftAt = new Date().toISOString();
    },
    [],
  );
  // Which folders the crew looks after, and whether it works at night: asked
  // on the greeting once the person has opened the first thing the crew made,
  // never during the welcome and never in the conversation. In the thread it
  // was appended under the first result and scrolled that result away.
  // Hidden as soon as the person answers; the config stamp keeps it hidden
  // across launches.
  const [folderStepDone, setFolderStepDone] = useState(false);
  const offerFolderStep =
    setup === null && !folderStepDone && shouldOfferFolderStep(config, projects);
  const [tab, setTab] = useState<HomeGreetingTab>('greeting');
  const [startupReading, setStartupReading] = useState<{
    tab: HomeGreetingTab;
    node: HTMLElement;
    savedStatus: StartupHomeSnapshot['status'];
  }>();
  const [startupDraftId, setStartupDraftId] = useState<string>();
  const startupTransferred = useRef(false);
  const startupDraftReady = useRef<(() => void) | undefined>(undefined);
  useEffect(
    () =>
      connectStartupHome(async (view, node) => {
        const draftId = await saveStartupDraft(view, meesterGezelId);
        const restored = draftId
          ? new Promise<void>((resolve, reject) => {
              const timeout = window.setTimeout(
                () => reject(new Error('The draft editor is still opening')),
                10_000,
              );
              startupDraftReady.current = () => {
                window.clearTimeout(timeout);
                resolve();
              };
            })
          : Promise.resolve();
        // A stale report never reached the startup screen (it showed the tip),
        // so it is no reason to hold that copy in place.
        const saved = window.__GEZEL__?.startupHome?.snapshot?.status;
        const savedStatus = saved && isFreshStatus(saved.at) ? saved : null;
        // The startup sheet was rolled up: there is no copy to hold in place.
        const rolledUp = view.tab === 'chat';
        const keepReading =
          !rolledUp && (view.tab !== 'greeting' || view.scroll > 0 || savedStatus !== null);
        if (keepReading || rolledUp || draftId || view.focused) {
          startupTransferred.current = true;
          userToggledCollapse.current = true;
          reconciledCollapse.current = true;
          homeVisit.greeted = true;
          const nextTab = view.tab === 'chat' ? 'greeting' : view.tab;
          setTab(nextTab);
          setCollapsed(rolledUp || view.focused);
          if (keepReading) setStartupReading({ tab: nextTab, node, savedStatus });
        }
        setStartupDraftId(draftId);
        await restored;
        window.addEventListener('gezel:startup-finished', () => restoreStartupFocus(view), {
          once: true,
        });
      }),
    [meesterGezelId],
  );
  // A rolled-up band has nowhere to hold the copy.
  useEffect(() => {
    if (collapsed && startupReading) setStartupReading(undefined);
  }, [collapsed, startupReading]);
  // The copy's root belongs to the startup screen; release it once it is off
  // the page, after this commit (a root cannot unmount during another's).
  const startupNode = startupReading?.node;
  useEffect(() => {
    if (!startupNode) return;
    return () =>
      queueMicrotask(() => {
        if (!startupNode.isConnected)
          startupNode.dispatchEvent(new Event('startup-reading-dispose'));
      });
  }, [startupNode]);
  const selectTab = (next: HomeGreetingTab) => {
    setStartupReading(undefined);
    setTab(next);
    userToggledCollapse.current = true;
    if (collapsed) {
      setCollapsed(false);
      void api.updateConfig({ homeGreetingCollapsed: false }).catch(() => {});
    }
  };
  const [status, setStatus] = useState<MeesterStatusResponse | null>(null);
  const [statusRunning, setStatusRunning] = useState(false);
  const [statusSettled, setStatusSettled] = useState(() => !runtimeCapabilities().background);
  const [tasks, setTasks] = useState<Task[]>([]);
  const activity = useActivitySelector(selectHomeActivity, sameJson);
  const hasSharedActivity = activity !== null;
  const [localQuestions, setQuestions] = useState<Question[]>([]);
  const [localQuestionsLoaded, setLocalQuestionsLoaded] = useState(false);
  const questions = activity?.questions ?? localQuestions;

  const activeProjectId = useMemo(
    () => deriveActiveProjectId(config, projects),
    [config, projects],
  );

  const refreshQuestions = useCallback(() => {
    if (hasSharedActivity || !runtimeCapabilities().structuredQuestions) return;
    api
      .listQuestions({ pending: true })
      .then((r) => setQuestions(r.questions ?? []))
      .catch(() => {})
      .finally(() => setLocalQuestionsLoaded(true));
  }, [hasSharedActivity]);

  // Pending questions contribute to the greeting's "waiting on you" chip.
  // Loaded once, then kept live off the SSE stream below: answering or
  // dismissing a question anywhere else in the app (the titlebar Updates
  // drawer, the sidebar intervene popup) has to drain this chip too, or
  // the greeting keeps counting work the user already cleared.
  useEffect(() => {
    refreshQuestions();
  }, [refreshQuestions]);

  // Jobs for the active project — reloads when the active project changes,
  // and again on any task audit event (a job the user owned being finished
  // elsewhere also drains the "waiting on you" chip).
  const activeProjectIdRef = useRef(activeProjectId);
  // Kept current in the layout phase, before any effect reads it: a ref
  // written during render keeps React Compiler from memoizing Home.
  useLayoutEffect(() => {
    activeProjectIdRef.current = activeProjectId;
  });
  const refreshTasks = useCallback(() => {
    if (!runtimeCapabilities().tasks) return;
    const pid = activeProjectIdRef.current;
    if (!pid) {
      setTasks([]);
      return;
    }
    api
      .listProjectTasks(pid)
      .then((r) => {
        // A slower response for a project the user has already navigated
        // away from must not clobber the current one's jobs.
        if (activeProjectIdRef.current === pid) setTasks(r.tasks ?? []);
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (!activeProjectId) {
      setTasks([]);
      return;
    }
    refreshTasks();
  }, [activeProjectId, refreshTasks]);

  // The meester's status report: load once, then follow the global SSE
  // stream — `meester_status` events flip the "writing…" state and
  // trigger a refetch when a run lands, so no polling is needed.
  const refreshStatus = useCallback(() => {
    if (!runtimeCapabilities().background) return;
    api
      .getMeesterStatus()
      .then((r) => {
        setStatus(r);
        setStatusRunning(r.running);
      })
      .catch(() => {})
      .finally(() => setStatusSettled(true));
  }, []);
  useEffect(() => {
    refreshStatus();
  }, [refreshStatus]);
  // An answered question or a task that moved can settle what the report is
  // about; the daemon says so (`settledSince`). Coalesced: a running task
  // sends many events.
  const statusRecheck = useRef<number | undefined>(undefined);
  const recheckStatus = useCallback(() => {
    window.clearTimeout(statusRecheck.current);
    statusRecheck.current = window.setTimeout(refreshStatus, 1500);
  }, [refreshStatus]);
  useEffect(() => () => window.clearTimeout(statusRecheck.current), []);
  useAllChatEvents(({ event: ev }) => {
    if (ev.type === 'question_asked' || ev.type === 'question_answered') {
      refreshQuestions();
      if (ev.type === 'question_answered') recheckStatus();
      return;
    }
    if (ev.type === 'task_event') {
      refreshTasks();
      recheckStatus();
      return;
    }
    if (ev.type !== 'meester_status') return;
    if (ev.state === 'started') {
      setStatusRunning(true);
    } else {
      setStatusRunning(false);
      refreshStatus();
    }
  });

  // Staleness decay: an old report falls back to the plain time-of-day
  // greeting rather than greeting the user with last week's news.
  const statusReport = useMemo(() => freshStatusReport(status?.report), [status]);
  const statusOutOfDate = (status?.settledSince ?? 0) > 0;

  // Last night's review — the "Night shift" tab appears only while the
  // window's end is recent (~12h) and the shift actually did something.
  const [nightReview, setNightReview] = useState<NightShiftReviewResponse | null>(null);
  const [latestReview, setLatestReview] = useState<NightShiftReviewResponse | null>(null);
  const [reviewSettled, setReviewSettled] = useState(() => !runtimeCapabilities().background);
  useEffect(() => {
    if (!runtimeCapabilities().background) return;
    let cancelled = false;
    api
      .getNightShiftReview()
      .then((review) => {
        if (cancelled) return;
        setLatestReview(review);
        const endedMs = Date.parse(review.windowEnd);
        const fresh = Number.isFinite(endedMs) && Date.now() - endedMs < 12 * 60 * 60 * 1000;
        const hasContent = review.tasksCompleted.length > 0 || review.reports.length > 0;
        setNightReview(fresh && hasContent ? review : null);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setReviewSettled(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // The unanswered morning card opens Home on "Night shift" once per card per
  // launch, whatever the band's saved collapse. The card stays under its tab
  // until the person dismisses it: a night they have not looked at does not
  // expire. Not while the welcome holds the front door, where the band is not
  // drawn and the opening would be spent unseen.
  const morningQuestion = useMemo(
    () => questions.find((q) => !q.answer && q.intent?.kind === 'night-shift-review') ?? null,
    [questions],
  );
  useEffect(() => {
    if (
      !morningQuestion ||
      welcoming ||
      startupTransferred.current ||
      homeVisit.openedMorningFor === morningQuestion.id
    )
      return;
    homeVisit.openedMorningFor = morningQuestion.id;
    reconciledCollapse.current = true;
    setCollapsed(false);
    setTab('night');
  }, [morningQuestion, welcoming]);
  useEffect(() => {
    if (!morningQuestion && !nightReview && tab === 'night' && !startupReading) setTab('greeting');
  }, [morningQuestion, nightReview, tab, startupReading]);
  const morningReview =
    morningQuestion?.intent?.kind === 'night-shift-review' &&
    latestReview?.windowKey === morningQuestion.intent.windowKey
      ? latestReview
      : null;
  const questionsSettled = activity
    ? activity.questions !== null
    : !runtimeCapabilities().structuredQuestions || localQuestionsLoaded;
  const handover = startupReading
    ? startupHandover({
        tab: startupReading.tab,
        savedStatus: startupReading.savedStatus,
        liveStatus: statusReport,
        statusSettled,
        nightSettled: reviewSettled && questionsSettled,
      })
    : 'wait';

  const runStatusReport = useCallback(() => {
    setStatusRunning(true);
    api.runMeesterStatus().catch(() => setStatusRunning(false));
  }, []);

  // System jobs use a user assignee to keep TaskRunner from launching a model,
  // but they are service controls, not work waiting on the person at Home.
  const visibleTasks = useMemo(
    () => tasks.filter((t) => t.status !== 'canceled' && t.origin?.kind !== 'system-job'),
    [tasks],
  );

  // "Ready" cards (finished work) ask nothing, so they never inflate "waiting
  // on you". They get no chip either: the title bar's Activity key already
  // says "N ready", and a second count beside it only repeated it.
  const pendingQuestions = useMemo(
    () => questions.filter((q) => !q.answer && !isReadyQuestion(q)),
    [questions],
  );

  const ownerTasks = visibleTasks.filter(
    (t) => t.assignee.kind === 'user' && t.status !== 'complete',
  );
  const waitingOnYou = activity?.needsYou ?? pendingQuestions.length + ownerTasks.length;

  const chips: HomeChip[] = [];
  if (waitingOnYou > 0) {
    // The count is a to-do list, so it opens one: the Updates drawer when a
    // question is waiting, else the task that is.
    const firstTask = ownerTasks[0];
    chips.push({
      dot: 'var(--ochre)',
      label: `${waitingOnYou} waiting on you`,
      actionLabel: activity || pendingQuestions.length > 0 ? 'Open Activity' : 'Open the task',
      onClick: () => {
        if (activity || pendingQuestions.length > 0) openUpdates({ section: 'needs-you' });
        else if (firstTask) navigateToTab({ kind: 'task', ref: firstTask.ref });
      },
    });
  }

  const [welcomeResults, setWelcomeResults] = useState(false);
  const showGreeting = !welcoming || startupReading !== undefined;
  return (
    <div className="home-workshop" data-testid="home-workshop">
      {banner}
      <div
        className="home-workshop-stage"
        onKeyDown={(event) => {
          if (
            event.key === 'Escape' &&
            showGreeting &&
            !collapsed &&
            !event.defaultPrevented &&
            event.currentTarget.contains(event.target as Node)
          ) {
            event.preventDefault();
            returnToChat();
          }
        }}
      >
        {!showGreeting && runtimeCapabilities().taskOutputs && (
          <details
            className="home-welcome-results"
            onToggle={(event) => setWelcomeResults(event.currentTarget.open)}
          >
            <summary>Recent work</summary>
            {welcomeResults && <RecentWork />}
          </details>
        )}
        {showGreeting && (
          <GreetingBand
            chips={chips}
            meesterName={meesterName}
            meesterPoppetje={meesterPoppetje}
            meesterIcon={meesterIcon}
            meesterIconOverride={meesterIconOverride}
            collapsed={collapsed}
            onToggleCollapse={toggleCollapse}
            tab={tab}
            startupReading={
              startupReading && { tab: startupReading.tab, node: startupReading.node, handover }
            }
            onLeaveStartupReading={() => setStartupReading(undefined)}
            onTabChange={selectTab}
            statusReport={statusReport}
            statusOutOfDate={statusOutOfDate}
            statusRunning={statusRunning}
            onRunStatusReport={runtimeCapabilities().background ? runStatusReport : undefined}
            nightReview={nightReview}
            morning={
              morningQuestion
                ? { question: morningQuestion, review: morningReview, onAnswered: refreshQuestions }
                : null
            }
            recentWork={runtimeCapabilities().taskOutputs && <RecentWork />}
            makeSomething={
              runtimeCapabilities().tasks ? (
                <MakeSomething
                  projectId={deriveLaunchProjectId(config, projects)}
                  projects={projects}
                />
              ) : undefined
            }
            {...(offerFolderStep
              ? {
                  invite: (
                    <div className="home-workshop-folder-invite" data-testid="folder-invite">
                      <FolderOnboardingStep
                        config={config}
                        onDone={() => setFolderStepDone(true)}
                      />
                    </div>
                  ),
                }
              : {})}
            onNavigate={onNavigate}
          />
        )}
        <section
          className="home-workshop-body"
          ref={conversationRef}
          aria-label="Meester chat"
          tabIndex={-1}
          inert={showGreeting && !collapsed}
        >
          {collapsed && !welcoming && (
            <div className="home-next-action">
              {pendingQuestions[0] ? (
                <PendingQuestionCard
                  key={pendingQuestions[0].id}
                  question={pendingQuestions[0]}
                  compact
                  onAnswered={refreshQuestions}
                />
              ) : (
                <>
                  <ResumeDraft />
                  <EverydayJobs projectId={deriveLaunchProjectId(config, projects)} />
                  {runtimeCapabilities().taskOutputs && <RecentWork latest />}
                </>
              )}
            </div>
          )}
          <div className="home-workshop-main">
            {meesterGezelId ? (
              <MeesterConversation
                meesterGezelId={meesterGezelId}
                startupDraftId={startupDraftId}
                onStartupDraftReady={() => startupDraftReady.current?.()}
                meesterName={meesterName}
                meesterIcon={meesterIcon}
                meesterPoppetje={meesterPoppetje}
                meesterIconOverride={meesterIconOverride}
                setup={setup}
                justReady={justReady}
                helperGezelIds={[config?.klerkGezelId, config?.boekwachterGezelId]}
                onTurnStarted={collapseForConversation}
                onIntroductionShown={collapseForConversation}
                onAttentionChange={onAttentionChange}
              />
            ) : (
              <section className="home-workshop-conversation">
                <div className="home-workshop-eyebrow home-workshop-conversation-eyebrow">
                  Talk to your meester
                </div>
                <p className="home-workshop-rail-empty">
                  No meester is designated yet. Pick one in{' '}
                  <button
                    type="button"
                    className="home-workshop-tip-action"
                    onClick={() => onNavigate?.('settings')}
                  >
                    Settings
                  </button>
                  .
                </p>
              </section>
            )}
          </div>
        </section>
        {showGreeting && !collapsed && (
          <button
            type="button"
            className="home-workshop-chat-shade"
            aria-label="Return to Meester chat"
            title="Return to Meester chat"
            onClick={() => returnToChat('composer')}
          >
            <span className="home-workshop-chat-shade-label" aria-hidden="true">
              {meesterName ? `Write to ${meesterName}` : 'Write to your meester'}
            </span>
          </button>
        )}
      </div>
    </div>
  );
}
