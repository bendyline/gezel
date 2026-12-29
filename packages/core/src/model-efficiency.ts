/**
 * Efficiency mode. Full power, the default, runs every gezel set to Default
 * on the person's Default model. Efficiency keeps the Default model as the
 * power model and moves only work marked light to a lighter one: a craftbook
 * step or book with `modelNeed: 'light'`, or a background chore its caller
 * marks light. A gezel with its own model is never moved.
 *
 * Floors are minimums, not reasons to move: routing every step to the
 * cheapest model that cleared its floor put a Builder's game and its repair
 * pass on a 4B beside an idle 26B (2026-11-28).
 *
 * This module holds the pure rules: whether the mode is on, what counts as
 * light, how low a light pick may go, the hosted one-step-down ladder, and
 * the effort clamp a lighter model needs. The service owns the side effects
 * (listing models, checking memory, stamping routes). See
 * docs/model-fitness.md.
 */
import { effectiveCapabilityFloor } from './roles/registry.js';
import { type ModelTier, tierAtLeast } from './roles/tier.js';
import type { ModelNeed } from './schemas/craftbook.js';

export const MODEL_ROUTING_SETTINGS = ['off', 'efficiency'] as const;
/** `config.modelRouting`: Full power (`off`, the default) or Efficiency. */
export type ModelRoutingSetting = (typeof MODEL_ROUTING_SETTINGS)[number];

/**
 * Whether Efficiency mode is on. `GEZEL_MODEL_ROUTING` overrides the setting
 * both ways: eval trials pin `off` so a variable left in a shell cannot move
 * a trial off the model under test, and `efficiency` turns it on for a dev
 * daemon. Any other value defers to the setting.
 */
export function resolveModelRouting(
  config: { modelRouting?: ModelRoutingSetting | undefined },
  env: Readonly<Record<string, string | undefined>> = {},
): ModelRoutingSetting {
  const forced = env.GEZEL_MODEL_ROUTING;
  if (forced === 'off' || forced === 'efficiency') return forced;
  return config.modelRouting === 'efficiency' ? 'efficiency' : 'off';
}

/** The fields of a craftbook step the light rules read. */
export interface LightStepLike {
  modelNeed?: ModelNeed | undefined;
  capabilityFloor?: ModelTier | undefined;
  suggestedRole?: string | undefined;
  assignee?: { kind: string } | undefined;
  spawnFanout?: boolean | undefined;
}

/** The fields of a craftbook the light rules read. */
export interface LightBookLike<S extends LightStepLike = LightStepLike> {
  modelNeed?: ModelNeed | undefined;
  capabilityFloor?: ModelTier | undefined;
  steps: readonly S[];
}

/** A step's own mark, else its book's, else full. */
export function effectiveModelNeed(
  step: Pick<LightStepLike, 'modelNeed'>,
  book?: Pick<LightBookLike, 'modelNeed'> | null,
): ModelNeed {
  return step.modelNeed ?? book?.modelNeed ?? 'full';
}

/**
 * Steps a model works on. A person's approval step runs no model, and a
 * fanout host step only spawns its shards.
 */
function modelTurnSteps<S extends LightStepLike>(book: LightBookLike<S>): S[] {
  return book.steps.filter((step) => step.assignee?.kind !== 'user' && !step.spawnFanout);
}

function workSteps(
  book: LightBookLike,
  spawn?: LightBookLike | null,
): Array<{ step: LightStepLike; book: LightBookLike }> {
  const main = modelTurnSteps(book).map((step) => ({ step, book }));
  const shards = spawn ? modelTurnSteps(spawn).map((step) => ({ step, book: spawn })) : [];
  return [...main, ...shards];
}

/**
 * Whether one owner may run the whole task on a lighter model: every step a
 * model works on, the fanout template's included, is light. One unmarked step
 * keeps the task on the Default model, because one owner carries the whole
 * task in one conversation.
 */
export function bookRunsLight(book: LightBookLike, spawn?: LightBookLike | null): boolean {
  const steps = workSteps(book, spawn);
  return (
    steps.length > 0 && steps.every(({ step, book: b }) => effectiveModelNeed(step, b) === 'light')
  );
}

/** The automatic pick never goes below this, whatever the floors say. */
export const LIGHT_MIN_TIER: ModelTier = 'small';

/**
 * The highest effective capability floor among these steps (explicit step
 * floor, else the stricter of role and book floor), or null when none has
 * one. A light pick must clear it; the automatic pick also never goes below
 * {@link LIGHT_MIN_TIER}.
 */
export function lightRouteFloor(
  steps: ReadonlyArray<{ step: LightStepLike; book?: LightBookLike | null | undefined }>,
): ModelTier | null {
  let floor: ModelTier | null = null;
  for (const { step, book } of steps) {
    const stepFloor = effectiveCapabilityFloor(
      {
        ...(step.capabilityFloor ? { capabilityFloor: step.capabilityFloor } : {}),
        ...(step.suggestedRole ? { suggestedRole: step.suggestedRole } : {}),
      },
      book?.capabilityFloor ? { capabilityFloor: book.capabilityFloor } : null,
    );
    if (stepFloor && (floor === null || !tierAtLeast(floor, stepFloor))) floor = stepFloor;
  }
  return floor;
}

/** {@link lightRouteFloor} over every step one owner works on in a light book. */
export function bookLightRouteFloor(
  book: LightBookLike,
  spawn?: LightBookLike | null,
): ModelTier | null {
  return lightRouteFloor(workSteps(book, spawn));
}

/**
 * Whether this dispatch of a step may run on a lighter model: the step is
 * light, its route was never handed back to the Default model, and this is
 * not a person's Retry (a retry runs on the Default model).
 */
export function stepRoutesLight(args: {
  step: LightStepLike & { modelRoute?: { releasedAt?: string | undefined } | undefined };
  book?: Pick<LightBookLike, 'modelNeed'> | null;
  handoffKind?: string | undefined;
}): boolean {
  if (args.handoffKind === 'retry') return false;
  if (args.step.modelRoute?.releasedAt) return false;
  if (args.step.assignee?.kind === 'user' || args.step.spawnFanout) return false;
  return effectiveModelNeed(args.step, args.book) === 'light';
}

// ---------------------------------------------------------------------------
// Hosted providers: one step down within the same provider.

interface ClaudeId {
  family: 'fable' | 'mythos' | 'opus' | 'sonnet' | 'haiku';
  major: number;
  minor: number;
  dated: boolean;
  date: string;
}

const CLAUDE_ID = /^claude-(fable|mythos|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2}))?(?:-(\d{8}))?$/;

function parseClaudeId(id: string): ClaudeId | null {
  const m = CLAUDE_ID.exec(id);
  if (!m) return null;
  return {
    family: m[1] as ClaudeId['family'],
    major: Number(m[2]),
    minor: m[3] ? Number(m[3]) : 0,
    dated: m[4] !== undefined,
    date: m[4] ?? '',
  };
}

const CLAUDE_STEP_DOWN: Readonly<Record<ClaudeId['family'], ClaudeId['family'] | null>> = {
  fable: 'sonnet',
  mythos: 'sonnet',
  opus: 'sonnet',
  sonnet: 'haiku',
  haiku: null,
};

/**
 * Claude Code's own model aliases. `default` resolves per plan, so it is
 * never laddered; `opusplan` already plans on Opus and builds on Sonnet.
 */
const CLAUDE_CLI_ALIAS_STEP_DOWN: Readonly<Record<string, string>> = {
  opus: 'sonnet',
  best: 'sonnet',
  fable: 'sonnet',
  opusplan: 'sonnet',
  sonnet: 'haiku',
};

interface GptId {
  major: number;
  minor: number;
  line: 'sol' | 'astra' | 'terra' | 'luna';
  dated: boolean;
  date: string;
}

const GPT_ID = /^gpt-(\d+)(?:\.(\d+))?-(sol|astra|terra|luna)(?:-(\d{4}-\d{2}-\d{2}))?$/;

function parseGptId(id: string): GptId | null {
  const m = GPT_ID.exec(id);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: m[2] ? Number(m[2]) : 0,
    line: m[3] as GptId['line'],
    dated: m[4] !== undefined,
    date: m[4] ?? '',
  };
}

/**
 * The newest listed id of a family within one generation: highest minor
 * version, then the undated alias (what `hostedModelTaskStrategy` and the
 * reasoning tables key on), then the newest snapshot.
 */
function newestOf<T extends { minor: number; dated: boolean; date: string }>(
  entries: Array<{ id: string; parsed: T }>,
): string | null {
  const sorted = [...entries].sort(
    (a, b) =>
      b.parsed.minor - a.parsed.minor ||
      Number(a.parsed.dated) - Number(b.parsed.dated) ||
      b.parsed.date.localeCompare(a.parsed.date),
  );
  return sorted[0]?.id ?? null;
}

function claudeStepDown(model: string, listed: readonly string[]): string | null {
  const from = parseClaudeId(model);
  if (!from) return null;
  const family = CLAUDE_STEP_DOWN[from.family];
  if (!family) return null;
  const candidates: Array<{ id: string; parsed: ClaudeId }> = [];
  for (const id of listed) {
    const parsed = parseClaudeId(id);
    if (parsed && parsed.family === family && parsed.major === from.major) {
      candidates.push({ id, parsed });
    }
  }
  return newestOf(candidates);
}

/** Sol and Astra are the strong lines; Luna is the lighter one. Terra is not laddered. */
function gptStepDown(model: string, listed: readonly string[]): string | null {
  const from = parseGptId(model);
  if (!from || (from.line !== 'sol' && from.line !== 'astra')) return null;
  const candidates: Array<{ id: string; parsed: GptId }> = [];
  for (const id of listed) {
    const parsed = parseGptId(id);
    if (parsed && parsed.line === 'luna' && parsed.major === from.major) {
      candidates.push({ id, parsed });
    }
  }
  return newestOf(candidates);
}

/**
 * OpenRouter's Claude and GPT ids are the makers' own behind an author prefix,
 * with a dot in Claude's version (`anthropic/claude-opus-5.5`). A variant
 * (`:free`, `:nitro`) is a different offer of the model, so it is not stepped.
 */
function openRouterStepDown(model: string, listed: readonly string[]): string | null {
  const ladders = [
    {
      author: 'anthropic/',
      step: claudeStepDown,
      toMaker: (id: string) => id.replaceAll('.', '-'),
    },
    { author: 'openai/', step: gptStepDown, toMaker: (id: string) => id },
  ];
  for (const { author, step, toMaker } of ladders) {
    if (!model.startsWith(author)) continue;
    const byMakerId = new Map(
      listed
        .filter((id) => id.startsWith(author) && !id.includes(':'))
        .map((id) => [toMaker(id.slice(author.length)), id]),
    );
    const pick = step(toMaker(model.slice(author.length)), [...byMakerId.keys()]);
    return pick ? (byMakerId.get(pick) ?? null) : null;
  }
  return null;
}

/**
 * The lighter sibling of a hosted model on the same provider, among the ids
 * the provider lists now, or null. Opus, Fable and Mythos step down to
 * Sonnet, Sonnet to Haiku, a GPT Sol or Astra model to Luna, always within
 * one generation. Copilot's ids are opaque, so it moves only to a model the
 * person picked.
 */
export function lighterHostedSibling(args: {
  provider: string;
  model: string;
  listed: readonly string[];
}): string | null {
  const listed = args.listed;
  let pick: string | null = null;
  switch (args.provider) {
    case 'anthropic':
      pick = claudeStepDown(args.model, listed);
      break;
    case 'anthropic-cli': {
      const alias = CLAUDE_CLI_ALIAS_STEP_DOWN[args.model];
      pick = alias && listed.includes(alias) ? alias : claudeStepDown(args.model, listed);
      break;
    }
    case 'openai':
    case 'codex-cli':
      pick = gptStepDown(args.model, listed);
      break;
    case 'openrouter':
      pick = openRouterStepDown(args.model, listed);
      break;
    default:
      pick = null;
  }
  return pick && pick !== args.model ? pick : null;
}

/**
 * The lighter model for a hosted provider: the person's pick when the
 * provider still lists it, else {@link lighterHostedSibling}. Null keeps the
 * work on the Default model.
 */
export function pickHostedLightModel(args: {
  provider: string;
  model: string;
  listed: readonly string[];
  preferred?: string | undefined;
}): { model: string; reason: string } | null {
  if (args.preferred) {
    if (args.preferred === args.model || !args.listed.includes(args.preferred)) return null;
    return { model: args.preferred, reason: 'the lighter model chosen in Settings' };
  }
  const sibling = lighterHostedSibling(args);
  return sibling ? { model: sibling, reason: `one step down from ${args.model}` } : null;
}

// ---------------------------------------------------------------------------
// Reasoning effort

const EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

/**
 * The person's reasoning effort, clamped to what a lighter model supports:
 * the strongest supported effort at or below the request, else the weakest
 * supported one. Codex has no `ultra` on Luna, and Sonnet refuses `xhigh` and
 * `max` with thinking off. An unknown supported list, or a request outside
 * the shared vocabulary, passes through unchanged.
 */
export function clampReasoningEffort(
  effort: string | undefined,
  supported: readonly string[] | undefined,
): string | undefined {
  if (!effort || !supported || supported.length === 0 || supported.includes(effort)) return effort;
  const rank = EFFORT_ORDER.indexOf(effort);
  if (rank < 0) return effort;
  let below: string | undefined;
  let belowRank = -1;
  let above: string | undefined;
  let aboveRank = Number.POSITIVE_INFINITY;
  for (const candidate of supported) {
    const r = EFFORT_ORDER.indexOf(candidate);
    if (r < 0) continue;
    if (r <= rank && r > belowRank) {
      below = candidate;
      belowRank = r;
    } else if (r > rank && r < aboveRank) {
      above = candidate;
      aboveRank = r;
    }
  }
  return below ?? above ?? effort;
}
