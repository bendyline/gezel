import type { GezelConfig, SecurityPolicy } from '../schemas/api.js';
import type { ClaudePermissionMode } from '../schemas/claude.js';
import { type CodexPermissionMode, normalizeCodexPermissionMode } from '../schemas/codex.js';
import type { GezelSummary, ProviderName } from '../schemas/gezel.js';
import type { Project, ProjectManagedWorkspaceWritePolicy } from '../schemas/project.js';

/**
 * Centralized security & compliance resolution.
 *
 * One config object (`config.securityPolicy`) is the single source of
 * truth; every enforcement seam in the app resolves it through
 * {@link resolveSecurityPolicy} and reads the effective capability set —
 * never the raw level. The `level` is purely a UI label.
 *
 * The capability axis that actually matters is **agency**: these flags
 * gate what the *model* may do autonomously. User-initiated actions (a
 * human pulling a GitHub repo, downloading a HuggingFace model, the app
 * running its own npm/node/CLI/MCP processes) are deliberately exempt.
 */

export type SecurityLevel = SecurityPolicy['level'];

/** A preset level (everything except the synthetic `custom`). */
export type SecurityPresetLevel = Exclude<SecurityLevel, 'custom'>;

/**
 * The authoritative capability booleans (no `level`). Required here even
 * where the stored schema still accepts a policy saved before a switch
 * existed: {@link resolveSecurityPolicy} fills those in.
 */
export type SecurityCapabilities = Required<Omit<SecurityPolicy, 'level'>>;

/**
 * Copilot's SDK-native tools run outside Gezel's scoped MCP bridge. Keep
 * those built-ins denied unless the user explicitly opts out, so an absent
 * setting cannot bypass project scope, security-policy sinks, or auditing.
 */
export const DEFAULT_SANDBOX_COPILOT = true;

/**
 * Resolve the install-level Copilot sandbox setting plus an optional
 * per-gezel override. Explicit `false` remains the deliberate escape hatch;
 * missing values fail closed to the sandboxed MCP surface.
 */
export function resolveSandboxCopilot(
  installSetting: boolean | undefined,
  gezelOverride?: boolean,
): boolean {
  return gezelOverride ?? installSetting ?? DEFAULT_SANDBOX_COPILOT;
}

/**
 * The resolved posture: the stored capabilities plus the derived
 * predicates the enforcement points consume directly.
 */
export interface ResolvedSecurityPolicy extends SecurityCapabilities {
  /** Echoed for UI/telemetry; never read by enforcement. */
  level: SecurityLevel;
  /**
   * Whether non-builtin (third-party) MCP toolsets may load. They bypass
   * the builtin tool allowlist and can't be confined yet, so a declared
   * "local-only" scope isn't trustworthy. Unconfined code like a shell, so
   * they follow `allowAgentShell` (ADR 0040); a policy saved before that
   * switch keeps the old rule, external services and scripts.
   */
  allowNonBuiltinToolsets: boolean;
  /**
   * Whether the model's git/github tools (`run_git`, `github_*`) surface.
   * Rides on file edits: git push / PR creation are mutations, and the
   * `lockdown` preset (which enables edits) is exactly where GitHub R/W is
   * intended to work, while `super-lockdown` (edits off) keeps the model
   * out of git entirely. User-initiated GitHub R/O is unaffected — that
   * path never goes through these tools.
   */
  allowModelGit: boolean;
  /**
   * Whether email sync + send may run. Both reach an external mail provider
   * over the network, so they ride on `allowExternalServices` — present at
   * `connected` and `free` among the presets. Under `lockdown`/`super-lockdown` the mail
   * subsystem stays dormant: no background sync, and the send tool is not even
   * exposed to the model (the strongest form of injection containment — the
   * capability simply isn't there). User-initiated linking of a mailbox is a
   * separate, deliberate action and is not gated here.
   */
  allowMail: boolean;
  /**
   * Whether a connector may move data at all — the user-initiated paths
   * (bind, manual sync, a task launch whose craftbook declares a corpus).
   *
   * Deliberately NOT `allowExternalServices`. That flag is an *agency*
   * gate: what the model may reach for on its own. A connector is the
   * opposite arrangement — the runtime holds the credential and does the
   * fetch, there is no model-callable fetch tool, and the gezel only ever
   * reads normalized files. What a connector pull actually needs is
   * permission for the machine to talk to the network on the user's
   * behalf, which is `allowAppNetwork`: true at `lockdown`, false at
   * `super-lockdown`, whose promise is that the user's work stays on the
   * machine.
   *
   * The levels therefore read: super-lockdown, connectors move no
   * data; lockdown, they move data when the user asks; connected and free,
   * they also sync autonomously in the background (that loop stays on
   * `allowExternalServices`). Model-initiated write-back — `send_email`,
   * `publish_post` — is unaffected and stays on `allowExternalServices`
   * too: committing transmits, which is real outbound agency.
   *
   * One exception drives a browser below Unrestricted: acting on a signed-in
   * website the person switched on (ADR 0037). It rides this flag plus a
   * turn the person started, because nothing it could change leaves without
   * the person's click; unattended acting needs `allowExternalServices`.
   */
  allowConnectorData: boolean;
}

/**
 * Preset → capability mapping. Keep in lockstep with the table in the
 * Security & compliance plan / panel copy.
 *
 * - `super-lockdown`: the user's work stays on the machine. Local models only,
 *   no services, no scripts, no updater/background/renderer egress, no model git, and no
 *   shared-document writes from scripts. The only traffic is a download the
 *   user starts (a model, a knowledge catalog). Read/review/index and the
 *   builtin artifact/document tools still work.
 *   Workspace file writes are NOT globally gated by this level — they are
 *   governed per project by {@link projectManagedWorkspaceWritable}: internal
 *   workspaces (our own folder, nothing precious) stay writable, external
 *   working directories stay deny-until-opted-in.
 * - `lockdown`: coding posture. Edits, sandboxed scripts, cloud chat, GitHub
 *   R/W, auto-update — but no open-web research (services off) and no
 *   package scripts, which run unsandboxed with the network and could reach
 *   the web anyway.
 * - `connected`: Lockdown plus the internet services a gezel reaches through
 *   named tools (web search and fetch, email, publishing, background
 *   connector sync), each with its own checks, receipts and the egress
 *   tripwire. Still nothing that runs unconfined as the person: no shell, no
 *   third-party tool servers, no package scripts (ADR 0040).
 * - `free`: everything, including a shell that runs as the person.
 */
export const SECURITY_PRESETS: Record<SecurityPresetLevel, SecurityCapabilities> = {
  'super-lockdown': {
    allowFileEdits: false,
    allowExternalChat: false,
    allowExternalServices: false,
    allowScriptExecution: false,
    allowAppNetwork: false,
    allowPackageScriptEdits: false,
    allowPackageScriptExecution: false,
    allowAgentShell: false,
  },
  lockdown: {
    allowFileEdits: true,
    allowExternalChat: true,
    allowExternalServices: false,
    allowScriptExecution: true,
    allowAppNetwork: true,
    allowPackageScriptEdits: false,
    allowPackageScriptExecution: false,
    allowAgentShell: false,
  },
  connected: {
    allowFileEdits: true,
    allowExternalChat: true,
    allowExternalServices: true,
    allowScriptExecution: true,
    allowAppNetwork: true,
    allowPackageScriptEdits: false,
    allowPackageScriptExecution: false,
    allowAgentShell: false,
  },
  free: {
    allowFileEdits: true,
    allowExternalChat: true,
    allowExternalServices: true,
    allowScriptExecution: true,
    allowAppNetwork: true,
    allowPackageScriptEdits: true,
    allowPackageScriptExecution: true,
    allowAgentShell: true,
  },
};

/** The preset levels, from most to least restricted. */
export const SECURITY_PRESET_LEVELS: readonly SecurityPresetLevel[] = [
  'super-lockdown',
  'lockdown',
  'connected',
  'free',
];

const CAPABILITY_KEYS = Object.keys(SECURITY_PRESETS.free) as Array<keyof SecurityCapabilities>;

/**
 * Fail-safe posture for a config with no stored policy. First-run migration
 * explicitly writes `free` for legacy installs, preserving compatibility
 * without making absence permanently mean "unrestricted".
 */
export const DEFAULT_SECURITY_LEVEL: SecurityPresetLevel = 'lockdown';

/**
 * Build a full {@link SecurityPolicy} object for a preset level — used by
 * the slider (and the first-run step) to write every capability in
 * lockstep with the chosen level.
 */
export function securityPolicyForLevel(level: SecurityPresetLevel): SecurityPolicy {
  return { level, ...SECURITY_PRESETS[level] };
}

/** The stored capability set of a policy, without a resolved policy's derived predicates. */
export function securityCapabilitiesOf(policy: SecurityCapabilities): SecurityCapabilities {
  return Object.fromEntries(
    CAPABILITY_KEYS.map((key) => [key, policy[key]]),
  ) as SecurityCapabilities;
}

/**
 * Given a set of capability booleans, return the preset level they match,
 * or `'custom'` if they don't match any preset. Lets the UI re-label the
 * slider to "Custom" the moment a toggle is flipped off-preset.
 */
export function classifySecurityLevel(caps: SecurityCapabilities): SecurityLevel {
  for (const level of SECURITY_PRESET_LEVELS) {
    const preset = SECURITY_PRESETS[level];
    if (CAPABILITY_KEYS.every((key) => preset[key] === caps[key])) return level;
  }
  return 'custom';
}

/**
 * Resolve the Gezel-managed workspace-write policy. The named enum is the
 * current persistence contract; `allowGezelWrites` is a read-only compatibility
 * fallback for project files written before that contract existed.
 */
export function projectManagedWorkspaceWritePolicy(
  project?: Pick<Project, 'managedWorkspaceWritePolicy' | 'allowGezelWrites'> | null,
): ProjectManagedWorkspaceWritePolicy {
  if (project?.managedWorkspaceWritePolicy) return project.managedWorkspaceWritePolicy;
  if (project?.allowGezelWrites === true) return 'allow';
  if (project?.allowGezelWrites === false) return 'deny';
  return 'auto';
}

/** User-facing Project Settings label referenced by write-denial recovery copy. */
export const MANAGED_WORKSPACE_WRITE_SETTING_LABEL =
  'Allow built-in tools and background work to modify the workspace';

/**
 * The same switch from a terminal, run in the project's folder. A pause note
 * names it and `gezel do` looks for it there to print the way forward, so the
 * note and the command line cannot drift apart.
 */
export const PROJECT_EDITS_CLI_COMMAND = 'gezel project edits on';

/**
 * Effective per-project writability for Gezel-managed workspace mutations:
 * builtin MCP tools, scripts, Store routes, and ambient scheduler work.
 *
 * Semantics of `project.managedWorkspaceWritePolicy`:
 *
 *   - `allow` → writable, including external working dirs the
 *     user has consented to (the confirmation-dialog path);
 *   - `deny` → read-only for gezels, including internal
 *     workspaces (the per-project "edits off" switch);
 *   - `auto`/unset → internal workspaces are writable (our folder
 *     under `~/.gezel/projects/<id>/workspace/`, no precious files),
 *     external `workingDir`s are not (the user's real folder — writes
 *     require the explicit opt-in above).
 *
 * The global security policy's `allowFileEdits` deliberately does NOT
 * factor in: a fresh internal project (a checkers board, a scratch
 * notebook) stays functional under super-lockdown, while folder-backed
 * projects keep their deny-by-default consent gate at every security
 * level. `undefined`/`null` project means the implicit default bucket —
 * internal, writable.
 */
export function projectManagedWorkspaceWritable(
  project?: Pick<Project, 'workingDir' | 'managedWorkspaceWritePolicy' | 'allowGezelWrites'> | null,
): boolean {
  if (!project) return true;
  switch (projectManagedWorkspaceWritePolicy(project)) {
    case 'allow':
      return true;
    case 'deny':
      return false;
    case 'auto':
      return !project.workingDir;
  }
}

/**
 * Backward-compatible export for extensions compiled against the historical
 * helper name. New code must use `projectManagedWorkspaceWritable`, which
 * makes clear that provider-native CLI writes are a separate path.
 *
 * @deprecated Use `projectManagedWorkspaceWritable`.
 */
export const projectWorkspaceWritable = projectManagedWorkspaceWritable;

export type ProviderNativeWorkspaceAccess = 'none' | 'read-only' | 'edit' | 'reviewed' | 'full';

export type WorkspaceAccessConfig = Pick<
  GezelConfig,
  'sandboxCopilot' | 'anthropicCli' | 'codexCli'
>;

function effectiveCodexPermissionMode(
  projectMode: CodexPermissionMode | undefined,
  gezel: GezelSummary | undefined,
  config: WorkspaceAccessConfig | null | undefined,
): CodexPermissionMode {
  return normalizeCodexPermissionMode(
    projectMode ??
      gezel?.codexPermissionMode ??
      gezel?.claudePermissionMode ??
      config?.codexCli?.defaultPermissionMode,
  );
}

/** Resolve only the provider-native path; `none` means the provider uses the managed gate. */
export function providerNativeWorkspaceAccess(opts: {
  provider: ProviderName | undefined;
  projectCodexMode?: CodexPermissionMode;
  projectClaudeMode?: ClaudePermissionMode;
  gezel?: GezelSummary;
  config?: WorkspaceAccessConfig | null;
}): ProviderNativeWorkspaceAccess {
  const { provider, projectCodexMode, projectClaudeMode, gezel, config } = opts;
  if (provider === 'codex-cli') {
    const mode = effectiveCodexPermissionMode(projectCodexMode, gezel, config);
    return mode === 'plan' ? 'read-only' : mode;
  }
  if (provider === 'anthropic-cli') {
    const mode =
      projectClaudeMode ??
      gezel?.claudePermissionMode ??
      config?.anthropicCli?.defaultPermissionMode ??
      'acceptEdits';
    if (mode === 'plan') return 'read-only';
    if (mode === 'bypassPermissions') return 'full';
    return 'edit';
  }
  if (
    provider === 'copilot' &&
    !resolveSandboxCopilot(config?.sandboxCopilot, gezel?.sandboxCopilot)
  ) {
    return 'edit';
  }
  return 'none';
}

export interface ResolvedGezelWorkspaceAccess {
  managedWritable: boolean;
  nativeAccess: ProviderNativeWorkspaceAccess;
  effectiveWritable: boolean;
}

/** Resolve the two independent write paths for one effective gezel/provider. */
export function resolveGezelWorkspaceAccess(opts: {
  project?: Pick<
    Project,
    | 'workingDir'
    | 'managedWorkspaceWritePolicy'
    | 'allowGezelWrites'
    | 'codexPermissionMode'
    | 'claudePermissionMode'
  > | null;
  provider: ProviderName | undefined;
  gezel?: GezelSummary;
  config?: WorkspaceAccessConfig | null;
}): ResolvedGezelWorkspaceAccess {
  const managedWritable = projectManagedWorkspaceWritable(opts.project);
  const nativeAccess = providerNativeWorkspaceAccess({
    provider: opts.provider,
    projectCodexMode: opts.project?.codexPermissionMode,
    projectClaudeMode: opts.project?.claudePermissionMode,
    gezel: opts.gezel,
    config: opts.config,
  });
  const nativeWritable =
    nativeAccess === 'edit' || nativeAccess === 'reviewed' || nativeAccess === 'full';
  return {
    managedWritable,
    nativeAccess,
    // A provider-native harness replaces the managed filesystem surface for
    // that gezel. Only providers with `none` fall back to managed tools.
    effectiveWritable: nativeAccess === 'none' ? managedWritable : nativeWritable,
  };
}

/**
 * Resolve the effective security posture from config. The stored
 * booleans are always authoritative (the `level` is just a label); when
 * the policy is absent we fall back to {@link DEFAULT_SECURITY_LEVEL}.
 *
 * The package-script switches arrived after the others. A policy saved
 * before them rode package scripts on `allowScriptExecution`; it now gets
 * them only where it already let gezels reach the web, because a package
 * script can. So a stored `lockdown` loses them and `free` keeps them.
 *
 * `allowAgentShell` arrived after those (ADR 0040). A policy saved before it
 * derived the shell from package scripts, external services, scripts and
 * edits together, and gets the same answer now, so no install changes on
 * upgrade. Stored or derived, a shell also needs edits and scripts: it does
 * everything they do and more.
 */
export function resolveSecurityPolicy(
  config: Pick<GezelConfig, 'securityPolicy'>,
): ResolvedSecurityPolicy {
  const stored = config.securityPolicy;
  let caps: SecurityCapabilities = SECURITY_PRESETS[DEFAULT_SECURITY_LEVEL];
  if (stored) {
    const allowPackageScriptExecution =
      stored.allowPackageScriptExecution ??
      (stored.allowExternalServices && stored.allowScriptExecution);
    const shellAsBefore =
      allowPackageScriptExecution &&
      stored.allowExternalServices &&
      stored.allowScriptExecution &&
      stored.allowFileEdits;
    caps = {
      allowFileEdits: stored.allowFileEdits,
      allowExternalChat: stored.allowExternalChat,
      allowExternalServices: stored.allowExternalServices,
      allowScriptExecution: stored.allowScriptExecution,
      allowAppNetwork: stored.allowAppNetwork,
      allowPackageScriptEdits:
        stored.allowPackageScriptEdits ??
        (stored.allowExternalServices && stored.allowScriptExecution),
      allowPackageScriptExecution,
      allowAgentShell:
        (stored.allowAgentShell ?? shellAsBefore) &&
        stored.allowFileEdits &&
        stored.allowScriptExecution,
    };
  }
  const level = stored?.level ?? DEFAULT_SECURITY_LEVEL;
  return {
    level,
    ...caps,
    // Third-party MCP toolsets are unconfined code + network, and can't be
    // sandboxed yet, so they follow the shell switch. A policy saved before
    // that switch keeps the rule it had: external services and scripts.
    allowNonBuiltinToolsets:
      stored && stored.allowAgentShell === undefined
        ? caps.allowExternalServices && caps.allowScriptExecution
        : caps.allowAgentShell,
    // Model git/github tools ride on file edits (see field doc above).
    allowModelGit: caps.allowFileEdits,
    // Email sync + send are external-service network actions (see field doc).
    allowMail: caps.allowExternalServices,
    // Runtime-side corpus movement, not model agency (see field doc).
    allowConnectorData: caps.allowAppNetwork,
  };
}
