/** Pure task intent and tool-surface policy shared by local inference backends. */
import { isExpectedImageDeliverablePath } from '../deliverable-paths.js';
import type { FileTurnIntent } from '../schemas/file-turn-intent.js';
import { downgradeReasoningDepthKwargs } from './reasoning-depth.js';

/**
 * Structural tool shape shared by the local providers.
 *
 * Deliberately not `openai`'s `ChatCompletionTool`: both engines declare their
 * own narrower interface and pass those values around, so widening here would
 * force casts at every call site. Only `function.name` is read.
 */
export interface LocalChatCompletionTool {
  type: 'function';
  function: { name: string; description: string; parameters: unknown };
}

export function chatCompletionToolName(tool: LocalChatCompletionTool): string | undefined {
  return tool.function.name;
}

export function hasWriteFileTool(tools: LocalChatCompletionTool[] | undefined): boolean {
  return tools?.some((tool) => chatCompletionToolName(tool) === 'write_file') ?? false;
}

/** Narrow the surface to `write_file` alone. Empty when the tool is absent. */
export function writeFileOnlyTools(
  tools: LocalChatCompletionTool[] | undefined,
): LocalChatCompletionTool[] {
  const writeFile = tools?.find((tool) => chatCompletionToolName(tool) === 'write_file');
  return writeFile ? [writeFile] : [];
}

/** Narrow the surface to the one tool a turn must call. Empty when it is absent. */
export function requiredToolOnly(
  tools: LocalChatCompletionTool[] | undefined,
  name: string,
): LocalChatCompletionTool[] {
  return tools?.filter((tool) => chatCompletionToolName(tool) === name) ?? [];
}

/** Narrow the surface to `read_file` alone. Empty when the tool is absent. */
export function readFileOnlyTools(
  tools: LocalChatCompletionTool[] | undefined,
): LocalChatCompletionTool[] {
  const readFile = tools?.find((tool) => chatCompletionToolName(tool) === 'read_file');
  return readFile ? [readFile] : [];
}

/** Paths are hints only; tool execution still enforces workspace authority. */
export function fileRepairTargetPath(prompt: string, intent?: FileTurnIntent): string | null {
  if (intent) return intent.kind === 'repair-file' ? intent.path : null;
  // Prefer an explicit repair verb, then a quoted path, then an ordinary path.
  // No particular extension, filename, harness label, or speaker is privileged.
  return (
    /\b(?:repair|fix|debug|patch|correct)\s+(?:the\s+)?(?:file\s+)?`?([\w./-]+\.[\w]+)`?/i.exec(
      prompt,
    )?.[1] ??
    /`([^`\n]+\.[\w]+)`/.exec(prompt)?.[1] ??
    /\b((?:[\w.-]+\/)*[\w-]+\.[a-z][a-z0-9]*)\b/i.exec(prompt)?.[1] ??
    null
  );
}

export function isFileRepairPrompt(prompt: string, intent?: FileTurnIntent): boolean {
  if (intent) return intent.kind === 'repair-file';
  // Gate escalations choose their own repair strategy. Their quoted failures
  // must not select the generic read-first mode, but an independent repair
  // request before the marker still takes precedence.
  const repairPrompt = prompt.split(/\bGATE_(?:TARGETED_EDIT|FULL_REWRITE):/, 1)[0]!;
  if (!fileRepairTargetPath(repairPrompt)) return false;
  // Repair means an observed failure in existing work. A request to create a
  // missing file is a different intent, even if it arrives from a validator.
  if (/\b(?:no|missing)\s+`?[^`\n]+`?\s+(?:file|in the workspace)\b/i.test(repairPrompt))
    return false;
  if (isWrittenReviewRequest(repairPrompt)) return false;
  return (
    /\b(?:assertions?|checks?|tests?)\b[\s\S]{0,120}\b(?:failed|failing|failures?)\b|\b(?:success|acceptance) criteria (?:aren't|are not) met\b|\b(?:same|still)\b[\s\S]{0,80}\b(?:failing|fails|broken)\b/i.test(
      repairPrompt,
    ) ||
    /\b(?:repair|fix|debug|patch|correct)\b[\s\S]{0,160}\b(?:existing|broken|error|failure|bug|regression)\b/i.test(
      repairPrompt,
    ) ||
    /\b(?:existing|broken|error|failure|bug|regression)\b[\s\S]{0,160}\b(?:repair|fix|debug|patch|correct)\b/i.test(
      repairPrompt,
    )
  );
}

const REVIEW_ASK_RE = /\b(?:review|audit|assess(?:ment)?|critique|evaluate|write\s+up|findings)\b/i;
const DOCUMENT_DELIVERABLE_RE =
  /\[Deliverable expected as a FILE at `([^`]+\.(?:md|markdown|txt|docx?|pdf|html?))`/i;
const NAMED_PATH_RE = /[\w./-]*[\w-]\.[a-z][a-z0-9]*\b/gi;

/**
 * A written review of code is a new document about it: read the code, then
 * write the document. Neither a repair nor an immediate write fits.
 * "Review `src/pricing.js` … each finding with … a suggested fix" read as a
 * repair of pricing.js, and the reviewer patched the file under review; with
 * the hand-off's "first action should be write_file", a developer wrote the
 * findings without being able to read the file (qwen3.8-27b, 2026-10-22).
 * Needs the ask, a document deliverable, and another file named beside it, so
 * "fix the bug in src/cart.js" stays a repair.
 */
export function isWrittenReviewRequest(prompt: string): boolean {
  if (!REVIEW_ASK_RE.test(prompt)) return false;
  const deliverable = DOCUMENT_DELIVERABLE_RE.exec(prompt)?.[1]?.toLowerCase();
  if (!deliverable) return false;
  const sameFile = (path: string): boolean =>
    path === deliverable || path.endsWith(`/${deliverable}`) || deliverable.endsWith(`/${path}`);
  return [...prompt.matchAll(NAMED_PATH_RE)].some((m) => !sameFile(m[0].toLowerCase()));
}

/** Compatibility name for callers predating the general repair contract. */
export const isScenarioFileRepairPrompt = isFileRepairPrompt;

export function isDirectCreateSourceWritePrompt(prompt: string): boolean {
  if (!/\bwrite_file\b/i.test(prompt) || !fileRepairTargetPath(prompt)) return false;
  if (
    /\b(?:modify|repair|fix|debug|patch|refactor|continue evolving|existing codebase)\b/i.test(
      prompt,
    )
  )
    return false;
  if (/\bpreserve\b/i.test(prompt) && !/\bfirst (?:version|pass)\b/i.test(prompt)) return false;
  return (
    /\b(?:build|create|make|implement|scaffold|write|produce)\b/i.test(prompt) &&
    /\b(?:first version|first pass|initial version|new|from scratch|at\s+`?[\w./-]+\.[\w]+`?)/i.test(
      prompt,
    )
  );
}

// A write directive that waits on reads is not an instruction to write now.
// "Read all five first … After the fifth evidence read succeeds, your next tool
// call must be `write_file(...)`" matched the next-tool-call pattern below and
// clamped the turn to write_file alone before any read, so the grounding guard
// refused the write and named a `read_file` the surface no longer offered
// (LFM2.5-24B-A2B, incident postmortem, 2026-10-14). The condition governs its
// whole sentence; "already read … first" is a report, not a request.
/**
 * A prompt that names a tool to call before writing wants that call first.
 * wikipedia-research-brief says "First call `search_wikipedia`, then call
 * `read_wikipedia_sources`" and ends "Write the complete file now.", and the
 * ending made it a write_file-only turn, so neither model could research:
 * Qwen 3.8 wrote from memory and the factual-writing check refused it,
 * Inkling 2 Mini declined to invent the brief (2026-11-27). Read on the raw
 * prompt, since the name sits in backticks. A writing tool named first
 * ("Your next tool call must be `write_file`") is still a write. The handoff
 * deliverable line's "Your first assistant action should be the tool call
 * `generate_image(...)`" names its first call the same way.
 */
const CALL_FIRST_RE =
  /\b(?:first,?\s+(?:call|use|run)|(?:start|begin)\s+(?:by\s+)?(?:calling|using|running|with)|(?:first|next)\s+tool\s+call\s+(?:must|should)\s+be|(?:first|next)\s+(?:assistant\s+)?action\s+(?:must|should)\s+be\s+(?:the\s+)?(?:tool\s+)?call)\s+`([A-Za-z_][\w.-]*)|\b(?:call|use|run)\s+`([A-Za-z_][\w.-]*)`\s+first\b/gi;
/** The handoff line `formatExpectedDeliverableAnnotation` writes for a raster deliverable. */
const IMAGE_DELIVERABLE_RE = /\[Deliverable expected as an IMAGE FILE at\b/i;
const WRITING_TOOL_RE =
  /^(?:write|append|replace|insert|create|save|apply|copy|rename|delete|make)_/i;

function callsAToolBeforeWriting(prompt: string): boolean {
  for (const m of prompt.matchAll(CALL_FIRST_RE)) {
    const name = m[1] ?? m[2];
    if (name && !WRITING_TOOL_RE.test(name)) return true;
  }
  return false;
}

function requiresReadsBeforeWrite(prompt: string): boolean {
  return (
    callsAToolBeforeWriting(prompt) ||
    /\b(?:do not|don't)\s+write\s+until\b|\bread\b[\s\S]{0,100}\bbefore\s+(?:writing|drafting|creating|editing)\b/i.test(
      prompt,
    ) ||
    /(?<!\balready\s)\bread\b[^.;\n]{0,60}\bfirst\b/i.test(prompt) ||
    /\bafter\b[^.;\n]{0,80}\breads?\b[^.;\n]{0,40}\b(?:succeeds?|succeeded|completes?|completed|finish(?:es|ed)?)\b/i.test(
      prompt,
    )
  );
}

// A write the prompt makes conditional is not an instruction to write now.
// Refactor-module's kickoff reads "run the suite and record it green … — and
// where the code about to be reshaped has no tests, write characterization
// tests FIRST", which clamped the baseline turn to write_file alone, so the
// suite its gate requires could never run and every stepwise and generalist
// trial paused within two minutes (strategy benchmark, 2026-10-28). The
// condition opens the clause the write sits in, so look back to the nearest
// clause boundary rather than to the sentence start; a colon is not one, since
// "If the brief is missing: write it now" keeps its condition.
const CONDITIONAL_CLAUSE_LEAD_RE =
  /^(?:(?:and|but|or|then|so)\s+)?(?:if|when|whenever|where|wherever|unless|only if|in case|otherwise)\b/i;
const CLAUSE_BOUNDARY_RE = /[.!?;](?=\s)|[—\n]/g;
const URGENT_WRITE_RE =
  /\b(?:write|create|save|produce)\b(?=[\s\S]{0,100}\b(?:now|immediately|first)\b)/gi;

function isConditionalClauseAt(prose: string, index: number): boolean {
  const before = prose.slice(0, index);
  let start = 0;
  for (const m of before.matchAll(CLAUSE_BOUNDARY_RE)) start = m.index + m[0].length;
  return CONDITIONAL_CLAUSE_LEAD_RE.test(before.slice(start).trim());
}

function hasUnconditionalUrgentWrite(prose: string): boolean {
  for (const m of prose.matchAll(URGENT_WRITE_RE)) {
    if (!isConditionalClauseAt(prose, m.index)) return true;
  }
  return false;
}

export function isImmediateFileWritePrompt(
  prompt: string,
  context: { toolSurfaceIsWriteFileOnly: boolean },
  intent?: FileTurnIntent,
): boolean {
  if (intent) return intent.kind === 'create-file';
  if (isFileRepairPrompt(prompt)) return false;
  // A review is written from the code: a write_file-only turn wrote
  // pricing-quality-risks.md without reading src/pricing.js (2026-10-22).
  if (isWrittenReviewRequest(prompt)) return false;
  // Stage 1 can target workspace patches, artifacts, or task notes. Never
  // turn its failure text (for example, "write the note first") into a
  // write_file-only request.
  if (prompt.includes('GATE_TARGETED_EDIT:')) return false;
  if (requiresReadsBeforeWrite(prompt)) return false;
  // A backticked identifier is a name, not an instruction: the desktop step
  // seed's "(step `write`). … start with the first tool call" read as "write
  // now" and forced a write_file-only turn onto an artifact step, where the
  // model's calls matched no offered tool and repeated to its token limit
  // (Gemma 4 E4B, 2026-09-30).
  const prose = prompt.replace(/`[^`\n]*`/g, ' ');
  const urgentWrite =
    hasUnconditionalUrgentWrite(prose) ||
    /\b(?:first (?:move|step|action)|next tool call)\s*:\s*(?:write|create|save|produce)\b/i.test(
      prose,
    ) ||
    /\b(?:do not|don't) end (?:your |the )?turn until\s+`?write_file\b/i.test(prompt);
  const recovery =
    /\bnext\s+tool\s+call\s+(?:must|should)\s+be\s+`?write_file\b/i.test(prompt) ||
    /\bnext\s+tool\s+call\s+should\s+(?:write|repair|write\s+or\s+repair)\b[\s\S]{0,180}\b(?:workspace\s+)?deliverable\b/i.test(
      prompt,
    ) ||
    (/\bprevious\s+turn\s+aborted\b/i.test(prompt) &&
      /\bdeliverable\b/i.test(prompt) &&
      /\bwrite_file\b/i.test(prompt));
  return (
    urgentWrite ||
    recovery ||
    isDirectCreateSourceWritePrompt(prompt) ||
    (context.toolSurfaceIsWriteFileOnly &&
      /\bdeliverable expected as a file at\s+`[^`]+`/i.test(prompt))
  );
}

/**
 * A raster image is made by the image tool, never by `write_file`, so a turn
 * that creates one is never narrowed to `write_file` alone. Illustrator
 * handoffs for `sunset.png` were, because their "do NOT call `write_file`" and
 * "Do NOT build a website" read as a create request: with no other tool on
 * offer, qwen3.8-27b wrote "placeholder" into the PNG until the turn aborted
 * (tool-routing-image, 3 of 5 handoffs, 2026-12-02).
 */
export function isImmediateFileWriteTurn(
  prompt: string,
  tools: LocalChatCompletionTool[] | undefined,
  intent?: FileTurnIntent,
): boolean {
  if (intent?.kind === 'create-file' && isExpectedImageDeliverablePath(intent.path)) return false;
  if (!intent && IMAGE_DELIVERABLE_RE.test(prompt)) return false;
  return (
    hasWriteFileTool(tools) &&
    !isFileRepairPrompt(prompt, intent) &&
    isImmediateFileWritePrompt(prompt, { toolSurfaceIsWriteFileOnly: tools?.length === 1 }, intent)
  );
}

export const FILE_REPAIR_READ_TOOLS: ReadonlySet<string> = new Set([
  'read_file',
  'read_files',
  'list_dir',
  'stat',
  'validate',
]);
export const FILE_REPAIR_MUTATION_TOOLS: ReadonlySet<string> = new Set([
  'replace_in_file',
  'replace_lines',
  'write_file',
  'append_to_file',
]);
export const FILE_REPAIR_TOOLS: ReadonlySet<string> = new Set([
  ...FILE_REPAIR_READ_TOOLS,
  ...FILE_REPAIR_MUTATION_TOOLS,
]);

export function isFileRepairTurn(
  prompt: string,
  tools: LocalChatCompletionTool[] | undefined,
  intent?: FileTurnIntent,
): boolean {
  return (
    isFileRepairPrompt(prompt, intent) &&
    (tools?.some((tool) => FILE_REPAIR_MUTATION_TOOLS.has(tool.function.name)) ?? false)
  );
}

/** Floor for a constrained write turn — enough room for a real file body. */
export const CONSTRAINED_WRITE_MIN_TOKENS = 4_096;

export interface ConstrainedTurnShape {
  /** Depth dials that were downgraded, for logging what actually moved. */
  reasoningDepthDowngraded: string[];
}

/**
 * Apply the sampling/budget/reasoning shape every constrained turn wants.
 *
 * Deliberately does NOT touch the tool surface or `tool_choice`: those differ
 * per engine (llama-cpp forces via `tool_choice: 'required'`, MLX constrains
 * via its llguidance grammar), so each provider keeps that part.
 *
 * `keptThinkingTokens` is the budget from `keepFileTurnThinking`: thinking
 * then stays on, with that much room above the file's own.
 */
export function applyConstrainedTurnShape(
  body: Record<string, unknown>,
  keptThinkingTokens: number | null = null,
): ConstrainedTurnShape {
  const currentMax = typeof body.max_tokens === 'number' ? body.max_tokens : 0;
  body.max_tokens = Math.max(currentMax, CONSTRAINED_WRITE_MIN_TOKENS + (keptThinkingTokens ?? 0));
  body.temperature = 0.2;
  body.top_p = 0.8;
  if (keptThinkingTokens !== null) return { reasoningDepthDowngraded: [] };
  return disableTemplateThinking(body);
}

/** Turn the chat template's thinking off and its reasoning depth down, sampling untouched. */
export function disableTemplateThinking(body: Record<string, unknown>): ConstrainedTurnShape {
  const existing = body.chat_template_kwargs;
  if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
    (existing as Record<string, unknown>).enable_thinking = false;
  } else {
    body.chat_template_kwargs = { enable_thinking: false };
  }
  return { reasoningDepthDowngraded: downgradeReasoningDepthKwargs(body) };
}

export function isSourceFileRepairPrompt(prompt: string, intent?: FileTurnIntent): boolean {
  if (!isFileRepairPrompt(prompt, intent)) return false;
  const target = fileRepairTargetPath(prompt, intent);
  if (target) return /\.(?:html?|css|mjs|cjs|jsx?|tsx?)$/i.test(target);
  return /`?[\w./-]+\.(?:html?|css|mjs|cjs|jsx?|tsx?)(?=`|\b)/i.test(prompt);
}
