import type { Context, MiddlewareHandler } from 'hono';

/**
 * Per-session token scope enforcement (security review #10).
 *
 * A gezel's MCP subprocess authenticates with an ephemeral token scoped to
 * its session's `{projectId, gezelId}` (see token-store `issueSession`).
 * This guard confines such a token to `/api/projects/<projectId>/*` — so
 * even if the subprocess emitted a foreign `:id` (a bug, or a model-supplied
 * cross-project arg), the daemon refuses it. It's the server-side backstop
 * the confinement previously lacked.
 *
 * Tokens with NO project binding (root / ui; app/device tokens are rejected
 * by the preceding internal-API guard) are unrestricted here. Coordinator sessions
 * carry `team` and may reach any project (the Meester/voorman/planner
 * legitimately orchestrate across the crew).
 *
 * Three guards live here:
 *  - {@link projectScopeGuard} (increment 1) — the project-item boundary on
 *    `/api/projects/:id/*`. Defaults to ENFORCE (`GEZEL_TOKEN_SCOPE`).
 *  - {@link teamRouteGuard} (increment 2) — denies a NON-coordinator session
 *    the team/orchestration routes (create/message gezels, create projects +
 *    tasks, cross-gezel asks). Defaults to ENFORCE (`GEZEL_TEAM_SCOPE`).
 *  - {@link gezelScopeGuard} (increment 3) — confines a NON-coordinator
 *    session to its OWN gezel's identity/private state (so a prompt-injected
 *    worker can't read/act-as another gezel via a path/query/body gezelId).
 *    Coordinators bypass (they read the crew to delegate). Defaults to
 *    ENFORCE (`GEZEL_IDENTITY_SCOPE`).
 */
export type TokenScopeMode = 'enforce' | 'audit' | 'off';

type SessionAuth = {
  appId: string;
  scopes: readonly string[];
  projectId: string;
  gezelId: string;
  team?: boolean;
};

export type LinkedProjectAccessCheck = (
  sourceProjectId: string,
  targetProjectId: string,
) => Promise<boolean>;

const LINKED_PROJECT_SOURCE_HEADER = 'x-gezel-linked-from';

/**
 * File-only capability exposed by a one-way project link. Metadata, tasks,
 * artifacts, execution, terminals, and project administration remain outside
 * the linked surface even when the source project links the target.
 */
export function isLinkedWorkspaceRoute(method: string, rest: string): boolean {
  const verb = method.toUpperCase();
  if (verb === 'GET') {
    return /^\/workspace(?:\/?|\/(?:read|stat|raw)\/?$)$/.test(rest);
  }
  if (verb === 'PUT') return /^\/workspace\/file\/?$/.test(rest);
  if (verb === 'POST') {
    return (
      /^\/workspace\/(?:replace|replace-lines|patch|insert-at-marker|mkdir|rename)\/?$/.test(
        rest,
      ) ||
      rest === '/tools/read-files' ||
      rest === '/tools/read-files/'
    );
  }
  return verb === 'DELETE' && /^\/workspace\/path\/?$/.test(rest);
}

async function linkedWorkspaceAccessAllowed(
  c: Context,
  auth: Pick<SessionAuth, 'projectId'>,
  targetProjectId: string,
  rest: string,
  check: LinkedProjectAccessCheck | undefined,
): Promise<boolean> {
  if (!check || c.req.header(LINKED_PROJECT_SOURCE_HEADER) !== auth.projectId) return false;
  if (!isLinkedWorkspaceRoute(c.req.method, rest)) return false;
  return check(auth.projectId, targetProjectId).catch(() => false);
}

/**
 * Deny-by-default route policy for the bearer passed to a session's builtin
 * MCP subprocess. Project/identity prefix guards are necessary but not
 * sufficient: an HTTP route can select another scope through a query, body,
 * or opaque session id, and install-global routes have no project prefix at
 * all. Keep that subprocess on the MCP back-channel it actually needs.
 *
 * Root/UI tokens bypass this middleware. A `team` session gets the explicitly
 * cross-project coordinator routes, but it is still not a UI/admin credential:
 * config, raw sessions/events, terminal shells, engine administration, etc.
 * remain unavailable.
 */
export function sessionRouteGuard(
  opts: {
    log?: (msg: string) => void;
    /** For refusals the caller expects and falls back from. Defaults to `log`. */
    logRoutine?: (msg: string) => void;
    isProjectLinked?: LinkedProjectAccessCheck;
    /** Whether the session's in-flight turn was started by the user. */
    isUserDirectedTurn?: (sessionId: string) => boolean;
    /** Whether the session's in-flight turn answers a scheduled check-in. */
    isCheckInTurn?: (sessionId: string) => boolean;
    /** The task's persisted status, or null when there is no such task. */
    taskStatus?: TaskStatusLookup;
    /** Why this session's step binding can no longer move the task, or null. */
    staleStepSession?: StaleStepSessionLookup;
  } = {},
): MiddlewareHandler {
  return async (c, next) => {
    const raw = c.get('auth');
    if (!raw?.scopes.includes('session')) return next();
    if (!raw.projectId || !raw.gezelId || !raw.appId.startsWith('session:')) {
      return denySessionRoute(c, opts, 'malformed session token binding');
    }
    const auth: SessionAuth = {
      appId: raw.appId,
      scopes: raw.scopes,
      projectId: raw.projectId,
      gezelId: raw.gezelId,
      ...(raw.team !== undefined ? { team: raw.team } : {}),
    };
    const allowed = await isSessionRouteAllowed(
      c,
      auth,
      opts.isProjectLinked,
      opts.isUserDirectedTurn,
      opts.taskStatus,
      opts.staleStepSession,
      opts.isCheckInTurn,
    );
    if (!allowed.ok) {
      const logTo = allowed.routine && opts.logRoutine ? { log: opts.logRoutine } : opts;
      return denySessionRoute(c, logTo, allowed.reason, allowed.code);
    }
    return next();
  };
}

export type TaskStatusLookup = (projectId: string, num: number) => Promise<string | null>;

/** The refusal for a session acting on a task its step binding no longer owns. */
export type StaleStepSessionLookup = (
  sessionId: string,
  projectId: string,
  num: number,
) => Promise<string | null>;

/** Error code the MCP task tools recognize as "this turn is stale; end it". */
export const STALE_TASK_STEP_CODE = 'stale_task_step';

/** A session tried to start a task while answering a scheduled check-in. */
export const CHECK_IN_TURN_CODE = 'check_in_turn';

/**
 * Read by the model through the task tools' error. A check-in asks for a
 * report, and the turn ends with one: a refusal that only says no is
 * retried word for word.
 */
export const CHECK_IN_TURN_HINT =
  "this is a check-in, so it cannot start a task. Answer it in your reply: what's done, what's left, and what is blocking the next step. Do not retry.";

/** A session tried to write a note about the person outside the person's own turn. */
export const PERSON_MEMORY_NEEDS_USER_TURN_CODE = 'person_memory_needs_user_turn';

/**
 * Read by the model through `save_memory`'s error. It names the move that
 * works, because a refusal that only says no is retried word for word.
 */
export const PERSON_MEMORY_NEEDS_USER_TURN_HINT =
  'notes about the person can be saved only while they are talking with you. Save this to your own memory instead (scope "gezel"), and do not retry with scope "user".';

/** Read by the model, so each names the move that works. */
const SCHEDULE_NEEDS_USER_TURN =
  'schedules and overnight work start only when the person asks for them in this turn. Suggest it to them instead, and do not retry.';
const FOLDER_NEEDS_USER_TURN =
  'a project’s folder changes only when the person asks for it in this turn. Ask them which folder to use, and do not retry.';

/** A task request that would make work run on a schedule or overnight. */
function armsSchedule(body: Record<string, unknown> | null): boolean {
  if (!body) return false;
  const cron = body.cron as { expression?: unknown } | null | undefined;
  const night = body.nightShift as { enabled?: unknown } | null | undefined;
  return (
    (typeof cron?.expression === 'string' && cron.expression.trim() !== '') ||
    night?.enabled === true
  );
}

function hasReservedProjectProperty(properties: unknown): boolean {
  if (!properties || typeof properties !== 'object') return false;
  return Object.keys(properties).some((key) => key.toLowerCase().startsWith('gezel.'));
}

type SessionRouteDecision =
  | { ok: true }
  /** `routine`: a refusal the caller expects and handles, logged at `logRoutine`. */
  | { ok: false; reason: string; code?: string; routine?: boolean };
const SESSION_ALLOW: SessionRouteDecision = { ok: true };

function sessionDeny(reason: string, code?: string): SessionRouteDecision {
  return code ? { ok: false, reason, code } : { ok: false, reason };
}

/**
 * Refuse a status change or step advance from a task-step session whose
 * step activation is no longer current (tasks/stale-step-session.ts). A
 * failed lookup allows the call: this steers a leftover turn, it does not
 * secure anything a first-party client could not undo.
 */
async function staleStepDecision(
  lookup: StaleStepSessionLookup | undefined,
  auth: SessionAuth,
  projectId: string,
  rawNum: string,
): Promise<SessionRouteDecision> {
  const num = Number.parseInt(rawNum, 10);
  if (!lookup || !Number.isFinite(num) || num <= 0 || String(num) !== rawNum) {
    return SESSION_ALLOW;
  }
  const refusal = await lookup(sessionId(auth), projectId, num).catch(() => null);
  return refusal ? sessionDeny(refusal, STALE_TASK_STEP_CODE) : SESSION_ALLOW;
}

function sessionId(auth: SessionAuth): string {
  return auth.appId.slice('session:'.length);
}

function sameScopeValue(actual: unknown, expected: string): boolean {
  return typeof actual === 'string' && actual === expected;
}

function bodyUsesOwnScope(
  body: Record<string, unknown> | null,
  auth: SessionAuth,
  opts: { project?: boolean; gezel?: boolean; session?: boolean } = {},
): boolean {
  if (!body) return false;
  if (opts.project && !sameScopeValue(body.projectId, auth.projectId)) return false;
  if (opts.gezel && !sameScopeValue(body.gezelId, auth.gezelId)) return false;
  if (opts.session && !sameScopeValue(body.sessionId, sessionId(auth))) return false;
  return true;
}

function queryUsesOwnHistoryScope(c: Context, auth: SessionAuth): boolean {
  return c.req.query('project') === auth.projectId && c.req.query('gezel') === auth.gezelId;
}

/**
 * Whether setting this task active would lift a pause. An unparseable num is
 * the route's own 400; a failed or missing lookup fails closed.
 */
async function wouldResumePausedTask(
  lookup: TaskStatusLookup | undefined,
  projectId: string,
  rawNum: string,
): Promise<boolean> {
  const num = Number.parseInt(rawNum, 10);
  if (!Number.isFinite(num) || num <= 0 || String(num) !== rawNum) return false;
  if (!lookup) return true;
  try {
    return (await lookup(projectId, num)) === 'paused';
  } catch {
    return true;
  }
}

async function isSessionRouteAllowed(
  c: Context,
  auth: SessionAuth,
  isProjectLinked?: LinkedProjectAccessCheck,
  isUserDirectedTurn?: (sessionId: string) => boolean,
  taskStatus?: TaskStatusLookup,
  staleStepSession?: StaleStepSessionLookup,
  isCheckInTurn?: (sessionId: string) => boolean,
): Promise<SessionRouteDecision> {
  const path = c.req.path;
  const method = c.req.method.toUpperCase();
  const personTurn = () => isUserDirectedTurn?.(sessionId(auth)) === true;

  // Event streams expose live content for opaque session/project ids and are
  // renderer concerns, never an MCP back-channel requirement.
  if (path.startsWith('/events/')) return sessionDeny('session tokens cannot subscribe to events');
  if (!path.startsWith('/api/')) return sessionDeny('route is outside the session API surface');
  if (path.includes('//')) return sessionDeny('non-canonical API paths are not session routes');

  // These are collection-level renderer workflows, not project ids. Without
  // this check the generic `/api/projects/:id` classifier below interprets
  // e.g. `preview-folder` as an id and a team session bypasses the project
  // mismatch check. `preview-folder` is especially sensitive because it can
  // inspect an arbitrary host path supplied by the caller.
  if (
    path === '/api/projects/preview-about' ||
    path === '/api/projects/preview-folder' ||
    path === '/api/projects/poisoned'
  ) {
    return sessionDeny('project preview/status routes require a first-party client');
  }
  // Folder inference creates projects for arbitrary host paths and lists the
  // user's well-known folders: a first-party client decision, never a gezel's.
  if (path === '/api/projects/infer-for-path' || path === '/api/projects/well-known-folders') {
    return sessionDeny('folder inference routes require a first-party client');
  }

  // Project item routes are the main MCP surface. Bind to the token's project
  // (coordinator sessions may intentionally cross projects), then remove UI-
  // only escape hatches that turn the scoped bearer into a human terminal or
  // expose another session's transcript/images.
  const projectMatch = /^\/api\/projects\/([^/]+)(\/.*)?$/.exec(path);
  if (projectMatch) {
    const targetProject = projectMatch[1]!;
    const rest = projectMatch[2] ?? '';
    if (
      !auth.team &&
      targetProject !== auth.projectId &&
      !(await linkedWorkspaceAccessAllowed(c, auth, targetProject, rest, isProjectLinked))
    ) {
      return sessionDeny(`project ${targetProject} is outside the token scope`);
    }
    if (/^\/terminals(?:\/|$)/.test(rest)) {
      return sessionDeny('terminal routes require a first-party client');
    }
    // Pausing for help is the circuit breaker on a task that cannot make
    // progress. Retry resets the very budgets that tripped it, so it stays
    // a human move — a worker able to un-pause and re-drive itself would
    // spin exactly as long as the pause was meant to prevent. A coordinator
    // (the Meester) may carry it out, but only inside a turn the user
    // started: "retry the deck" typed to the Meester is the user's move.
    if (/^\/tasks\/[^/]+\/retry\/?$/.test(rest)) {
      if (auth.team && isUserDirectedTurn?.(sessionId(auth))) return SESSION_ALLOW;
      return sessionDeny(
        auth.team
          ? 'restarting a paused task needs the user to ask for it in this turn'
          : 'restarting a paused task requires a first-party client',
      );
    }
    // A step session whose pass is over may not pause, resume, close, or
    // advance the task: it answers for work the task has already judged.
    const taskMutation =
      method === 'POST'
        ? /^\/tasks\/([^/]+)\/(?:status|steps\/[^/]+\/complete)\/?$/.exec(rest)
        : null;
    if (taskMutation) {
      const stale = await staleStepDecision(
        staleStepSession,
        auth,
        targetProject,
        taskMutation[1]!,
      );
      if (!stale.ok) return stale;
    }
    const statusRoute = /^\/tasks\/([^/]+)\/status\/?$/.exec(rest);
    if (method === 'POST' && statusRoute) {
      const body = await readJsonSafe(c);
      const userTurn = isUserDirectedTurn?.(sessionId(auth)) === true;
      // Canceling cannot be undone, so it is the user's move in the same way:
      // a coordinator cancels only inside a turn the user started, never on
      // its own initiative. Pausing stays open to everyone, and a worker's
      // own cancel is unchanged.
      if (auth.team && body?.status === 'canceled' && !userTurn) {
        return sessionDeny('canceling a task needs the user to ask for it in this turn');
      }
      // Setting a paused task active is the retry above without the budget
      // reset. Every session's prompt says to do it when the user asks to
      // resume, so any session may — inside that turn and no other.
      if (
        body?.status === 'active' &&
        !userTurn &&
        (await wouldResumePausedTask(taskStatus, targetProject, statusRoute[1]!))
      ) {
        return sessionDeny('resuming a paused task needs the user to ask for it in this turn');
      }
    }
    // A teammate request names the asking session; it must be this one.
    if (method === 'POST' && /^\/tasks\/[^/]+\/teammates\/?$/.test(rest)) {
      const body = await readJsonSafe(c);
      if (body?.fromGezelId !== auth.gezelId || body?.fromSessionId !== sessionId(auth)) {
        return sessionDeny('teammate request origin does not match the session token');
      }
    }
    // `force` skips the step's gate and is recorded as the user's own
    // "Complete anyway"; `advance_task_step` never sends it.
    // Jumping a task to a step skips every step and check before it.
    if (method === 'POST' && /^\/tasks\/[^/]+\/steps\/[^/]+\/activate\/?$/.test(rest)) {
      return sessionDeny('moving a task to another step is the person’s move');
    }
    if (method === 'POST' && /^\/tasks\/[^/]+\/steps\/[^/]+\/complete\/?$/.test(rest)) {
      const body = await readJsonSafe(c);
      if (body?.force) {
        return sessionDeny('forcing a step past its gate requires a first-party client');
      }
    }
    // The owner or the CLI vouches for a recipe's scripts; a gezel creating
    // the task cannot vouch for scripts it may have written itself.
    if (method === 'POST' && /^\/tasks\/?$/.test(rest)) {
      if (isCheckInTurn?.(sessionId(auth))) {
        return sessionDeny(CHECK_IN_TURN_HINT, CHECK_IN_TURN_CODE);
      }
      const body = await readJsonSafe(c);
      if (body?.trustScripts) {
        return sessionDeny('trusting custom scripts requires the owner or the CLI');
      }
    }
    // Applying a proposal is the one workspace write that passes
    // `userInitiated` — the click is the write — and dismissing is the
    // user's review verdict. Report actions are model-authored cards the
    // user fires or dismisses after reading them. None is a gezel's move.
    if (/^\/diffpacks\/[^/]+\/(?:apply|dismiss)\/?$/.test(rest)) {
      return sessionDeny('reviewing a change proposal requires a first-party client');
    }
    // Copying an album into the folder is the person's write, made with
    // `userInitiated` so it reaches a read-only folder.
    if (/^\/albums\/copy\/?$/.test(rest)) {
      return sessionDeny('copying an album requires a first-party client');
    }
    if (/^\/report-actions\/(?:fire|dismiss)\/?$/.test(rest)) {
      return sessionDeny('report actions are fired from a first-party client');
    }
    // Approving an app update can replace an edited script and write into a
    // folder gezels hold no grant for. Reading what an update would do is open.
    if (method !== 'GET' && /^\/project-type\/upgrade\/?$/.test(rest)) {
      return sessionDeny('app updates are approved by the person in Gezel');
    }
    // Connecting a source, pausing or editing one, and a camera's live feed
    // are the person's: a prompt-injected gezel must never bind or arm a
    // camera, read its pictures past the cloud-model rule, or change what a
    // lookout does. Gezels draft connector actions, read event records as
    // files, and propose lookouts for the person to approve.
    if (
      (method === 'POST' && /^\/connectors\/(?:bind|oauth\/[^/]+)\/?$/.test(rest)) ||
      (method === 'POST' && /^\/connectors\/[^/]+\/sync\/?$/.test(rest)) ||
      ((method === 'PATCH' || method === 'DELETE') &&
        /^\/connectors\/[^/]+\/?$/.test(rest) &&
        !/^\/connectors\/actions\//.test(rest)) ||
      // A saved sign-in: a gezel must never open a password window on the
      // person's desktop, plant cookies of its choosing, or read or forget one.
      // Nor open the signed-in window, or edit the hosts a connection knows.
      /^\/connectors\/[^/]+\/(?:preview|captures|sign-in|session|browser|hosts|reconnect|check|stored)(?:\/|$)/.test(
        rest,
      ) ||
      // Saving a page is the person's click; a gezel asks with request_web_page.
      (method === 'POST' && /^\/web-pages\/save\/?$/.test(rest)) ||
      // What a draft offers, and taking an offer, are the composer's: accepting
      // one fetches for the person, exactly as Save page does.
      /^\/prompt-connectors(?:\/|$)/.test(rest)
    ) {
      return sessionDeny('connector setup and camera pictures require a first-party client');
    }
    if (
      /^\/lookouts(?:\/|$)/.test(rest) &&
      !(method === 'GET' && /^\/lookouts\/?$/.test(rest)) &&
      !(method === 'POST' && /^\/lookouts\/proposals\/?$/.test(rest))
    ) {
      return sessionDeny('lookouts are set up by the person; propose one with propose_lookout');
    }
    if (rest === '/preview-capability' || rest === '/preview-capability/') {
      return sessionDeny('preview capabilities require a first-party client');
    }
    // A retrieval preview judges as any gezel and can return injected text,
    // so from a session token it would read another gezel's private memory.
    if (rest === '/retrieval/preview' || rest === '/retrieval/preview/') {
      return sessionDeny('retrieval previews require a first-party client');
    }
    // An upload is labelled "from your computer" in every prompt that names
    // it; a gezel staging files would forge that provenance.
    if (/^\/input-staging(?:\/|$)/.test(rest)) {
      return sessionDeny('input uploads require a first-party client');
    }
    if (rest === '/tools' || rest === '/tools/') {
      return sessionDeny('the unfiltered human terminal tool list is not a session route');
    }
    // Any model on any provider, outside the session's tool kit and budget.
    if (rest === '/completions' || rest === '/completions/') {
      return sessionDeny('workflow completions require a first-party client');
    }
    // The composer's rewrite of a person's own draft; a model has no draft.
    if (rest === '/prompt-assist' || rest === '/prompt-assist/') {
      return sessionDeny('prompt assist is for the person writing a message');
    }
    if (rest === '/timeline' || rest === '/timeline/') {
      return sessionDeny('project timelines contain other sessions');
    }
    // A copy of a page to take out of Gezel is the person's to make.
    if (/^\/pages\/export\/?$/.test(rest)) {
      return sessionDeny('exporting a page is done by the person in Gezel');
    }
    const projectSession = /^\/sessions\/([^/]+)(?:\/|$)/.exec(rest);
    if (projectSession && projectSession[1] !== sessionId(auth)) {
      return sessionDeny('session attachment route targets another session');
    }

    // Bind provenance fields to the credential instead of trusting the MCP
    // caller to self-identify. These routes use the fields for write journals,
    // approval questions, and command history; accepting another gezel/session
    // lets a stolen worker token forge audit records or route a prompt to a
    // different session. First-party UI calls bypass this policy and may omit
    // the fields as before.
    if (
      method !== 'GET' &&
      /^\/(?:workspace\/(?:copy-from-artifact|fetch-repo|fetch-diff|file|replace|replace-lines|patch|insert-at-marker|mkdir|rename)|npm-install|run-package-script|run-npx|run-command(?:\/(?:output|stop))?)\/?$/.test(
        rest,
      )
    ) {
      const body = await readJsonSafe(c);
      if (!bodyUsesOwnScope(body, auth, { gezel: true, session: true })) {
        return sessionDeny('project action attribution does not match the session token');
      }
    }
    if (method === 'POST' && rest === '/tools/search') {
      const body = await readJsonSafe(c);
      if (body?.gezelId !== undefined && body.gezelId !== auth.gezelId) {
        return sessionDeny('project search private-memory scope does not match the session token');
      }
    }
    if (method === 'DELETE' && rest === '/workspace/path') {
      if (c.req.query('gezelId') !== auth.gezelId || c.req.query('sessionId') !== sessionId(auth)) {
        return sessionDeny('workspace delete attribution does not match the session token');
      }
    }
    if (
      (method === 'POST' || method === 'PATCH' || method === 'DELETE') &&
      /^\/tasks\/[^/]+\/notes(?:\/[^/]+)?\/?$/.test(rest) &&
      c.req.header('x-gezel-actor') !== auth.gezelId
    ) {
      return sessionDeny('task-note actor does not match the session token');
    }

    // An AI App adds project types, gezel templates and craftbooks for the
    // whole install, and project scripts matching it run trusted.
    // Previewing a package and exporting this project's own stay open. The
    // route installs on any truthy `confirm` (`1`, `"yes"`), so this refuses the same.
    if (method === 'POST' && /^\/ai-apps\/import\/?$/.test(rest)) {
      const body = await readJsonSafe(c);
      if (body?.confirm) {
        return sessionDeny(
          'installing an AI App is the person’s decision; tell them it passed the preview and ask them to add it in Gezel',
        );
      }
    }
    // `/install` adds a package with no approval card; `npm_install` asks.
    if (method === 'POST' && /^\/install\/?$/.test(rest)) {
      return sessionDeny('install packages with npm_install, which asks the person first');
    }
    // A project's icon and the person's unsent message drafts are theirs.
    if (method !== 'GET' && /^\/icon(?:\/|$)/.test(rest)) {
      return sessionDeny('a project’s icon is chosen by the person');
    }
    if (method !== 'GET' && /^\/prompt-drafts(?:\/|$)/.test(rest)) {
      return sessionDeny('message drafts belong to the person writing them');
    }
    // The person's own buttons, which no gezel tool calls. This namespace
    // allows by default, so every session token reached them until the route
    // authority table (route-authority.test.ts) listed them.
    if (
      method === 'POST' &&
      /^\/(?:reveal-reference|continue|index\/(?:refresh|enrich(?:\/stop)?)|reports\/generate|suggested-work\/dismiss|albums\/prepare|skills\/invoke)\/?$/.test(
        rest,
      )
    ) {
      return sessionDeny('this is the person’s action in Gezel, not a gezel tool');
    }
    if (
      (method === 'POST' && /^\/people\/[^/]+\/rename\/?$/.test(rest)) ||
      (method === 'DELETE' && /^\/people\/[^/]+\/?$/.test(rest))
    ) {
      return sessionDeny('naming or forgetting a person in photos is the person’s decision');
    }
    // Schedules and night work run while nobody watches, so only the
    // person's own turn may switch them on. Switching them off stays open.
    if (method === 'POST' && /^\/suggested-work\/enable\/?$/.test(rest) && !personTurn()) {
      return sessionDeny(SCHEDULE_NEEDS_USER_TURN);
    }
    if (method === 'POST' && /^\/night-work\/?$/.test(rest)) {
      const body = await readJsonSafe(c);
      if (body?.enabled === true && !personTurn()) return sessionDeny(SCHEDULE_NEEDS_USER_TURN);
    }
    if (
      (method === 'PATCH' && /^\/tasks\/[^/]+\/?$/.test(rest)) ||
      (method === 'POST' && /^\/tasks(?:\/workflow)?\/?$/.test(rest))
    ) {
      const body = await readJsonSafe(c);
      if (armsSchedule(body) && !personTurn()) return sessionDeny(SCHEDULE_NEEDS_USER_TURN);
    }
    // Which folder a project looks at decides what every gezel in it can
    // read. Moving it is the person's move, made in a turn they started.
    if (method === 'PUT' && /^\/working-dir\/?$/.test(rest) && !personTurn()) {
      return sessionDeny(FOLDER_NEEDS_USER_TURN);
    }

    // Project metadata, roster/import, and UI shell actions are coordinator
    // operations. Ordinary workers retain workspace/artifact/task-progress,
    // script, GitHub, connector, and project-tool routes inside their project.
    if (
      rest === '' ||
      rest === '/' ||
      /^\/(?:working-dir|reveal|clear-errors|apply-project-type|export-project-type|import-project-type|work-options)(?:\/|$)/.test(
        rest,
      ) ||
      /^\/(?:gezels|local-gezels|imports)(?:\/|$)/.test(rest) ||
      (method === 'POST' && /^\/tasks\/?$/.test(rest)) ||
      (method === 'POST' && /^\/tasks\/[^/]+\/spawn\/?$/.test(rest))
    ) {
      if ((rest === '' || rest === '/') && method === 'GET') return SESSION_ALLOW;
      if ((rest === '' || rest === '/') && method === 'DELETE') {
        return sessionDeny('deleting a project requires a first-party client');
      }
      if ((rest === '' || rest === '/') && method === 'PUT') {
        const body = await readJsonSafe(c);
        if (
          body?.managedWorkspaceWritePolicy !== undefined ||
          body?.allowGezelWrites !== undefined
        ) {
          return sessionDeny(
            'workspace permission changes require a user decision; request permission with ask_user_question and permissionRequest: workspace-write',
          );
        }
        // A grant decides which stored secret a project's scripts may spend
        // and where it may be sent. A coordinator that could set it could
        // hand itself any connector's credential (`connector-<type>.<id>`)
        // and point it at an origin of its choosing.
        if (
          body?.grantedCredentials !== undefined ||
          body?.credentialAllowedOrigins !== undefined
        ) {
          return sessionDeny('credential grants are the person’s decision; ask them in Gezel');
        }
        // Linking opens another project's workspace to this one's crew; the
        // permission modes switch a CLI agent's own sandbox and prompts off.
        if (
          body?.linkedProjectIds !== undefined ||
          body?.claudePermissionMode !== undefined ||
          body?.codexPermissionMode !== undefined
        ) {
          return sessionDeny('project permissions are the person’s decision; ask them in Gezel');
        }
        // `gezel.*` properties are the service's own records (the shared
        // library's marker, a folder's kind, its night work); clearing the
        // library's marker would let its folder be moved.
        if (hasReservedProjectProperty(body?.properties)) {
          return sessionDeny('gezel.* project properties are managed by Gezel');
        }
        if (body?.workingDir !== undefined && !personTurn()) {
          return sessionDeny(FOLDER_NEEDS_USER_TURN);
        }
      }
      return auth.team ? SESSION_ALLOW : sessionDeny('route requires a coordinator session');
    }
    return SESSION_ALLOW;
  }

  // Bare project collection is only needed by coordinator tools
  // (`list_projects`, `start_project`, `start_job`).
  if (path === '/api/projects' || path === '/api/projects/') {
    if (!auth.team || (method !== 'GET' && method !== 'POST')) {
      return sessionDeny('project collection requires a coordinator session');
    }
    if (method === 'POST') {
      const body = await readJsonSafe(c);
      if (body?.workingDir !== undefined && !personTurn())
        return sessionDeny(FOLDER_NEEDS_USER_TURN);
    }
    return SESSION_ALLOW;
  }

  // Gezel roster reads support delegation. Identity state is otherwise
  // own-gezel only; creating, ensuring, messaging, and asking another gezel
  // are coordinator moves (teamRouteGuard refuses them too — this guard must
  // not admit what that one refuses, or the two disagree about a worker).
  if (path === '/api/gezels' || path === '/api/gezels/') {
    if (method === 'GET') return SESSION_ALLOW;
    return auth.team
      ? SESSION_ALLOW
      : sessionDeny('creating gezels requires a coordinator session');
  }
  if (path === '/api/gezels/ensure' && method === 'POST') {
    return auth.team
      ? SESSION_ALLOW
      : sessionDeny('ensuring a gezel requires a coordinator session');
  }
  if (path === '/api/gezels/mention-candidates' && method === 'GET') {
    return sessionDeny('mention candidates are a first-party composer route');
  }
  if (path === '/api/gezels/reset-templates') {
    return auth.team ? SESSION_ALLOW : sessionDeny('template reset requires a coordinator session');
  }
  const gezelMatch = /^\/api\/gezels\/([^/]+)(\/.*)?$/.exec(path);
  if (gezelMatch) {
    const targetGezel = gezelMatch[1]!;
    const rest = gezelMatch[2] ?? '';
    if (rest === '/message' && method === 'POST') {
      if (!auth.team) return sessionDeny('messaging a gezel requires a coordinator session');
      const body = await readJsonSafe(c);
      return body?.fromGezelId === auth.gezelId && body?.fromSessionId === sessionId(auth)
        ? SESSION_ALLOW
        : sessionDeny('message origin does not match the session token');
    }
    if (!auth.team && targetGezel !== auth.gezelId) {
      return sessionDeny(`gezel ${targetGezel} is outside the token scope`);
    }
    if (!auth.team && (rest === '/timeline' || rest === '/projects')) {
      return sessionDeny('route exposes sessions/projects outside the token scope');
    }
    if (method === 'GET') return SESSION_ALLOW;
    // A message posted here has no sender, so it reads as the person's own
    // turn and opens every gate that waits for them. Gezels use /message.
    if (/^\/chat(?:\/|$)/.test(rest)) {
      return sessionDeny('a gezel cannot post in a chat as the person; use message_gezel');
    }
    // The raw gezel.md carries every setting below in one write.
    if (rest === '/md' || rest === '/md/') {
      return sessionDeny('a gezel’s settings file is edited by the person');
    }
    if (rest === '/settings' || rest === '/settings/') {
      const body = await readJsonSafe(c);
      if (
        body?.sandboxCopilot !== undefined ||
        body?.claudePermissionMode !== undefined ||
        body?.codexPermissionMode !== undefined ||
        body?.factualWriting !== undefined
      ) {
        return sessionDeny(
          'sandbox, permission and fact-checking settings are the person’s decision; ask them in Gezel',
        );
      }
    }
    // Accepting a growth proposal changes how a gezel behaves from then on.
    if (/^\/growth\/(?:accept|decline|traits)(?:\/|$)/.test(rest) && !personTurn()) {
      return sessionDeny('growth proposals are accepted or declined by the person');
    }
    return auth.team ? SESSION_ALLOW : sessionDeny('gezel mutation requires a coordinator session');
  }

  // Memory calls carry their scope outside the path. Enforce both axes here.
  if (path.startsWith('/api/memory/')) {
    if (path === '/api/memory/day' && method === 'PATCH') {
      return sessionDeny('editing raw memory files requires a first-party client');
    }
    if (path === '/api/memory/lessons' && method !== 'GET') {
      return sessionDeny('editing lessons requires a first-party client');
    }
    // Both spend model time and decide what the crew is told from then on. A
    // coordinator is a session too: it must not distill its own prompt.
    if (path === '/api/memory/extract' || path === '/api/memory/lessons/distill') {
      return sessionDeny('memory extraction and lessons distillation need a first-party client');
    }
    // Notes about the person reach every gezel's prompt in every project, so
    // only the person's own turn may write one — coordinators included. A
    // worker that read something about them in a page, an email, or a
    // document would otherwise pass it to the whole crew as fact.
    if (path === '/api/memory/save' && method === 'POST') {
      const body = await readJsonSafe(c);
      if (body?.scope === 'user' && isUserDirectedTurn?.(sessionId(auth)) !== true) {
        return sessionDeny(PERSON_MEMORY_NEEDS_USER_TURN_HINT, PERSON_MEMORY_NEEDS_USER_TURN_CODE);
      }
    }
    if (auth.team) return SESSION_ALLOW;
    if (path === '/api/memory/search' && method === 'POST') {
      const body = await readJsonSafe(c);
      return bodyUsesOwnScope(body, auth, { project: true, gezel: true })
        ? SESSION_ALLOW
        : sessionDeny('memory search scope does not match the session');
    }
    if (path === '/api/memory/save' && method === 'POST') {
      const body = await readJsonSafe(c);
      // Every gezel may write down something about the person while they are
      // talking with it (checked above). A source, when given, must name this
      // session: it decides who growth credits.
      const source = body?.source as { project?: unknown; gezel?: unknown } | undefined;
      const honestSource =
        (source?.project === undefined || source.project === auth.projectId) &&
        (source?.gezel === undefined || source.gezel === auth.gezelId);
      const own =
        (body?.scope === 'project' && body.id === auth.projectId) ||
        (body?.scope === 'gezel' && body.id === auth.gezelId) ||
        body?.scope === 'user';
      return own && honestSource
        ? SESSION_ALLOW
        : sessionDeny('memory write scope does not match the session');
    }
    if (method === 'GET' && /^\/api\/memory\/(?:recent|days|day|summary)$/.test(path)) {
      const scope = c.req.query('scope') ?? 'gezel';
      const id = c.req.query('id') ?? '';
      const own =
        (scope === 'project' && id === auth.projectId) ||
        (scope === 'gezel' && id === auth.gezelId) ||
        scope === 'user';
      return own ? SESSION_ALLOW : sessionDeny('memory read scope does not match the session');
    }
    if (path === '/api/memory/lessons') {
      return c.req.query('gezelId') === auth.gezelId
        ? SESSION_ALLOW
        : sessionDeny('memory lessons target another gezel');
    }
    return sessionDeny('unknown memory route');
  }

  // The shared documents library is an intentional cross-project MCP
  // capability. Do not, however, let its fuzzy `projects/<id>/...` read
  // fallback — spelled as a `projects/` path or as `?project=` — become a
  // side door into project documents/artifacts.
  if (path === '/api/documents' || path.startsWith('/api/documents/')) {
    // Opening a desktop window and reading host paths are the file panel's
    // shell actions, like a project's `reveal`; no MCP tool calls them.
    if (path === '/api/documents/reveal' || path === '/api/documents/location') {
      return sessionDeny('file-manager actions require a first-party client');
    }
    if (
      path === '/api/documents/read' &&
      ((c.req.query('path') ?? '').replaceAll('\\', '/').startsWith('projects/') ||
        c.req.query('project') !== undefined)
    ) {
      return sessionDeny('project documents must use the scoped project API');
    }
    return SESSION_ALLOW;
  }

  // Transcript/history search is useful to the memory tool, but a worker must
  // state both of its bindings. Omitting filters would search every session.
  if (path === '/api/history' && method === 'GET') {
    return auth.team || queryUsesOwnHistoryScope(c, auth)
      ? SESSION_ALLOW
      : sessionDeny('history search must be scoped to this project and gezel');
  }
  if (path === '/api/sessions/search' && method === 'GET') {
    return auth.team || queryUsesOwnHistoryScope(c, auth)
      ? SESSION_ALLOW
      : sessionDeny('session search must be scoped to this project and gezel');
  }
  // A session may read ITSELF, and nothing else under /api/sessions. This is
  // not a disclosure — the subprocess serves that exact session, whose
  // transcript is already in the prompt it was spawned for. It is load-bearing
  // for `invoke_craftbook` duplicate suppression, which identifies the root
  // turn by the latest persisted user message: without it a model that emits
  // the same invocation N times gets N competing tasks (wild-caught at four
  // powerpoint-deck crews from one Meester turn). The deny below had made that
  // read 403, and the caller's fail-open swallowed it silently.
  if (method === 'GET' && path === `/api/sessions/${encodeURIComponent(sessionId(auth))}`) {
    return SESSION_ALLOW;
  }
  // A coordinator that just hired someone may have them introduced in its own
  // thread. The card's words come from the gezel's record, never the caller.
  if (
    method === 'POST' &&
    path === `/api/sessions/${encodeURIComponent(sessionId(auth))}/crew-introduction`
  ) {
    return auth.team
      ? SESSION_ALLOW
      : sessionDeny('introducing crew requires a coordinator session');
  }
  if (path === '/api/sessions' || path.startsWith('/api/sessions/')) {
    return sessionDeny('raw session routes require a first-party client');
  }

  // Question/permission bridges are synchronous MCP workflows. Bind every
  // caller-supplied identity field to the token so one session cannot create
  // or wait on another session's prompt.
  if (path === '/api/questions' && method === 'POST') {
    const body = await readJsonSafe(c);
    return bodyUsesOwnScope(body, auth, { project: true, gezel: true, session: true })
      ? SESSION_ALLOW
      : sessionDeny('question scope does not match the session');
  }
  if (path === '/api/permissions/request-and-wait' && method === 'POST') {
    const body = await readJsonSafe(c);
    return bodyUsesOwnScope(body, auth, { project: true, gezel: true, session: true })
      ? SESSION_ALLOW
      : sessionDeny('permission scope does not match the session');
  }
  if (path.startsWith('/api/questions') || path.startsWith('/api/permissions')) {
    return sessionDeny('question administration requires a first-party client');
  }

  // Cross-gezel consultation is a coordinator move, and only when the request
  // proves it originated from the bound session.
  if (path === '/api/asks/request-and-wait' && method === 'POST') {
    if (!auth.team) return sessionDeny('asking another gezel requires a coordinator session');
    const body = await readJsonSafe(c);
    return body?.fromGezelId === auth.gezelId && body?.fromSessionId === sessionId(auth)
      ? SESSION_ALLOW
      : sessionDeny('ask origin does not match the session token');
  }

  // `how_do_i` is in every role's kit (the `handboek` group): shipped docs
  // rendered in agent mode, whose only install facts are the gezel roster
  // (already a session read), installed model names, and the hardware tier.
  // Only the question route — article, narration, and TOC stay renderer-side.
  if (
    method === 'GET' &&
    (path === '/api/handboek/how-do-i' || path === '/api/handboek/how-do-i/')
  ) {
    return SESSION_ALLOW;
  }

  if ((path === '/api/tasks' || path === '/api/tasks/') && method === 'GET') {
    // `list_tasks` asks for this first and falls back to its own project, so
    // refusing a worker is routine and is not logged as a warning.
    return auth.team
      ? SESSION_ALLOW
      : { ok: false, reason: 'global task listing requires a coordinator', routine: true };
  }

  // Explicit install-global MCP capabilities. Local craftbook templates are
  // intentionally shared, while the same router also accepts `projectId` in
  // query/body to address project-local books. Bind that optional selector:
  // otherwise a worker can read or overwrite another project's craftbook by
  // avoiding the normal `/api/projects/:id/*` path boundary entirely.
  if (path === '/api/craftbooks' || path.startsWith('/api/craftbooks/')) {
    // A copy keeps the tools its original pre-approves, and its steps can then
    // be rewritten, so a gezel may neither copy a plan nor pre-approve tools
    // through a plan's fields. The document routes, which have to parse the
    // plan first, refuse it themselves (`addedPreApprovalErrors`).
    if (method === 'POST' && /^\/api\/craftbooks\/[^/]+\/copy$/.test(path)) {
      return sessionDeny('copying a plan is up to the person');
    }
    if (
      (method === 'POST' && path === '/api/craftbooks') ||
      (method === 'PATCH' && /^\/api\/craftbooks\/[^/]+$/.test(path))
    ) {
      const toolsets = (await readJsonSafe(c))?.toolsets;
      if (Array.isArray(toolsets) && toolsets.some((need) => need?.autoAllow)) {
        return sessionDeny('pre-approving tools for a plan is up to the person');
      }
    }
    if (auth.team) return SESSION_ALLOW;
    const queryProjectId = c.req.query('projectId');
    if (queryProjectId !== undefined && queryProjectId !== auth.projectId) {
      return sessionDeny(`craftbook project ${queryProjectId} is outside the token scope`);
    }
    if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
      const body = await readJsonSafe(c);
      if (body?.projectId !== undefined && body.projectId !== auth.projectId) {
        return sessionDeny('craftbook body targets a project outside the token scope');
      }
    }
    return SESSION_ALLOW;
  }
  if (path.startsWith('/api/catalog/') && method === 'GET') {
    return auth.team ? SESSION_ALLOW : sessionDeny('catalog discovery requires a coordinator');
  }
  if (
    auth.team &&
    method === 'POST' &&
    /^\/api\/catalog\/gezel-template\/[^/]+\/install$/.test(path)
  ) {
    return SESSION_ALLOW;
  }
  if (auth.team && method === 'POST' && /^\/api\/catalog\/toolset\/[^/]+\/install$/.test(path)) {
    const body = await readJsonSafe(c);
    const scope = body?.scope as Record<string, unknown> | undefined;
    return scope?.kind === 'project' && typeof scope.projectId === 'string'
      ? SESSION_ALLOW
      : sessionDeny('session toolset installs must be project-scoped');
  }
  if (
    auth.team &&
    method === 'POST' &&
    /^\/api\/catalog\/toolset\/[^/]+\/request-install-and-wait$/.test(path)
  ) {
    const body = await readJsonSafe(c);
    const scope = body?.scope as Record<string, unknown> | undefined;
    return scope?.kind === 'project' &&
      typeof scope.projectId === 'string' &&
      body?.gezelId === auth.gezelId &&
      body?.sessionId === sessionId(auth)
      ? SESSION_ALLOW
      : sessionDeny('toolset request origin does not match the session token');
  }
  if (/^\/api\/scripts\/standard(?:\/source)?$/.test(path) && method === 'GET') {
    return SESSION_ALLOW;
  }
  // Installed knowledge catalogs are read-only reference material that
  // `search` already quotes into every session. Opening one article by the
  // knowledge:// URI a search hit carries is the same data at full length,
  // and `read_document` is how every prompt says to do it. Without this each
  // such read 403'd and a powerpoint-deck researcher fell back to search
  // snippets, writing "restricted by permissions" into its source packet
  // (gemma4-12b, 2026-09-23). Catalog install/admin routes stay first-party.
  if (method === 'GET' && /^\/api\/knowledge\/catalogs\/[^/]+\/(?:document|passage)$/.test(path)) {
    return SESSION_ALLOW;
  }

  // `describe_image` and `read_image_metadata` are in the image kits, but the
  // recognition router binds its project through `?project=` (defaulting to
  // Default), so both read routes were refused with "not part of the session
  // MCP API" on every call. Bind the query to the token; the model, cache and
  // health routes stay first-party. Location in `/metadata` is gated at the
  // route by `callerMaySeeLocation`.
  if (
    method === 'POST' &&
    (path === '/api/recognition/describe' || path === '/api/recognition/metadata')
  ) {
    return (c.req.query('project') ?? 'default') === auth.projectId
      ? SESSION_ALLOW
      : sessionDeny('image recognition must target the session project');
  }

  // A yes/no that generate_image passes on ("To animate it…"); no model names.
  if (method === 'GET' && path === '/api/video-gen/animates') return SESSION_ALLOW;

  // Media/render tools are model-facing, but their project binding is in the
  // body rather than the URL. Only generation calls are admitted; model/admin
  // listing, pull, deletion, and engine-status routes stay first-party.
  if (
    (path === '/api/render/image' ||
      path === '/api/image-gen/generate' ||
      path === '/api/video-gen/generate' ||
      path === '/api/audio/transcribe' ||
      path === '/api/audio/synthesize' ||
      path === '/api/audio/synthesize-stream') &&
    method === 'POST'
  ) {
    const body = await readJsonSafe(c);
    return bodyUsesOwnScope(body, auth, { project: true }) &&
      (body?.gezelId === undefined || body.gezelId === auth.gezelId) &&
      (body?.sessionId === undefined || body.sessionId === sessionId(auth))
      ? SESSION_ALLOW
      : sessionDeny('media request scope does not match the session');
  }

  return sessionDeny('route is not part of the session MCP API');
}

function denySessionRoute(
  c: Context,
  opts: { log?: (msg: string) => void },
  reason: string,
  code = 'forbidden',
) {
  const auth = c.get('auth');
  opts.log?.(
    `[session-route] DENY session=${auth?.appId ?? 'unknown'} ${c.req.method} ${c.req.path}: ${reason}`,
  );
  return c.json({ error: code, hint: reason }, 403);
}

/** Resolve the `GEZEL_TOKEN_SCOPE` env into a mode. Default: enforce. */
export function resolveTokenScopeMode(raw: string | undefined): TokenScopeMode {
  if (raw === 'audit') return 'audit';
  if (raw === 'off') return 'off';
  return 'enforce';
}

/** Resolve the `GEZEL_TEAM_SCOPE` env into a mode. Default: enforce. */
export function resolveTeamScopeMode(raw: string | undefined): TokenScopeMode {
  if (raw === 'audit') return 'audit';
  if (raw === 'off') return 'off';
  return 'enforce';
}

/** Resolve the `GEZEL_IDENTITY_SCOPE` env into a mode. Default: enforce. */
export function resolveIdentityScopeMode(raw: string | undefined): TokenScopeMode {
  if (raw === 'audit') return 'audit';
  if (raw === 'off') return 'off';
  return 'enforce';
}

/**
 * Extract the project id segment from `/api/projects/<id>/...`. Returns null
 * for the bare collection (`/api/projects`, `/api/projects/`) — that's a
 * team/global route, not a project-item route, so it isn't guarded here.
 */
export function projectIdFromPath(path: string): string | null {
  const m = /^\/api\/projects\/([^/]+)(?:\/|$)/.exec(path);
  return m?.[1] ? m[1] : null;
}

export function projectScopeGuard(opts: {
  mode: TokenScopeMode;
  log?: (msg: string) => void;
  isProjectLinked?: LinkedProjectAccessCheck;
}): MiddlewareHandler {
  return async (c, next) => {
    if (opts.mode === 'off') return next();
    const auth = c.get('auth');
    // No project binding → root / ui / app token → unrestricted here.
    if (!auth?.projectId) return next();
    // Coordinator session → may operate across projects.
    if (auth.team) return next();
    const id = projectIdFromPath(c.req.path);
    if (id === null) return next(); // collection / non-item route
    if (id === auth.projectId) return next(); // own project
    const projectMatch = /^\/api\/projects\/[^/]+(\/.*)?$/.exec(c.req.path);
    const rest = projectMatch?.[1] ?? '';
    if (
      await linkedWorkspaceAccessAllowed(
        c,
        { projectId: auth.projectId },
        id,
        rest,
        opts.isProjectLinked,
      )
    ) {
      return next();
    }
    const verb = opts.mode === 'audit' ? 'WOULD-DENY' : 'DENY';
    opts.log?.(
      `[token-scope] ${verb} session=${auth.appId} scopedProject=${auth.projectId} path=${c.req.path}`,
    );
    if (opts.mode === 'audit') return next();
    return c.json(
      { error: `forbidden: token is scoped to project "${auth.projectId}", not "${id}"` },
      403,
    );
  };
}

/**
 * Team/orchestration routes a NON-coordinator (`team:false`) session must
 * not reach. Matchers are method-specific on purpose: a worker legitimately
 * GETs its own gezel/project and writes task notes/status/steps, but never
 * creates/messages gezels, creates projects/tasks, or runs a cross-gezel
 * ask. A worker's MCP subprocess was verified never to call these in its
 * normal flow (the corresponding tools are role-gated to coordinators), so
 * gating them is a pure server-side backstop. Routes NOT listed here stay
 * open — a missed team route is low marginal risk (the surface filter
 * already keeps the tool off a worker), so we err away from false-positives
 * that would break a worker. Anything genuinely missed surfaces in audit
 * logs before enforce is enabled.
 */
const TEAM_ROUTE_MATCHERS: ReadonlyArray<{ methods: readonly string[]; re: RegExp }> = [
  // Gezel orchestration: create / ensure / reset / message / mutate metadata.
  { methods: ['POST'], re: /^\/api\/gezels\/?$/ },
  { methods: ['DELETE'], re: /^\/api\/gezels\/[^/]+\/?$/ },
  { methods: ['POST'], re: /^\/api\/gezels\/ensure\/?$/ },
  { methods: ['POST'], re: /^\/api\/gezels\/reset-templates\/?$/ },
  { methods: ['POST'], re: /^\/api\/gezels\/[^/]+\/message\/?$/ },
  {
    methods: ['POST', 'PUT'],
    re: /^\/api\/gezels\/[^/]+\/(rename|about|settings|md|icon|poppetje)\/?$/,
  },
  // Cross-gezel consultation (ask_gezel).
  { methods: ['POST', 'PUT', 'DELETE'], re: /^\/api\/asks(?:\/|$)/ },
  // Project create / update / delete / roster mutation.
  { methods: ['POST'], re: /^\/api\/projects\/?$/ },
  { methods: ['PUT', 'DELETE'], re: /^\/api\/projects\/[^/]+\/?$/ },
  { methods: ['POST'], re: /^\/api\/projects\/[^/]+\/gezels\/?$/ },
  { methods: ['DELETE'], re: /^\/api\/projects\/[^/]+\/gezels\/[^/]+\/?$/ },
  // Task orchestration: create + spawn. NOT notes/status/steps (worker progress).
  { methods: ['POST'], re: /^\/api\/projects\/[^/]+\/tasks\/?$/ },
  { methods: ['POST'], re: /^\/api\/projects\/[^/]+\/tasks\/[^/]+\/spawn\/?$/ },
  // Cross-project task visibility (global list_tasks with no project filter).
  { methods: ['GET'], re: /^\/api\/tasks(?:\/|$)/ },
];

/** True when (method, path) is a team/orchestration route per the matchers. */
export function isTeamRoute(method: string, path: string): boolean {
  const m = method.toUpperCase();
  for (const matcher of TEAM_ROUTE_MATCHERS) {
    if (matcher.methods.includes(m) && matcher.re.test(path)) return true;
  }
  return false;
}

export function teamRouteGuard(opts: {
  mode: TokenScopeMode;
  log?: (msg: string) => void;
}): MiddlewareHandler {
  return async (c, next) => {
    if (opts.mode === 'off') return next();
    const auth = c.get('auth');
    if (!auth?.projectId) return next(); // root / ui / app token
    if (auth.team) return next(); // coordinator session
    if (!isTeamRoute(c.req.method, c.req.path)) return next();
    const verb = opts.mode === 'audit' ? 'WOULD-DENY' : 'DENY';
    opts.log?.(
      `[team-scope] ${verb} session=${auth.appId} scopedProject=${auth.projectId} ${c.req.method} ${c.req.path}`,
    );
    if (opts.mode === 'audit') return next();
    return c.json(
      { error: 'forbidden: this team/orchestration route requires a coordinator session' },
      403,
    );
  };
}

async function readJsonSafe(c: Context): Promise<Record<string, unknown> | null> {
  try {
    const b = await c.req.json();
    return b && typeof b === 'object' ? (b as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * The gezel a request targets — from the path (`/api/gezels/:id/...`), a
 * `?gezel=`/`?id=` query, or the JSON body (memory `search`/`save`, `POST
 * /api/sessions`). Returns null when the route names no gezel, so the guard
 * leaves it alone. The body is read ONLY for the few POST routes that carry
 * a gezelId there — and the guard only calls this for session tokens (it
 * short-circuits root/ui first), so it never touches the body of an
 * unrelated request (e.g. every existing root-token caller).
 */
export async function targetGezelId(c: Context): Promise<string | null> {
  const path = c.req.path;
  const method = c.req.method.toUpperCase();

  // /api/gezels/:id/... — :id is the gezel whose identity/state is touched.
  const gm = /^\/api\/gezels\/([^/]+)(\/.*)?$/.exec(path);
  if (gm) {
    const id = gm[1]!;
    const rest = gm[2] ?? '';
    // Collection-level segments aren't gezel ids.
    if (id === 'ensure' || id === 'reset-templates' || id === 'mention-candidates') return null;
    // `/message` addresses a RECIPIENT, not the caller's identity — the team
    // guard owns that route, so leave it (avoids double-handling).
    if (rest === '/message') return null;
    return id;
  }

  // Memory — gezel-scoped reads/writes (scope='gezel' → the id IS a gezelId).
  if (path === '/api/memory/lessons') return c.req.query('gezelId') || null;
  if (path === '/api/memory/search' && method === 'POST') {
    const b = await readJsonSafe(c);
    return typeof b?.gezelId === 'string' ? b.gezelId : null;
  }
  if (path === '/api/memory/save' && method === 'POST') {
    const b = await readJsonSafe(c);
    return b?.scope === 'gezel' && typeof b.id === 'string' ? b.id : null;
  }
  if (/^\/api\/memory\/(recent|days|day|summary)$/.test(path)) {
    return (c.req.query('scope') ?? 'gezel') === 'gezel' ? c.req.query('id') || null : null;
  }

  // Sessions — listing/creation filtered by gezel.
  if (path === '/api/sessions' && method === 'POST') {
    const b = await readJsonSafe(c);
    return typeof b?.gezelId === 'string' ? b.gezelId : null;
  }
  if (path === '/api/sessions' || path.startsWith('/api/sessions/inflight')) {
    return c.req.query('gezel') || null;
  }

  // Timeline + history — filtered by gezel via ?gezel=.
  if (
    path === '/api/timeline' ||
    path === '/api/history' ||
    /^\/api\/projects\/[^/]+\/timeline$/.test(path)
  ) {
    return c.req.query('gezel') || null;
  }

  return null;
}

export function gezelScopeGuard(opts: {
  mode: TokenScopeMode;
  log?: (msg: string) => void;
}): MiddlewareHandler {
  return async (c, next) => {
    if (opts.mode === 'off') return next();
    const auth = c.get('auth');
    if (!auth?.gezelId) return next(); // root / ui / app token (no gezel binding)
    if (auth.team) return next(); // coordinator session reads/orchestrates the crew
    const target = await targetGezelId(c);
    if (target === null || target === auth.gezelId) return next();
    const verb = opts.mode === 'audit' ? 'WOULD-DENY' : 'DENY';
    opts.log?.(
      `[gezel-scope] ${verb} session=${auth.appId} scopedGezel=${auth.gezelId} target=${target} ${c.req.method} ${c.req.path}`,
    );
    if (opts.mode === 'audit') return next();
    return c.json(
      { error: `forbidden: token is scoped to gezel "${auth.gezelId}", not "${target}"` },
      403,
    );
  };
}
