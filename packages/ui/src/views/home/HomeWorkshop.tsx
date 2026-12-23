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
import { type ActivityState, useActivitySelector } from '../../components/activity-context.js';
import { sameJson } from '../../components/chat-timeline-helpers.js';
import { navigateToTab, openUpdates } from '../../components/nav-actions.js';
import { useAllChatEvents } from '../../components/use-chat-events.js';
import { onHomeChatRequest } from '../../home-nav.js';
import { runtimeCapabilities } from '../../runtime-capabilities.js';
import {
  connectStartupHome,
  restoreStartupFocus,
  saveStartupDraft,
  waitForLiveHome,
} from '../../startup/handoff.js';
import { FolderOnboardingStep, shouldOfferFolderStep } from './FolderOnboardingStep.js';
import { type HomeTab, HomeTabs } from './HomeTabs.js';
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
  isNightWorthReading,
} from './utils.js';

/**
 * What Home remembers for as long as the window lasts. `openedFor` holds the
 * morning cards it has already opened Night shift for, so each does that once a
 * launch; `leftAt` is when the person last went elsewhere.
 */
const homeVisit: { leftAt: string | null; openedFor: Set<string> } = {
  leftAt: null,
  openedFor: new Set(),
};

/** The person was just working in Home, so it changes no tab under them. */
const RECENT_TOUCH_MS = 60_000;
/** What was already waiting on return shows within this; later is news. */
const RETURN_WINDOW_MS = 10_000;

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
  homeVisit.leftAt = null;
  homeVisit.openedFor.clear();
}

/**
 * The onboarded "workshop" home: the greeting as its first tab, with the
 * meester's conversation, the night, recent work, Create and Help beside it.
 * Owns Home's data fetching and which tab shows.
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
  neverUsed = false,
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
   * Service-health banner from HomeView, rendered above the tabs.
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
  /** Set up, but nobody has asked for anything here yet. */
  neverUsed?: boolean;
  onNavigate?: (view: HomeNavView) => void;
}) {
  // While the meester is welcoming someone new, the welcome is the whole
  // front door: a greeting tab would greet them a second time, and the
  // folder question waits until there is something finished to show for it.
  const welcoming = setup !== null || justReady;
  // The meester introduces themselves in the conversation, so that is where
  // someone new starts. Everyone else starts on the greeting, which the start
  // screen could already show them.
  const introducing = welcoming || neverUsed;
  const [tab, setTab] = useState<HomeTab>(introducing ? 'chat' : 'greeting');
  // Who opened the current tab. One Home opened by itself is only `earlier`
  // once the person has left Home and come back to it.
  const openedBy = useRef<'person' | 'home' | 'home-earlier'>(
    homeVisit.leftAt === null ? 'home' : 'home-earlier',
  );
  const lastTouch = useRef(0);
  const noteTouch = () => {
    lastTouch.current = Date.now();
  };
  useEffect(() => {
    if (!introducing || openedBy.current === 'person') return;
    if (Date.now() - lastTouch.current < RECENT_TOUCH_MS) return;
    setTab((current) => (current === 'greeting' ? 'chat' : current));
  }, [introducing]);
  const returnedAt = useRef(0);
  useLayoutEffect(() => {
    returnedAt.current = Date.now();
    return () => {
      homeVisit.leftAt = new Date().toISOString();
      lastTouch.current = 0;
      if (openedBy.current === 'home') openedBy.current = 'home-earlier';
    };
  }, []);
  // Coming back to a failed turn, or to a reply that arrived meanwhile, shows
  // the conversation instead of a tab Home had opened by itself last time: its
  // Retry could not be reached behind the greeting (2026-10-11). A tab the
  // person chose stays, and so does the one being read when a reply lands.
  const onAttentionChange = useCallback(
    ({ failedTurn, latestReplyAt }: { failedTurn: boolean; latestReplyAt: string | null }) => {
      const { leftAt } = homeVisit;
      if (openedBy.current !== 'home-earlier' || leftAt === null) return;
      if (Date.now() - returnedAt.current > RETURN_WINDOW_MS) return;
      if (failedTurn || (latestReplyAt !== null && latestReplyAt > leftAt)) {
        openedBy.current = 'person';
        setTab('chat');
      }
    },
    [],
  );
  const chatRef = useRef<HTMLDivElement>(null);
  // Which folders the crew looks after, and whether it works at night: asked
  // on the greeting tab once the person has opened the first thing the crew made,
  // never during the welcome and never in the conversation. In the thread it
  // was appended under the first result and scrolled that result away.
  // Hidden as soon as the person answers; the config stamp keeps it hidden
  // across launches.
  const [folderStepDone, setFolderStepDone] = useState(false);
  const offerFolderStep =
    setup === null && !folderStepDone && shouldOfferFolderStep(config, projects);
  const [startupReading, setStartupReading] = useState<{
    tab: HomeTab;
    node: HTMLElement;
    savedStatus: StartupHomeSnapshot['status'];
  }>();
  const [startupDraftId, setStartupDraftId] = useState<string>();
  // Whether Home knows if a morning card will take the greeting's place; a
  // start screen nobody is reading waits for it.
  const homeSettled = useRef(false);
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
        const nextTab = view.focused ? 'chat' : view.tab;
        // Everyone starts on the greeting. With a report on it, or once they
        // have scrolled or gone elsewhere, they are reading, and nothing Home
        // opens by itself takes the page.
        const reading = nextTab !== 'greeting' || view.scroll > 0 || savedStatus !== null;
        if (reading) {
          lastTouch.current = Date.now();
          openedBy.current = nextTab === 'greeting' ? 'home' : 'person';
          setTab(nextTab);
        }
        if (nextTab !== 'chat') setStartupReading({ tab: nextTab, node, savedStatus });
        setStartupDraftId(draftId);
        await restored;
        if (nextTab === 'chat') {
          // The start screen's placeholder chat stays up until the real one has
          // drawn its messages, so the lines give way to text and not to a blank.
          await waitForLiveHome(
            () => !!chatRef.current && !chatRef.current.querySelector('.chat-timeline-loading'),
          );
        } else if (!reading) {
          await waitForLiveHome(() => homeSettled.current);
        }
        window.addEventListener('gezel:startup-finished', () => restoreStartupFocus(view), {
          once: true,
        });
      }),
    [meesterGezelId],
  );
  // The copy is of a tab that is no longer open.
  useEffect(() => {
    if (startupReading && startupReading.tab !== tab) setStartupReading(undefined);
  }, [startupReading, tab]);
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
  const selectTab = (next: HomeTab) => {
    setStartupReading(undefined);
    openedBy.current = 'person';
    setTab(next);
  };
  // Before the effect below that opens a tab by itself, which this forestalls.
  useEffect(
    () =>
      onHomeChatRequest(() => {
        lastTouch.current = Date.now();
        openedBy.current = 'person';
        setTab('chat');
      }),
    [],
  );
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
        const made = review.tasksCompleted.length + review.reports.length;
        setNightReview(isNightWorthReading(review.windowEnd, made) ? review : null);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setReviewSettled(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Home opens on the greeting, unless an unanswered morning card opens Night
  // shift: once a launch, and never under someone who is working in Home. The
  // card stays under its tab until the person dismisses it: a night they have
  // not looked at does not expire. Not while the welcome holds the front door,
  // where there are no tabs and the opening would be spent unseen.
  const morningQuestion = useMemo(
    () => questions.find((q) => !q.answer && q.intent?.kind === 'night-shift-review') ?? null,
    [questions],
  );
  const questionsSettled = activity
    ? activity.questions !== null
    : !runtimeCapabilities().structuredQuestions || localQuestionsLoaded;
  const morningId = morningQuestion?.id;
  useEffect(() => {
    if (welcoming || !morningId || homeVisit.openedFor.has(morningId)) return;
    if (Date.now() - lastTouch.current < RECENT_TOUCH_MS) return;
    homeVisit.openedFor.add(morningId);
    openedBy.current = 'home';
    setTab('night');
  }, [morningId, welcoming]);
  useEffect(() => {
    homeSettled.current = questionsSettled;
  }, [questionsSettled]);
  useEffect(() => {
    if (!morningQuestion && !nightReview && tab === 'night' && !startupReading) setTab('greeting');
  }, [morningQuestion, nightReview, tab, startupReading]);
  const morningReview =
    morningQuestion?.intent?.kind === 'night-shift-review' &&
    latestReview?.windowKey === morningQuestion.intent.windowKey
      ? latestReview
      : null;
  const handover = startupReading
    ? startupHandover({
        tab: startupReading.tab,
        savedStatus: startupReading.savedStatus,
        liveStatus: statusReport,
        // The projects decide the folder question, and every home has the
        // default one, so an empty list has not loaded yet.
        statusSettled: statusSettled && projects.length > 0,
        // Without the cast React Compiler cannot see a boolean here, takes the
        // value for something the call might change, and stops memoizing Home.
        inviting: !!offerFolderStep,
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
  const showTabs = !welcoming || startupReading !== undefined;
  return (
    <div
      className="home-workshop"
      data-testid="home-workshop"
      onPointerDownCapture={noteTouch}
      onKeyDownCapture={noteTouch}
    >
      {banner}
      <HomeTabs
        showTabs={showTabs}
        lead={
          runtimeCapabilities().taskOutputs && (
            <details
              className="home-welcome-results"
              onToggle={(event) => setWelcomeResults(event.currentTarget.open)}
            >
              <summary>Recent work</summary>
              {welcomeResults && <RecentWork />}
            </details>
          )
        }
        chips={chips}
        meesterName={meesterName}
        meesterPoppetje={meesterPoppetje}
        meesterIcon={meesterIcon}
        meesterIconOverride={meesterIconOverride}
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
                  <FolderOnboardingStep config={config} onDone={() => setFolderStepDone(true)} />
                </div>
              ),
            }
          : {})}
        onNavigate={onNavigate}
        chatRef={chatRef}
        chat={
          meesterGezelId ? (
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
          )
        }
      />
    </div>
  );
}
