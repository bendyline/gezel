/**
 * Judging a meshbench round: absolute verdicts for every usable outcome, then blind pairwise
 * comparisons. Verdicts are cached beside each outcome, keyed by judge, prompt version and the
 * GLB's hash, so a rerun judges only what is new and never mixes judges or prompts.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { BenchCaseOutcome, BenchJudgeSpec, BenchPackManifest } from '@bendyline/gezel/eval';
import { mulberry32 } from '../bench/bootstrap.ts';
import type { VisionJudge } from '../bench/judge-cli.ts';
import { readOutcomes } from '../bench/pack-launch.ts';
import type { Comparison } from './bradley-terry.ts';
import { contestantDir } from './generate.ts';
import {
  type JudgedOutcomeRecord,
  MESHBENCH_JUDGE_PROMPT_VERSION,
  type PairwiseRecord,
  isCurrentRecord,
  judgeOutcomeVisual,
  judgePair,
} from './judge.ts';

export const slug = (text: string) => text.replace(/[^a-zA-Z0-9.-]+/gu, '_');

export interface LoadedOutcome {
  readonly contestant: string;
  readonly file: string;
  readonly outcome: BenchCaseOutcome;
  readonly sheet: string | null;
  readonly glbSha256: string | null;
}

export async function loadContestant(runDir: string, contestant: string): Promise<LoadedOutcome[]> {
  return (await readOutcomes(join(contestantDir(runDir, contestant), 'cases'))).map(
    ({ file, outcome }) => {
      const sheet = outcome.files?.find((f) => f.role === 'sheet');
      const glb = outcome.files?.find((f) => f.role === 'glb');
      return {
        contestant,
        file,
        outcome,
        sheet: sheet ? join(dirname(file), sheet.path) : null,
        glbSha256: glb?.sha256 ?? null,
      };
    },
  );
}

export const verdictFile = (file: string, judge: string) =>
  file.replace(/\.json$/u, `.verdict.${slug(judge)}.json`);

export async function readVerdict(
  file: string,
  judge: string,
): Promise<JudgedOutcomeRecord | null> {
  const path = verdictFile(file, judge);
  if (!existsSync(path)) return null;
  const saved = JSON.parse(await readFile(path, 'utf8')) as JudgedOutcomeRecord;
  return saved.promptVersion === MESHBENCH_JUDGE_PROMPT_VERSION ? saved : null;
}

/** Run `work` over `items`, at most `limit` at a time. */
export async function pool<T>(
  items: readonly T[],
  limit: number,
  work: (item: T, index: number) => Promise<void>,
) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
      for (let index = next++; index < items.length; index = next++)
        await work(items[index]!, index);
    }),
  );
}

export function specFor(
  manifest: BenchPackManifest,
  outcome: BenchCaseOutcome,
): BenchJudgeSpec | null {
  return manifest.tasks.find((task) => task.id === outcome.taskId)?.judge ?? null;
}

/** Absolute verdicts for every usable outcome of the contestants. */
export async function judgeVerdicts(options: {
  readonly runDir: string;
  readonly manifest: BenchPackManifest;
  readonly contestants: readonly string[];
  readonly judge: VisionJudge;
  readonly identifier: VisionJudge;
  readonly concurrency: number;
  readonly log: (line: string) => void;
}): Promise<{ judged: number; reused: number; failed: number }> {
  const pending: LoadedOutcome[] = [];
  let reused = 0;
  for (const contestant of options.contestants) {
    for (const item of await loadContestant(options.runDir, contestant)) {
      if (!item.outcome.usable || !item.sheet || !item.glbSha256 || !item.outcome.judgeInput)
        continue;
      const saved = await readVerdict(item.file, options.judge.model);
      if (isCurrentRecord(saved, options.judge, item.glbSha256)) reused += 1;
      else pending.push(item);
    }
  }
  options.log(
    `[meshbench] judging ${String(pending.length)} outcomes with ${options.judge.model} (${String(reused)} already judged)`,
  );
  let failed = 0;
  let done = 0;
  await pool(pending, options.concurrency, async (item) => {
    const spec = specFor(options.manifest, item.outcome);
    if (!spec) return;
    const record = await judgeOutcomeVisual(
      options.judge,
      options.identifier,
      item.outcome,
      spec,
      item.sheet!,
      item.glbSha256!,
    );
    await writeFile(
      verdictFile(item.file, options.judge.model),
      `${JSON.stringify(record, null, 2)}\n`,
    );
    done += 1;
    if (record.error) failed += 1;
    if (done % 10 === 0 || record.error) {
      options.log(
        `[meshbench] judged ${String(done)}/${String(pending.length)}${record.error ? ` (${item.contestant} ${item.outcome.caseId}: ${record.error.slice(0, 160)})` : ''}`,
      );
    }
  });
  return { judged: pending.length, reused, failed };
}

// ---------------------------------------------------------------- pairwise

export interface ScheduledPair {
  readonly key: string;
  readonly caseId: string;
  readonly family: string;
  readonly x: LoadedOutcome;
  readonly y: LoadedOutcome;
  /**
   * Why it was scheduled: `balanced` (the rating design), named contrasts, or both. One judgment
   * serves every purpose a pair was drawn for.
   */
  readonly purposes: readonly string[];
  /** x is shown first (as A). */
  readonly xFirst: boolean;
  /** Also judged in the other order, to measure position bias. */
  readonly bothOrders: boolean;
}

const pairKey = (x: LoadedOutcome, y: LoadedOutcome) =>
  createHash('sha256')
    .update(
      [
        `${x.contestant}#${x.outcome.caseId}#${String(x.outcome.trial)}`,
        `${y.contestant}#${y.outcome.caseId}#${String(y.outcome.trial)}`,
      ]
        .sort()
        .join('|'),
    )
    .digest('hex')
    .slice(0, 20);

/**
 * The comparisons to judge. `rounds` random pairings per case give each contestant about
 * `rounds` comparisons per case; `targeted` adds every case and trial both contestants share.
 */
export function schedulePairs(options: {
  readonly outcomes: ReadonlyMap<string, readonly LoadedOutcome[]>;
  readonly familyOf: (caseId: string) => string;
  readonly rounds: number;
  readonly targeted: readonly {
    readonly name: string;
    readonly control: string;
    readonly treatment: string;
  }[];
  readonly bothOrdersShare?: number;
  readonly seed?: number;
}): ScheduledPair[] {
  const random = mulberry32(options.seed ?? 0x3d5);
  const byCase = new Map<string, Map<string, LoadedOutcome[]>>();
  for (const [contestant, list] of options.outcomes) {
    for (const item of list) {
      if (item.outcome.error?.class === 'infra') continue;
      const cases = byCase.get(item.outcome.caseId) ?? new Map<string, LoadedOutcome[]>();
      cases.set(contestant, [...(cases.get(contestant) ?? []), item]);
      byCase.set(item.outcome.caseId, cases);
    }
  }
  const out = new Map<string, ScheduledPair & { purposes: string[] }>();
  const add = (x: LoadedOutcome, y: LoadedOutcome, purpose: string) => {
    const key = pairKey(x, y);
    const existing = out.get(key);
    if (existing) {
      if (!existing.purposes.includes(purpose)) existing.purposes.push(purpose);
      return;
    }
    out.set(key, {
      key,
      caseId: x.outcome.caseId,
      family: options.familyOf(x.outcome.caseId),
      x,
      y,
      purposes: [purpose],
      xFirst: random() < 0.5,
      bothOrders: random() < (options.bothOrdersShare ?? 0.2),
    });
  };
  const pickTrials = (a: readonly LoadedOutcome[], b: readonly LoadedOutcome[]) => {
    const shared = a
      .map((o) => o.outcome.trial)
      .filter((t) => b.some((o) => o.outcome.trial === t));
    const trial = shared.length ? shared[Math.floor(random() * shared.length)]! : null;
    return trial === null
      ? [a[Math.floor(random() * a.length)]!, b[Math.floor(random() * b.length)]!]
      : [a.find((o) => o.outcome.trial === trial)!, b.find((o) => o.outcome.trial === trial)!];
  };
  for (const [caseId, cases] of [...byCase].sort(([a], [b]) => a.localeCompare(b))) {
    const present = [...cases.keys()].sort();
    for (let round = 0; round < options.rounds; round += 1) {
      const order = [...present];
      for (let i = order.length - 1; i > 0; i -= 1) {
        const j = Math.floor(random() * (i + 1));
        [order[i], order[j]] = [order[j]!, order[i]!];
      }
      for (let i = 0; i + 1 < order.length; i += 2) {
        const [x, y] = pickTrials(cases.get(order[i]!)!, cases.get(order[i + 1]!)!);
        add(x!, y!, 'balanced');
      }
    }
    for (const contrast of options.targeted) {
      const control = cases.get(contrast.control);
      const treatment = cases.get(contrast.treatment);
      if (!control || !treatment) continue;
      for (const t of treatment) {
        const c = control.find((o) => o.outcome.trial === t.outcome.trial);
        if (c) add(t, c, contrast.name);
      }
    }
    void caseId;
  }
  return [...out.values()];
}

export interface DecidedPair {
  readonly pair: ScheduledPair;
  readonly judge: string;
  /** 1 when x won, 0 when y won, 0.5 for a tie; null when the judge failed. */
  readonly y: number | null;
  /** +1 x was shown first, −1 y was, 0 decided without a judge. */
  readonly order: -1 | 0 | 1;
  /** The other-order judgment, when one was made. */
  readonly flipped?: number | null;
  readonly observations?: string;
  readonly error?: string;
}

/** Judges every scheduled pair (both usable), deciding the rest without a judge. Cached per pair. */
export async function judgePairs(options: {
  readonly runDir: string;
  readonly manifest: BenchPackManifest;
  readonly pairs: readonly ScheduledPair[];
  readonly judge: VisionJudge;
  readonly concurrency: number;
  readonly log: (line: string) => void;
}): Promise<DecidedPair[]> {
  const dir = join(options.runDir, 'pairwise', slug(options.judge.model));
  await mkdir(dir, { recursive: true });
  const decided: DecidedPair[] = [];
  const toJudge: ScheduledPair[] = [];
  for (const pair of options.pairs) {
    const xUsable = pair.x.outcome.usable && pair.x.sheet;
    const yUsable = pair.y.outcome.usable && pair.y.sheet;
    if (!xUsable || !yUsable) {
      decided.push({ pair, judge: 'rule', y: xUsable ? 1 : yUsable ? 0 : 0.5, order: 0 });
    } else toJudge.push(pair);
  }
  options.log(
    `[meshbench] pairwise: ${String(toJudge.length)} comparisons for ${options.judge.model}, ${String(decided.length)} decided by usability`,
  );
  const one = async (
    pair: ScheduledPair,
    xFirst: boolean,
    suffix: string,
  ): Promise<{ y: number | null; record: PairwiseRecord }> => {
    const file = join(dir, `${pair.key}${suffix}.json`);
    const [a, b] = xFirst ? [pair.x, pair.y] : [pair.y, pair.x];
    let record: PairwiseRecord | null = existsSync(file)
      ? (JSON.parse(await readFile(file, 'utf8')) as PairwiseRecord)
      : null;
    const current =
      record &&
      !record.error &&
      record.promptVersion === MESHBENCH_JUDGE_PROMPT_VERSION &&
      record.shown[0].glbSha256 === a.glbSha256 &&
      record.shown[1].glbSha256 === b.glbSha256;
    if (!current) {
      const spec = specFor(options.manifest, pair.x.outcome);
      if (!spec) throw new Error(`no judge spec for ${pair.x.outcome.taskId}`);
      record = await judgePair(
        options.judge,
        spec,
        pair.x.outcome.judgeInput?.context ?? '',
        {
          contestant: a.contestant,
          sheet: a.sheet!,
          code: a.outcome.judgeInput!.sheetCode!,
          glbSha256: a.glbSha256!,
        },
        {
          contestant: b.contestant,
          sheet: b.sheet!,
          code: b.outcome.judgeInput!.sheetCode!,
          glbSha256: b.glbSha256!,
        },
      );
      await writeFile(file, `${JSON.stringify(record, null, 2)}\n`);
    }
    const better = record!.better;
    const aWon = better === 'A' ? 1 : better === 'B' ? 0 : better === 'tie' ? 0.5 : null;
    return { y: aWon === null ? null : xFirst ? aWon : 1 - aWon, record: record! };
  };
  let done = 0;
  await pool(toJudge, options.concurrency, async (pair) => {
    const first = await one(pair, pair.xFirst, '');
    const second = pair.bothOrders ? await one(pair, !pair.xFirst, '.flipped') : null;
    decided.push({
      pair,
      judge: options.judge.model,
      y: first.y,
      order: pair.xFirst ? 1 : -1,
      ...(second ? { flipped: second.y } : {}),
      ...(first.record.observations ? { observations: first.record.observations } : {}),
      ...(first.record.error ? { error: first.record.error } : {}),
    });
    done += 1;
    if (done % 20 === 0)
      options.log(`[meshbench] pairwise ${String(done)}/${String(toJudge.length)}`);
  });
  return decided;
}

/** Decided pairs as Bradley–Terry comparisons (a flipped judgment counts as one more comparison). */
export function toComparisons(decided: readonly DecidedPair[]): Comparison[] {
  const out: Comparison[] = [];
  for (const d of decided) {
    if (d.y === null) continue;
    out.push({
      a: d.pair.x.contestant,
      b: d.pair.y.contestant,
      caseId: d.pair.caseId,
      family: d.pair.family,
      y: d.y,
      order: d.order,
    });
    if (d.flipped !== undefined && d.flipped !== null) {
      out.push({
        a: d.pair.x.contestant,
        b: d.pair.y.contestant,
        caseId: d.pair.caseId,
        family: d.pair.family,
        y: d.flipped,
        order: d.order === 1 ? -1 : 1,
      });
    }
  }
  return out;
}

/** How often the verdict changed when the order was swapped, over pairs judged both ways. */
export function flipRate(decided: readonly DecidedPair[]): { pairs: number; changed: number } {
  const both = decided.filter((d) => d.y !== null && d.flipped !== undefined && d.flipped !== null);
  return { pairs: both.length, changed: both.filter((d) => d.y !== d.flipped).length };
}
