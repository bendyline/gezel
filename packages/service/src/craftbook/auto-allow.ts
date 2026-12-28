import type {
  CraftbookDocError,
  CraftbookToolsetNeed,
  HookSpec,
  PreApprovedToolset,
} from '@bendyline/gezel';
import type { CatalogService } from '@bendyline/gezel-catalog';

/**
 * Tools no plan can pre-approve, by toolset. A plan pre-approves a toolset
 * whole, so one that only needs to read would also let these through: they
 * change a repository or make one, and the person may not be able to undo it.
 */
const NEVER_PRE_APPROVED: ReadonlyMap<string, { actions: string; tools: ReadonlySet<string> }> =
  new Map([
    [
      'github',
      {
        actions: 'merging, pushing files or creating repositories',
        tools: new Set([
          'merge_pull_request',
          'update_pull_request_branch',
          'push_files',
          'create_or_update_file',
          'create_repository',
          'fork_repository',
        ]),
      },
    ],
  ]);

/** What pre-approving a toolset leaves out, in words for the person. */
export function leftOutOfPreApproval(toolsetId: string): string | undefined {
  return NEVER_PRE_APPROVED.get(toolsetId)?.actions;
}

/**
 * The single source of truth for "which tools does a craftbook
 * pre-authorize." Both the in-process hook path (a synthesized
 * PreToolUse allow-hook on the MCP bridge) and the Claude-CLI permission
 * broker (through {@link preApprovesServerTool}) derive their auto-allow
 * set from here, so a tool is treated identically on either path.
 *
 * For each declared toolset with `autoAllow: true`, we resolve its
 * catalog manifest and union the names of every tool it exposes
 * (`ToolsetManifest.tools[]`), less the {@link NEVER_PRE_APPROVED} ones. Toolsets
 * without `autoAllow` — and tools not belonging to a declared toolset — are
 * left to the normal gating path.
 */
export async function autoAllowedToolsForToolsets(
  catalog: CatalogService,
  toolsets: CraftbookToolsetNeed[] | undefined,
): Promise<Set<string>> {
  const out = new Set<string>();
  for (const need of toolsets ?? []) {
    if (!need.autoAllow) continue;
    const detail = await catalog
      .get('toolset', need.toolsetId, need.sourceId, need.minVersion)
      .catch(() => null);
    if (!detail || detail.manifest.kind !== 'toolset') continue;
    const leftOut = NEVER_PRE_APPROVED.get(need.toolsetId)?.tools;
    for (const { name } of detail.manifest.tools ?? []) if (!leftOut?.has(name)) out.add(name);
  }
  return out;
}

/** A tool server a session was given: the id it runs under, and the toolset it serves. */
export interface SessionToolServer {
  id: string;
  toolsetId?: string;
}

/**
 * Whether a plan's pre-approvals cover a tool Claude Code asks about.
 *
 * Claude Code names a server's tool in full, `mcp__<server>__<tool>`; a bare
 * name is one of its own tools, which no toolset can approve. The server
 * counts as much as the tool, since another one may offer a tool of the same
 * name. So the id is the one this session gave the toolset, never a guess from
 * the toolset's own id, and a name that fits two servers is left to the person.
 */
export async function preApprovesServerTool(
  catalog: CatalogService,
  toolsets: readonly CraftbookToolsetNeed[] | undefined,
  servers: readonly SessionToolServer[],
  toolName: string,
): Promise<boolean> {
  const [server, ...others] = servers.filter(({ id }) =>
    toolName.startsWith(claudeToolName(id, '')),
  );
  if (!server?.toolsetId || others.length > 0) return false;
  const tools = await autoAllowedToolsForToolsets(
    catalog,
    toolsets?.filter((need) => need.toolsetId === server.toolsetId),
  );
  return [...tools].some((tool) => claudeToolName(server.id, tool) === toolName);
}

/** Claude Code turns every character but letters, digits, `_` and `-` into `_`. */
function claudeToolName(serverId: string, tool: string): string {
  const [server, name] = [serverId, tool].map((part) => part.replace(/[^A-Za-z0-9_-]/g, '_'));
  return `mcp__${server}__${name}`;
}

/** What one approval covers. Source and version count: they decide which tools it reaches. */
export function preApprovalKey({ toolsetId, sourceId, minVersion }: PreApprovedToolset): string {
  return JSON.stringify([toolsetId, sourceId ?? null, minVersion ?? null]);
}

/**
 * Why a gezel's plan document may not be saved: it pre-approves tools the plan
 * did not already pre-approve. Doing so is the person's, on a saved plan and on
 * the task a gezel is running alike, where it would take effect at once. An
 * approval already there may stay, or no gezel could edit such a plan.
 */
export function addedPreApprovalErrors(
  current: readonly CraftbookToolsetNeed[] | undefined,
  next: readonly CraftbookToolsetNeed[] | undefined,
): CraftbookDocError[] {
  const approved = new Set((current ?? []).filter((need) => need.autoAllow).map(preApprovalKey));
  return (next ?? []).flatMap((need, index) =>
    need.autoAllow && !approved.has(preApprovalKey(need))
      ? [
          {
            where: `toolsets[${index}] ("${need.toolsetId}")`,
            message: 'pre-approving tools for a plan is up to the person.',
            fix: 'remove `autoAllow` from this toolset; the plan can still use its tools',
          },
        ]
      : [],
  );
}

/** Escape a string for safe interpolation into a RegExp character-by-character. */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Build a static-decision PreToolUse hook that auto-allows exactly the
 * given tool names, or `null` when the set is empty. The matcher is an
 * anchored alternation of the (regex-escaped) names so it never
 * accidentally matches a tool the craftbook didn't declare. The hook
 * carries no `script` — it relies on `HookSpec.decision`, which
 * `evaluateHooks` honors without a script runner.
 */
export function buildAutoAllowHook(
  toolNames: ReadonlySet<string>,
  craftbookId: string,
): HookSpec | null {
  if (toolNames.size === 0) return null;
  const alternation = [...toolNames].map(escapeRegExp).join('|');
  return {
    phase: 'PreToolUse',
    matcher: `^(?:${alternation})$`,
    decision: 'allow',
    label: `auto-allowed by ${craftbookId}`,
  };
}
