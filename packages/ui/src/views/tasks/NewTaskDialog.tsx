import {
  type CatalogGroundTone,
  type CraftbookToolsetNeed,
  type GezelSummary,
  type NewCraftbookStep,
  type Project,
  type PromptDraftTaskLaunch,
  type Task,
  type TaskAssignee,
  type TaskCronOverlap,
  type TaskInputSource,
  catalogGroundFor,
  composeCraftbookLaunch,
  craftbookInputParams,
  hasPendingReview,
  mainContentParamKey,
  missingReviewMessage,
  plainRoleTitle,
  planBriefLabel,
  planDisplayName,
  planLaunchFormSchema,
  planOutputSummary,
  prioritizePullsForCurrentBranch,
  spanWords,
  starterCraftbookIds,
  unmetParamAlternatives,
  visibleCatalogItems,
} from '@bendyline/gezel';
import type { SquisqAnnotatedSchema } from '@bendyline/squisq';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiErrorMessage } from '../../api-error.js';
import { api } from '../../api.js';
import { CatalogArtwork, catalogMarkProps } from '../../components/CatalogArtwork.js';
import { CraftbookToolsetSetup } from '../../components/CraftbookToolsetSetup.js';
import { EverydayJobs } from '../../components/EverydayJobs.js';
import { GallerySearch } from '../../components/GallerySearch.js';
import { GezelJsonEditor } from '../../components/GezelJsonEditor.js';
import { MarkdownField } from '../../components/MarkdownField.js';
import { useProcessing } from '../../components/ProcessingNotice.js';
import {
  inputValuesFromLaunch,
  paramAlternativesMessage,
  sampleInputLabel,
  taskLaunchFromDialog,
  uploadStagingIds,
} from '../../components/composer-task-launch.js';
import { craftbookDescription } from '../../components/craftbook-description.js';
import {
  CraftbookInputField,
  type CraftbookInputValue,
  EMPTY_INPUT_VALUE,
} from '../../components/craftbook-input/CraftbookInputField.js';
import { useInterests } from '../../components/useInterests.js';
import { useShowWorkInProgressFeatures } from '../../components/useShowWorkInProgressFeatures.js';
import { Dialog, Select } from '../../primitives/index.js';
import { runtimeCapabilities } from '../../runtime-capabilities.js';
import { ProjectGlyph } from '../projects/new-project-meta.js';
import {
  type BookItem,
  GENERAL_TASK_CARD,
  composeCraftbookDescription,
  craftbookGlyph,
  craftbookHasParams,
  orderForYou,
  seedParamDefaults,
  stringifyParamValues,
  taskLensGroupLabel,
  taskLensesFor,
  toBookItems,
} from './new-task-meta.js';
import './plan-launch.css';

/**
 * Sentinel for "let the entry step's role decide". Sends no assignee, so
 * the service stamps whoever the role resolved into.
 */
const AUTO_ASSIGNEE = '__auto';

export type TaskCreationMode = 'one-time' | 'scheduled' | 'night-shift';

const MODE_COPY: Record<
  TaskCreationMode,
  {
    title: string;
    subtitle: string;
    generalLabel: string;
    generalDescription: string;
    featuredLabel: string;
    featuredTitle: string;
    featuredTagline: string;
    submitLabel: string;
    footnote: string;
  }
> = {
  'one-time': {
    title: 'New task',
    subtitle: 'Choose what to make, add a few details, and Gezel gets to work.',
    generalLabel: GENERAL_TASK_CARD.label,
    generalDescription: GENERAL_TASK_CARD.description,
    featuredLabel: 'Recommended',
    featuredTitle: 'Recommended',
    featuredTagline: 'proven plans for this kind of project',
    submitLabel: 'Create task',
    footnote: 'Lands ready to fire — nothing runs until you fire it.',
  },
  scheduled: {
    title: 'New scheduled task',
    subtitle: 'Choose what should repeat, then set when each fresh run should begin.',
    generalLabel: 'Blank scheduled task',
    generalDescription: 'Define a repeatable job from scratch and run a fresh copy on a cadence.',
    featuredLabel: 'For schedules',
    featuredTitle: 'Scheduled plans',
    featuredTagline: 'plans that are safe for recurring unattended runs',
    submitLabel: 'Create schedule',
    footnote: 'Starts active and creates a fresh task on each scheduled run.',
  },
  'night-shift': {
    title: 'New Night Shift task',
    subtitle: 'Choose work Gezel can pick up unattended during the Night Shift window.',
    generalLabel: 'Blank Night Shift task',
    generalDescription: 'Define a one-off job that waits for Night Shift before it begins.',
    featuredLabel: 'For Night Shift',
    featuredTitle: 'Night Shift plans',
    featuredTagline: 'plans that are safe for unattended overnight work',
    submitLabel: 'Queue for Night Shift',
    footnote: 'Starts active, but only runs while Night Shift is on.',
  },
};

/**
 * Modal for creating a new task, mirroring the New Project dialog's
 * gallery layout: a category rail, a card gallery whose star section is
 * the craftbooks recommended for this project, and a right-hand pane
 * with the selected recipe's steps + the task's properties.
 *
 * One-time craftbook tasks start immediately; blank one-time tasks land as
 * inert drafts ("ready to fire"). Scheduled mode creates an active host that
 * clones a fresh child on each tick; Night Shift creates active work whose
 * dispatch is gated to the configured shift.
 *
 * In `compose` launch mode nothing is created here at all: the configured
 * craftbook is handed back to the chat composer as its attached task, and
 * the message the person sends becomes the brief. Reopened from the
 * composer's strip, the dialog lands straight on that book's configuration
 * with every value restored.
 */
export function NewTaskDialog({
  open,
  creationMode = 'one-time',
  launchMode = 'immediate',
  initialCraftbookId,
  quickLaunch = false,
  initialLaunch,
  composerText,
  onComposerTextChange,
  onUseInChat,
  defaultProjectId,
  projects,
  gezels,
  projectLocked,
  onClose,
  onCreated,
}: {
  open: boolean;
  creationMode?: TaskCreationMode;
  /** `compose`: hand the configuration to a chat composer instead of creating. */
  launchMode?: 'immediate' | 'compose';
  /** Home opens the same launch form directly on a plan. */
  initialCraftbookId?: string;
  quickLaunch?: boolean;
  /** Compose mode: the attached task to reopen on, values restored. */
  initialLaunch?: PromptDraftTaskLaunch | null;
  /** Compose mode: the message so far, shown as the task's brief. */
  composerText?: string;
  /**
   * Compose mode: an edit to the brief, written straight back to the chat
   * box so the two stay one text. Without it the brief is read-only.
   */
  onComposerTextChange?: (text: string) => void;
  onUseInChat?: (launch: PromptDraftTaskLaunch) => void;
  defaultProjectId: string;
  projects: Project[];
  gezels: GezelSummary[];
  /** When true, the view is pinned to one project — hide the project picker. */
  projectLocked: boolean;
  onClose: () => void;
  onCreated?: (created: Task) => Promise<void> | void;
}) {
  const modeCopy = MODE_COPY[creationMode];
  const composeMode = launchMode === 'compose';
  const showWorkInProgressFeatures = useShowWorkInProgressFeatures();
  const [projectId, setProjectId] = useState(defaultProjectId);
  // Gallery data — re-fetched per project (applicability + suggestions
  // depend on the project's type and GitHub/branch state).
  const [books, setBooks] = useState<BookItem[]>([]);
  const [booksLoaded, setBooksLoaded] = useState(false);
  // Which project the loaded books belong to. The Tasks view mounts this
  // dialog before its project list arrives, so an open first loads for no
  // project at all, and landing on that empty gallery picked All plans.
  const [booksLoadedFor, setBooksLoadedFor] = useState<string | null>(null);
  const [starterIds, setStarterIds] = useState<string[]>([]);
  const [durationEstimates, setDurationEstimates] = useState<Record<string, number>>({});
  const submissionKey = useRef('');
  const submissionFingerprint = useRef('');
  const briefInput = useRef<HTMLTextAreaElement>(null);
  const submitting = useRef(false);
  // Set only while the Tonight key's own submit dispatches. Enter submits
  // the form through Start now, so a flag left behind would turn the next
  // Enter into a Night Shift task.
  const submitTonight = useRef(false);
  // Unknown until config answers; Tonight is not offered in the meantime.
  const [nightShiftOn, setNightShiftOn] = useState(false);
  const craftbookLoadSequence = useRef(0);
  const loadedCraftbookSequence = useRef(0);
  const [missingToolsets, setMissingToolsets] = useState<Record<string, CraftbookToolsetNeed[]>>(
    {},
  );
  const [projectType, setProjectType] = useState<{ id: string; label: string } | null>(null);
  const [suggestedIds, setSuggestedIds] = useState<Set<string>>(new Set());
  // Selection: null = the General (blank) card; else a craftbook id.
  const [selectedBookId, setSelectedBookId] = useState<string | null>(null);
  /**
   * Wizard step. `pick` is the catalog — rail + gallery across the whole
   * dialog. `configure` is the chosen recipe in full: what it does, every
   * step it runs, and its parameters, with nothing clamped into a 19rem
   * column. A craftbook is a page of reading, not a card's worth.
   */
  const [step, setStep] = useState<'pick' | 'configure'>('pick');
  /**
   * Whether the blank card is a *choice* rather than just "nothing picked
   * yet" — both read as `selectedBookId === null`, and only the former
   * should light the card when the user steps back to the gallery.
   */
  const [generalChosen, setGeneralChosen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeRail, setActiveRail] = useState<string>('all');
  // One-shot "land on the recommended shelf" per open/project — later
  // refetches (e.g. after a toolset install) must not yank the user off
  // a shelf they picked themselves.
  const [railInitialized, setRailInitialized] = useState(false);
  // Properties form.
  const [title, setTitle] = useState('');
  const [titleTouched, setTitleTouched] = useState(false);
  const [description, setDescription] = useState('');
  const [stepNames, setStepNames] = useState('Main');
  // '' = unset (resolved to the roster default), '__user' = me, else a gezel id.
  const [assigneeSel, setAssigneeSel] = useState('');
  const [assigneeTouched, setAssigneeTouched] = useState(false);
  const [params, setParams] = useState<Record<string, unknown>>({});
  // Craftbook inputs — the files the run works on — keyed by param. Kept out
  // of `params` because a pick is a source (and maybe an upload), not a string.
  const [inputValues, setInputValues] = useState<Record<string, CraftbookInputValue>>({});
  const stagedRef = useRef({ projectId: defaultProjectId, inputValues });
  stagedRef.current = { projectId, inputValues };
  const [cron, setCron] = useState('');
  const [cronOverlap, setCronOverlap] = useState<TaskCronOverlap>('skip');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Pre-flight for craftbooks that resolve a pull request at launch: the
  // corpus is materialized server-side before the first step, so "no open
  // PR for this branch" is knowable now rather than as a 409 later.
  const [pullHint, setPullHint] = useState<string | null>(null);
  const pullHintSequence = useRef(0);
  // Compose mode: the book to finish seeding once the catalog listing lands
  // (declared defaults go underneath the restored values), and whether the
  // configuration left through "Use in chat" — its uploads then belong to
  // the composer's strip, not to a launch that never happened.
  const seedPendingRef = useRef<string | null>(null);
  const handedOffRef = useRef(false);
  const initialLaunchRef = useRef(initialLaunch ?? null);
  initialLaunchRef.current = initialLaunch ?? null;
  const launchModeRef = useRef(launchMode);
  launchModeRef.current = launchMode;
  useEffect(
    () => () => {
      if (handedOffRef.current) return;
      const keep =
        launchModeRef.current === 'compose' ? uploadStagingIds(initialLaunchRef.current) : [];
      discardStagedInputs(
        stagedRef.current.projectId,
        stagedRef.current.inputValues,
        new Set(keep),
      );
    },
    [],
  );

  // Reset per open so the dialog never reopens half-filled. The compose-mode
  // restore lives in the same effect, after the reset: a second effect would
  // race it and lose. `initialLaunch` is read through a ref on purpose — it
  // changes while the dialog is open (a PATCH echo) and must not reset the
  // form.
  useEffect(() => {
    if (!open) return;
    setProjectId(defaultProjectId);
    setSelectedBookId(initialCraftbookId ?? null);
    setGeneralChosen(false);
    setStep(initialCraftbookId ? 'configure' : 'pick');
    submissionKey.current = `craftbook-root-v1:${(crypto.randomUUID() + crypto.randomUUID()).replaceAll('-', '')}`;
    submitting.current = false;
    submitTonight.current = false;
    setQuery('');
    setActiveRail('all');
    setRailInitialized(false);
    setTitle('');
    setTitleTouched(false);
    setDescription('');
    setStepNames('Main');
    setAssigneeSel('');
    setAssigneeTouched(false);
    setParams({});
    setInputValues({});
    setCron('');
    setCronOverlap('skip');
    setBusy(false);
    setError('');
    setPullHint(null);
    handedOffRef.current = false;
    seedPendingRef.current = initialCraftbookId ?? null;
    const restore = launchMode === 'compose' ? initialLaunchRef.current : null;
    if (restore) {
      setSelectedBookId(restore.craftbookId);
      setStep('configure');
      setParams(restore.params);
      setInputValues(inputValuesFromLaunch(restore));
      setTitle(restore.title ?? '');
      setTitleTouched(Boolean(restore.title));
      const assignee = restore.assignee;
      setAssigneeSel(assignee ? (assignee.kind === 'user' ? '__user' : assignee.gezelId) : '');
      setAssigneeTouched(Boolean(assignee));
      seedPendingRef.current = restore.craftbookId;
    }
  }, [open, defaultProjectId, launchMode, initialCraftbookId]);

  // Tonight queues work for the Night Shift, so it is offered only while the
  // Night Shift is on. Read per open: the switch lives in Settings.
  useEffect(() => {
    if (!open) return;
    let canceled = false;
    void api
      .getConfig()
      .then((config) => {
        if (!canceled) setNightShiftOn(config.nightShift?.enabled !== false);
      })
      .catch(() => {
        if (!canceled) setNightShiftOn(false);
      });
    return () => {
      canceled = true;
    };
  }, [open]);

  // Files uploaded for a launch that never happened would otherwise sit in
  // staging until the daemon's sweep. After a successful launch the upload
  // was already adopted, so the delete is a harmless no-op. In compose mode
  // the uploads that rode in on the strip, or left on it, are still wanted.
  useEffect(() => {
    if (open) return;
    const keep = new Set<string>(
      launchMode !== 'compose'
        ? handedOffRef.current
          ? Object.values(stagedRef.current.inputValues).flatMap((value) =>
              value.source?.from === 'upload' ? [value.source.stagingId] : [],
            )
          : []
        : handedOffRef.current
          ? Object.values(stagedRef.current.inputValues).flatMap((value) =>
              value.source?.from === 'upload' ? [value.source.stagingId] : [],
            )
          : uploadStagingIds(initialLaunchRef.current),
    );
    discardStagedInputs(stagedRef.current.projectId, stagedRef.current.inputValues, keep);
  }, [open, launchMode]);

  const loadCraftbooks = useCallback(async () => {
    const sequence = ++craftbookLoadSequence.current;
    if (!projectId) {
      if (sequence !== craftbookLoadSequence.current) return;
      setBooks([]);
      loadedCraftbookSequence.current = sequence;
      setBooksLoadedFor(projectId);
      setBooksLoaded(true);
      return;
    }
    try {
      const res = await api.listProjectCraftbooks(projectId);
      if (sequence !== craftbookLoadSequence.current) return;
      const visibleItems = visibleCatalogItems(res.items ?? [], showWorkInProgressFeatures);
      const visibleIds = new Set(visibleItems.map((item) => item.manifest.id));
      const nextBooks = toBookItems(visibleItems);
      setBooks(nextBooks);
      setStarterIds(res.starterIds ?? starterCraftbookIds(nextBooks.map((book) => book.manifest)));
      setDurationEstimates(res.durationEstimatesMs ?? {});
      setMissingToolsets(res.missingToolsets ?? {});
      setProjectType(res.projectType ?? null);
      setSuggestedIds(new Set((res.suggestedIds ?? []).filter((id) => visibleIds.has(id))));
      setSelectedBookId((current) =>
        seedPendingRef.current ? current : current && !visibleIds.has(current) ? null : current,
      );
    } catch {
      if (sequence !== craftbookLoadSequence.current) return;
      // Craftbooks are best-effort — the General card always works.
      setBooks([]);
      setMissingToolsets({});
      setProjectType(null);
      setSuggestedIds(new Set());
    } finally {
      if (sequence === craftbookLoadSequence.current) {
        loadedCraftbookSequence.current = sequence;
        setBooksLoadedFor(projectId);
        setBooksLoaded(true);
      }
    }
  }, [projectId, showWorkInProgressFeatures]);

  useEffect(() => {
    if (!open) return;
    setBooksLoaded(false);
    void loadCraftbooks();
    return () => {
      craftbookLoadSequence.current++;
    };
  }, [open, loadCraftbooks]);

  // Finish a compose-mode restore once the listing answers: declared
  // defaults underneath the restored values, or back to the gallery with a
  // reason when the book is no longer offered here.
  useEffect(() => {
    if (
      !open ||
      !booksLoaded ||
      projectId !== defaultProjectId ||
      loadedCraftbookSequence.current !== craftbookLoadSequence.current
    )
      return;
    const pending = seedPendingRef.current;
    if (!pending) return;
    seedPendingRef.current = null;
    const book = books.find((candidate) => candidate.manifest.id === pending);
    if (!book) {
      setSelectedBookId(null);
      setStep('pick');
      setError('That plan is no longer available in this project.');
      return;
    }
    setParams((prev) => ({ ...seedParamDefaults(book.manifest.paramSchema), ...prev }));
  }, [open, booksLoaded, books, projectId, defaultProjectId]);

  // The person's interest areas order the gallery: their shelf comes first
  // and the dialog lands on it. Nothing leaves All plans because of it.
  const interests = useInterests();
  // Ordered for someone starting out, never by the alphabet: the welcome's
  // first projects, then books ready to try, and what needs setup last.
  const forYouBooks = useMemo(
    () =>
      orderForYou(
        books.filter((b) => !b.item.unavailableReason && b.manifest.id !== 'review-reply-batch'),
        interests.areas,
        {
          starterIds,
          needsSetup: (b) => (missingToolsets[b.manifest.id]?.length ?? 0) > 0,
        },
      ),
    [books, interests.areas, starterIds, missingToolsets],
  );
  // Land on the project's recommended shelf when it has one (once per
  // open/project — user shelf picks stick after that).
  useEffect(() => {
    // Wait for the interests too, and for this project's books: landing
    // before either arrived always picked All.
    if (
      !open ||
      !booksLoaded ||
      booksLoadedFor !== projectId ||
      loadedCraftbookSequence.current !== craftbookLoadSequence.current ||
      railInitialized
    )
      return;
    if (!interests.loaded) return;
    setRailInitialized(true);
    const hasFeatured =
      creationMode === 'one-time'
        ? suggestedIds.size > 0
        : books.some((book) =>
            creationMode === 'scheduled'
              ? book.manifest.runModes?.scheduled
              : book.manifest.runModes?.nightShift,
          );
    // Inside a project with its own recommendations, those still win.
    const projectShelf = Boolean(projectId) && projectId !== 'default' && suggestedIds.size > 0;
    if (creationMode === 'one-time' && forYouBooks.length > 0 && !projectShelf) {
      setActiveRail('for-you');
    } else if (creationMode === 'one-time' && starterIds.length) setActiveRail('starters');
    else if (hasFeatured) setActiveRail('recommended');
  }, [
    open,
    booksLoaded,
    booksLoadedFor,
    railInitialized,
    suggestedIds,
    creationMode,
    books,
    starterIds,
    forYouBooks,
    projectId,
    interests.loaded,
  ]);

  const selectedBook = selectedBookId
    ? (books.find((b) => b.manifest.id === selectedBookId) ?? null)
    : null;
  const starterSelected = !!selectedBook && starterIds.includes(selectedBook.manifest.id);
  const mainKey = selectedBook ? mainContentParamKey(selectedBook.manifest.paramSchema) : null;
  const needsBrief = !!selectedBook && (starterSelected || mainKey !== null);
  const briefValue = mainKey ? String(params[mainKey] ?? '') : description;
  const outputSummary = selectedBook
    ? planOutputSummary(selectedBook.manifest, { starter: starterSelected })
    : null;
  const durationMs = selectedBook ? durationEstimates[selectedBook.manifest.id] : undefined;
  useEffect(() => {
    if (open && step === 'configure' && selectedBookId && booksLoaded) briefInput.current?.focus();
  }, [open, step, selectedBookId, booksLoaded]);

  // A scheduled host performs no work itself — its craftbook resolves per
  // tick, so there is nothing to pre-flight here.
  const resolvesPullAtLaunch =
    creationMode !== 'scheduled' &&
    (selectedBook?.manifest.connectors ?? []).some(
      (need) => need.typeId === 'github-pulls' && !need.optional,
    );
  const explicitPullNumber = String((params as { number?: unknown }).number ?? '').trim();

  const projectHasGitHub = !!projects.find((p) => p.id === projectId)?.github;
  useEffect(() => {
    const sequence = ++pullHintSequence.current;
    setPullHint(null);
    if (!runtimeCapabilities().git || !open || !resolvesPullAtLaunch || !projectId) return;
    // The pull list answers 400 for a project with no GitHub link; say so
    // instead of probing.
    if (!projectHasGitHub) {
      setPullHint(
        'This recipe reads GitHub pull requests, and this project is not linked to a GitHub repository.',
      );
      return;
    }
    void (async () => {
      try {
        const [status, openPulls] = await Promise.all([
          api.getProjectGitStatus(projectId),
          api.listProjectGitHubPulls(projectId),
        ]);
        if (sequence !== pullHintSequence.current) return;
        // Same ranking the daemon's launch prep uses, so the warning and
        // the outcome cannot disagree.
        const { matchingCount } = prioritizePullsForCurrentBranch(
          openPulls.pulls ?? [],
          status.branch,
        );
        if (matchingCount > 0) return;
        setPullHint(
          status.branch
            ? `No open pull request for branch "${status.branch}" — enter a pull request number above, or switch branches first.`
            : 'This checkout is not on a branch — enter a pull request number above.',
        );
      } catch {
        // Best-effort: a failed probe just leaves the launch to report the
        // real reason itself.
      }
    })();
  }, [open, resolvesPullAtLaunch, projectId, projectHasGitHub]);

  const selectGeneral = useCallback(() => {
    setSelectedBookId(null);
    setGeneralChosen(true);
    setParams({});
    setError('');
    setStep('configure');
    if (!titleTouched) setTitle('');
  }, [titleTouched]);

  /** Back to the catalog. The selection survives, so the card is still lit. */
  const backToPicker = useCallback(() => {
    setStep('pick');
    setError('');
  }, []);

  /**
   * A different project means a different shelf: re-fetch applicability +
   * suggestions and drop any selection that may no longer apply. Lives on
   * the picker step, because it decides what the gallery even holds.
   */
  const changeProject = useCallback((next: string) => {
    discardStagedInputs(stagedRef.current.projectId, stagedRef.current.inputValues);
    setProjectId(next);
    setSelectedBookId(null);
    setGeneralChosen(false);
    setParams({});
    setInputValues({});
    setActiveRail('all');
    setRailInitialized(false);
    setError('');
  }, []);

  const selectBook = useCallback(
    (b: BookItem) => {
      // Re-selecting the same book (back to the gallery and in again) keeps
      // its picks; a different book's inputs mean different files.
      if (selectedBookId !== b.manifest.id) {
        discardStagedInputs(stagedRef.current.projectId, stagedRef.current.inputValues);
        setInputValues({});
      }
      setSelectedBookId(b.manifest.id);
      setGeneralChosen(false);
      setParams(seedParamDefaults(b.manifest.paramSchema));
      setDescription('');
      submissionKey.current = `craftbook-root-v1:${(crypto.randomUUID() + crypto.randomUUID()).replaceAll('-', '')}`;
      setError('');
      setStep('configure');
      if (!titleTouched) setTitle(b.manifest.name);
      if (!assigneeTouched) {
        const d = b.manifest.defaultAssignee;
        if (d?.kind === 'gezel' && gezels.some((g) => g.id === d.gezelId)) {
          setAssigneeSel(d.gezelId);
        } else setAssigneeSel('');
      }
    },
    [titleTouched, assigneeTouched, gezels, selectedBookId],
  );

  // An explicit pick wins. Plans otherwise let the service resolve their
  // crew; only a blank task falls back to the roster's first gezel.
  const resolvedAssigneeSel =
    assigneeSel || (selectedBook ? AUTO_ASSIGNEE : (gezels[0]?.id ?? '__user'));
  const assignee: TaskAssignee | null =
    resolvedAssigneeSel === AUTO_ASSIGNEE
      ? null
      : resolvedAssigneeSel === '__user'
        ? { kind: 'user' }
        : { kind: 'gezel', gezelId: resolvedAssigneeSel };

  const processing = useProcessing(
    assignee?.kind === 'gezel' ? gezels.find((g) => g.id === assignee.gezelId) : undefined,
  );
  const holdDraft = Boolean(processing.blocked && creationMode === 'one-time' && !composeMode);
  const needsReviews =
    selectedBookId === 'review-reply-batch' &&
    projects.find((p) => p.id === projectId)?.projectType?.id !== 'customer-voice';
  const lenses = useMemo(() => taskLensesFor(books), [books]);
  const normalizedQuery = query.trim().toLowerCase();
  const searching = normalizedQuery.length > 0;

  const suggestedBooks = useMemo(() => {
    if (creationMode === 'one-time') {
      return books.filter((b) => suggestedIds.has(b.manifest.id));
    }
    const key = creationMode === 'scheduled' ? 'scheduled' : 'nightShift';
    return books
      .filter((b) => b.manifest.runModes?.[key])
      .sort((a, b) => {
        const aRecommended = a.manifest.runModes?.[key] === 'recommended' ? 1 : 0;
        const bRecommended = b.manifest.runModes?.[key] === 'recommended' ? 1 : 0;
        return bRecommended - aRecommended || a.manifest.name.localeCompare(b.manifest.name);
      });
  }, [books, suggestedIds, creationMode]);
  const isRecommended = useCallback(
    (book: BookItem) => {
      if (creationMode === 'one-time') return suggestedIds.has(book.manifest.id);
      const key = creationMode === 'scheduled' ? 'scheduled' : 'nightShift';
      return book.manifest.runModes?.[key] === 'recommended';
    },
    [creationMode, suggestedIds],
  );
  const filteredBooks = useMemo(() => {
    if (!searching) return books;
    return books
      .filter((b) =>
        `${b.manifest.id} ${b.manifest.name} ${b.manifest.description} ${(b.manifest.tags ?? []).join(' ')}`
          .toLowerCase()
          .includes(normalizedQuery),
      )
      .sort((a, b) => {
        const aRecommended =
          suggestedIds.has(a.manifest.id) || a.manifest.tags?.includes('recommended') ? 1 : 0;
        const bRecommended =
          suggestedIds.has(b.manifest.id) || b.manifest.tags?.includes('recommended') ? 1 : 0;
        return (
          bRecommended - aRecommended ||
          craftbookSearchRank(a, normalizedQuery) - craftbookSearchRank(b, normalizedQuery) ||
          a.manifest.name.localeCompare(b.manifest.name)
        );
      });
  }, [books, searching, normalizedQuery, suggestedIds]);
  const generalMatches =
    !searching ||
    `${modeCopy.generalLabel} ${modeCopy.generalDescription} blank fresh`
      .toLowerCase()
      .includes(normalizedQuery);

  // The gallery body under the current rail selection (search overrides).
  const gallerySections = useMemo(() => {
    if (searching) {
      return [
        {
          id: 'search',
          title: 'Plans',
          tagline: `matching "${query.trim()}"`,
          books: filteredBooks,
        },
      ];
    }
    if (activeRail === 'for-you' && forYouBooks.length > 0)
      return [
        {
          id: 'for-you',
          title: 'For you',
          tagline: 'From what you said you use gezel for',
          books: forYouBooks,
        },
      ];
    if (activeRail === 'starters')
      return [
        {
          id: 'starters',
          title: 'Start here',
          tagline: 'A few details are all you need',
          books: books.filter((book) => starterIds.includes(book.manifest.id)),
        },
      ];
    if (activeRail === 'recommended' && suggestedBooks.length > 0) {
      return [
        {
          id: 'recommended',
          title:
            creationMode === 'one-time' && projectType
              ? `Recommended for ${projectType.label}`
              : modeCopy.featuredTitle,
          tagline: modeCopy.featuredTagline,
          books: suggestedBooks,
        },
      ];
    }
    const lens = lenses.find((l) => l.id === activeRail);
    if (lens) {
      return [
        {
          id: lens.id,
          title: lens.label,
          tagline: lens.tagline,
          books: books.filter((b) => lens.bookIds.has(b.manifest.id)),
        },
      ];
    }
    return [{ id: 'all', title: 'All plans', tagline: undefined, books }];
  }, [
    searching,
    query,
    filteredBooks,
    activeRail,
    suggestedBooks,
    forYouBooks,
    projectType,
    lenses,
    books,
    creationMode,
    modeCopy,
    starterIds,
  ]);

  const selectedNeeds: CraftbookToolsetNeed[] = selectedBook
    ? (missingToolsets[selectedBook.manifest.id] ?? [])
    : [];

  const handleSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (busy || submitting.current) return;
      const tonight = submitTonight.current;
      submitTonight.current = false;
      // Enter in the picker's search box submits the form implicitly; the
      // task is not configured yet, so nothing may be created from there.
      if (step !== 'configure') return;
      if (
        selectedBookId &&
        (!booksLoaded || loadedCraftbookSequence.current !== craftbookLoadSequence.current)
      )
        return;
      setError('');
      if (!projectId) {
        setError('Pick a project.');
        return;
      }
      const cronExpr = cron.trim();
      if (creationMode === 'scheduled' && !cronExpr) {
        setError('Enter a schedule.');
        return;
      }

      // CRAFTBOOK: resolved from the catalog; embedded at create time.
      if (selectedBook) {
        const m = selectedBook.manifest;
        if (needsReviews) {
          setError(
            'This plan needs a Customer Voice project with saved reviews. Choose Draft a reply to paste a review.',
          );
          return;
        }
        if ((missingToolsets[m.id]?.length ?? 0) > 0) {
          setError('This plan needs its toolsets installed first — see the setup list.');
          return;
        }
        const inputParams = craftbookInputParams(m.paramSchema);
        if (inputParams.some((input) => inputValues[input.key]?.busy)) {
          setError('Wait for the files to finish uploading.');
          return;
        }
        const missingInput = inputParams.find(
          (input) => input.required && !inputValues[input.key]?.source,
        );
        if (missingInput) {
          setError(`Choose the ${missingInput.title.toLowerCase()} this plan works on.`);
          return;
        }
        // In compose mode the chat message is the brief, and the brief is the
        // book's main content: it is never a field here and never missing.
        const briefKey = launchMode === 'compose' ? mainContentParamKey(m.paramSchema) : null;
        const briefFills = briefKey ? [briefKey] : [];
        if (
          !composeMode &&
          needsBrief &&
          !briefValue.trim() &&
          !inputParams.some((input) => inputValues[input.key]?.source) &&
          !String(params.content ?? '').trim()
        ) {
          setError('Add a topic or a short description to start this plan.');
          return;
        }
        const schema = planLaunchFormSchema(m, briefFills) as SquisqAnnotatedSchema | undefined;
        const required = Array.isArray(schema?.required) ? (schema.required as string[]) : [];
        const missingKey = required.find((k) => {
          const v = params[k];
          return v === undefined || v === null || v === '';
        });
        if (missingKey) {
          setError(`"${missingKey}" is required.`);
          return;
        }
        const unmet = unmetParamAlternatives(m.paramSchema, params, [
          ...briefFills,
          ...inputParams.filter((input) => inputValues[input.key]?.source).map((i) => i.key),
        ]);
        if (unmet) {
          setError(paramAlternativesMessage(m.paramSchema, unmet));
          return;
        }
        // Compose mode stops here: the configuration goes to the composer's
        // strip and the task is created when the message is sent.
        if (launchMode === 'compose') {
          handedOffRef.current = true;
          onUseInChat?.(
            taskLaunchFromDialog({
              manifest: m,
              item: selectedBook.item,
              params: briefKey
                ? Object.fromEntries(Object.entries(params).filter(([key]) => key !== briefKey))
                : params,
              inputValues,
              title,
              assignee,
              origin: 'user',
            }),
          );
          onClose();
          return;
        }
        const composed = composeCraftbookLaunch({
          message: briefValue,
          craftbookName: m.name,
          paramSchema: m.paramSchema,
          params: stringifyParamValues(params),
        });
        const stringified = composed.params;
        const launchTitle = titleTouched
          ? title.trim() || planDisplayName(m)
          : briefValue.trim().slice(0, 100) || planDisplayName(m);
        const inputSources: Record<string, TaskInputSource> = {};
        const inputLabels: Record<string, string> = {};
        for (const input of inputParams) {
          const value = inputValues[input.key];
          if (!value?.source) continue;
          inputSources[input.key] = value.source;
          inputLabels[input.key] =
            value.fileCount !== undefined
              ? `${value.label ?? input.key} (${value.fileCount} file${value.fileCount === 1 ? '' : 's'})`
              : (value.label ?? input.key);
        }
        // A schedule re-runs from the project each tick, so its spawned book
        // gets the workspace path as the plain string every launcher accepts.
        const scheduledInputParams = Object.fromEntries(
          Object.entries(inputSources).flatMap(([key, source]) =>
            source.from === 'workspace' ? [[key, source.path]] : [],
          ),
        );
        const fingerprint = JSON.stringify([
          projectId,
          m.id,
          selectedBook.item.sourceId,
          stringified,
          inputSources,
          assignee,
          launchTitle,
          composed.description,
          creationMode,
          tonight,
        ]);
        if (submissionFingerprint.current !== fingerprint) {
          submissionFingerprint.current = fingerprint;
          submissionKey.current = `craftbook-root-v1:${(crypto.randomUUID() + crypto.randomUUID()).replaceAll('-', '')}`;
        }
        submitting.current = true;
        setBusy(true);
        try {
          if (m.id === 'review-reply-batch') {
            const log = await api
              .readProjectWorkspaceFile(projectId, 'feedback.json')
              .catch(() => null);
            if (!hasPendingReview(log?.content)) {
              setError(missingReviewMessage);
              return;
            }
          }
          if (
            !holdDraft &&
            !(await processing.authorize(
              `run ${planDisplayName(m)}`,
              [
                'Your brief, plan inputs and project context. Steps can read permitted files and share their results.',
                ...Object.values(inputLabels),
              ].join(' '),
            ))
          )
            return;
          const created =
            creationMode === 'scheduled'
              ? await api.createTask(projectId, {
                  title: launchTitle,
                  description: `Recurring scheduled task. ${composeCraftbookDescription(m, { ...stringified, ...inputLabels })} Each scheduled run creates a fresh task from this recipe.`,
                  steps: [
                    {
                      name: 'Wait for schedule',
                      prompt:
                        'This host holds a recurring schedule. It does not perform the work itself; each tick creates a fresh child task.',
                    },
                  ],
                  spawnsCraftbookId: m.id,
                  ...(selectedBook.item.sourceId
                    ? { spawnsCraftbookSourceId: selectedBook.item.sourceId }
                    : {}),
                  ...(assignee ? { assignee } : {}),
                  cron: { expression: cronExpr, overlap: cronOverlap },
                  ...(Object.keys(stringified).length + Object.keys(scheduledInputParams).length > 0
                    ? { spawnsCraftbookParams: { ...stringified, ...scheduledInputParams } }
                    : {}),
                })
              : await api.createTask(projectId, {
                  title: launchTitle,
                  description: briefValue.trim()
                    ? composed.description
                    : composeCraftbookDescription(m, { ...stringified, ...inputLabels }),
                  craftbookInvocationKey: submissionKey.current,
                  ...(Object.keys(inputSources).length > 0 ? { inputs: inputSources } : {}),
                  craftbookId: m.id,
                  ...(selectedBook.item.sourceId
                    ? { craftbookSourceId: selectedBook.item.sourceId }
                    : {}),
                  ...(assignee ? { assignee } : {}),
                  ...(holdDraft
                    ? { status: 'draft' as const }
                    : creationMode === 'one-time' && !tonight
                      ? { dispatchEntry: true }
                      : { nightShift: { enabled: true }, dispatchEntry: true }),
                  ...(Object.keys(stringified).length > 0 ? { craftbookParams: stringified } : {}),
                });
          // Stamp invocation params as an entry-step note (best-effort),
          // mirroring the terminal launcher, so the gezel reads them via
          // `read_task_notes` when the task fires.
          if (
            creationMode !== 'scheduled' &&
            Object.keys(stringified).length > 0 &&
            created.activeStepId
          ) {
            const lines = ['# Invocation parameters', ''];
            for (const [k, v] of Object.entries(stringified)) lines.push(`- **${k}**: ${v}`);
            await api
              .appendTaskNote(created.projectId, created.num, {
                text: lines.join('\n'),
                stepId: created.activeStepId,
              })
              .catch(() => {});
          }
          handedOffRef.current = true;
          await onCreated?.(created);
          onClose();
        } catch (err) {
          setError(apiErrorMessage(err));
        } finally {
          submitting.current = false;
          setBusy(false);
        }
        return;
      }

      // GENERAL: inline steps baked into an ad-hoc embedded craftbook.
      const t = title.trim();
      if (!t) {
        setError('Title is required.');
        return;
      }
      if (description.trim().length < 40) {
        setError(
          "Description must be at least 40 characters — the job-to-be-done from the user's perspective. What does success look like?",
        );
        return;
      }
      if (creationMode === 'scheduled') {
        try {
          if (
            !(await processing.authorize(
              'schedule this task',
              'The brief, saved inputs and permitted project files on each scheduled run.',
            ))
          )
            return;
        } catch (err) {
          setError(apiErrorMessage(err));
          return;
        }
      }
      const steps: NewCraftbookStep[] = stepNames
        .split(/\n|,/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((name) => ({ name }));
      if (steps.length === 0) steps.push({ name: 'Main' });
      setBusy(true);
      try {
        const created =
          creationMode === 'scheduled'
            ? await api.createTask(projectId, {
                title: t,
                description: description.trim(),
                steps: [
                  {
                    name: 'Wait for schedule',
                    prompt:
                      'This host holds a recurring schedule. It does not perform the work itself; each tick creates a fresh child task.',
                  },
                ],
                spawnsSteps: steps,
                ...(assignee ? { assignee } : {}),
                cron: { expression: cronExpr, overlap: cronOverlap },
              })
            : await api.createTask(projectId, {
                title: t,
                description: description.trim(),
                steps,
                ...(assignee ? { assignee } : {}),
                ...(creationMode === 'one-time'
                  ? { status: 'draft' as const }
                  : { nightShift: { enabled: true }, dispatchEntry: true }),
              });
        await onCreated?.(created);
        onClose();
      } catch (err) {
        setError(apiErrorMessage(err));
      } finally {
        setBusy(false);
      }
    },
    [
      busy,
      holdDraft,
      processing,
      needsReviews,
      step,
      creationMode,
      launchMode,
      projectId,
      selectedBookId,
      booksLoaded,
      selectedBook,
      missingToolsets,
      params,
      inputValues,
      title,
      assignee,
      description,
      stepNames,
      cron,
      cronOverlap,
      onCreated,
      needsBrief,
      briefValue,
      composeMode,
      titleTouched,
      onUseInChat,
      onClose,
    ],
  );

  // Inputs render as source pickers of their own, params the daemon or
  // another screen fills are never asked, and in compose mode the brief box
  // stands in for the book's main content param. The generic form gets the
  // rest of the schema, and disappears when nothing is left to ask.
  const selectedInputs = selectedBook
    ? craftbookInputParams(selectedBook.manifest.paramSchema)
    : [];
  const composeBriefKey =
    (composeMode || needsBrief) && selectedBook
      ? mainContentParamKey(selectedBook.manifest.paramSchema)
      : null;
  const nonInputParamSchema = selectedBook
    ? planLaunchFormSchema(selectedBook.manifest, composeBriefKey ? [composeBriefKey] : [])
    : undefined;
  const selectedSchema =
    selectedBook &&
    craftbookHasParams({ ...selectedBook.manifest, paramSchema: nonInputParamSchema })
      ? (nonInputParamSchema as SquisqAnnotatedSchema)
      : null;
  const requiredKeys = new Set((selectedSchema?.required ?? []) as string[]);
  const requiredSchema = splitPlanSchema(selectedSchema, (key) => requiredKeys.has(key));
  const optionalSchema = splitPlanSchema(selectedSchema, (key) => !requiredKeys.has(key));
  const inputBusy = selectedInputs.some((input) => inputValues[input.key]?.busy);
  // A restored selection whose book the listing has not delivered yet. The
  // configure pane must not flash the blank-task form in the meantime.
  const pendingBook = Boolean(selectedBookId && (!selectedBook || !booksLoaded));
  const createDisabled =
    busy ||
    needsReviews ||
    inputBusy ||
    pendingBook ||
    (selectedBook !== null && selectedNeeds.length > 0);
  // A host that cannot run work in the background (a phone) refuses Night
  // Shift tasks outright, so Tonight would only lead to an error there.
  const offerTonight =
    !composeMode &&
    selectedBook !== null &&
    creationMode === 'one-time' &&
    nightShiftOn &&
    runtimeCapabilities().background;
  const compactLaunch =
    quickLaunch ||
    Boolean(
      selectedBook &&
        !needsBrief &&
        !requiredSchema &&
        !selectedInputs.some((input) => input.required),
    );

  const renderParams = (schema: SquisqAnnotatedSchema) => (
    <GezelJsonEditor
      schema={schema}
      value={Object.fromEntries(
        Object.entries(params).filter(([key]) => key in (schema.properties ?? {})),
      )}
      onChange={(next) => {
        setParams((prev) => ({
          ...Object.fromEntries(
            Object.entries(prev).filter(([key]) => !(key in (schema.properties ?? {}))),
          ),
          ...((next ?? {}) as Record<string, unknown>),
        }));
        setError('');
      }}
      density="comfortable"
    />
  );
  const inputValueFor = (key: string): CraftbookInputValue => {
    const value = inputValues[key] ?? EMPTY_INPUT_VALUE;
    return value.source?.from === 'sample' && selectedBook
      ? {
          ...value,
          label: sampleInputLabel(selectedBook.manifest, value.source.sampleId, value.label),
        }
      : value;
  };
  const renderInput = (input: ReturnType<typeof craftbookInputParams>[number]) =>
    selectedBook && (
      <CraftbookInputField
        key={`${projectId}:${selectedBook.manifest.id}:${input.key}`}
        projectId={projectId}
        craftbookId={selectedBook.manifest.id}
        input={input}
        allowUpload={creationMode !== 'scheduled'}
        samples={(selectedBook.manifest.samples ?? []).filter((s) => s.param === input.key)}
        value={inputValueFor(input.key)}
        onChange={(next) => {
          setInputValues((prev) => ({ ...prev, [input.key]: next }));
          setError('');
        }}
      />
    );

  const heroEyebrow = selectedBook
    ? `Plan${
        isRecommended(selectedBook)
          ? creationMode === 'night-shift'
            ? ' · recommended for Night Shift'
            : creationMode === 'scheduled'
              ? ' · recommended for schedules'
              : ' · recommended'
          : ''
      }`
    : creationMode === 'one-time'
      ? 'Blank task'
      : creationMode === 'scheduled'
        ? 'Blank schedule'
        : 'Blank Night Shift task';
  const projectName = projects.find((p) => p.id === projectId)?.name ?? '';

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content
          className={`gz-npd gz-ntd gz-npd-step-${step}${compactLaunch ? ' gz-ntd-quick' : ''}`}
        >
          {processing.dialog}
          <form onSubmit={handleSubmit} style={{ display: 'contents' }}>
            {step === 'pick' ? (
              <>
                <header className="gz-npd-header">
                  <div className="gz-npd-header-copy">
                    <Dialog.Title asChild>
                      <h3>{composeMode ? 'Task for this message' : modeCopy.title}</h3>
                    </Dialog.Title>
                    <p className="gz-npd-header-sub">
                      {composeMode ? 'Attach a plan to your message.' : modeCopy.subtitle}
                    </p>
                  </div>
                  <div className="gz-ntd-header-controls">
                    {!projectLocked && (
                      <label className="gz-ntd-header-project">
                        <span>Project</span>
                        <Select.Root value={projectId} onValueChange={changeProject}>
                          <Select.Trigger>
                            <Select.Value />
                          </Select.Trigger>
                          <Select.Content>
                            {projects.map((p) => (
                              <Select.Item key={p.id} value={p.id}>
                                {p.name}
                              </Select.Item>
                            ))}
                          </Select.Content>
                        </Select.Root>
                      </label>
                    )}
                    <GallerySearch
                      label="Search plans"
                      placeholder="Search plans…"
                      value={query}
                      onChange={setQuery}
                    />
                  </div>
                </header>
                <div className="gz-npd-body">
                  <nav className="gz-npd-rail" aria-label="Plan shelves">
                    {forYouBooks.length > 0 && (
                      <button
                        type="button"
                        className={`gz-npd-rail-item${!searching && activeRail === 'for-you' ? ' active' : ''}`}
                        onClick={() => setActiveRail('for-you')}
                      >
                        <ProjectGlyph glyph="heart" size={16} />
                        <span className="gz-npd-rail-label">For you</span>
                        <span className="gz-npd-rail-count">{forYouBooks.length}</span>
                      </button>
                    )}
                    {starterIds.length > 0 && creationMode === 'one-time' && (
                      <button
                        type="button"
                        className={`gz-npd-rail-item${!searching && activeRail === 'starters' ? ' active' : ''}`}
                        onClick={() => setActiveRail('starters')}
                      >
                        <ProjectGlyph glyph="sprout" size={16} />
                        <span className="gz-npd-rail-label">Start here</span>
                        <span className="gz-npd-rail-count">{starterIds.length}</span>
                      </button>
                    )}
                    {suggestedBooks.length > 0 && (
                      <button
                        type="button"
                        className={`gz-npd-rail-item${!searching && activeRail === 'recommended' ? ' active' : ''}`}
                        onClick={() => setActiveRail('recommended')}
                      >
                        <ProjectGlyph glyph="frame" size={16} />
                        <span className="gz-npd-rail-label">{modeCopy.featuredLabel}</span>
                        <span className="gz-npd-rail-count">{suggestedBooks.length}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className={`gz-npd-rail-item${!searching && activeRail === 'all' ? ' active' : ''}`}
                      onClick={() => setActiveRail('all')}
                    >
                      <ProjectGlyph glyph="sheet" size={16} />
                      <span className="gz-npd-rail-label">All plans</span>
                      <span className="gz-npd-rail-count">{books.length}</span>
                    </button>
                    {lenses.map((lens, index) => {
                      const groupLabel =
                        lenses[index - 1]?.family === lens.family
                          ? null
                          : taskLensGroupLabel(lens.family);
                      return (
                        <Fragment key={lens.id}>
                          {groupLabel && <span className="gz-npd-rail-group">{groupLabel}</span>}
                          <button
                            type="button"
                            className={`gz-npd-rail-item${!searching && activeRail === lens.id ? ' active' : ''}`}
                            onClick={() => setActiveRail(lens.id)}
                          >
                            <ProjectGlyph glyph={lens.glyph} size={16} />
                            <span className="gz-npd-rail-label">{lens.label}</span>
                            <span className="gz-npd-rail-count">{lens.bookIds.size}</span>
                          </button>
                        </Fragment>
                      );
                    })}
                  </nav>
                  <div className="gz-npd-gallery" role="radiogroup" aria-label="Task type">
                    {!composeMode && creationMode === 'one-time' && (
                      <EverydayJobs
                        projectId={projectId}
                        query={query}
                        onCreated={(task) => {
                          void onCreated?.(task);
                          onClose();
                        }}
                      />
                    )}
                    {generalMatches && !composeMode && (
                      <section className="gz-npd-section">
                        <div className="gz-npd-section-head">
                          <span className="gz-npd-section-title">Start fresh</span>
                        </div>
                        <div className="gz-npd-grid">
                          <GalleryCard
                            label={modeCopy.generalLabel}
                            description={modeCopy.generalDescription}
                            glyph={GENERAL_TASK_CARD.glyph}
                            index={0}
                            active={generalChosen}
                            onSelect={selectGeneral}
                          />
                        </div>
                      </section>
                    )}
                    {gallerySections.map((section) => (
                      <section key={section.id} className="gz-npd-section">
                        <div className="gz-npd-section-head">
                          <span className="gz-npd-section-title">{section.title}</span>
                          {section.tagline && (
                            <span className="gz-npd-section-tagline">{section.tagline}</span>
                          )}
                        </div>
                        {section.books.length > 0 ? (
                          <div className="gz-npd-grid">
                            {section.books.map((b, index) => (
                              <GalleryCard
                                key={b.manifest.id}
                                label={planDisplayName(b.manifest)}
                                description={planCardDescription(
                                  b,
                                  starterIds.includes(b.manifest.id),
                                )}
                                glyph={craftbookGlyph(b.manifest)}
                                {...(b.item.iconSvg ? { iconSvg: b.item.iconSvg } : {})}
                                {...(b.item.logoUrl ? { logoUrl: b.item.logoUrl } : {})}
                                ground={catalogGroundFor(b.manifest)}
                                suggested={isRecommended(b)}
                                {...(b.item.unavailableReason
                                  ? { disabledReason: b.item.unavailableReason }
                                  : {})}
                                index={index + 1}
                                active={b.manifest.id === selectedBookId}
                                onSelect={() => selectBook(b)}
                              />
                            ))}
                          </div>
                        ) : (
                          <p className="gz-npd-empty">
                            {booksLoaded
                              ? searching
                                ? 'No plans match your search.'
                                : 'No plans here yet.'
                              : null}
                          </p>
                        )}
                        {section.id === 'recommended' && books.length > suggestedBooks.length && (
                          <button
                            type="button"
                            className="gz-ntd-show-all"
                            onClick={() => setActiveRail('all')}
                          >
                            Browse all {books.length} plans
                          </button>
                        )}
                      </section>
                    ))}
                  </div>
                </div>
                <div className="gz-npd-pane-footer">
                  {error && <p role="alert">{error}</p>}
                  <Dialog.Actions>
                    <button type="button" onClick={onClose}>
                      Cancel
                    </button>
                  </Dialog.Actions>
                </div>
              </>
            ) : (
              <>
                <header className="gz-npd-header gz-npd-detail-header">
                  <button type="button" className="gz-npd-back" onClick={backToPicker}>
                    <span aria-hidden="true">‹</span>
                    {selectedBook ? 'Plans' : 'Back'}
                  </button>
                  <div className="gz-npd-detail-id">
                    <span className="gz-npd-detail-art" aria-hidden="true">
                      {selectedBook ? (
                        <CatalogArtwork
                          {...(selectedBook.item.iconSvg
                            ? { iconSvg: selectedBook.item.iconSvg }
                            : {})}
                          {...(selectedBook.item.logoUrl
                            ? { logoUrl: selectedBook.item.logoUrl }
                            : {})}
                          ground={catalogGroundFor(selectedBook.manifest)}
                          svgClassName="gz-npd-hero-art-svg"
                          fallback={
                            <ProjectGlyph glyph={craftbookGlyph(selectedBook.manifest)} size={26} />
                          }
                        />
                      ) : (
                        <ProjectGlyph glyph={GENERAL_TASK_CARD.glyph} size={26} />
                      )}
                    </span>
                    <div className="gz-npd-header-copy">
                      <p className="gz-npd-hero-eyebrow">{heroEyebrow}</p>
                      <Dialog.Title asChild>
                        <h3 className="gz-npd-hero-name">
                          {selectedBook
                            ? planDisplayName(selectedBook.manifest)
                            : pendingBook
                              ? 'New task'
                              : modeCopy.generalLabel}
                        </h3>
                      </Dialog.Title>
                    </div>
                  </div>
                  {!projectLocked && projectName && (
                    <p className="gz-ntd-detail-project">
                      in <strong>{projectName}</strong>
                    </p>
                  )}
                </header>
                <div
                  className="gz-npd-detail"
                  data-blank={selectedBook || pendingBook ? undefined : 'true'}
                  key={selectedBookId ?? '__general'}
                >
                  {selectedBook && (
                    <div className="gz-npd-brief">
                      {!starterSelected && (
                        <p className="gz-npd-brief-lede">{selectedBook.manifest.description}</p>
                      )}
                      {selectedBook.manifest.basedOn && (
                        <p className="gz-ntd-based-on">
                          Based on{' '}
                          <a
                            href={selectedBook.manifest.basedOn.url}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {selectedBook.manifest.basedOn.name}
                          </a>
                        </p>
                      )}
                      {outputSummary && (
                        <p>
                          <strong>You’ll get:</strong> {outputSummary}
                        </p>
                      )}
                      {durationMs !== undefined && (
                        <p className="muted">Usually about {spanWords(durationMs)} here</p>
                      )}
                      {!compactLaunch && (
                        <div className="gz-ntd-steps">
                          <p className="gz-npd-give-eyebrow">
                            {selectedBook.manifest.steps.length} step
                            {selectedBook.manifest.steps.length === 1 ? '' : 's'}
                          </p>
                          <ol className="gz-ntd-steps-list">
                            {selectedBook.manifest.steps.map((s) => (
                              <li key={s.id}>
                                <span className="gz-ntd-step-head">
                                  <span className="gz-ntd-step-name">{s.name}</span>
                                </span>
                                {s.description && (
                                  <span className="gz-ntd-step-note">
                                    {craftbookDescription(
                                      s.description,
                                      selectedBook.manifest.paramSchema,
                                    )}
                                  </span>
                                )}
                              </li>
                            ))}
                          </ol>
                        </div>
                      )}
                    </div>
                  )}
                  <div className="gz-npd-setup" hidden={pendingBook}>
                    {!selectedBook && !pendingBook && (
                      <p className="gz-npd-brief-lede">{modeCopy.generalDescription}</p>
                    )}
                    {needsReviews && (
                      <>
                        <p>
                          For saved reviews, open a Customer Voice project. For one review, paste it
                          into a draft.
                        </p>
                        <EverydayJobs
                          projectId={projectId}
                          query="reply"
                          limit={1}
                          onCreated={(task) => {
                            void onCreated?.(task);
                            onClose();
                          }}
                        />
                      </>
                    )}
                    <div className="gz-npd-pane-form">
                      {composeMode && selectedBook ? (
                        <div className="gz-ntd-brief-from-message">
                          <p className="gz-npd-give-eyebrow">Brief · your chat message</p>
                          {onComposerTextChange ? (
                            <MarkdownField
                              accessibleName="Brief · your chat message"
                              value={composerText ?? ''}
                              placeholder="What should this be about?"
                              minHeight="96px"
                              maxHeight="30vh"
                              showViewTabs={false}
                              onChange={onComposerTextChange}
                              onCommit={onComposerTextChange}
                            />
                          ) : (
                            <p>{composerText?.trim() || 'Write the brief in the chat box.'}</p>
                          )}
                        </div>
                      ) : selectedBook && needsBrief ? (
                        <label>
                          {planBriefLabel(selectedBook.manifest)}
                          <textarea
                            ref={briefInput}
                            value={briefValue}
                            rows={3}
                            placeholder="A topic, an idea, or a short description"
                            onChange={(event) => {
                              const value = event.target.value;
                              if (mainKey) setParams((prev) => ({ ...prev, [mainKey]: value }));
                              else setDescription(value);
                              setError('');
                            }}
                          />
                        </label>
                      ) : null}
                      {selectedNeeds.length > 0 && selectedBook && (
                        <div className="gz-ntd-needs">
                          <p className="gz-npd-give-eyebrow">Needs setup</p>
                          <CraftbookToolsetSetup
                            missing={selectedNeeds}
                            paramSchema={selectedBook.manifest.paramSchema}
                            onAllInstalled={() => void loadCraftbooks()}
                            onCancel={backToPicker}
                          />
                        </div>
                      )}
                      {selectedBook && selectedNeeds.length === 0 && (
                        <>
                          {selectedInputs
                            .filter((input) => input.required)
                            .map((input) => renderInput(input))}
                          {requiredSchema && renderParams(requiredSchema)}
                        </>
                      )}
                      {!selectedBook && (
                        <>
                          <label>
                            Title
                            <input
                              value={title}
                              onChange={(event) => {
                                setTitle(event.target.value);
                                setTitleTouched(true);
                              }}
                              placeholder="e.g. Ship the landing page"
                            />
                          </label>
                          <label>
                            Description <span className="muted">· a sentence or two</span>
                            <textarea
                              value={description}
                              onChange={(event) => setDescription(event.target.value)}
                              rows={4}
                              placeholder="What's the problem? What does success look like for the user?"
                            />
                          </label>
                          <label>
                            Steps <span className="muted">(one per line)</span>
                            <textarea
                              value={stepNames}
                              onChange={(event) => setStepNames(event.target.value)}
                              rows={4}
                            />
                          </label>
                        </>
                      )}
                      <details className="gz-ntd-more" open={selectedBook ? undefined : true}>
                        <summary>More options</summary>
                        {selectedBook && (
                          <>
                            <label>
                              Title
                              <input
                                value={titleTouched ? title : ''}
                                onChange={(event) => {
                                  setTitle(event.target.value);
                                  setTitleTouched(true);
                                }}
                                placeholder={
                                  briefValue.trim().slice(0, 100) ||
                                  planDisplayName(selectedBook.manifest)
                                }
                              />
                            </label>
                            {selectedNeeds.length === 0 && (
                              <>
                                {optionalSchema && renderParams(optionalSchema)}
                                {selectedInputs
                                  .filter((input) => !input.required)
                                  .map((input) => renderInput(input))}
                              </>
                            )}
                          </>
                        )}
                        <label>
                          Assign to
                          <Select.Root
                            value={resolvedAssigneeSel}
                            onValueChange={(value) => {
                              setAssigneeSel(value);
                              setAssigneeTouched(true);
                            }}
                          >
                            <Select.Trigger>
                              <Select.Value />
                            </Select.Trigger>
                            <Select.Content>
                              {selectedBook && (
                                <Select.Item value={AUTO_ASSIGNEE}>
                                  Choose automatically
                                </Select.Item>
                              )}
                              {gezels.map((gezel) => (
                                <Select.Item key={gezel.id} value={gezel.id}>
                                  {gezel.name}
                                </Select.Item>
                              ))}
                              <Select.Item value="__user">Me</Select.Item>
                            </Select.Content>
                          </Select.Root>
                          {resolvedAssigneeSel === AUTO_ASSIGNEE && (
                            <small className="muted">Gezel chooses who takes each step.</small>
                          )}
                        </label>
                        {selectedBook && (
                          <ol className="gz-ntd-steps-list">
                            {selectedBook.manifest.steps.map((item) => (
                              <li key={item.id}>
                                {item.name}
                                {item.suggestedRole && (
                                  <span className="gz-ntd-step-role">
                                    {plainRoleTitle(item.suggestedRole)}
                                  </span>
                                )}
                              </li>
                            ))}
                          </ol>
                        )}
                      </details>
                      {creationMode === 'scheduled' && (
                        <div className="gz-ntd-schedule">
                          <p className="gz-npd-give-eyebrow">Schedule</p>
                          <label>
                            Cron expression <span className="muted">(UTC, 5-field)</span>
                            <input
                              value={cron}
                              placeholder="e.g. 0 9 * * 1 — every Monday 09:00"
                              onChange={(e) => setCron(e.target.value)}
                            />
                          </label>
                          <label>
                            Overlap policy
                            <Select.Root
                              value={cronOverlap}
                              onValueChange={(v) => setCronOverlap(v as TaskCronOverlap)}
                            >
                              <Select.Trigger>
                                <Select.Value />
                              </Select.Trigger>
                              <Select.Content>
                                <Select.Item value="skip">
                                  skip — don't spawn if a prior run is still active
                                </Select.Item>
                                <Select.Item value="queue">
                                  queue — always spawn, let the runner throttle
                                </Select.Item>
                                <Select.Item value="concurrent">
                                  concurrent — spawn unconditionally
                                </Select.Item>
                              </Select.Content>
                            </Select.Root>
                          </label>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
                {/* Every submit failure renders HERE, in the fixed footer
                    beside the button — never inside the scrolling body above,
                    where a message lands below the fold on a pane parked at
                    the top and the launch reads as a dead button. */}
                <div className="gz-npd-pane-footer gz-npd-detail-footer">
                  {error ? (
                    <p className="error small gz-npd-submit-error" role="alert">
                      {error}
                    </p>
                  ) : pullHint && !explicitPullNumber ? (
                    <p className="gz-npd-footnote gz-ntd-launch-hint">{pullHint}</p>
                  ) : (
                    <p className="gz-npd-footnote">
                      {processing.notice}
                      {holdDraft
                        ? `Save your draft, then choose “${processing.blocked}” to continue.`
                        : needsReviews
                          ? 'Saved reviews required.'
                          : composeMode
                            ? 'Nothing runs yet. It attaches to your message and starts when you send.'
                            : creationMode === 'one-time' && selectedBook
                              ? offerTonight
                                ? 'Gezel can make this now or during the next Night Shift.'
                                : 'Gezel starts on this as soon as you press Start now.'
                              : modeCopy.footnote}
                    </p>
                  )}
                  <Dialog.Actions>
                    <button type="button" onClick={onClose} disabled={busy}>
                      Cancel
                    </button>
                    {!holdDraft && offerTonight && (
                      // Not a submit key: implicit submission (Enter in any
                      // field) clicks the first one, and that must be Start
                      // now. Tonight goes through the same submit, flagged
                      // only for this one synchronous dispatch.
                      <button
                        type="button"
                        disabled={createDisabled}
                        onClick={(event) => {
                          submitTonight.current = true;
                          try {
                            event.currentTarget.form?.requestSubmit();
                          } finally {
                            submitTonight.current = false;
                          }
                        }}
                      >
                        Tonight
                      </button>
                    )}
                    <button type="submit" className="primary" disabled={createDisabled}>
                      {holdDraft
                        ? 'Save draft'
                        : composeMode
                          ? 'Use in chat'
                          : busy
                            ? creationMode === 'one-time' && selectedBook
                              ? 'Starting…'
                              : 'Creating…'
                            : creationMode === 'one-time' && selectedBook
                              ? 'Start now'
                              : modeCopy.submitLabel}
                    </button>
                  </Dialog.Actions>
                </div>
              </>
            )}
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * Drop any upload staged for inputs that will not be launched. Fire-and-
 * forget. `keep` names the staging ids that still belong to something (the
 * composer's attached task) and must survive.
 */
function discardStagedInputs(
  projectId: string,
  values: Record<string, CraftbookInputValue>,
  keep: ReadonlySet<string> = new Set(),
): void {
  for (const value of Object.values(values)) {
    if (value.source?.from === 'upload' && !keep.has(value.source.stagingId)) {
      void api.taskInputs.deleteInputStaging(projectId, value.source.stagingId).catch(() => {});
    }
  }
}

/**
 * A starter card says in a few words what comes back; every other card keeps
 * the plan's own description, which a file-type label would only flatten.
 */
function planCardDescription(book: BookItem, starter: boolean): string {
  return (
    (starter ? planOutputSummary(book.manifest, { starter }) : null) ?? book.manifest.description
  );
}

function craftbookSearchRank(book: BookItem, query: string): number {
  const name = book.manifest.name.toLowerCase();
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;
  if (name.split(/\s+/).some((word) => word.startsWith(query))) return 2;
  if (name.includes(query)) return 3;
  const aliases = `${book.manifest.id} ${(book.manifest.tags ?? []).join(' ')}`.toLowerCase();
  return aliases.includes(query) ? 4 : 5;
}

function GalleryCard({
  label,
  description,
  active,
  iconSvg,
  logoUrl,
  ground,
  glyph,
  suggested = false,
  disabledReason,
  index,
  onSelect,
}: {
  label: string;
  description: string;
  active: boolean;
  iconSvg?: string;
  logoUrl?: string;
  ground?: CatalogGroundTone | undefined;
  glyph: Parameters<typeof ProjectGlyph>[0]['glyph'];
  suggested?: boolean;
  /** Why this host cannot run the plan; replaces the description, and the card cannot be picked. */
  disabledReason?: string;
  index: number;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      // biome-ignore lint/a11y/useSemanticElements: cards form one visual radio group; native inputs would duplicate the interactive surface.
      role="radio"
      aria-checked={active}
      aria-label={disabledReason ? `${label} (${disabledReason})` : label}
      className={`gz-npd-card${active ? ' active' : ''}${suggested ? ' gz-ntd-card-suggested' : ''}`}
      disabled={Boolean(disabledReason)}
      onClick={onSelect}
      style={{ '--card-i': Math.min(index, 11) } as React.CSSProperties}
    >
      <span
        className="gz-npd-card-mark"
        aria-hidden="true"
        {...catalogMarkProps(ground, Boolean(iconSvg || logoUrl))}
      >
        <CatalogArtwork
          {...(iconSvg ? { iconSvg } : {})}
          {...(logoUrl ? { logoUrl } : {})}
          ground={ground}
          svgClassName="gz-npd-card-mark-svg"
          fallback={<ProjectGlyph glyph={glyph} size={22} />}
        />
      </span>
      <span className="gz-npd-card-name">{label}</span>
      <span className="gz-npd-card-description">{disabledReason ?? description}</span>
    </button>
  );
}

function splitPlanSchema(
  schema: SquisqAnnotatedSchema | null,
  include: (key: string) => boolean,
): SquisqAnnotatedSchema | null {
  if (!schema) return null;
  const properties = Object.fromEntries(
    Object.entries(schema.properties ?? {}).filter(([key]) => include(key)),
  );
  if (!Object.keys(properties).length) return null;
  return {
    ...schema,
    properties,
    required: ((schema.required ?? []) as string[]).filter(include),
  } as SquisqAnnotatedSchema;
}
