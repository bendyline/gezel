import { z } from 'zod';
import { ProjectCustomIconSchema, ProjectIconIdSchema } from '../project-icons.js';
import { ClaudePermissionModeSchema } from './claude.js';
import { CodexPermissionModeSchema } from './codex.js';
import { EntityIdSchema } from './entity-id.js';
import { ProjectKnowledgeCatalogsSchema } from './knowledge.js';

/** A credential destination is an exact HTTPS origin, never a URL path. */
export const HttpsOriginSchema = z
  .string()
  .url()
  .refine(
    (value) => {
      try {
        const url = new URL(value);
        return (
          url.protocol === 'https:' &&
          !url.username &&
          !url.password &&
          url.pathname === '/' &&
          !url.search &&
          !url.hash
        );
      } catch {
        return false;
      }
    },
    { message: 'must be an exact HTTPS origin (for example https://api.example.com)' },
  );

/**
 * Optional GitHub repo association. When set, the service ensures a local
 * checkout exists (preferring the project's `workingDir` if it already
 * contains the repo, otherwise cloning into `<workingDir>/gh/` or
 * `~/.gezel/projects/{id}/gh/`). The PAT used for clone + API access lives
 * in the shared `github` toolset, not on the project.
 */
export const ProjectGitHubSchema = z.object({
  // Accept any non-empty string. Git URLs come in many forms beyond
  // `https://`: ssh shorthand (`git@github.com:owner/repo`), local
  // filesystem paths (`/path/to/bare.git`), other-host references.
  // The strict `.url()` validator rejected the filesystem-path form
  // and broke Phase-3 worktree tests that use a local bare repo as
  // the upstream. Higher layers (the github sync code) parse the URL
  // and reject anything that doesn't shape up as a clonable ref.
  url: z.string().min(1),
  branch: z.string().optional(),
  /** Resolved absolute path to the working tree. Managed by the service. */
  checkoutDir: z.string().optional(),
  lastSyncedAt: z.string().optional(),
  /** Repo default branch (e.g. "main"), detected lazily and cached. Managed by the service. */
  defaultBranch: z.string().optional(),
});
export type ProjectGitHub = z.infer<typeof ProjectGitHubSchema>;

/**
 * One bound external-data source on a project. The credential lives in the
 * SecretStore (keyed `connector-<type>` / `id`), never here — this carries
 * only the binding + its opaque, adapter-shaped incremental-sync cursor.
 * Mail accounts are ordinary bindings (`type: mail-gmail` / `mail-imap` / …);
 * the historical `project.mail` stack was retired in the connector overhaul.
 */
export const ProjectConnectorBindingSchema = z.object({
  /** Stable binding id; also the SecretStore `fieldId` + corpus-slug seed. */
  id: z.string().min(1),
  /** The connector-type catalog id, e.g. `mail-gmail`, `linear-issues`. */
  type: z.string().min(1),
  /** Catalog source the type resolved from (provenance/pin). */
  sourceId: z.string().optional(),
  /** Pinned connector-type version. */
  version: z.string().optional(),
  displayName: z.string().optional(),
  /**
   * Artifact-relative corpus root (`data/<corpusName>`), resolved once at bind
   * time and never recomputed — renaming a binding must not strand its corpus.
   */
  corpusDir: z.string().optional(),
  /** Per-binding config, validated at bind time against the type's `configSchema`. */
  config: z.record(z.string(), z.unknown()).default({}),
  /** Opaque, adapter-shaped incremental-sync cursor. Persisted so resync resumes. */
  cursor: z.unknown().optional(),
  /** Pause syncing without unbinding. */
  disabled: z.boolean().optional(),
  /**
   * Why a device binding is paused. `emergency-stop` is set by the panic
   * stop and cleared only by the person resuming that camera.
   */
  disabledReason: z.enum(['user', 'emergency-stop']).optional(),
  /**
   * The type's driver, stamped at bind time so loops can tell a device
   * binding (kept running by the live host) from a synced one without a
   * catalog read. Absent on bindings created before device connectors.
   */
  driver: z.enum(['mcp', 'script', 'spectral', 'native', 'device']).optional(),
  /**
   * The account the person signed in with, as the provider reported it at
   * sign-in (Google, Microsoft). Absent for other sign-ins and for bindings
   * made before it was recorded.
   */
  account: z.string().optional(),
  /**
   * The person allowed models that do not run on this computer to read what
   * this connection brings in. Read through `connectionKeepsLocal`: only the
   * types that ask (a Google account's data) stay local without it. A camera
   * keeps its own switch in `config`. Only the person's own app sets it.
   */
  allowCloudModels: z.boolean().optional(),
  lastSyncedAt: z.string().optional(),
  /** Last sync error, surfaced in the UI; cleared on the next success. */
  lastError: z.string().optional(),
  /**
   * Its passes have not reached the service since `since`: this computer had
   * no network (`offline`), or `host` did not answer. A waiting state, not an
   * error; it retries soon and clears on the next pass that gets through.
   */
  unreachable: z
    .object({ since: z.string(), offline: z.boolean(), host: z.string().optional() })
    .optional()
    .catch(undefined),
});
export type ProjectConnectorBinding = z.infer<typeof ProjectConnectorBindingSchema>;

/**
 * Per-project override of the ambient voorman-nudge cadence. Missing
 * fields inherit from the global defaults (`GezelConfig.projectNudge`).
 * Set `enabled: false` to silence nudges on a specific project.
 */
export const ProjectNudgeConfigSchema = z.object({
  enabled: z.boolean().optional(),
  rapidIntervalMs: z.number().int().positive().optional(),
  slowIntervalMs: z.number().int().positive().optional(),
  recentActivityWindowMs: z.number().int().positive().optional(),
  rapidAttemptsBeforeBackoff: z.number().int().positive().optional(),
  /**
   * Grace period applied to the very first nudge a project ever
   * receives, measured from `project.createdAt`. Default per tempo;
   * setting `0` opts out (legacy behavior — first nudge fires as
   * soon as the rapid interval allows).
   */
  firstNudgeGraceMs: z.number().int().nonnegative().optional(),
});
export type ProjectNudgeConfig = z.infer<typeof ProjectNudgeConfigSchema>;

/**
 * Runtime state the scheduler updates after each nudge decision. Persisted
 * on `project.json` so cadence survives restarts. Not user-editable.
 */
export const ProjectNudgeStateSchema = z.object({
  lastNudgedAt: z.string().optional(),
  consecutiveRapidNudges: z.number().int().nonnegative().optional(),
});
export type ProjectNudgeState = z.infer<typeof ProjectNudgeStateSchema>;

/**
 * Every value a project's `selectedView` may hold, including view ids this
 * build doesn't know (see core `project-views.ts`).
 */
export const PROJECT_VIEW_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

/**
 * Optional visibility overrides for the supporting tabs on a project.
 * Missing fields preserve the UI's historical defaults: most tabs are visible,
 * while `map` — the Views tab, historically the Village — keeps its
 * view-aware auto visibility. Chat and Settings are structural entry points
 * and therefore are not configurable here; Output remains capability-driven
 * by previewable content.
 */
export const ProjectTabVisibilitySchema = z
  .object({
    overview: z.boolean().optional(),
    tasks: z.boolean().optional(),
    approvals: z.boolean().optional(),
    workspace: z.boolean().optional(),
    artifacts: z.boolean().optional(),
    map: z.boolean().optional(),
  })
  .strict();
export type ProjectTabVisibility = z.infer<typeof ProjectTabVisibilitySchema>;

/**
 * Policy for workspace mutations that pass through Gezel-managed sinks
 * (builtin MCP tools, scripts, schedulers, and Store workspace routes).
 * Provider-native harnesses such as Codex CLI have their own sandbox posture.
 */
export const ProjectManagedWorkspaceWritePolicySchema = z.enum(['auto', 'allow', 'deny']);
export type ProjectManagedWorkspaceWritePolicy = z.infer<
  typeof ProjectManagedWorkspaceWritePolicySchema
>;

/**
 * Provenance recorded on `project.json` when a custom project type is applied
 * (see docs/project-types.md). Captures which type + version + source
 * outfitted the project, and the param values collected at adoption (used to
 * render the about/mission templates and seed files). Enables later
 * refresh/upgrade against the installed type version.
 */
export const ProjectTypeProvenanceSchema = z.object({
  /** Catalog id of the applied project type. */
  id: z.string(),
  /** Type version installed at adoption. */
  version: z.string(),
  /** Catalog source the type resolved from (`bundled` | `local` | `community` | …). */
  source: z.string(),
  /** Param values collected at adoption, substituted into templates + seed files. */
  params: z.record(z.string(), z.unknown()).optional(),
  /** ISO timestamp of adoption. */
  appliedAt: z.string(),
  /** Maker's mark inherited from the type at adoption. */
  icon: ProjectIconIdSchema.optional(),
  /**
   * The type's catalog category at adoption (`code`, `money`, …), so a project
   * can be told apart without the catalog (see projectHoldsCode). A string, so
   * a category a newer catalog adds never fails to parse a project.
   */
  category: z.string().optional(),
  /**
   * The person (or a caller acting for them) asked for this exact version.
   * Automatic app updates leave a pinned project alone; an update the
   * person approves clears the pin.
   */
  pinned: z.boolean().optional(),
});
export type ProjectTypeProvenance = z.infer<typeof ProjectTypeProvenanceSchema>;

/** One seed file the applied project type wrote into the workspace. */
export const AppliedSeedRecordSchema = z.object({
  /** Workspace-relative path; artifact seeds are prefixed `artifacts/`. */
  path: z.string(),
  /** sha256 (hex) of the rendered content as last written by an apply. */
  sha256: z.string(),
  /** Type version that wrote this content. */
  typeVersion: z.string(),
  writtenAt: z.string(),
});
export type AppliedSeedRecord = z.infer<typeof AppliedSeedRecordSchema>;

/** One script the applied project type installed into the project's `scripts/`. */
export const AppliedScriptRecordSchema = z.object({
  name: z.string(),
  /** sha256 (hex) of the whole file as last written, provenance header included. */
  sha256: z.string(),
  typeVersion: z.string(),
});
export type AppliedScriptRecord = z.infer<typeof AppliedScriptRecordSchema>;

/** sha256 (hex) of a project document as the app last rendered it. */
export const AppliedDocRecordSchema = z.object({ sha256: z.string() });
export type AppliedDocRecord = z.infer<typeof AppliedDocRecordSchema>;

/**
 * The overlay manifest: which files the applied project type deployed, and
 * what the app-owned content hashed to. Stored per-machine in the project's
 * private sidecar (`projectTypeOverlayFile`), never in the workspace — it is
 * how a later apply distinguishes a user-modified seed (kept under
 * `seedPolicy: 'preserve'`) from a stale-but-untouched one (refreshed), and
 * how an app update tells an edited script or about.md from one the app wrote.
 * `scripts` and `docs` are absent on overlays written before app updates
 * existed; readers fall back to comparing with the catalog's older version.
 */
export const ProjectTypeOverlaySchema = z.object({
  schemaVersion: z.literal(1),
  typeId: z.string(),
  typeVersion: z.string(),
  appliedAt: z.string(),
  seeds: z.array(AppliedSeedRecordSchema).default([]),
  scripts: z.array(AppliedScriptRecordSchema).optional(),
  docs: z
    .object({
      about: AppliedDocRecordSchema.optional(),
      mission: AppliedDocRecordSchema.optional(),
    })
    .optional(),
});
export type ProjectTypeOverlay = z.infer<typeof ProjectTypeOverlaySchema>;

/**
 * Project shape: what the project's main gezel does. Every project is
 * assigned one main gezel (`voormanGezelId`, whatever the shape). In `crew`
 * (the default) they are a crew lead, who recruits specialists and hands the
 * work out. In `solo` they do the work themselves, start to finish, in their
 * own role (usually a Builder), and team-management MCP tools are stripped
 * from every session scoped here.
 */
export const ProjectModeSchema = z.enum(['crew', 'solo']);
export type ProjectMode = z.infer<typeof ProjectModeSchema>;

const ProjectObject = z.object({
  id: EntityIdSchema,
  name: z.string(),
  description: z.string().optional(),
  /** Explicit maker's-mark override. Missing inherits from the project type. */
  icon: ProjectIconIdSchema.optional(),
  /**
   * The project's own icon art (a drawn mark or an uploaded picture), shown
   * in place of the mark. The file sits beside `project.json`; this record is
   * written only by the icon routes. Lenient, so a bad hand edit drops the
   * art instead of hiding the project.
   */
  customIcon: ProjectCustomIconSchema.optional().catch(undefined),
  workingDir: z.string().optional(),
  /** Optional gezel that acts as the project's voorman (foreman). Surfaces in
   *  the project detail pane, flows into the system prompt when a session is
   *  scoped here. For solo projects (`mode === 'solo'`) this same field
   *  holds the project's Builder — the data is unchanged, only the
   *  label flips. */
  voormanGezelId: z.string().optional(),
  /**
   * Internal marker: ISO timestamp of the one-time automatic voorman
   * assignment. The indexer ensures every project ends up with a voorman
   * — adopting the `@project` gezel minted from an AGENTS.md/CLAUDE.md, or
   * (when there's no instruction file) promoting an existing roster gezel.
   * Set once a voorman has been ensured so a later *manual* clear isn't
   * silently re-populated on the next scan. Not user-editable; absent on
   * projects last written before this field existed.
   */
  voormanAutoAssignedAt: z.string().optional(),
  /**
   * Roster — gezels that have been pulled into this project. Populated
   * automatically the first time a gezel is set as voorman, opens a
   * session scoped here, is pinged via `message_gezel` / `ask_gezel`,
   * or is assigned to a task; can also be edited explicitly via the
   * `add_gezel_to_project` / `remove_gezel_from_project` MCP tools.
   *
   * Advisory: not used to gate access — any gezel can still chat or be
   * assigned to a task here; the roster is for "team" UX surfacing,
   * notification scoping, and tracking who actually does work in the
   * project. Order is not significant. Missing on disk → empty roster
   * (back-compat with every project written before this field
   * existed).
   */
  gezelIds: z.array(z.string()).optional(),
  /**
   * One-way links to other projects whose indexed knowledge and workspace
   * files are available from this project. A link from A to B does not make A
   * visible from B. The shared documents library is intentionally absent: it
   * is an implicit search source for every project.
   */
  linkedProjectIds: z.array(EntityIdSchema).max(32).optional(),
  /**
   * Suggested-work keys the user has dismissed ("don't offer this again
   * here"). Advisory UI state, same spirit as `gezelIds`: enabling a
   * dismissed key un-dismisses it, and a materialized host always
   * outranks a dismissal. Keys are the stable suggested-work identities
   * (`gezel-template:<templateId>:<craftbookId>[#N]` /
   * `project-type:<typeId>:<scheduleKey>`). Deliberately not exposed
   * through the model-facing `update_project` MCP tool.
   */
  suggestedWorkDismissed: z.array(z.string()).optional(),
  /**
   * Shared per-project configuration values ("project properties") that
   * craftbook params and features draw from — e.g. `content.language`,
   * the designated language a translator gezel targets. Keys are ids
   * from the well-known registry in `project-properties.ts`, but unknown
   * ids are allowed (the registry improves display, it doesn't gate).
   * Values are plain strings; empty string is treated as unset.
   */
  properties: z.record(z.string(), z.string()).optional(),
  /**
   * Project shape. `crew` (the default) is the original behavior — the
   * voorman recruits and coordinates a team of specialists. `solo` is a
   * "job" — a single Builder (stored in
   * `voormanGezelId`) handles the whole project themselves; team-
   * management MCP tools are stripped from their session, and the
   * Meester is instructed not to nominate other gezels. Missing → `crew`
   * for back-compat with every project on disk before this field
   * existed.
   */
  mode: ProjectModeSchema.optional(),
  /**
   * Optional custom label for this project's lead gezel, overriding the
   * mode-based default ("Voorman" / "Builder") everywhere the UI
   * renders it. Set by a project type at adoption (e.g. checkers →
   * "Opponent"); absent → the mode default. The data field stays
   * `voormanGezelId` — only the label changes.
   */
  leadLabel: z.string().optional(),
  /**
   * Lean-agent profile (set by a project type at adoption, e.g. checkers).
   * When true, sessions here get a minimal tool surface (the type's script
   * tools + `ask_user_question` only) and a lean prompt (no developer-agent
   * scaffolding). Keeps small local models from being overwhelmed on a
   * focused single-purpose task. Absent → the full agent profile.
   */
  leanProfile: z.boolean().optional(),
  /**
   * Per-project workspace-indexing switch. Missing/true preserves the
   * historical behavior: structural discovery plus the content-index refresh
   * run in the background. `false` opts this project out entirely — useful for
   * lightweight stateful project types such as board games or language
   * practice, whose small JSON workspace does not benefit from code search,
   * maps, summaries, or reviews.
   *
   * This does not disable chat/session history, memories, or the global
   * document index. Project-type manifests may seed the value at adoption and
   * the user can override it later in Project Settings.
   */
  indexingEnabled: z.boolean().optional(),
  /**
   * Per-project switch for overnight bug fixing. Missing = ON, which is
   * deliberate: the capability already gates itself on the project having
   * both a Boekwachter and a developer on the roster, so a user who assembled
   * that crew has asked for it. This field exists to turn it OFF without
   * disbanding the crew.
   *
   * Nothing it produces touches the workspace — the developer drafts
   * diffpacks the user applies — but it does spend model time overnight, so
   * the off switch has to exist and has to be findable.
   */
  nightlyFixesEnabled: z.boolean().optional(),
  /**
   * Whether spreadsheets and large data files in the workspace are turned into
   * queryable tables. Missing = on, deliberately: the capability already gates
   * itself on a file being too big to simply read, so it only fires where
   * reading is not an option anyway.
   *
   * It spends CPU and disk rather than model time, and it writes only into the
   * reserved `artifacts/tabular/` cache — but a project full of data fixtures
   * has no use for it, so the off switch has to exist and has to be findable.
   */
  workspaceTablesEnabled: z.boolean().optional(),
  /**
   * Which knowledge catalogs are in scope for sessions here. Absent =
   * inherit the user's global enabled set. Unresolvable refs under
   * 'selected' are retained so a restored project regains its selection
   * when the catalog is reinstalled.
   */
  knowledgeCatalogs: ProjectKnowledgeCatalogsSchema.optional(),
  github: ProjectGitHubSchema.optional(),
  connectors: z.array(ProjectConnectorBindingSchema).optional(),
  nudgeConfig: ProjectNudgeConfigSchema.optional(),
  nudgeState: ProjectNudgeStateSchema.optional(),
  /**
   * Per-project visibility for optional top-level tabs. Omitted keys preserve
   * the UI's historical default. Project-type manifests may seed these flags
   * during adoption and the user can override them later from Project Settings.
   */
  tabVisibility: ProjectTabVisibilitySchema.optional(),
  /**
   * Whether the Output pane is shown for this project. Absent follows the
   * capability default (a previewable workspace `index.html`, or a project
   * type that pins a dashboard page); an explicit boolean is the user's own
   * toggle and always wins.
   *
   * It lives on the project rather than only in the renderer's localStorage
   * because the desktop shell's origin moves whenever the daemon falls back
   * off the canonical port, which silently discards every localStorage
   * preference. Same reasoning as `sidebarSide` and the theme preference,
   * which mirror to the config for exactly this failure.
   */
  outputPaneVisible: z.boolean().optional(),
  /** Restore this project's Output page expanded within the main workspace. */
  outputPaneMaximized: z.boolean().optional(),
  /**
   * Whether the project chat shows its threads bar: the band of task and
   * thread cards above the conversation. Missing = hidden, deliberately: for
   * most projects it showed a lone "New thread" card that took a row and said
   * nothing. Project Settings turns it on. Read through
   * `projectShowsThreadsBar`.
   */
  threadsBarVisible: z.boolean().optional(),
  /**
   * The view the Views tab last showed (`village`, `diagram`, …). Kept here
   * for the same reason as `outputPaneVisible`. Stored as a plain string so
   * an id from a newer build survives; `resolveProjectView` passes over one
   * this build doesn't offer. Lenient: a bad hand edit drops the field
   * instead of hiding the project.
   */
  selectedView: z.string().regex(PROJECT_VIEW_ID_PATTERN).optional().catch(undefined),
  /**
   * Policy for Gezel-managed workspace mutations. `auto` (and an absent
   * value) permits internal workspaces and denies external `workingDir`s;
   * `allow` and `deny` are explicit user choices. Provider-native harnesses
   * are resolved separately through their own permission posture.
   */
  managedWorkspaceWritePolicy: ProjectManagedWorkspaceWritePolicySchema.optional(),
  /**
   * Legacy persistence field. New writers use `managedWorkspaceWritePolicy`;
   * readers retain this boolean so existing project.json files remain valid.
   *
   * @deprecated Use `managedWorkspaceWritePolicy` and the centralized
   * `projectManagedWorkspaceWritable` resolver.
   */
  allowGezelWrites: z.boolean().optional(),
  /**
   * Per-project Codex execution posture selected from the project status bar.
   * It overrides per-gezel/install Codex defaults so the visible control is
   * authoritative for every Codex session in this project.
   */
  codexPermissionMode: CodexPermissionModeSchema.optional(),
  /**
   * Per-project Claude CLI posture selected from the project status bar.
   * It overrides per-gezel/install Claude defaults for every Claude session
   * in this project.
   */
  claudePermissionMode: ClaudePermissionModeSchema.optional(),
  /**
   * Operational state for ambient gezel work on this project.
   *
   * - `active` (default when unset): normal operation. Meester nudges
   *   fire, task phase auto-advance dispatches handoffs, cron ticks
   *   record, and pending work rehydrates on boot.
   * - `readonly`: the project is paused for review/audit. All of the
   *   above pause. Chat still works — gezels can answer direct user
   *   questions — but no ambient work fires. No write-blocking in this
   *   pass; revisit once we see how it lands.
   * - `inactive`: deliberately paused. Identical ambient-pause semantics as
   *   `readonly` for now; unlike `archived`, an inactive project remains in
   *   the primary project navigation.
   * - `stable`: the project has come to rest — all its tasks are
   *   terminal (complete/canceled), so there is nothing to advance.
   *   Ambient nudges pause (same gate as readonly/inactive) but, unlike
   *   those deliberate user pauses, `stable` is a SOFT, automatic state:
   *   the task lifecycle sets it (last active task closed → stable) and
   *   clears it (any new or resumed task → active; see
   *   `TaskManager.reactivateProject`). It exists so a finished project
   *   stops pinging its voorman "anything stuck?" without the user or a
   *   weak local model having to take an explicit action. Reversible and
   *   non-destructive; chat and direct tool calls keep working.
   */
  status: z.enum(['active', 'readonly', 'inactive', 'stable']).optional(),
  /**
   * Bury this project in the navigation without deleting it. Archived
   * projects remain available from the dedicated section in the full
   * Projects view. The Store enforces `archived: true` => `status: inactive`
   * so background work cannot continue on a buried project.
   *
   * Missing/false means visible in the ordinary project UX, preserving
   * compatibility with projects written before archiving existed.
   */
  archived: z.boolean().optional(),
  /**
   * Per-project override of the `run_nodejs_script` wall-clock
   * timeout. Clamped between 30 seconds and 30 minutes. Missing →
   * the service-side default (5 min) applies.
   */
  workspaceScriptTimeoutMs: z
    .number()
    .int()
    .min(30_000)
    .max(30 * 60_000)
    .optional(),
  /**
   * Named credentials this project is explicitly allowed to use.
   * Credentials are stored once globally in `SecretStore`; a grant
   * here is the explicit user-driven permission for scripts or MCP
   * tools running in this project to resolve the named credential.
   * Missing → no credentials granted. See `scripts/dispatcher.ts`
   * and `secrets/registry.ts` for resolution.
   */
  grantedCredentials: z.array(z.string()).optional(),
  /**
   * Advanced exact-origin bindings for toolset credentials. Built-in provider
   * credentials are service-pinned and webhook credentials follow the
   * configured webhook URL, so entries for those names are ignored.
   */
  credentialAllowedOrigins: z.record(z.string(), z.array(HttpsOriginSchema)).optional(),
  /**
   * Explicit user override of the project's type (an id from the bundled
   * project-type taxonomy, see `project-types/taxonomy.ts`). When set, it
   * wins over `detectedProjectType` for craftbook suggestions. Cleared
   * (unset) → fall back to auto-detection. Missing on every project written
   * before this field existed.
   */
  projectTypeId: z.string().optional(),
  /**
   * Auto-detected project type, recomputed on each content-index scan from
   * the workspace file mix + about/mission text. Not user-editable — the
   * user expresses an override via `projectTypeId`. Absent until the first
   * scan classifies the project (or when nothing scores above the floor).
   */
  detectedProjectType: z
    .object({
      id: z.string(),
      score: z.number(),
      scannedAt: z.string(),
    })
    .optional(),
  /**
   * Provenance of an applied custom project type (see docs/project-types.md).
   * Distinct from `projectTypeId`, which is the taxonomy id used for craftbook
   * suggestion: a custom type stamps this on adoption and, when it `extends` a
   * taxonomy id, ALSO sets `projectTypeId` so detection-based suggestion
   * inherits. Absent on projects created without a custom type.
   */
  projectType: ProjectTypeProvenanceSchema.optional(),
  /**
   * Filesystem ownership boundary. Missing/`user` is ordinary per-account
   * state. `machine-shared` is a grandfathered project mounted from the
   * installer-managed shared root and operated on by this user's daemon.
   * The engine broker never opens the project or receives its paths.
   */
  storageScope: z.enum(['user', 'machine-shared']).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
/**
 * Named so the project responses print this name rather than the whole
 * project again, about 7 KB each and mostly too far apart for gzip to fold.
 * Named through the object for the reason `GezelConfigZodSchema` (./api.ts)
 * is.
 */
export interface ProjectZodSchema extends z.ZodObject<(typeof ProjectObject)['shape']> {}
export const ProjectSchema: ProjectZodSchema = ProjectObject;
export type Project = z.infer<typeof ProjectSchema>;

/**
 * Resolve a project's effective type id: the explicit user override wins,
 * else the auto-detected type, else none. Shared by the craftbooks route and
 * the settings UI so "what type is this" is answered the same way everywhere.
 */
export function resolveProjectTypeId(project: {
  projectTypeId?: string;
  detectedProjectType?: { id: string };
}): string | undefined {
  return project.projectTypeId ?? project.detectedProjectType?.id;
}

/**
 * True when the project allows ambient (non-user-initiated) gezel work —
 * meester nudges, auto-phase-advance handoffs, cron ticks, boot-time
 * rehydration. Treats missing `status` as `active` for backwards
 * compatibility with every project on disk before this field existed.
 */
export function projectAllowsAmbientWork(project: {
  status?: 'active' | 'readonly' | 'inactive' | 'stable';
}): boolean {
  const status = project.status ?? 'active';
  // `stable` joins readonly/inactive here: a finished project gets no
  // ambient nudges. The difference is purely in how it's set/cleared
  // (automatic via the task lifecycle vs. a deliberate user choice) —
  // for the scheduler's purposes they're all "don't nudge."
  return status === 'active';
}

/**
 * True when this daemon may START work on the project with nobody asking:
 * boot-time resumption, cron ticks, nudges, stuck-step re-drives, the night
 * shift. Narrower than {@link projectAllowsAmbientWork}, which also gates the
 * continuation of a run someone started.
 *
 * A machine-shared project never qualifies. Every local account can write its
 * definition and its task files, so an active task found there may have been
 * planted by another account; running it here would run it with this
 * account's credentials, providers and folders. Work in a shared project
 * starts only when someone using this account starts it.
 */
export function projectAllowsUnattendedWork(project: {
  status?: 'active' | 'readonly' | 'inactive' | 'stable';
  storageScope?: 'user' | 'machine-shared';
}): boolean {
  return project.storageScope !== 'machine-shared' && projectAllowsAmbientWork(project);
}

/**
 * True when a project's device connectors (cameras) may run and its lookouts
 * may act. Deliberately wider than {@link projectAllowsAmbientWork}: the task
 * lifecycle sets `stable` on its own once the last task finishes, and a
 * camera that went deaf because a craftbook run completed would be a bug.
 * Only a person's explicit choice (readonly, inactive, archived) stops it.
 */
export function projectAcceptsLiveWork(project: {
  status?: 'active' | 'readonly' | 'inactive' | 'stable';
  archived?: boolean;
}): boolean {
  if (project.archived) return false;
  const status = project.status ?? 'active';
  return status === 'active' || status === 'stable';
}

/** True when a binding drives local hardware rather than syncing a source. */
export function isDeviceConnectorBinding(binding: { driver?: string }): boolean {
  return binding.driver === 'device';
}

/**
 * Who picks up work nobody in particular owns: the project's voorman, or, in
 * the Default project (which never gets one), the Meester. Only for
 * ownership. Do not feed it to voorman nudges or the voorman tool filter:
 * the Meester's front-door chat lives in Default, and treating it as an
 * ordinary voorman there re-prompts every casual turn and swaps out its
 * delegation tools.
 */
export function projectLeadGezelId(
  project: { id: string; voormanGezelId?: string },
  meesterGezelId: string | undefined,
): string | undefined {
  return project.voormanGezelId ?? (project.id === 'default' ? meesterGezelId : undefined);
}

/**
 * True when `gezelId` is the project's main gezel: the one it is assigned
 * to, a crew lead in a `crew` project and the one who does the work in a
 * `solo` one. The field is named for the first shape only because it
 * predates the second. This is what the star marks.
 */
export function isProjectMainGezel(
  project: { voormanGezelId?: string | undefined } | null | undefined,
  gezelId: string | undefined,
): boolean {
  return Boolean(gezelId) && project?.voormanGezelId === gezelId;
}

/**
 * True when the project has not opted out of overnight bug fixing. Missing =
 * on; see `nightlyFixesEnabled`. This is only the *user's* half of the gate —
 * the planner additionally requires a Boekwachter and a developer on the
 * roster, and `projectAllowsAmbientWork`.
 */
export function projectAllowsNightlyFixes(project: {
  nightlyFixesEnabled?: boolean;
}): boolean {
  return project.nightlyFixesEnabled !== false;
}

/** True when the project chat shows its threads bar. Missing = hidden. */
export function projectShowsThreadsBar(project: { threadsBarVisible?: boolean }): boolean {
  return project.threadsBarVisible === true;
}

/**
 * True when the project has not opted out of deriving tables from its own
 * spreadsheets and data files. Missing = on; see `workspaceTablesEnabled`.
 * The size threshold is the other half of the gate.
 */
export function projectAllowsWorkspaceTables(project: {
  workspaceTablesEnabled?: boolean;
}): boolean {
  return project.workspaceTablesEnabled !== false;
}

export const InstalledPackageSchema = z.object({
  name: z.string(),
  version: z.string(),
});
export type InstalledPackage = z.infer<typeof InstalledPackageSchema>;

const ProjectDetailShape = {
  packages: z.array(InstalledPackageSchema),
  /** Contents of `documents/about.md` inside the project, if present. */
  about: z.string().optional(),
  /** Contents of `documents/missionObjectives.md`, if present. */
  missionObjectives: z.string().optional(),
};
/**
 * Named for the reason {@link ProjectZodSchema} is, through the extension so
 * its own declaration does not write the project out again either.
 */
export interface ProjectDetailZodSchema
  extends z.ZodObject<z.core.util.Extend<ProjectZodSchema['shape'], typeof ProjectDetailShape>> {}
export const ProjectDetailSchema: ProjectDetailZodSchema = ProjectSchema.extend(ProjectDetailShape);
export type ProjectDetail = z.infer<typeof ProjectDetailSchema>;

export const ProjectFileEntrySchema = z.object({
  name: z.string(),
  path: z.string(),
  isDirectory: z.boolean(),
  /** File mtime (ms epoch). Populated only when the caller opts into stats. */
  mtimeMs: z.number().optional(),
  /** File size in bytes. Populated only when the caller opts into stats. */
  size: z.number().optional(),
});
export type ProjectFileEntry = z.infer<typeof ProjectFileEntrySchema>;

// ── Deprecated aliases — Git/GitHub naming realignment ──
/** @deprecated Use {@link ProjectGitHubSchema}. */
export const ProjectGithubSchema = ProjectGitHubSchema;
/** @deprecated Use {@link ProjectGitHub}. */
export type ProjectGithub = ProjectGitHub;
