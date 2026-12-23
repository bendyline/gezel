import type { GateScriptRef } from '../schemas/gate.js';
import { roleForMatching } from './plain-names.js';
import type { ModelTier } from './tier.js';
import { tierAtLeast } from './tier.js';

/**
 * ─ Roles as capability contracts ─────────────────────────────────────
 *
 * A role is not a persona — it is a declared bundle of what the system
 * does with it. Historically those facets were scattered: the toolset kit
 * lived in `chat/role-tool-filter`, the tuning profile in each gilde
 * template manifest, the about text in the catalog, and the "gate
 * vocabulary" only existed implicitly. This module makes the bundle
 * explicit and is the single source of truth for:
 *
 *   - `toolsetGroups`          — the MCP kit (was ROLE_TOOLSET_GROUPS)
 *   - `suggestedTuningProfile` — sampling preset (was template-only)
 *   - `gateAffinity`           — NEW: the checks a role's deliverables
 *                                default to (a Researcher cites + grounds
 *                                the way a Developer parses + tests)
 *   - `defaultBooks`           — NEW: craftbook templates the role runs well
 *   - `capabilityFloor`        — NEW: min model tier for unsupervised steps
 *
 * The about template stays in the catalog (it's prose, versioned with the
 * gallery); everything mechanical lives here. `chat/role-tool-filter` and
 * the tuning resolver read from this registry rather than re-declaring.
 *
 * {@link resolveRoleId} preserves the old `canonicalRoleKey` lookup
 * (exact-match a canonical id, else substring-match the alias table, else
 * null → DEFAULT_TOOLSET_GROUPS). Adding a brand-new canonical id would
 * change tool filtering AND the delegation/implementer classification that
 * keys off the canonical string; template-only
 * roles (builder → developer, boekwachter → default) continue to resolve
 * via the alias/fallback paths. Later additions include
 * `generalist` (generalist mode v2): a task pinned to a single owner needs
 * a kit that is the union of what its steps' specialists would carry, and
 * its implementer classification is spelled out explicitly in
 * `role-tool-filter` (`DIRECT_IMPLEMENTER_ROLES`) and `session-tool-surface`
 * (`isImplementationRole`). `conversationalist` carries a small research
 * and adviser kit without being classified as a delegation-only role.
 */

export type RoleId =
  | 'conversationalist'
  | 'meester'
  | 'voorman'
  | 'reviewer'
  | 'researcher'
  | 'copywriter'
  | 'designer'
  | 'image-generator'
  | 'video-generator'
  | 'developer'
  | 'web-developer'
  | 'planner'
  | 'curator'
  | 'generalist';

/**
 * Gilde template id of the Generalist persona — the gezel a task gets in
 * generalist mode when nobody pinned an owner. The solo-kickoff lead stays
 * the `builder` template; the two are different characters for different
 * shapes of work.
 */
export const GENERALIST_TEMPLATE_ID = 'generalist';

export interface RoleDefinition {
  /** Canonical role id — also the toolset-kit key. */
  id: RoleId;
  /** Human label. */
  label: string;
  /** One-line capability summary. */
  summary: string;
  /**
   * MCP toolset groups (ids into BUILTIN_TOOLSETS) the role's gezels get
   * by default. Group lists are conservative: a missing-but-needed group
   * is worse than a couple extras; user toolsets add/remove from here.
   */
  toolsetGroups: readonly string[];
  /** Allow adviser consultation and craftbook launch without the team-management toolset. */
  teamScope?: boolean;
  /**
   * Soft tuning-profile default (a `KNOWN_PROFILE_IDS` value). The
   * per-gezel pick and install default always win; this is the role's
   * sensible baseline. Omitted where the role has no opinion.
   */
  suggestedTuningProfile?: string;
  /**
   * The gate vocabulary this role is expected to clear — standard-scope
   * check scripts that fit the role's typical deliverable. Inputs are
   * usually omitted here (bound to the concrete deliverable at the point
   * of use); this is the menu, not a turnkey gate. Empty for coordinators
   * (no deliverable) and for developer-family roles whose gates are
   * task-specific build/test checks supplied by the craftbook.
   */
  gateAffinity: readonly GateScriptRef[];
  /** Craftbook template ids (catalog folder names) this role runs well. */
  defaultBooks: readonly string[];
  /** Minimum model tier to run this role's steps unsupervised. */
  capabilityFloor: ModelTier;
}

/** Build a standard-scope gate-script ref (the gateAffinity vocabulary). */
function std(name: string, inputs?: Record<string, unknown>): GateScriptRef {
  return inputs ? { name, scope: 'standard', inputs } : { name, scope: 'standard' };
}

export const ROLES: Record<RoleId, RoleDefinition> = {
  conversationalist: {
    id: 'conversationalist',
    label: 'Conversationalist',
    summary:
      'Talks, researches, and writes in conversation; brings in advisers or craftbooks when useful.',
    toolsetGroups: [
      'memory',
      'documents-readonly',
      'web',
      'interaction',
      'advisers',
      'craftbook-launch',
      'tasks-readonly',
      'handboek',
    ],
    teamScope: true,
    suggestedTuningProfile: 'thinking-general',
    gateAffinity: [],
    defaultBooks: [],
    capabilityFloor: 'tiny',
  },
  // Meester surface, post-trim: `tasks-readonly` plus the narrow
  // `craftbook-launch` front door, and `task-oversight` to pause, resume,
  // cancel, reassign and annotate what it launched — Default has no voorman,
  // so the Meester is the only one who can manage its craftbook runs. Step
  // advancing and completion still live with the assignee.
  // No `web` group (research routes through ask_specialist({ role:
  // 'researcher' }) — one schema vs. five web tools, meaningful for
  // tier:medium locals).
  meester: {
    id: 'meester',
    label: 'Meester',
    summary: 'Coordinator: delegates work across the crew; does not build directly.',
    toolsetGroups: [
      'team-management',
      'tasks-readonly',
      'task-oversight',
      'craftbook-launch',
      'craftbooks',
      'artifacts',
      'memory',
      'documents',
      // No `doc-intel` / `entity-intel`: workspace-scoped office-document and
      // cross-file entity reading is work the Meester delegates along with the
      // rest of the reading. `search_documents` (in `documents`) is the one
      // library-content reach it keeps, because nothing else finds what a
      // human filed there.
      'interaction',
      'history',
      'handboek',
    ],
    suggestedTuningProfile: 'thinking-precise',
    gateAffinity: [],
    defaultBooks: ['status-report', 'weekly-review'],
    capabilityFloor: 'medium',
  },
  // Voorman gets `workspace-fs-read` (NOT -write) so they can investigate
  // a reported bug and produce a meaningful handoff, then delegate the fix
  // to a developer. Write/exec stay off so they don't drift into building.
  // No `web` (same reasoning as Meester) — keeps the roster off the tiny-
  // local stall threshold.
  //
  // No `code-intel` either: symbol-level navigation
  // (outline_file / find_symbol / read_symbol / find_references / map_repo /
  // search_code) is the DEVELOPER's surface — the voorman reads to diagnose
  // (workspace-fs-read covers read_file/grep_files/find_files) and then
  // delegates the deep code work. Those 6 tools were ~pure roster tax on a
  // coordinator that never calls them, and on a medium local model (the
  // qwen3.6-27b/MLX 37K-token prefill stall) every tool schema costs
  // first-token latency. Removing the group also keeps the voorman under the
  // tier cap so its REAL tools (tasks/craftbooks/delegation) aren't evicted.
  voorman: {
    id: 'voorman',
    label: 'Crew Lead',
    summary: 'Foreman: triages, diagnoses, and routes work to specialists; read-only investigator.',
    toolsetGroups: [
      'team-management',
      'tasks',
      'craftbooks',
      'artifacts',
      'data-tables',
      'documents',
      'doc-intel',
      'memory',
      'interaction',
      'history',
      'workspace-fs-read',
      'handboek',
    ],
    suggestedTuningProfile: 'thinking-general',
    gateAffinity: [],
    defaultBooks: ['root-cause-investigation', 'release-readiness-review', 'bug-fix-tdd'],
    capabilityFloor: 'medium',
  },
  // Reviewer: full read+write+git surface plus `web` (and Playwright via
  // the rolePermitsBrowserAutomation gate) for PR review and live QA.
  reviewer: {
    id: 'reviewer',
    label: 'Reviewer',
    summary: 'Reviews code and deliverables; verifies claims against sources before approving.',
    toolsetGroups: [
      'workspace-fs-read',
      'workspace-fs-write',
      'code-intel',
      'security-intel',
      'git',
      'tasks',
      'artifacts',
      'data-tables',
      'calculation',
      'memory',
      'documents',
      'doc-intel',
      'entity-intel',
      'interaction',
      'web',
      'handboek',
    ],
    suggestedTuningProfile: 'thinking-precise',
    // A review must point at real evidence — cited paths/URLs must resolve.
    gateAffinity: [std('checkCitationsResolve')],
    defaultBooks: [
      'pull-request-review',
      'code-review',
      'deep-security-review',
      'pr-security-review',
      'test-coverage-review',
    ],
    capabilityFloor: 'medium',
  },
  // Researcher: read sources + file long-form analysis to disk
  // (workspace-fs-write is load-bearing — the about converts the
  // consultation reply into a write_file). `tasks-readonly` (reads task
  // context, doesn't mutate) and no `git`. `web` + write retained, so the
  // role still qualifies for browser automation (navigates live sites).
  researcher: {
    id: 'researcher',
    label: 'Researcher',
    summary:
      'Answers questions from sources; cites every claim and grounds facts in authorized inputs.',
    toolsetGroups: [
      'workspace-fs-read',
      'workspace-fs-write',
      'code-intel',
      'doc-intel',
      'entity-intel',
      'tasks-readonly',
      'artifacts',
      'data-tables',
      'calculation',
      'memory',
      'documents',
      'interaction',
      'web',
      'browser-automation',
      'handboek',
    ],
    suggestedTuningProfile: 'thinking-general',
    // The headline of 2.1: a researcher's outputs default to citation +
    // grounding gates. checkValueGrounding's `facts` are bound per task.
    gateAffinity: [std('checkCitationsResolve'), std('checkValueGrounding')],
    defaultBooks: [
      'research-report',
      'literature-review',
      'competitive-analysis',
      'due-diligence-brief',
      'fact-check',
    ],
    capabilityFloor: 'medium',
  },
  curator: {
    id: 'curator',
    label: 'Curator',
    summary:
      'Looks after a photo library: describes, groups and proposes albums. Changes arrive as proposals.',
    // No workspace writes: a curator proposes moves and albums for the
    // person to apply (diffpack file operations), never edits a library.
    toolsetGroups: [
      'workspace-fs-read',
      'image-intel',
      'tasks',
      'artifacts',
      'memory',
      'interaction',
      'handboek',
    ],
    gateAffinity: [],
    defaultBooks: ['album-curate', 'photo-cull', 'year-in-review'],
    capabilityFloor: 'small',
  },
  copywriter: {
    id: 'copywriter',
    label: 'Copywriter',
    summary: 'Drafts comms and marketing copy under length/tone constraints.',
    toolsetGroups: [
      'workspace-fs-read',
      'workspace-fs-write',
      'documents',
      'doc-intel',
      'tasks',
      'artifacts',
      'calculation',
      'web',
      'memory',
      'interaction',
      'handboek',
    ],
    suggestedTuningProfile: 'creative',
    // Copy lives or dies on constraints: length bands and readability.
    gateAffinity: [std('checkWordBand'), std('checkReadingLevel')],
    defaultBooks: [
      'blog-post',
      'landing-copy',
      'press-release',
      'email-sequence',
      'product-descriptions',
    ],
    capabilityFloor: 'small',
  },
  designer: {
    id: 'designer',
    label: 'Designer',
    summary: 'Designs visual deliverables; generates and places imagery into pages.',
    toolsetGroups: [
      'workspace-fs-read',
      'workspace-fs-write',
      'images',
      'image-intel',
      'tasks',
      'artifacts',
      'documents',
      'web',
      'memory',
      'interaction',
      'handboek',
    ],
    suggestedTuningProfile: 'creative',
    // A design page's image references must resolve to real assets.
    gateAffinity: [std('checkImageRefsResolve')],
    defaultBooks: ['hero-image', 'landing-page', 'moodboard', 'svg-animation', 'logo-set'],
    capabilityFloor: 'small',
  },
  // Image generation specialists — built around `generate_image`. They keep
  // `workspace-fs-write` because the image books ask for SVG marks and icons
  // and for JSON manifests of seeds and prompts. The petshop fabrication this
  // role once lost file writes over (prose written into logo.png) is refused
  // at the tool: `write_file` will not write a raster image path.
  'image-generator': {
    id: 'image-generator',
    label: 'Image Generator',
    summary: 'Produces images via generate_image, and SVG or manifest files beside them.',
    toolsetGroups: [
      'images',
      'image-intel',
      'workspace-fs-write',
      'tasks',
      'artifacts',
      'documents',
      'memory',
      'interaction',
      'handboek',
    ],
    gateAffinity: [std('checkImageRefsResolve')],
    defaultBooks: ['logo-set', 'icon-pack', 'hero-image', 'thumbnail-generator'],
    capabilityFloor: 'tiny',
  },
  // Video generation specialists — built around `generate_video`. No
  // `workspace-fs-write`: the video route already drops a workspace copy
  // at assets/generated/, so a generator has no business calling write_file.
  'video-generator': {
    id: 'video-generator',
    label: 'Video Generator',
    summary: 'Produces short video clips via generate_video; no direct file writes.',
    toolsetGroups: [
      'videos',
      'tasks',
      'artifacts',
      'documents',
      'memory',
      'interaction',
      'handboek',
    ],
    gateAffinity: [],
    defaultBooks: [],
    capabilityFloor: 'tiny',
  },
  // Generic developer — backend/scripts/general code. Trimmed for tier:tiny
  // on-device models: no `documents` (project about auto-injects) and no
  // `web` (doc lookups route through ask_specialist), which also keeps the
  // Playwright surface off (rolePermitsBrowserAutomation needs write+web).
  // Web-flavored titles alias to `web-developer`, which restores both.
  developer: {
    id: 'developer',
    label: 'Developer',
    summary: 'Builds and fixes code; works to task-specific build and test gates.',
    toolsetGroups: [
      'workspace-fs-read',
      'workspace-fs-write',
      'code-intel',
      'code-execution',
      'git',
      'tasks',
      'artifacts',
      'data-tables',
      'calculation',
      'memory',
      'interaction',
      'handboek',
    ],
    suggestedTuningProfile: 'thinking-coding',
    // Developer gates are deliverable-specific (the build-loop supplies
    // checkHtmlComplete / checkJsParses / test gates per task), so there
    // is no useful role-wide default here.
    gateAffinity: [],
    defaultBooks: [
      'build-loop',
      'bug-fix-tdd',
      'refactor-module',
      'test-suite-backfill',
      'apply-review-findings',
    ],
    capabilityFloor: 'small',
  },
  // Web/frontend developer — generic dev surface plus `web`, and the
  // rolePermitsBrowserAutomation gate flips on so @playwright/mcp spawns.
  'web-developer': {
    id: 'web-developer',
    label: 'Web Developer',
    summary: 'Frontend/full-stack code with live browser work.',
    toolsetGroups: [
      'workspace-fs-read',
      'workspace-fs-write',
      'code-intel',
      'code-execution',
      'git',
      'tasks',
      'artifacts',
      'data-tables',
      'calculation',
      'memory',
      'interaction',
      'web',
      'handboek',
    ],
    suggestedTuningProfile: 'thinking-coding',
    gateAffinity: [],
    defaultBooks: [
      'landing-page',
      'spa-dashboard',
      'web-app-crud',
      'portfolio-site',
      'pwa-offline',
    ],
    capabilityFloor: 'small',
  },
  planner: {
    id: 'planner',
    label: 'Planner',
    summary: 'Turns a brief into a structured, owned, checkable plan.',
    toolsetGroups: [
      'tasks',
      'team-management',
      'artifacts',
      'data-tables',
      'calculation',
      'documents',
      'doc-intel',
      'memory',
      'interaction',
      'web',
      'handboek',
    ],
    suggestedTuningProfile: 'thinking-precise',
    // Plans are gate-graphs in prose: ordered sections, an owned,
    // checkable action table, and structurally valid dependencies
    // (owners on-roster, deps resolve/acyclic, done-states checkable).
    gateAffinity: [std('checkOrderedSections'), std('checkTableShape'), std('checkPlanStructure')],
    defaultBooks: [
      'spec-doc',
      'proposal-sow',
      'dashboard-spec',
      'board-deck',
      'onboarding-checklist',
    ],
    capabilityFloor: 'medium',
  },
  // The Generalist — the single owner of a task in generalist mode (see
  // `core/generalist-mode.ts`). Not a delegation target and not the solo
  // kickoff lead (that stays the `builder` template, which aliases onto the
  // developer kit): this role exists so a task that would otherwise recruit
  // a specialist per step can be pinned to one gezel whose kit is the union
  // of what those specialists carry. Broad by design; the per-step tool
  // surface still narrows to what the book's steps mandate. No
  // team-management, craftbooks or craftbook-launch groups — the Generalist
  // executes, it does not recruit or launch books.
  generalist: {
    id: 'generalist',
    label: 'Generalist',
    summary:
      'Carries a whole task from first step to last in one conversation — every step, every gate.',
    toolsetGroups: [
      'workspace-fs-read',
      'workspace-fs-write',
      'code-intel',
      'security-intel',
      'code-execution',
      'git',
      'tasks',
      'artifacts',
      'data-tables',
      'calculation',
      'memory',
      'documents',
      'doc-intel',
      'entity-intel',
      'images',
      'image-intel',
      'web',
      'browser-automation',
      'interaction',
      'history',
      'handboek',
    ],
    suggestedTuningProfile: 'thinking-coding',
    // Gates are whatever the book's steps declare; the Generalist has no
    // deliverable shape of its own.
    gateAffinity: [],
    defaultBooks: ['build-loop', 'bug-fix-tdd'],
    capabilityFloor: 'medium',
  },
};

/**
 * Fallback group set when a gezel's role matches no canonical id and no
 * alias. Mirrors a competent builder kit; `code-execution` is deliberately
 * excluded (a more specific grant roles opt into). Was `DEFAULT_GROUPS` in
 * role-tool-filter.
 */
export const DEFAULT_TOOLSET_GROUPS: readonly string[] = [
  'memory',
  'documents',
  'doc-intel',
  'workspace-fs-read',
  'workspace-fs-write',
  'code-intel',
  'tasks',
  'artifacts',
  'data-tables',
  'calculation',
  'web',
  'interaction',
  'handboek',
];

/**
 * Coarse role-name aliases mapping the variations users/LLMs produce onto
 * canonical role ids. ORDER MATTERS — checked top-to-bottom, first match
 * wins (web-flavored dev titles must precede the generic `developer`
 * matcher; image-generator must follow `design`). Consulted via substring
 * on the normalized role string only when the exact-id lookup misses.
 *
 * `wholeWord` entries match only a whole word. "Meester" is one: as a
 * substring it also caught every Dutch compound ending in -meester
 * (Keurmeester, Penningmeester, Kantoormeester, …), which handed an
 * inspector, a household treasurer and an office administrator the
 * coordinator's kit — no workspace writes, so the Inspector could not
 * produce the deliverable of a step it took over.
 */
export const ROLE_ALIASES: ReadonlyArray<{
  contains: string;
  canonical: RoleId;
  wholeWord?: boolean;
}> = [
  { contains: 'meester', canonical: 'meester', wholeWord: true },
  { contains: 'voorman', canonical: 'voorman' },
  { contains: 'foreman', canonical: 'voorman' },
  // Coach-titled roles (Loopbaancoach, Fitness Coach, …) run their project's
  // cadence: they need the voorman kit's team-management (message_gezel — the
  // coach-to-specialist handoff) and craftbooks groups, which the default kit
  // lacks.
  { contains: 'coach', canonical: 'voorman' },
  // Generalist-mode owner. Listed early so a compound title such as
  // "Generalist Developer" keeps the union kit rather than the narrower
  // developer preset. `ambachtsman` is the pre-Builder name for the solo
  // all-rounder; queries for it land here.
  { contains: 'generalist', canonical: 'generalist' },
  { contains: 'ambachtsman', canonical: 'generalist' },
  { contains: 'researcher', canonical: 'researcher' },
  { contains: 'research', canonical: 'researcher' },
  { contains: 'analyst', canonical: 'researcher' },
  { contains: 'reviewer', canonical: 'reviewer' },
  { contains: 'review', canonical: 'reviewer' },
  { contains: 'designer', canonical: 'designer' },
  { contains: 'design', canonical: 'designer' },
  // Dutch craft roles shipped as craftbook `suggestedRole`s (character-sheet,
  // character-turnaround, tileset-batch): a tekenaar draws and an assetsmid
  // forges game assets — both need the designer kit's `images` group, or the
  // gezel `ensureGezel` creates for the step can never call render_image /
  // generate_image (cbmx-20260720: image books shipped .json stubs).
  { contains: 'tekenaar', canonical: 'designer' },
  // Photo-library roles. After design, so a "Photo Designer" keeps the
  // designer kit; `photo` also covers photographer and photo editor.
  { contains: 'curator', canonical: 'curator' },
  { contains: 'picture', canonical: 'curator' },
  { contains: 'photo', canonical: 'curator' },
  { contains: 'assetsmid', canonical: 'designer' },
  { contains: 'copywriter', canonical: 'copywriter' },
  { contains: 'writer', canonical: 'copywriter' },
  // Storyteller (page-spread's seeded worker role) — prose kit.
  { contains: 'verhalenverteller', canonical: 'copywriter' },
  { contains: 'planner', canonical: 'planner' },
  { contains: 'plan', canonical: 'planner' },
  // Web-flavored dev roles — BEFORE the generic `developer` matcher, since
  // "Web Developer"/"Frontend Developer" contain `developer`.
  { contains: 'web developer', canonical: 'web-developer' },
  { contains: 'web-developer', canonical: 'web-developer' },
  { contains: 'frontend', canonical: 'web-developer' },
  { contains: 'front-end', canonical: 'web-developer' },
  { contains: 'front end', canonical: 'web-developer' },
  { contains: 'full-stack', canonical: 'web-developer' },
  { contains: 'fullstack', canonical: 'web-developer' },
  { contains: 'full stack', canonical: 'web-developer' },
  // Developer-flavored roles — generic (tighter) kit. `builder` maps here
  // (it has its own catalog template/about + tuning, but shares the dev
  // toolset kit, as it always has).
  { contains: 'developer', canonical: 'developer' },
  { contains: 'engineer', canonical: 'developer' },
  { contains: 'programmer', canonical: 'developer' },
  { contains: 'builder', canonical: 'developer' },
  { contains: 'coder', canonical: 'developer' },
  { contains: 'devops', canonical: 'developer' },
  // Image-generator-flavored roles — AFTER design so "Visual Designer"
  // still routes to the designer kit.
  { contains: 'image generator', canonical: 'image-generator' },
  { contains: 'image-generator', canonical: 'image-generator' },
  { contains: 'image generation', canonical: 'image-generator' },
  { contains: 'image-generation', canonical: 'image-generator' },
  { contains: 'illustrator', canonical: 'image-generator' },
  { contains: 'video generator', canonical: 'video-generator' },
  { contains: 'video-generator', canonical: 'video-generator' },
  { contains: 'video generation', canonical: 'video-generator' },
  { contains: 'video-generation', canonical: 'video-generator' },
];

/**
 * Resolve a free-form role/job-title to a canonical role id. Reproduces
 * the old `canonicalRoleKey` exactly:
 *   1. exact case-insensitive match against a canonical id, else
 *   2. first match in {@link ROLE_ALIASES} (substring, or a whole word
 *      where the entry says so), else
 *   3. null (caller falls back to {@link DEFAULT_TOOLSET_GROUPS}).
 */
export function resolveRoleId(role: string | undefined): RoleId | null {
  if (!role) return null;
  // A renamed title resolves exactly as its Dutch key does ("Trip Planner"
  // as "Reisleider"), so renaming never changes a gezel's tools.
  const key = roleForMatching(role).toLowerCase().trim();
  if (key in ROLES) return key as RoleId;
  for (const alias of ROLE_ALIASES) {
    if (alias.wholeWord ? hasWord(key, alias.contains) : key.includes(alias.contains)) {
      return alias.canonical;
    }
  }
  return null;
}

function hasWord(text: string, word: string): boolean {
  return new RegExp(String.raw`(?<![\p{L}\p{N}])${word}(?![\p{L}\p{N}])`, 'u').test(text);
}

/** The full role definition for a free-form role, or null if unrecognized. */
export function roleDefinition(role: string | undefined): RoleDefinition | null {
  const id = resolveRoleId(role);
  return id ? ROLES[id] : null;
}

/**
 * Toolset groups a role gets by default — resolves the role and falls back
 * to {@link DEFAULT_TOOLSET_GROUPS}. This is the single implementation
 * behind `role-tool-filter`'s `roleToolsetGroups`.
 */
export function toolsetGroupsForRole(role: string | undefined): readonly string[] {
  const id = resolveRoleId(role);
  return id ? ROLES[id].toolsetGroups : DEFAULT_TOOLSET_GROUPS;
}

/** Suggested tuning profile id for a role, or undefined. */
export function roleSuggestedTuningProfile(role: string | undefined): string | undefined {
  return roleDefinition(role)?.suggestedTuningProfile;
}

/** The gate vocabulary a role's deliverables default to ([] if unknown). */
export function roleGateAffinity(role: string | undefined): readonly GateScriptRef[] {
  return roleDefinition(role)?.gateAffinity ?? [];
}

/**
 * A role's gateAffinity bound to a concrete deliverable `filePath` — each
 * affinity script gets `{ file: filePath }` merged into its inputs (an
 * explicit input on the ref still wins). This is the menu; the caller is
 * responsible for dropping any entry whose remaining required inputs can't
 * be satisfied (e.g. `checkValueGrounding` needs task-specific `facts`),
 * since this module can't see the script metas.
 */
export function roleDeliverableScripts(
  role: string | undefined,
  filePath: string,
): GateScriptRef[] {
  return roleGateAffinity(role).map((ref) => ({
    ...ref,
    inputs: { file: filePath, ...(ref.inputs ?? {}) },
  }));
}

/** Craftbook templates a role runs well ([] if unknown). */
export function roleDefaultBooks(role: string | undefined): readonly string[] {
  return roleDefinition(role)?.defaultBooks ?? [];
}

/** Minimum model tier for a role's unsupervised steps, or null if unknown. */
export function roleCapabilityFloor(role: string | undefined): ModelTier | null {
  return roleDefinition(role)?.capabilityFloor ?? null;
}

/**
 * Whether a model of `tier` clears a role's capability floor. Unknown
 * roles return true (don't block on a role we can't classify).
 */
export function meetsCapabilityFloor(tier: ModelTier, role: string | undefined): boolean {
  const floor = roleCapabilityFloor(role);
  return floor === null ? true : tierAtLeast(tier, floor);
}

/**
 * The floor a craftbook step actually dispatches with. An explicit
 * `step.capabilityFloor` keeps its documented absolute-override contract;
 * otherwise the step's role floor and the book's template-level floor are
 * two independent minimums, so they compose by MAX — a `small` role step
 * inside a book that declares `capabilityFloor: 'medium'` needs medium.
 * Null when nothing declares a floor (no routing constraint).
 */
export function effectiveCapabilityFloor(
  step: { capabilityFloor?: ModelTier; suggestedRole?: string },
  book?: { capabilityFloor?: ModelTier } | null,
): ModelTier | null {
  if (step.capabilityFloor) return step.capabilityFloor;
  const roleFloor = roleCapabilityFloor(step.suggestedRole);
  const bookFloor = book?.capabilityFloor ?? null;
  if (roleFloor === null) return bookFloor;
  if (bookFloor === null) return roleFloor;
  return tierAtLeast(roleFloor, bookFloor) ? roleFloor : bookFloor;
}
