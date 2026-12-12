import type {
  AnswerQuestionRequest,
  ClaudeUserQuestionIntent,
  NightShiftReviewIntent,
  NightShiftReviewResponse,
  NpmInstallApprovalDecision,
  NpmInstallApprovalPackage,
  Question,
  Task,
} from '@bendyline/gezel';
import { formatNightShiftSummary, parseTaskRef, taskPausedCardDetail } from '@bendyline/gezel';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { api } from '../api.js';
import { runtimeCapabilities } from '../runtime-capabilities.js';
import { openSettingsSection } from '../settings-nav.js';
import { openAddFolder } from './AddFolderSheet.js';
import { type ComposerConnectorHandle, ComposerConnectorStrip } from './ComposerConnectorStrip.js';
import { HeldActionApprovalForm } from './HeldActionApprovalForm.js';
import { CardNavigation, QuestionPrompt } from './QuestionPrompt.js';
import { WebRequestApprovalForm } from './WebRequestApprovalForm.js';
import { PermissionIcon, WorkspacePermissionForm } from './WorkspacePermissionForm.js';
import { RenderedMarkdown } from './chat-bubbles.js';
import { navigateToTab, openProjectFileActions, runNavActions } from './nav-actions.js';
import { useQuestionDraft } from './question-drafts.js';
import { questionChatTarget } from './question-nav.js';
import { toolDisplayName } from './tool-display.js';

type NpmDecision = NpmInstallApprovalDecision['decision'];

/** A note's words reach the connector strip after this typing pause. */
const NOTE_SETTLE_MS = 250;

/**
 * Extract the package list from an `npm-install-approval` intent,
 * tolerating both the batch shape (`packages: []`) and the legacy
 * single-package shape (`package` + `version`). Legacy questions linger
 * on disk until the user clears them.
 */
function npmIntentPackages(question: Question): NpmInstallApprovalPackage[] {
  const intent = question.intent;
  if (!intent || intent.kind !== 'npm-install-approval') return [];
  const raw = intent as unknown as {
    packages?: NpmInstallApprovalPackage[];
    package?: string;
    version?: string;
  };
  if (Array.isArray(raw.packages) && raw.packages.length > 0) return raw.packages;
  if (typeof raw.package === 'string' && typeof raw.version === 'string') {
    return [{ package: raw.package, version: raw.version }];
  }
  return [];
}

/**
 * Set while the host has already lifted the attached document into its
 * own column (see {@link PendingQuestionCard}). {@link ContextStrip} then
 * renders the task row only — the document is on screen already, beside
 * the card rather than squeezed inside it.
 */
const DocumentHoisted = createContext(false);

/**
 * Interactive card for a structured question. Rendered:
 *   - inline below the assistant bubble that asked it (chat-bubbles.tsx)
 *   - in the Home "Needs your input" panel (HomeView)
 *
 * Same component, same answer flow either way. When the underlying
 * `question` arrives with `answer` set, the card auto-collapses to the
 * read-only "Answered" form.
 *
 * A question that carries a document (a night-shift report, a plan) gets
 * a two-column layout: the card on the left, the document as a tall
 * portrait panel on the right that scrolls on its own. Answered cards
 * collapse to a single line, so they keep the plain one-column shape —
 * a full-height document panel next to one sentence reads as broken.
 */
export function PendingQuestionCard(props: {
  question: Question;
  /** Called after a successful submit/skip — parent can refresh lists. */
  onAnswered?: (q: Question) => void;
  /**
   * Optional "Open in chat" link target. The chat-bubble surface
   * doesn't pass this (we're already in chat); the Home pane does.
   */
  onOpenInChat?: (question: Question) => void;
  /** Keep documents in the context strip in a narrow Activity panel. */
  compact?: boolean;
  /** After the card opens a file, its task or its document. */
  onNavigate?: () => void;
}) {
  const { question } = props;
  const body = <QuestionBody {...props} />;
  // Only prose earns the tall portrait column. A data attachment (a
  // coverage JSON, a manifest) is context, not reading — it stays in the
  // card's context strip as a code block rather than filling half the
  // width with a literal.
  if (
    props.compact ||
    question.answer ||
    !question.documentPath ||
    !isProseDocument(question.documentPath)
  ) {
    return <CardNavigation.Provider value={props.onNavigate}>{body}</CardNavigation.Provider>;
  }
  return (
    <CardNavigation.Provider value={props.onNavigate}>
      <div className="pending-question-splitwrap">
        <div className="pending-question-split">
          <div className="pending-question-split-main">
            <DocumentHoisted.Provider value={true}>{body}</DocumentHoisted.Provider>
          </div>
          <DocumentContext
            projectId={question.projectId}
            documentPath={question.documentPath}
            layout="panel"
          />
        </div>
      </div>
    </CardNavigation.Provider>
  );
}

function QuestionBody({
  question,
  onAnswered,
  onOpenInChat,
  compact,
}: {
  question: Question;
  onAnswered?: (q: Question) => void;
  onOpenInChat?: (question: Question) => void;
  compact?: boolean;
}) {
  if (question.answer) {
    return <AnsweredView question={question} />;
  }
  if (question.intent?.kind === 'workspace-write-permission') {
    return (
      <WorkspacePermissionForm
        question={question}
        intent={question.intent}
        onAnswered={onAnswered}
        context={<ContextStrip question={question} />}
        actions={(disabled, onError) => (
          <>
            <TaskLifecycleActions
              question={question}
              onAnswered={onAnswered}
              onError={onError}
              disabled={disabled}
              dismiss={SILENT_SKIP}
            />
            <OpenInChatButton question={question} onOpenInChat={onOpenInChat} />
          </>
        )}
      />
    );
  }
  if (question.intent?.kind === 'web-request-approval') {
    return (
      <WebRequestApprovalForm
        question={question}
        intent={question.intent}
        onAnswered={onAnswered}
        context={<ContextStrip question={question} />}
      />
    );
  }
  if (question.intent?.kind === 'connector-action-approval') {
    return (
      <HeldActionApprovalForm
        question={question}
        intent={question.intent}
        onAnswered={onAnswered}
        context={<ContextStrip question={question} />}
      />
    );
  }
  if (question.intent?.kind === 'npm-install-approval') {
    return (
      <NpmInstallApprovalForm
        question={question}
        onAnswered={onAnswered}
        onOpenInChat={onOpenInChat}
      />
    );
  }
  if (question.intent?.kind === 'tool-permission') {
    return (
      <ToolPermissionForm question={question} onAnswered={onAnswered} onOpenInChat={onOpenInChat} />
    );
  }
  if (question.intent?.kind === 'claude-user-question') {
    return (
      <ClaudeUserQuestionForm
        question={question}
        onAnswered={onAnswered}
        onOpenInChat={onOpenInChat}
      />
    );
  }
  if (question.intent?.kind === 'toolset-install-approval') {
    return (
      <ToolsetInstallApprovalForm
        question={question}
        onAnswered={onAnswered}
        onOpenInChat={onOpenInChat}
      />
    );
  }
  if (question.intent?.kind === 'image-generation-approval') {
    return (
      <ImageGenerationApprovalForm
        question={question}
        onAnswered={onAnswered}
        onOpenInChat={onOpenInChat}
      />
    );
  }
  if (question.intent?.kind === 'schedule-approval') {
    return (
      <ScheduleApprovalForm
        question={question}
        onAnswered={onAnswered}
        onOpenInChat={onOpenInChat}
      />
    );
  }
  if (question.intent?.kind === 'night-shift-review') {
    return <NightShiftReviewCard question={question} onAnswered={onAnswered} />;
  }
  if (question.intent?.kind === 'task-paused') {
    return <TaskPausedCard question={question} onAnswered={onAnswered} compact={compact} />;
  }
  if (question.intent?.kind === 'task-finished') {
    return (
      <TaskFinishedCard question={question} onAnswered={onAnswered} onOpenInChat={onOpenInChat} />
    );
  }
  return <PendingForm question={question} onAnswered={onAnswered} onOpenInChat={onOpenInChat} />;
}

/**
 * "Open in chat" — renders only when the host wants the affordance AND the
 * question actually points at a thread. Service-synthesized cards carry no
 * session (see `questionChatTarget`), and a button that navigates nowhere
 * reads as broken rather than as "there's nothing here."
 */
function OpenInChatButton({
  question,
  onOpenInChat,
  disabled,
}: {
  question: Question;
  onOpenInChat?: (question: Question) => void;
  disabled?: boolean;
}) {
  if (!onOpenInChat || !questionChatTarget(question)) return null;
  return (
    <button
      type="button"
      className="pending-question-open subtle"
      onClick={() => onOpenInChat(question)}
      disabled={disabled}
    >
      Open in chat
    </button>
  );
}

/**
 * How a card resolves itself after the user steers the task instead of
 * answering: the gezel's turn ended when it asked, and pausing is not a
 * "proceed with defaults" signal — so nothing is seeded back.
 */
const SILENT_SKIP = { silentSkip: true } as const;

/**
 * "Pause task" / "Cancel task" for a question that hangs off one.
 *
 * A question is a hard stop for the gezel that asked it — the turn has
 * already ended and nothing moves until the card is resolved. When the
 * answer the user actually wants to give is "stop working on this",
 * making them answer the question first and *then* hunt down the task
 * to pause it is two surfaces for one decision. So steering the task is
 * offered here, and the card resolves itself with `dismiss` afterwards
 * so no orphan question is left waiting on a task nobody is running.
 *
 * The task steer goes first: if it fails the card stays open with the
 * reason, rather than collapsing on a task that never changed.
 *
 * Errors are handed up (`onError`) instead of rendered here — the host
 * card already owns an error line, and this component lives inside a
 * flex row of buttons.
 */
function TaskLifecycleActions({
  question,
  onAnswered,
  onError,
  disabled,
  dismiss,
}: {
  question: Question;
  onAnswered?: (q: Question) => void;
  onError?: (message: string | null) => void;
  disabled?: boolean;
  /** How the card resolves itself once the task has been steered. */
  dismiss: AnswerQuestionRequest;
}) {
  const [busy, setBusy] = useState<'paused' | 'canceled' | null>(null);
  const ref = useMemo(
    () => (question.taskRef ? parseTaskRef(question.taskRef) : null),
    [question.taskRef],
  );

  const steer = useCallback(
    async (status: 'paused' | 'canceled') => {
      if (!ref || busy) return;
      setBusy(status);
      onError?.(null);
      try {
        await api.setTaskStatus(ref.projectId, ref.num, status);
      } catch (err) {
        onError?.(
          (err as Error).message ??
            `Failed to ${status === 'paused' ? 'pause' : 'cancel'} the task.`,
        );
        setBusy(null);
        return;
      }
      try {
        const updated = await api.answerQuestion(question.id, dismiss);
        onAnswered?.(updated);
      } catch (err) {
        // The task IS steered — say so, so the user doesn't hit it again.
        onError?.(
          `The task is ${status}, but the question couldn't be cleared: ${(err as Error).message}`,
        );
        setBusy(null);
      }
    },
    [ref, busy, question.id, dismiss, onAnswered, onError],
  );

  if (!ref) return null;
  return (
    <span className="pending-question-task-steer">
      <button
        type="button"
        className="pending-question-skip subtle"
        onClick={() => void steer('paused')}
        disabled={disabled || busy !== null}
        title="Stop the task here. It keeps its progress and can be resumed later."
      >
        {busy === 'paused' ? 'Pausing…' : 'Pause task'}
      </button>
      <button
        type="button"
        className="pending-question-skip pending-question-cancel-task subtle"
        onClick={() => void steer('canceled')}
        disabled={disabled || busy !== null}
        title="End the task. It stops for good — its notes and artifacts stay."
      >
        {busy === 'canceled' ? 'Canceling…' : 'Cancel task'}
      </button>
    </span>
  );
}

// ── Night-shift review (the morning summary) ───────────────────────
//
// Synthesized once per settled night window. The card is the first thing
// the user sees in the morning, so it reads as a hand-off note, not a
// tally: one plain sentence, then the work itself in three bands —
// proposals to decide on, reports to read, tasks that finished.
//
// The counts baked into the intent are enough for the sentence but not
// for the bands (no titles, no proposals), so the card re-derives the
// review from the service. That call answers for the LATEST window; an
// older card — one left unanswered past the next night — keeps the
// intent's own report list rather than describing someone else's night.
// Dismiss collapses the card (the answer route early-returns — nothing
// to arm or seed).

function NightShiftReviewCard({
  question,
  onAnswered,
}: {
  question: Question;
  onAnswered?: (q: Question) => void;
}) {
  const intent = question.intent as NightShiftReviewIntent;
  const onNavigate = useContext(CardNavigation);
  const go = (navigate: () => void) => {
    navigate();
    onNavigate?.();
  };
  const [submitting, setSubmitting] = useQuestionDraft(question.id, 'submitting', () => false);
  const [error, setError] = useQuestionDraft<string | null>(question.id, 'error', () => null);
  const [review, setReview] = useState<NightShiftReviewResponse | null>(null);
  const pausedReview = intent.pausedReview;

  useEffect(() => {
    let cancelled = false;
    api
      .getNightShiftReview()
      .then((res) => {
        if (!cancelled && res.windowKey === intent.windowKey) setReview(res);
      })
      .catch(() => {
        /* the intent alone still renders a correct, thinner card */
      });
    return () => {
      cancelled = true;
    };
  }, [intent.windowKey]);

  const dismiss = useCallback(async () => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const updated = await api.answerQuestion(question.id, { selectedChoices: [0] });
      onAnswered?.(updated);
    } catch (err) {
      setError((err as Error).message ?? 'Failed to dismiss.');
      setSubmitting(false);
    }
  }, [question.id, submitting, onAnswered, setSubmitting, setError]);

  const tasks = review?.tasksCompleted ?? [];
  const proposals = review?.diffpacks ?? [];
  const reports =
    review?.reports.map((r) => ({
      projectId: r.projectId,
      projectName: r.projectName,
      path: r.path,
      title: r.title,
      actionCount: r.actionCounts.suggested,
    })) ??
    intent.reports.map((r) => ({
      projectId: r.projectId,
      projectName: undefined as string | undefined,
      path: r.path,
      title: r.title,
      actionCount: r.actionCount,
    }));

  const summary = formatNightShiftSummary({
    tasks: review ? tasks.length : intent.tasksCompleted,
    reports: reports.length,
    proposals: proposals.length,
    actions: reports.reduce((n, r) => n + r.actionCount, 0),
    ...(intent.quiet ? { quiet: intent.quiet } : {}),
    // The review resumes itself when the next window opens, so the card only
    // says so: the person never manages the review's own plumbing.
    ...(pausedReview ? { pausedReview: true } : {}),
    ...(intent.indexing ? { indexing: intent.indexing } : {}),
  });
  const quietFix = useQuietNightFix(intent.quiet?.reason);
  const [fixNote, setFixNote] = useState<string | null>(null);
  const runQuietFix = async () => {
    if (!quietFix) return;
    setError(null);
    try {
      const note = await quietFix.run();
      if (typeof note === 'string') setFixNote(note);
    } catch (err) {
      setError((err as Error).message ?? "Couldn't change that setting.");
    }
  };

  // The lead report is already open in the column beside the card — a row
  // linking to what the reader is looking at is noise.
  const hoisted = useContext(DocumentHoisted);
  const reportRows = reports.filter(
    (r) => !hoisted || `projects/${r.projectId}/artifacts/${r.path}` !== question.documentPath,
  );

  return (
    <div className="pending-question pending-question-pending pending-question-night-review">
      <ContextStrip question={question} />
      <div className="pending-question-prompt">{summary}</div>
      {/* Proposals lead: they are the part of the night waiting on a
          decision rather than on being read. */}
      {proposals.length > 0 && (
        <div className="pending-question-night-band">
          <span className="pending-question-night-band-label">Waiting on you</span>
          {proposals.map((pack) => (
            <button
              key={`${pack.projectId}:${pack.packId}`}
              type="button"
              className="pending-question-night-row"
              onClick={() => go(() => navigateToTab({ kind: 'project', id: pack.projectId }))}
            >
              <span className="pending-question-night-row-title">{pack.title}</span>
              <span className="muted small">
                {pack.fileCount} file{pack.fileCount === 1 ? '' : 's'} · +{pack.additions} −
                {pack.deletions}
                {pack.drifted ? ' · out of date' : ''}
              </span>
            </button>
          ))}
        </div>
      )}
      {reportRows.length > 0 && (
        <div className="pending-question-night-band">
          <span className="pending-question-night-band-label">
            {reportRows.length === 1 ? 'Report' : 'Reports'}
          </span>
          {reportRows.map((r) => (
            <button
              key={`${r.projectId}:${r.path}`}
              type="button"
              className="pending-question-night-row"
              // Open the report itself. Landing on the owning project and
              // hunting the artifacts drawer for the file we just named is
              // a step the user shouldn't have to take.
              onClick={() =>
                go(() =>
                  runNavActions(
                    openProjectFileActions({
                      projectId: r.projectId,
                      path: r.path,
                      source: 'artifacts',
                    }),
                  ),
                )
              }
            >
              <span className="pending-question-night-row-title">{r.title ?? r.path}</span>
              <span className="muted small">
                {[
                  r.projectName,
                  r.actionCount > 0
                    ? `${r.actionCount} action${r.actionCount === 1 ? '' : 's'} to review`
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </button>
          ))}
        </div>
      )}
      {tasks.length > 0 && (
        <div className="pending-question-night-band">
          <span className="pending-question-night-band-label">Finished</span>
          {tasks.map((t) => (
            <button
              key={t.ref}
              type="button"
              className="pending-question-night-row"
              onClick={() => go(() => navigateToTab({ kind: 'task', ref: t.ref }))}
            >
              <span className="pending-question-night-row-title">{t.title}</span>
              <span className="muted small">
                {t.ref}
                {t.projectName ? ` · ${t.projectName}` : ''}
              </span>
            </button>
          ))}
        </div>
      )}
      {intent.weeklyRecap && (
        <div className="pending-question-night-band">
          <span className="pending-question-night-band-label">This week</span>
          <button
            type="button"
            className="pending-question-night-row"
            onClick={() =>
              go(() =>
                runNavActions(
                  openProjectFileActions({
                    projectId: 'default',
                    path: intent.weeklyRecap!.path,
                    source: 'artifacts',
                  }),
                ),
              )
            }
          >
            <span className="pending-question-night-row-title">Gezel's week</span>
            <span className="muted small">{intent.weeklyRecap.week}</span>
          </button>
        </div>
      )}
      {fixNote && <p className="pending-question-hold muted">{fixNote}</p>}
      {error && <p className="pending-question-error">{error}</p>}
      <div className="pending-question-actions">
        {quietFix && !fixNote && (
          <button
            type="button"
            className="pending-question-skip subtle"
            onClick={() => void runQuietFix()}
            disabled={submitting}
          >
            {quietFix.label}
          </button>
        )}
        <button
          type="button"
          className="pending-question-skip subtle"
          onClick={() => void dismiss()}
          disabled={submitting}
        >
          {submitting ? 'Saving…' : 'Dismiss'}
        </button>
      </div>
    </div>
  );
}

/**
 * The one thing that would have let a quiet night run. Asleep: keep gezel
 * running at login, plugged in and awake. Nothing to do: give the crew a
 * folder. Quota held: the reserve lives in Settings. Battery and a deliberate
 * stop need no fix.
 *
 * A fix that resolves to a string is a settings change the card cannot show
 * any other way, so the card says what changed in place of the button.
 */
type QuietNightFix = { label: string; run: () => unknown };

function useQuietNightFix(
  reason: NonNullable<NightShiftReviewIntent['quiet']>['reason'] | undefined,
): QuietNightFix | null {
  // The bridge exists in every Electron build but registers a login item only
  // when packaged, and once both settings are on the button has nothing left
  // to change. Offering it then is a button that silently does nothing.
  const [keepRunningOffered, setKeepRunningOffered] = useState(false);
  useEffect(() => {
    const bridge = window.__GEZEL__?.startAtLogin;
    if (reason !== 'asleep' || !bridge) return;
    let cancelled = false;
    void Promise.all([bridge.get(), api.getConfig()])
      .then(([login, config]) => {
        if (cancelled) return;
        const alreadyOn = login.enabled && config.nightShift?.keepAwakeWhileRunning === true;
        setKeepRunningOffered(login.supported && !alreadyOn);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [reason]);

  if (reason === 'no-work') return { label: 'Add a folder', run: () => openAddFolder() };
  if (reason === 'quota-held') {
    return {
      label: 'Night Shift settings',
      run: () => openSettingsSection('nightShift'),
    };
  }
  if (reason === 'asleep' && keepRunningOffered) {
    return {
      label: 'Keep gezel running at night',
      run: async () => {
        const login = await window.__GEZEL__?.startAtLogin?.set(true);
        if (!login?.enabled) throw new Error("Couldn't set gezel to start when you sign in.");
        const config = await api.getConfig();
        await api.updateConfig({
          nightShift: { ...(config.nightShift ?? {}), keepAwakeWhileRunning: true },
        });
        return 'Gezel now starts when you sign in and keeps the computer awake while it works.';
      },
    };
  }
  return null;
}

// ── Task paused for help ────────────────────────────────────────────
//
// A background task that hit a wall files this card (gate budget spent,
// plateau, stalled step, spent task budget, a gate that couldn't run).
// Dismissing it only collapses the card — the task stays paused — so the
// card also carries the one move that gets the work going again:
// "Try again" resets the recovery counters that tripped the pause, flips
// the task active, and re-drives the assignee. Whether a second attempt
// can succeed is the user's call: some pauses (a craftbook gate pinned on
// a parameter that was never supplied) need an edit first, and the button
// is there for the person who just made it.

function TaskPausedCard({
  question,
  onAnswered,
  compact,
}: {
  question: Question;
  onAnswered?: (q: Question) => void;
  /** The row already shows the task's title; "Open task" joins the actions. */
  compact?: boolean | undefined;
}) {
  const onNavigate = useContext(CardNavigation);
  const [submitting, setSubmitting] = useQuestionDraft<'retry' | 'dismiss' | null>(
    question.id,
    'submitting',
    () => null,
  );
  const [error, setError] = useQuestionDraft<string | null>(question.id, 'error', () => null);
  const [held, setHeld] = useState<string | null>(null);

  const dismiss = useCallback(async () => {
    if (submitting) return;
    setSubmitting('dismiss');
    setError(null);
    try {
      const updated = await api.answerQuestion(question.id, { selectedChoices: [0] });
      onAnswered?.(updated);
    } catch (err) {
      setError((err as Error).message ?? 'Failed to dismiss.');
      setSubmitting(null);
    }
  }, [question.id, submitting, onAnswered, setSubmitting, setError]);

  const retry = useCallback(async () => {
    if (submitting) return;
    const ref = question.taskRef ? parseTaskRef(question.taskRef) : null;
    if (!ref) {
      setError("This card doesn't name a task to retry.");
      return;
    }
    setSubmitting('retry');
    setError(null);
    setHeld(null);
    try {
      const result = await api.retryTask(ref.projectId, ref.num);
      // A hold that the user can act on keeps the card open with the
      // explanation; anything else means the task is moving (or was
      // already), so the card has done its job.
      const blocking =
        result.reason === 'no-active-step' ||
        result.reason === 'no-assignee' ||
        result.reason === 'project-inactive'
          ? result.reason
          : null;
      if (blocking) {
        setHeld(retryHoldText(blocking));
        setSubmitting(null);
        return;
      }
      const updated = await api.answerQuestion(question.id, { selectedChoices: [0] });
      onAnswered?.(updated);
    } catch (err) {
      setError((err as Error).message ?? 'Failed to restart the task.');
      setSubmitting(null);
    }
  }, [question.id, question.taskRef, submitting, onAnswered, setSubmitting, setError]);

  // In the Activity panel the way into the task is a key beside the other
  // two moves, not a link up in the title line.
  const openTaskRef = compact ? question.taskRef : undefined;

  return (
    <div className="pending-question pending-question-pending">
      <ContextStrip question={question} taskLink={!openTaskRef} />
      <QuestionPrompt
        question={
          compact && question.taskRef
            ? { ...question, prompt: taskPausedCardDetail(question.prompt) }
            : question
        }
      />
      {held && <p className="pending-question-hold muted">{held}</p>}
      {error && <p className="pending-question-error">{error}</p>}
      <div className="pending-question-actions">
        <button
          type="button"
          className="pending-question-submit"
          onClick={() => void retry()}
          disabled={submitting !== null || !question.taskRef}
        >
          {submitting === 'retry' ? 'Restarting…' : 'Try again'}
        </button>
        {openTaskRef && (
          <button
            type="button"
            className="pending-question-open subtle"
            onClick={() => {
              navigateToTab({ kind: 'task', ref: openTaskRef });
              onNavigate?.();
            }}
          >
            Open task
          </button>
        )}
        <button
          type="button"
          className="pending-question-skip subtle"
          onClick={() => void dismiss()}
          disabled={submitting !== null}
        >
          {submitting === 'dismiss' ? 'Saving…' : 'Dismiss'}
        </button>
      </div>
    </div>
  );
}

// ── Task finished ("ready for you") ───────────────────────────────
//
// Filed beside the Meester's wrap-up when work the owner launched from a
// chat finishes. The context strip carries "Open task" and the preview;
// "Open in chat" lands on the wrap-up; Dismiss only collapses the card.

function TaskFinishedCard({
  question,
  onAnswered,
  onOpenInChat,
}: {
  question: Question;
  onAnswered?: (q: Question) => void;
  onOpenInChat?: (question: Question) => void;
}) {
  const [submitting, setSubmitting] = useQuestionDraft(question.id, 'submitting', () => false);
  const [error, setError] = useQuestionDraft<string | null>(question.id, 'error', () => null);

  const dismiss = useCallback(async () => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const updated = await api.answerQuestion(question.id, { selectedChoices: [0] });
      onAnswered?.(updated);
    } catch (err) {
      setError((err as Error).message ?? 'Failed to dismiss.');
      setSubmitting(false);
    }
  }, [question.id, submitting, onAnswered, setSubmitting, setError]);

  return (
    <div className="pending-question pending-question-pending">
      <ContextStrip question={question} />
      <QuestionPrompt question={question} />
      {error && <p className="pending-question-error">{error}</p>}
      <div className="pending-question-actions">
        <OpenInChatButton question={question} onOpenInChat={onOpenInChat} disabled={submitting} />
        <button
          type="button"
          className="pending-question-skip subtle"
          onClick={() => void dismiss()}
          disabled={submitting}
        >
          {submitting ? 'Saving…' : 'Dismiss'}
        </button>
      </div>
    </div>
  );
}

/** Why the retry didn't put anyone back to work, in the user's terms. */
function retryHoldText(reason: 'no-active-step' | 'no-assignee' | 'project-inactive'): string {
  switch (reason) {
    case 'no-active-step':
      return 'The task is active again, but no step is current — open it and start one.';
    case 'no-assignee':
      return 'The task is active again, but its current step has nobody assigned — open it and pick someone.';
    case 'project-inactive':
      return "The task is active again, but this project isn't taking background work right now. Set it active in the project's settings.";
  }
}

// ── Image generation approval (cloud provider cost gate) ───────────
//
// The service synthesizes a question with intent
// `image-generation-approval` before each cloud `generate_image` call
// when `config.imageGenerationConfirmation` is `'ask'`, then long-polls
// the question file. Three buttons: Allow once / Always allow /
// Decline. "Always allow" flips the config so future cloud generations
// don't prompt.

function ImageGenerationApprovalForm({
  question,
  onAnswered,
  onOpenInChat,
}: {
  question: Question;
  onAnswered?: (q: Question) => void;
  onOpenInChat?: (question: Question) => void;
}) {
  const intent = question.intent as {
    kind: 'image-generation-approval';
    provider: string;
    model: string;
    promptPreview: string;
    estimatedSize?: string;
  };
  const [submitting, setSubmitting] = useQuestionDraft<'allow' | 'always' | 'decline' | null>(
    question.id,
    'submitting',
    () => null,
  );
  const [error, setError] = useQuestionDraft<string | null>(question.id, 'error', () => null);

  const submit = useCallback(
    async (decision: 'allow' | 'always' | 'decline') => {
      if (submitting) return;
      setSubmitting(decision);
      setError(null);
      try {
        const choice = decision === 'allow' ? 0 : decision === 'always' ? 1 : 2;
        const flipConfig = decision === 'always';
        if (flipConfig) {
          await api.updateConfig({ imageGenerationConfirmation: 'always-allow' });
        }
        const updated = await api.answerQuestion(question.id, {
          selectedChoices: [choice],
          ...(decision === 'decline' ? { declined: true } : {}),
        });
        onAnswered?.(updated);
      } catch (err) {
        setError((err as Error).message ?? 'Failed to submit answer.');
        setSubmitting(null);
      }
    },
    [question.id, submitting, onAnswered, setSubmitting, setError],
  );

  const providerLabel =
    intent.provider === 'google-ai'
      ? 'Google Nano Banana'
      : intent.provider === 'openai'
        ? 'OpenAI GPT Image'
        : intent.provider;

  return (
    <div className="pending-question pending-question-pending pending-question-image-approval">
      <ContextStrip question={question} />
      <div className="pending-question-prompt">
        <strong>{providerLabel}</strong> wants to generate an image (model{' '}
        <code>{intent.model}</code>
        {intent.estimatedSize ? `, ${intent.estimatedSize}` : ''}). Use a credit?
      </div>
      <details className="pending-question-tool-args" open>
        <summary>Prompt</summary>
        <blockquote className="pending-question-image-prompt">{intent.promptPreview}</blockquote>
      </details>
      {error && <p className="pending-question-error">{error}</p>}
      <div className="pending-question-actions">
        <button
          type="button"
          className="pending-question-submit"
          onClick={() => void submit('allow')}
          disabled={submitting !== null}
        >
          {submitting === 'allow' ? 'Allowing…' : 'Allow once'}
        </button>
        <button
          type="button"
          className="pending-question-submit subtle"
          onClick={() => void submit('always')}
          disabled={submitting !== null}
        >
          {submitting === 'always' ? 'Saving…' : 'Always allow'}
        </button>
        <button
          type="button"
          className="pending-question-skip subtle"
          onClick={() => void submit('decline')}
          disabled={submitting !== null}
        >
          {submitting === 'decline' ? 'Declining…' : 'Decline'}
        </button>
        <OpenInChatButton question={question} onOpenInChat={onOpenInChat} />
      </div>
    </div>
  );
}

// ── Schedule approval (project-type adoption consent) ──────────────
//
// A project type that declares a schedule with `consent: 'ask'` creates
// its cron host task PAUSED and posts a question with intent
// `schedule-approval` — never silently armed. Enabling arms the host
// (the answer route re-derives the next fire time from now); keeping it
// paused leaves the Tasks view as the manual enable path.

function ScheduleApprovalForm({
  question,
  onAnswered,
  onOpenInChat,
}: {
  question: Question;
  onAnswered?: (q: Question) => void;
  onOpenInChat?: (question: Question) => void;
}) {
  const intent = question.intent as {
    kind: 'schedule-approval';
    typeId: string;
    craftbookId: string;
    runMode?: 'scheduled' | 'night-shift';
    cron: string;
    overlap?: string;
  };
  const nightShift = intent.runMode === 'night-shift';
  const [submitting, setSubmitting] = useQuestionDraft<'enable' | 'keep' | null>(
    question.id,
    'submitting',
    () => null,
  );
  const [error, setError] = useQuestionDraft<string | null>(question.id, 'error', () => null);

  const submit = useCallback(
    async (decision: 'enable' | 'keep') => {
      if (submitting) return;
      setSubmitting(decision);
      setError(null);
      try {
        const updated = await api.answerQuestion(question.id, {
          selectedChoices: [decision === 'enable' ? 0 : 1],
          ...(decision === 'keep' ? { declined: true } : {}),
        });
        onAnswered?.(updated);
      } catch (err) {
        setError((err as Error).message ?? 'Failed to submit answer.');
        setSubmitting(null);
      }
    },
    [question.id, submitting, onAnswered, setSubmitting, setError],
  );

  return (
    <div className="pending-question pending-question-pending pending-question-schedule-approval">
      <ContextStrip question={question} />
      <div className="pending-question-prompt">
        {nightShift ? (
          <>
            The <strong>{intent.typeId}</strong> project type set up a recurring{' '}
            <strong>{intent.craftbookId}</strong> run for the Night Shift (at most once per night,
            inside your configured window). It stays paused until you enable it.
          </>
        ) : (
          <>
            The <strong>{intent.typeId}</strong> project type set up a recurring{' '}
            <strong>{intent.craftbookId}</strong> run (<code>{intent.cron}</code> UTC
            {intent.overlap ? `, overlap: ${intent.overlap}` : ''}). It stays paused until you
            enable it.
          </>
        )}
      </div>
      {error && <p className="pending-question-error">{error}</p>}
      <div className="pending-question-actions">
        <button
          type="button"
          className="pending-question-submit"
          onClick={() => void submit('enable')}
          disabled={submitting !== null}
        >
          {submitting === 'enable' ? 'Enabling…' : 'Enable schedule'}
        </button>
        <button
          type="button"
          className="pending-question-skip subtle"
          onClick={() => void submit('keep')}
          disabled={submitting !== null}
        >
          {submitting === 'keep' ? 'Saving…' : 'Keep paused'}
        </button>
        <OpenInChatButton question={question} onOpenInChat={onOpenInChat} />
      </div>
    </div>
  );
}

// ── Tool permission (Claude CLI provider) ──────────────────────────
//
// The Claude CLI provider's `--permission-prompt-tool` hook routes through
// gezel-mcp → POST /api/permissions/request-and-wait, which posts a
// question with intent `tool-permission` and blocks the HTTP response
// until the user answers Allow / Deny here. The polling endpoint reads
// the persisted answer and returns the verdict to Claude CLI, which
// either runs the tool or feeds a deny message back to the model.

function ToolPermissionForm({
  question,
  onAnswered,
  onOpenInChat,
}: {
  question: Question;
  onAnswered?: (q: Question) => void;
  onOpenInChat?: (question: Question) => void;
}) {
  const intent = question.intent as {
    kind: 'tool-permission';
    toolName: string;
    toolInput: Record<string, unknown>;
  };
  const [submitting, setSubmitting] = useQuestionDraft<'allow' | 'deny' | null>(
    question.id,
    'submitting',
    () => null,
  );
  const [error, setError] = useQuestionDraft<string | null>(question.id, 'error', () => null);

  const submit = useCallback(
    async (decision: 'allow' | 'deny') => {
      if (submitting) return;
      setSubmitting(decision);
      setError(null);
      try {
        const updated = await api.answerQuestion(question.id, {
          selectedChoices: [decision === 'allow' ? 0 : 1],
        });
        onAnswered?.(updated);
      } catch (err) {
        setError((err as Error).message ?? 'Failed to submit answer.');
        setSubmitting(null);
      }
    },
    [question.id, submitting, onAnswered, setSubmitting, setError],
  );

  const argsPretty = useMemo(() => {
    try {
      return JSON.stringify(intent.toolInput, null, 2);
    } catch {
      return '<<unserializable>>';
    }
  }, [intent.toolInput]);

  return (
    <div className="pending-question pending-question-pending pending-question-tool-permission">
      <ContextStrip question={question} />
      <div className="pending-question-prompt">
        {/* The raw slug rides along as the title so a power user can still
            see which tool this is without it being the headline. */}
        Gezel wants to use the{' '}
        <strong title={intent.toolName}>{toolDisplayName(intent.toolName)}</strong> tool.
      </div>
      {Object.keys(intent.toolInput).length > 0 && (
        <details className="pending-question-tool-args" open>
          <summary>Arguments</summary>
          {/* biome-ignore lint/a11y/noNoninteractiveTabindex: this overflow viewport must be keyboard-scrollable. */}
          <pre tabIndex={0}>
            <code>{argsPretty}</code>
          </pre>
        </details>
      )}
      {error && <p className="pending-question-error">{error}</p>}
      <div className="pending-question-actions">
        <button
          type="button"
          className="pending-question-submit"
          onClick={() => void submit('allow')}
          disabled={submitting !== null}
        >
          {submitting === 'allow' ? 'Allowing…' : 'Allow'}
        </button>
        <button
          type="button"
          className="pending-question-skip subtle"
          onClick={() => void submit('deny')}
          disabled={submitting !== null}
        >
          {submitting === 'deny' ? 'Denying…' : 'Deny'}
        </button>
        {/* The permission broker reads a silent skip as a denial, so the
            waiting subprocess is released either way. */}
        <TaskLifecycleActions
          question={question}
          onAnswered={onAnswered}
          onError={setError}
          disabled={submitting !== null}
          dismiss={SILENT_SKIP}
        />
        <OpenInChatButton question={question} onOpenInChat={onOpenInChat} />
      </div>
    </div>
  );
}

// ── Craftbook toolset install approval ─────────────────────────────
//
// A craftbook can auto-install only the exact trusted constrained
// dependencies. Other zero-configuration MCP toolsets pause the live
// invocation here so the user explicitly approves the download/register
// step; the service resumes that same invocation after this answer lands.

function ToolsetInstallApprovalForm({
  question,
  onAnswered,
  onOpenInChat,
}: {
  question: Question;
  onAnswered?: (q: Question) => void;
  onOpenInChat?: (question: Question) => void;
}) {
  const intent = question.intent as {
    kind: 'toolset-install-approval';
    toolsetId: string;
    sourceId: string;
    version: string;
    targetProjectId: string;
    craftbookId: string;
  };
  const [submitting, setSubmitting] = useQuestionDraft<'allow' | 'deny' | null>(
    question.id,
    'submitting',
    () => null,
  );
  const [error, setError] = useQuestionDraft<string | null>(question.id, 'error', () => null);

  const submit = useCallback(
    async (decision: 'allow' | 'deny') => {
      if (submitting) return;
      setSubmitting(decision);
      setError(null);
      try {
        const updated = await api.answerQuestion(question.id, {
          selectedChoices: [decision === 'allow' ? 0 : 1],
        });
        onAnswered?.(updated);
      } catch (err) {
        setError((err as Error).message ?? 'Failed to submit answer.');
        setSubmitting(null);
      }
    },
    [question.id, submitting, onAnswered, setSubmitting, setError],
  );

  return (
    <div className="pending-question pending-question-pending pending-question-tool-permission">
      <ContextStrip question={question} />
      <div className="pending-question-prompt">{question.prompt}</div>
      <details className="pending-question-tool-args">
        <summary>Install details</summary>
        <dl>
          <dt>Toolset</dt>
          <dd>
            <code>{intent.toolsetId}</code>
          </dd>
          <dt>Version</dt>
          <dd>{intent.version}</dd>
          <dt>Project</dt>
          <dd>{intent.targetProjectId}</dd>
          <dt>Requested by</dt>
          <dd>{intent.craftbookId}</dd>
        </dl>
      </details>
      {error && <p className="pending-question-error">{error}</p>}
      <div className="pending-question-actions">
        <button
          type="button"
          className="pending-question-submit"
          onClick={() => void submit('allow')}
          disabled={submitting !== null}
        >
          {submitting === 'allow' ? 'Installing…' : 'Install'}
        </button>
        <button
          type="button"
          className="pending-question-skip subtle"
          onClick={() => void submit('deny')}
          disabled={submitting !== null}
        >
          {submitting === 'deny' ? 'Declining…' : 'Not now'}
        </button>
        <OpenInChatButton question={question} onOpenInChat={onOpenInChat} />
      </div>
    </div>
  );
}

// ── Answered (read-only collapsed) ──────────────────────────────────

function AnsweredView({ question }: { question: Question }) {
  const ans = question.answer;
  if (!ans) return null;
  if (question.intent?.kind === 'workspace-write-permission') {
    const granted = !ans.silentSkip && !ans.declined && ans.selectedChoices?.[0] === 0;
    return (
      <div className="pending-question pending-question-answered">
        <span className="pending-question-label">
          <PermissionIcon /> Permission
        </span>
        <span className="pending-question-summary">
          {granted ? 'Project file edits allowed' : 'Permissions unchanged'}:{' '}
          {question.intent.workspaceDir}
        </span>
      </div>
    );
  }
  if (ans.silentSkip) {
    return (
      <div className="pending-question pending-question-answered">
        <span className="pending-question-label muted">Question</span>
        <span className="pending-question-summary">
          {ans.withdrawn ? 'No longer needed' : 'Skipped'}: {oneLine(question.prompt, 100)}
        </span>
      </div>
    );
  }
  if (ans.declined) {
    return (
      <div className="pending-question pending-question-answered">
        <span className="pending-question-label muted">Question</span>
        <span className="pending-question-summary">
          Proceed with defaults: {oneLine(question.prompt, 100)}
        </span>
      </div>
    );
  }
  if (ans.npmInstallDecisions && ans.npmInstallDecisions.length > 0) {
    const counts = ans.npmInstallDecisions.reduce<Record<NpmDecision, number>>(
      (acc, d) => {
        acc[d.decision] = (acc[d.decision] ?? 0) + 1;
        return acc;
      },
      { install: 0, always: 0, decline: 0 },
    );
    const parts: string[] = [];
    if (counts.install) parts.push(`${counts.install} installed`);
    if (counts.always) parts.push(`${counts.always} always-allowed`);
    if (counts.decline) parts.push(`${counts.decline} declined`);
    return (
      <div className="pending-question pending-question-answered">
        <span className="pending-question-label muted">Answered</span>
        <span className="pending-question-summary">{parts.join(', ')}</span>
      </div>
    );
  }
  const choices = (ans.selectedChoices ?? [])
    .map((i) => question.choices?.[i])
    .filter((c): c is string => typeof c === 'string' && c.length > 0);
  return (
    <div className="pending-question pending-question-answered">
      <span className="pending-question-label muted">Answered</span>
      <span className="pending-question-summary">
        {choices.length > 0 && <strong>{choices.join(', ')}</strong>}
        {choices.length > 0 && ans.writeIn ? ' · ' : ''}
        {ans.writeIn ?? ''}
      </span>
    </div>
  );
}

// ── Pending (interactive form) ──────────────────────────────────────

// ── Claude CLI AskUserQuestion (answered via the permission broker) ─
//
// The service's permission route intercepts Claude's native
// AskUserQuestion tool and re-shapes each entry into a real question
// card: the intent carries what the plain Question can't hold — option
// descriptions, the CLI's short header chip, and the position within a
// multi-question call. The answer flows back to the still-running
// `claude` subprocess as `updatedInput.answers`, so the dismiss hints
// differ from a plain question's: the gezel is mid-turn and continues
// either way.

function ClaudeUserQuestionForm({
  question,
  onAnswered,
  onOpenInChat,
}: {
  question: Question;
  onAnswered?: (q: Question) => void;
  onOpenInChat?: (question: Question) => void;
}) {
  const intent = question.intent as ClaudeUserQuestionIntent;
  const kicker = [
    intent.header,
    intent.questionCount > 1
      ? `question ${intent.questionIndex + 1} of ${intent.questionCount}`
      : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <PendingForm
      question={question}
      onAnswered={onAnswered}
      onOpenInChat={onOpenInChat}
      kicker={kicker || undefined}
      choiceDescriptions={intent.options.map((o) => o.description)}
      skipHint="Dismiss without answering. The work is still going and will carry on without this input."
    />
  );
}

function PendingForm({
  question,
  onAnswered,
  onOpenInChat,
  kicker,
  choiceDescriptions,
  skipHint,
}: {
  question: Question;
  onAnswered?: (q: Question) => void;
  onOpenInChat?: (question: Question) => void;
  /** Small muted line above the prompt (header chip, "question 2 of 3"). */
  kicker?: string;
  /** Per-choice description lines, index-aligned with `question.choices`. */
  choiceDescriptions?: (string | undefined)[];
  skipHint?: string;
}) {
  const promptId = useId();
  const allowWriteIn = question.allowWriteIn ?? true;
  const multi = question.multiSelect ?? false;
  const choices = question.choices ?? [];
  // Single-select with no write-in (e.g. Approve/Decline command-approval
  // gates): clicking a choice IS the answer — no Submit/Skip row needed.
  // Multi-select still needs explicit confirmation, and write-in mode
  // needs the row so the user can type without committing.
  const autoSubmit = !multi && !allowWriteIn && choices.length > 0;
  const [selected, setSelected] = useQuestionDraft<Set<number>>(
    question.id,
    'selected',
    () => new Set(),
  );
  const [writeIn, setWriteIn] = useQuestionDraft(question.id, 'writeIn', () => '');
  const [submitting, setSubmitting] = useQuestionDraft(question.id, 'submitting', () => false);
  // Auto-submit mode tracks which choice is mid-flight so we can label
  // it ("Approving…") while disabling the rest.
  const [autoSubmittingIdx, setAutoSubmittingIdx] = useQuestionDraft<number | null>(
    question.id,
    'autoSubmittingIdx',
    () => null,
  );
  const [error, setError] = useQuestionDraft<string | null>(question.id, 'error', () => null);
  // A web address in the note is saved here on Submit and given to the
  // gezel's turn, as the composer does on Send (docs/prompt-connectors.md).
  const connectorStripRef = useRef<ComposerConnectorHandle>(null);
  const [connectorText, setConnectorText] = useState(writeIn);
  useEffect(() => {
    const timer = window.setTimeout(() => setConnectorText(writeIn), NOTE_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [writeIn]);

  const toggleChoice = useCallback(
    (idx: number) => {
      setSelected((prev) => {
        const next = new Set(prev);
        if (multi) {
          if (next.has(idx)) next.delete(idx);
          else next.add(idx);
        } else {
          next.clear();
          next.add(idx);
        }
        return next;
      });
    },
    [multi, setSelected],
  );

  const submit = useCallback(
    async (mode: 'submit' | 'silent-skip') => {
      if (submitting) return;
      const selectedChoices = Array.from(selected).sort((a, b) => a - b);
      // Block empty submits unless dismissing via Skip.
      if (mode === 'submit' && selectedChoices.length === 0 && !writeIn.trim()) {
        setError("Pick a choice or type something — or use Skip if you'd rather not answer.");
        return;
      }
      setError(null);
      setSubmitting(true);
      try {
        if (mode === 'submit' && writeIn.trim()) {
          await connectorStripRef.current?.beforeSend(writeIn.trim());
        }
        const updated = await api.answerQuestion(question.id, {
          ...(mode === 'submit' && selectedChoices.length > 0 ? { selectedChoices } : {}),
          ...(mode === 'submit' && writeIn.trim() ? { writeIn: writeIn.trim() } : {}),
          ...(mode === 'silent-skip' ? { silentSkip: true } : {}),
        });
        onAnswered?.(updated);
      } catch (err) {
        setError((err as Error).message ?? 'Failed to submit answer.');
        setSubmitting(false);
      }
    },
    [question.id, selected, writeIn, submitting, onAnswered, setSubmitting, setError],
  );

  // Auto-submit handler: submits with a single explicit choice index,
  // bypassing the `selected` state (which is async to set). Used by the
  // simple-form path where clicking a choice is the answer.
  const submitChoice = useCallback(
    async (idx: number) => {
      if (autoSubmittingIdx !== null) return;
      setAutoSubmittingIdx(idx);
      setError(null);
      try {
        const updated = await api.answerQuestion(question.id, {
          selectedChoices: [idx],
        });
        onAnswered?.(updated);
      } catch (err) {
        setError((err as Error).message ?? 'Failed to submit answer.');
        setAutoSubmittingIdx(null);
      }
    },
    [question.id, autoSubmittingIdx, onAnswered, setAutoSubmittingIdx, setError],
  );

  return (
    <div className="pending-question pending-question-pending">
      <ContextStrip question={question} />
      {kicker && <span className="pending-question-label muted">{kicker}</span>}
      <QuestionPrompt question={question} id={promptId} />
      {choices.length > 0 && (
        <fieldset
          className={`pending-question-choices${multi ? ' is-multi' : ''}`}
          aria-labelledby={promptId}
        >
          {choices.map((choice, i) =>
            autoSubmit ? (
              <button
                key={choice}
                type="button"
                className="pending-question-choice pending-question-choice-auto"
                onClick={() => void submitChoice(i)}
                disabled={autoSubmittingIdx !== null}
                aria-busy={autoSubmittingIdx === i}
              >
                {autoSubmittingIdx === i ? `${choice}…` : choice}
              </button>
            ) : (
              <button
                key={choice}
                type="button"
                className={`pending-question-choice${selected.has(i) ? ' is-selected' : ''}${choiceDescriptions?.[i] ? ' pending-question-choice-described' : ''}`}
                onClick={() => toggleChoice(i)}
                aria-pressed={selected.has(i)}
              >
                {choiceDescriptions?.[i] ? (
                  <>
                    <span className="pending-question-choice-title">{choice}</span>
                    <span className="pending-question-choice-desc">{choiceDescriptions[i]}</span>
                  </>
                ) : (
                  choice
                )}
              </button>
            ),
          )}
        </fieldset>
      )}
      {allowWriteIn && (
        <textarea
          className="pending-question-write-in"
          aria-label={choices.length > 0 ? 'Add a note (optional)' : 'Your answer'}
          aria-describedby={promptId}
          placeholder={choices.length > 0 ? 'Add a note (optional)…' : 'Type your answer…'}
          rows={2}
          value={writeIn}
          onChange={(e) => setWriteIn(e.target.value)}
          disabled={submitting}
        />
      )}
      {allowWriteIn && runtimeCapabilities().connections && (
        <ComposerConnectorStrip
          ref={connectorStripRef}
          projectId={question.projectId}
          text={connectorText}
        />
      )}
      {error && (
        <p className="pending-question-error" role="alert">
          {error}
        </p>
      )}
      <div className="pending-question-actions">
        {!autoSubmit && (
          <>
            <button
              type="button"
              className="pending-question-submit"
              onClick={() => void submit('submit')}
              disabled={submitting}
            >
              {submitting ? 'Submitting…' : 'Submit'}
            </button>
            <button
              type="button"
              className="pending-question-skip subtle"
              onClick={() => void submit('silent-skip')}
              disabled={submitting}
              title={
                skipHint ?? 'Dismiss the question. Nothing else happens — the turn already ended.'
              }
            >
              Skip
            </button>
            <span className="muted small">
              {skipHint ?? 'Skip dismisses this question without sending an answer.'}
            </span>
          </>
        )}
        <TaskLifecycleActions
          question={question}
          onAnswered={onAnswered}
          onError={setError}
          disabled={submitting || autoSubmittingIdx !== null}
          dismiss={SILENT_SKIP}
        />
        <OpenInChatButton
          question={question}
          onOpenInChat={onOpenInChat}
          disabled={autoSubmittingIdx !== null}
        />
      </div>
    </div>
  );
}

// ── npm-install approval (per-package decisions) ───────────────────

function NpmInstallApprovalForm({
  question,
  onAnswered,
  onOpenInChat,
}: {
  question: Question;
  onAnswered?: (q: Question) => void;
  onOpenInChat?: (question: Question) => void;
}) {
  const packages = useMemo(() => npmIntentPackages(question), [question]);
  const [decisions, setDecisions] = useQuestionDraft<NpmDecision[]>(question.id, 'decisions', () =>
    packages.map(() => 'install' as const),
  );
  const [submitting, setSubmitting] = useQuestionDraft(question.id, 'submitting', () => false);
  const [error, setError] = useQuestionDraft<string | null>(question.id, 'error', () => null);

  const setOne = useCallback(
    (idx: number, decision: NpmDecision) => {
      setDecisions((prev) => {
        const next = prev.slice();
        next[idx] = decision;
        return next;
      });
    },
    [setDecisions],
  );

  const setAll = useCallback(
    (decision: NpmDecision) => {
      setDecisions(packages.map(() => decision));
    },
    [packages, setDecisions],
  );

  const submit = useCallback(
    async (declined: boolean) => {
      if (submitting) return;
      setError(null);
      setSubmitting(true);
      try {
        const body = declined
          ? { declined: true as const }
          : {
              npmInstallDecisions: packages.map((p, i) => ({
                package: p.package,
                version: p.version,
                decision: decisions[i] ?? 'decline',
              })),
            };
        const updated = await api.answerQuestion(question.id, body);
        onAnswered?.(updated);
      } catch (err) {
        setError((err as Error).message ?? 'Failed to submit answer.');
        setSubmitting(false);
      }
    },
    [packages, decisions, question.id, submitting, onAnswered, setSubmitting, setError],
  );

  if (packages.length === 0) {
    return (
      <div className="pending-question pending-question-pending">
        <p className="pending-question-error">Approval has no packages. Skip it.</p>
        <div className="pending-question-actions">
          <button
            type="button"
            className="pending-question-skip subtle"
            onClick={() => void submit(true)}
            disabled={submitting}
          >
            Skip
          </button>
        </div>
      </div>
    );
  }

  const multi = packages.length > 1;
  return (
    <div className="pending-question pending-question-pending pending-question-npm">
      <div className="pending-question-prompt">
        {multi ? (
          <p>
            Gezel wants to install <strong>{packages.length} npm packages</strong> — not in the
            pre-vetted list. Pick one per package, or apply the same to all:
          </p>
        ) : (
          <p>Gezel wants to install an npm package — not in the pre-vetted list. Approve?</p>
        )}
      </div>

      {multi && (
        <div className="pending-question-npm-bulk">
          <span className="muted small">Set all:</span>
          <button type="button" className="subtle" onClick={() => setAll('install')}>
            Install all
          </button>
          <button type="button" className="subtle" onClick={() => setAll('always')}>
            Always allow all
          </button>
          <button type="button" className="subtle" onClick={() => setAll('decline')}>
            Decline all
          </button>
        </div>
      )}

      <ul className="pending-question-npm-list">
        {packages.map((p, i) => (
          <li key={`${p.package}@${p.version}`} className="pending-question-npm-row">
            <div className="pending-question-npm-identity">
              <span className="pending-question-npm-chip">npm install</span>
              <span className="pending-question-context-title">
                <code>{p.package}</code>@<code>{p.version}</code>
              </span>
              <a
                className="pending-question-context-link"
                href={`https://www.npmjs.com/package/${encodeURIComponent(p.package)}`}
                target="_blank"
                rel="noreferrer"
              >
                View on npm ↗
              </a>
            </div>
            <div className="pending-question-npm-choice" role="radiogroup">
              {(
                [
                  { value: 'install', label: 'Install' },
                  { value: 'always', label: 'Always allow' },
                  { value: 'decline', label: 'Decline' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  // biome-ignore lint/a11y/useSemanticElements: styled button-radio pattern — a native <input type=radio> can't carry this visual shape.
                  role="radio"
                  aria-checked={decisions[i] === opt.value}
                  className={`pending-question-choice${
                    decisions[i] === opt.value ? ' is-selected' : ''
                  }`}
                  onClick={() => setOne(i, opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </li>
        ))}
      </ul>

      {error && <p className="pending-question-error">{error}</p>}
      <div className="pending-question-actions">
        <button
          type="button"
          className="pending-question-submit"
          onClick={() => void submit(false)}
          disabled={submitting}
        >
          {submitting ? 'Submitting…' : 'Submit'}
        </button>
        <button
          type="button"
          className="pending-question-skip subtle"
          onClick={() => void submit(true)}
          disabled={submitting}
        >
          Skip
        </button>
        <OpenInChatButton question={question} onOpenInChat={onOpenInChat} />
      </div>
    </div>
  );
}

// ── Context strip (task / document attachments) ─────────────────────

function ContextStrip({
  question,
  taskLink = true,
}: {
  question: Question;
  /** False when the card's action row carries "Open task" instead. */
  taskLink?: boolean;
}) {
  const documentHoisted = useContext(DocumentHoisted);
  const showDocument = Boolean(question.documentPath) && !documentHoisted;
  if (!question.taskRef && !showDocument) return null;
  return (
    <div className="pending-question-context">
      {question.taskRef && <TaskContext taskRef={question.taskRef} link={taskLink} />}
      {showDocument && question.documentPath && (
        <DocumentContext
          projectId={question.projectId}
          documentPath={question.documentPath}
          layout={
            question.intent?.kind === 'night-shift-review' && isProseDocument(question.documentPath)
              ? 'full'
              : 'inline'
          }
        />
      )}
    </div>
  );
}

function TaskContext({ taskRef, link = true }: { taskRef: string; link?: boolean }) {
  const onNavigate = useContext(CardNavigation);
  const [task, setTask] = useState<Task | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setTask(null);
    setError(null);
    api
      .getTaskByRef(taskRef)
      .then((t) => {
        if (!cancelled) setTask(t);
      })
      .catch((err) => {
        if (cancelled) return;
        const raw = (err as Error).message;
        const friendly = /404/.test(raw)
          ? `doesn't exist — the message referenced a task that hasn't been created`
          : `couldn't load: ${raw}`;
        setError(friendly);
      });
    return () => {
      cancelled = true;
    };
  }, [taskRef]);
  if (error) {
    return (
      <div className="pending-question-context-row">
        <span className="muted">
          Task {taskRef} ({error})
        </span>
      </div>
    );
  }
  if (!task) {
    return (
      <div className="pending-question-context-row">
        <span className="muted">Task {taskRef}</span>
      </div>
    );
  }
  return (
    <div className="pending-question-context-row">
      <span className="muted">Task</span>
      <span className="pending-question-context-title">{task.title}</span>
      <span className={`pending-question-context-status status-${task.status}`}>{task.status}</span>
      {link && (
        <button
          type="button"
          className="pending-question-context-link"
          onClick={() => {
            navigateToTab({ kind: 'task', ref: taskRef });
            onNavigate?.();
          }}
        >
          Open task
        </button>
      )}
    </div>
  );
}

/** Markdown/plain text — the shapes worth rendering as a document. */
function isProseDocument(path: string): boolean {
  return /\.(md|markdown|txt)$/i.test(path);
}

/** Fence language for a data attachment, from its extension. */
function fenceLanguage(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'yml') return 'yaml';
  return /^[a-z0-9]+$/.test(ext) ? ext : '';
}

function DocumentContext({
  projectId,
  documentPath,
  layout = 'inline',
}: {
  projectId: string;
  documentPath: string;
  /**
   * `inline` sits inside the card's context strip and shows a ten-line
   * teaser. `panel` is the hoisted right-hand column: the whole document,
   * scrolling in place. `full` keeps the whole report in the context strip.
   */
  layout?: 'inline' | 'panel' | 'full';
}) {
  const onNavigate = useContext(CardNavigation);
  const panel = layout === 'panel';
  const fullDocument = layout !== 'inline';
  const [content, setContent] = useState<string | null>(null);
  const [resolvedKind, setResolvedKind] = useState<
    'document' | 'project-document' | 'artifact' | null
  >(null);
  const [resolvedFrom, setResolvedFrom] = useState<{
    projectId: string;
    relativePath: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setContent(null);
    setResolvedKind(null);
    setResolvedFrom(null);
    setError(null);
    // The server resolves library → project docs → artifacts, which is
    // the order the ask_user_question contract promises the model.
    api
      .readDocument(documentPath, projectId ? { project: projectId } : undefined)
      .then((res) => {
        if (cancelled) return;
        setContent(res.content);
        setResolvedKind(res.kind ?? 'document');
        setResolvedFrom(res.resolvedFrom ?? null);
      })
      .catch((err) => {
        if (cancelled) return;
        const raw = (err as Error).message;
        // The model can reference a path that doesn't exist in
        // documents, per-project docs, OR artifacts (the server's
        // fuzzy fallback already tried all three). Collapse the API
        // error into something human — the user shouldn't see our
        // internal URL shape.
        const friendly = /404/.test(raw)
          ? `No document, project doc, or artifact at ${documentPath} — the message referenced a path that doesn't exist yet.`
          : raw;
        setError(friendly);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, documentPath]);

  const previewLines = useMemo(() => {
    if (!content) return '';
    const body = fullDocument ? content : content.split('\n').slice(0, 10).join('\n');
    // Anything that isn't prose goes through the markdown renderer as a
    // fenced block: a raw JSON literal rendered AS markdown is neither
    // readable nor honest about what it is.
    return isProseDocument(documentPath)
      ? body
      : `\`\`\`${fenceLanguage(documentPath)}\n${body}\n\`\`\``;
  }, [content, fullDocument, documentPath]);

  const kindLabel =
    resolvedKind === 'artifact'
      ? 'Artifact'
      : resolvedKind === 'project-document'
        ? 'Project doc'
        : 'Document';
  // Only a library hit opens as a document tab. That tab is the shared-library
  // editor, and its autosave writes into the library folder: opening a project
  // artifact there once copied a lossy duplicate into the user's library,
  // which then shadowed the real artifact on every later read.
  const openResolved = () => {
    const owner = resolvedFrom?.projectId ?? projectId;
    if (resolvedKind === 'artifact') {
      const path =
        resolvedFrom?.relativePath ??
        documentPath.replace(/^projects\/[^/]+\//, '').replace(/^artifacts\//, '');
      runNavActions(
        openProjectFileActions({ projectId: owner, path, source: 'artifacts', fromQuestion: true }),
      );
    } else if (resolvedKind === 'project-document') {
      navigateToTab({ kind: 'project', id: owner });
    } else {
      navigateToTab({ kind: 'document', path: documentPath });
    }
    onNavigate?.();
  };

  return (
    <div
      className={`pending-question-document${panel ? ' pending-question-document-panel' : ''}${layout === 'full' ? ' pending-question-document-full' : ''}`}
    >
      <div className="pending-question-context-row">
        <span className="muted">{kindLabel}</span>
        <span className="pending-question-context-title">{documentPath.split('/').pop()}</span>
        <button
          type="button"
          className="secondary pending-question-context-open"
          aria-label={`Open ${kindLabel.toLowerCase()}`}
          onClick={openResolved}
        >
          Open
        </button>
      </div>
      {error && <p className="muted small">Couldn't load preview: {error}</p>}
      {content !== null && (
        <div className="pending-question-document-preview">
          <RenderedMarkdown markdown={previewLines} register="report" />
        </div>
      )}
    </div>
  );
}

function oneLine(text: string, max = 200): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  return collapsed.length > max ? `${collapsed.slice(0, max - 1)}…` : collapsed;
}
