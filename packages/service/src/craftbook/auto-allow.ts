import type {
  CraftbookDocError,
  CraftbookToolsetNeed,
  HookSpec,
  PreApprovedToolset,
} from '@bendyline/gezel';
import type { CatalogService } from '@bendyline/gezel-catalog';

/**
 * The single source of truth for "which tools does a craftbook
 * pre-authorize." Both the in-process hook path (a synthesized
 * PreToolUse allow-hook on the MCP bridge) and the Claude-CLI permission
 * broker (`/api/permissions/request-and-wait`) derive their auto-allow
 * set from here, so a tool is treated identically on either path.
 *
 * For each declared toolset with `autoAllow: true`, we resolve its
 * catalog manifest and union the names of every tool it exposes
 * (`ToolsetManifest.tools[]`). Toolsets without `autoAllow` — and tools
 * not belonging to a declared toolset — are left to the normal gating
 * path.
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
    for (const tool of detail.manifest.tools ?? []) out.add(tool.name);
  }
  return out;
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
