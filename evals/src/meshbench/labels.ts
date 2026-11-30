/**
 * Human labels for calibrating the meshbench judge. A person compares blind pairs of rendered
 * models from a judged round; the judge's verdicts on the same pairs are scored against theirs.
 *
 * Pairs are sampled from the round's pairwise comparisons, stratified by how far apart the judge's
 * absolute scores put the two models (40% close, 30% mid, 30% wide), at most four per case, with
 * one in ten shown again in the other order to measure the rater's own consistency (the ceiling
 * any judge can reach). Labels are kept in `evals/meshbench-labels/labels.jsonl` (committed),
 * keyed by the GLBs' hashes, so a re-render changes nothing and a changed model is noticed.
 *
 * The gate: Cohen's kappa at least 0.6 with its 95% lower bound at least 0.45, and agreement on
 * direction at least 80% overall.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Interval, interval, mulberry32 } from '../bench/bootstrap.ts';
import type { DecidedPair } from './judging.ts';
import { slug } from './judging.ts';
import type { CalibrationSummary } from './report.ts';

export const LABELS_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'meshbench-labels',
);
export const CALIBRATION_GATE = { kappa: 0.6, kappaLower: 0.45, direction: 0.8 } as const;
export const LABEL_TARGET = 180;

export type LabelVerdict = 'x' | 'y' | 'tie' | 'both-bad';

export interface LabelRecord {
  readonly pairId: string;
  readonly caseId: string;
  readonly promptSha256: string;
  readonly x: { readonly contestant: string; readonly glbSha256: string };
  readonly y: { readonly contestant: string; readonly glbSha256: string };
  readonly shown: { readonly left: 'x' | 'y'; readonly sheets: readonly [string, string] };
  readonly verdict: LabelVerdict;
  readonly confidence: 'sure' | 'unsure';
  readonly rater: string;
  readonly labeledAt: string;
  readonly repeatOf?: string;
  readonly runId: string;
}

export interface LabelTask {
  readonly id: string;
  readonly pairId: string;
  readonly caseId: string;
  readonly prompt: string;
  readonly x: { contestant: string; glbSha256: string; sheet: string };
  readonly y: { contestant: string; glbSha256: string; sheet: string };
  readonly left: 'x' | 'y';
  readonly stratum: 'close' | 'mid' | 'wide';
  readonly repeatOf?: string;
}

export const pairIdOf = (caseId: string, prompt: string, a: string, b: string) =>
  createHash('sha256')
    .update([caseId, createHash('sha256').update(prompt).digest('hex'), ...[a, b].sort()].join('|'))
    .digest('hex')
    .slice(0, 24);

/**
 * The tasks to label: stratified by judged gap, capped per case, with repeats.
 * @param quality the judge's absolute score of an outcome, 0–1, by contestant and GLB hash
 */
export function sampleLabelTasks(
  decided: readonly (DecidedPair & {
    prompt: string;
    xSheet: string | null;
    ySheet: string | null;
  })[],
  quality: (contestant: string, glbSha256: string) => number | null,
  options: { target?: number; seed?: number } = {},
): LabelTask[] {
  const target = options.target ?? LABEL_TARGET;
  const random = mulberry32(options.seed ?? 0x1abe1);
  const candidates = decided
    .filter(
      (d) =>
        d.judge !== 'rule' &&
        d.y !== null &&
        d.xSheet &&
        d.ySheet &&
        d.pair.x.glbSha256 &&
        d.pair.y.glbSha256,
    )
    .map((d) => {
      const qx = quality(d.pair.x.contestant, d.pair.x.glbSha256!);
      const qy = quality(d.pair.y.contestant, d.pair.y.glbSha256!);
      const gap = qx === null || qy === null ? 0.5 : Math.abs(qx - qy);
      return {
        d,
        stratum: (gap < 0.1 ? 'close' : gap < 0.25 ? 'mid' : 'wide') as LabelTask['stratum'],
      };
    });
  const shuffled = [...candidates];
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
  }
  const quota = {
    close: Math.round(target * 0.9 * 0.4),
    mid: Math.round(target * 0.9 * 0.3),
    wide: Math.round(target * 0.9 * 0.3),
  };
  const perCase = new Map<string, number>();
  const chosen: LabelTask[] = [];
  const take = (strata: readonly LabelTask['stratum'][]) => {
    for (const { d, stratum } of shuffled) {
      if (!strata.includes(stratum) || quota[stratum] <= 0) continue;
      if ((perCase.get(d.pair.caseId) ?? 0) >= 4) continue;
      const pairId = pairIdOf(d.pair.caseId, d.prompt, d.pair.x.glbSha256!, d.pair.y.glbSha256!);
      if (chosen.some((t) => t.pairId === pairId)) continue;
      perCase.set(d.pair.caseId, (perCase.get(d.pair.caseId) ?? 0) + 1);
      quota[stratum] -= 1;
      chosen.push({
        id: `${pairId}-1`,
        pairId,
        caseId: d.pair.caseId,
        prompt: d.prompt,
        x: { contestant: d.pair.x.contestant, glbSha256: d.pair.x.glbSha256!, sheet: d.xSheet! },
        y: { contestant: d.pair.y.contestant, glbSha256: d.pair.y.glbSha256!, sheet: d.ySheet! },
        left: random() < 0.5 ? 'x' : 'y',
        stratum,
      });
    }
  };
  take(['close']);
  take(['mid']);
  take(['wide']);
  // A stratum short of candidates gives its places to the others.
  const short = quota.close + quota.mid + quota.wide;
  if (short > 0) {
    quota.close = quota.mid = quota.wide = short;
    take(['close', 'mid', 'wide']);
  }
  const repeats = chosen
    .filter((_, i) => i % 10 === 3)
    .map((t) => ({
      ...t,
      id: `${t.pairId}-2`,
      left: (t.left === 'x' ? 'y' : 'x') as 'x' | 'y',
      repeatOf: t.id,
    }));
  const all = [...chosen, ...repeats];
  for (let i = all.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [all[i], all[j]] = [all[j]!, all[i]!];
  }
  return all;
}

export async function readLabels(): Promise<LabelRecord[]> {
  const file = join(LABELS_DIR, 'labels.jsonl');
  if (!existsSync(file)) return [];
  return (await readFile(file, 'utf8'))
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as LabelRecord);
}

/** Cohen's kappa for two raters over the same items. */
export function cohensKappa(pairs: readonly (readonly [string, string])[]): number | null {
  if (pairs.length === 0) return null;
  const categories = [...new Set(pairs.flat())];
  const n = pairs.length;
  const observed = pairs.filter(([a, b]) => a === b).length / n;
  let expected = 0;
  for (const c of categories) {
    expected +=
      (pairs.filter(([a]) => a === c).length / n) * (pairs.filter(([, b]) => b === c).length / n);
  }
  return expected >= 1 ? null : (observed - expected) / (1 - expected);
}

export interface Agreement extends CalibrationSummary {
  readonly direction: number | null;
  readonly selfConsistency: number | null;
  readonly byStratum: Readonly<Record<string, { pairs: number; agreement: number | null }>>;
}

/**
 * The judge against the person, on every labeled pair the judge also decided (in its own
 * judgments of the same two models). Both-bad counts as a tie.
 */
export function agreement(
  labels: readonly LabelRecord[],
  judged: ReadonlyMap<string, number>,
  strata?: ReadonlyMap<string, string>,
): Agreement {
  const firsts = labels.filter((l) => !l.repeatOf);
  const rows: { caseId: string; human: string; judge: string; stratum: string }[] = [];
  for (const label of firsts) {
    const y = judged.get(label.pairId);
    if (y === undefined) continue;
    const human = label.verdict === 'both-bad' ? 'tie' : label.verdict;
    const judge = y === 1 ? 'x' : y === 0 ? 'y' : 'tie';
    rows.push({ caseId: label.caseId, human, judge, stratum: strata?.get(label.pairId) ?? 'all' });
  }
  const kappa = cohensKappa(rows.map((r) => [r.human, r.judge] as const));
  const random = mulberry32(0x6a6);
  const byCase = new Map<string, typeof rows>();
  for (const r of rows) byCase.set(r.caseId, [...(byCase.get(r.caseId) ?? []), r]);
  const groups = [...byCase.values()];
  const draws: number[] = [];
  for (let i = 0; i < 2000 && groups.length > 1; i += 1) {
    const sample = Array.from(
      { length: groups.length },
      () => groups[Math.floor(random() * groups.length)]!,
    ).flat();
    const k = cohensKappa(sample.map((r) => [r.human, r.judge] as const));
    if (k !== null) draws.push(k);
  }
  const kappaCi: Interval | null = draws.length ? interval(draws) : null;
  const directional = rows.filter((r) => r.human !== 'tie' && r.judge !== 'tie');
  const direction = directional.length
    ? directional.filter((r) => r.human === r.judge).length / directional.length
    : null;
  const repeats = labels.filter((l) => l.repeatOf);
  const consistent = repeats.filter((r) => {
    const first = labels.find((l) => l.pairId === r.pairId && !l.repeatOf && l.rater === r.rater);
    return first !== undefined && first.verdict === r.verdict;
  }).length;
  const byStratum: Record<string, { pairs: number; agreement: number | null }> = {};
  for (const stratum of [...new Set(rows.map((r) => r.stratum))]) {
    const of = rows.filter((r) => r.stratum === stratum);
    byStratum[stratum] = {
      pairs: of.length,
      agreement: of.length ? of.filter((r) => r.human === r.judge).length / of.length : null,
    };
  }
  const pass =
    kappa !== null &&
    kappa >= CALIBRATION_GATE.kappa &&
    (kappaCi?.[0] ?? -1) >= CALIBRATION_GATE.kappaLower &&
    (direction ?? 0) >= CALIBRATION_GATE.direction;
  return {
    pairs: rows.length,
    agreement: rows.length ? rows.filter((r) => r.human === r.judge).length / rows.length : null,
    kappa,
    kappaCi,
    direction,
    selfConsistency: repeats.length ? consistent / repeats.length : null,
    byStratum,
    pass,
  };
}

const calibrationFile = (judge: string) => join(LABELS_DIR, `calibration-${slug(judge)}.json`);

export async function writeCalibration(judge: string, result: Agreement): Promise<void> {
  await mkdir(LABELS_DIR, { recursive: true });
  await writeFile(
    calibrationFile(judge),
    `${JSON.stringify({ judge, at: new Date().toISOString(), ...result }, null, 2)}\n`,
  );
}

export async function readCalibration(judge: string): Promise<CalibrationSummary | null> {
  const file = calibrationFile(judge);
  if (!existsSync(file)) return null;
  const saved = JSON.parse(readFileSync(file, 'utf8')) as Agreement;
  return {
    pairs: saved.pairs,
    agreement: saved.agreement,
    kappa: saved.kappa,
    kappaCi: saved.kappaCi,
    pass: saved.pass,
  };
}

const PAGE = `<!doctype html><meta charset="utf-8"><title>meshbench labels</title>
<style>body{font:15px system-ui,sans-serif;margin:16px;background:#f6f8fa;color:#1f2328}
.row{display:flex;gap:12px}.side{flex:1;background:#fff;border:1px solid #d0d7de;border-radius:6px;padding:8px}
.side img{width:100%}h2{font-size:15px;margin:4px 0}button{font-size:15px;padding:8px 14px;margin:6px 6px 0 0}
#request{background:#fff;border:1px solid #d0d7de;border-radius:6px;padding:10px;margin-bottom:10px}.muted{color:#656d76}</style>
<p class="muted" id="progress"></p><div id="request"></div>
<div class="row"><div class="side"><h2>Left</h2><img id="left"></div><div class="side"><h2>Right</h2><img id="right"></div></div>
<p>Which better delivers the request? Recognizable as the subject, has what it names, parts attached and in proportion, reads clearly.</p>
<button onclick="send('left')">1 · Left</button><button onclick="send('right')">2 · Right</button><button onclick="send('tie')">3 · Same</button><button onclick="send('both-bad')">4 · Both bad</button>
<label><input type="checkbox" id="unsure"> unsure</label> <button onclick="next(true)">s · Skip</button>
<script>
let task=null;
async function next(skip){const r=await fetch('/next'+(skip&&task?'?skip='+task.id:''));const j=await r.json();task=j.task;
document.getElementById('progress').textContent=j.done+' labeled, '+j.left+' left';
if(!task){document.getElementById('request').textContent='All done. Thank you.';document.getElementById('left').src='';document.getElementById('right').src='';return;}
document.getElementById('request').textContent=task.prompt;document.getElementById('left').src='/sheet/'+task.id+'/left';document.getElementById('right').src='/sheet/'+task.id+'/right';document.getElementById('unsure').checked=false;}
async function send(choice){if(!task)return;await fetch('/label',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:task.id,choice,unsure:document.getElementById('unsure').checked})});next(false);}
document.addEventListener('keydown',e=>{({'1':()=>send('left'),'2':()=>send('right'),'3':()=>send('tie'),'4':()=>send('both-bad'),'s':()=>next(true)})[e.key]?.();});
next(false);
</script>`;

/** Serves the labeling page until every task is labeled or the process is stopped. */
export async function serveLabels(options: {
  tasks: readonly LabelTask[];
  runId: string;
  rater: string;
  port?: number;
  log: (line: string) => void;
}): Promise<void> {
  await mkdir(LABELS_DIR, { recursive: true });
  const file = join(LABELS_DIR, 'labels.jsonl');
  const done = new Set(
    (await readLabels())
      .filter((l) => l.rater === options.rater)
      .map((l) => (l.repeatOf ? `${l.pairId}-2` : `${l.pairId}-1`)),
  );
  const skipped = new Set<string>();
  const remaining = () => options.tasks.filter((t) => !done.has(t.id) && !skipped.has(t.id));
  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? '/', 'http://x');
      if (url.pathname === '/') {
        response.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
        return;
      }
      if (url.pathname === '/next') {
        const skip = url.searchParams.get('skip');
        if (skip) skipped.add(skip);
        const task = remaining()[0] ?? null;
        response.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            task: task ? { id: task.id, prompt: task.prompt } : null,
            done: done.size,
            left: remaining().length,
          }),
        );
        return;
      }
      const sheet = /^\/sheet\/([^/]+)\/(left|right)$/u.exec(url.pathname);
      if (sheet) {
        const task = options.tasks.find((t) => t.id === sheet[1]);
        if (!task) {
          response.writeHead(404).end();
          return;
        }
        const side = sheet[2] === 'left' ? task.left : task.left === 'x' ? 'y' : 'x';
        response
          .writeHead(200, { 'content-type': 'image/png' })
          .end(await readFile(task[side].sheet));
        return;
      }
      if (url.pathname === '/label' && request.method === 'POST') {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk as Buffer);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          id: string;
          choice: string;
          unsure: boolean;
        };
        const task = options.tasks.find((t) => t.id === body.id);
        if (!task) {
          response.writeHead(404).end();
          return;
        }
        const right = task.left === 'x' ? 'y' : 'x';
        const verdict: LabelVerdict =
          body.choice === 'left'
            ? task.left
            : body.choice === 'right'
              ? right
              : body.choice === 'tie'
                ? 'tie'
                : 'both-bad';
        const record: LabelRecord = {
          pairId: task.pairId,
          caseId: task.caseId,
          promptSha256: createHash('sha256').update(task.prompt).digest('hex'),
          x: { contestant: task.x.contestant, glbSha256: task.x.glbSha256 },
          y: { contestant: task.y.contestant, glbSha256: task.y.glbSha256 },
          shown: {
            left: task.left,
            sheets: [
              createHash('sha256')
                .update(await readFile(task.x.sheet))
                .digest('hex'),
              createHash('sha256')
                .update(await readFile(task.y.sheet))
                .digest('hex'),
            ],
          },
          verdict,
          confidence: body.unsure ? 'unsure' : 'sure',
          rater: options.rater,
          labeledAt: new Date().toISOString(),
          ...(task.repeatOf ? { repeatOf: task.repeatOf } : {}),
          runId: options.runId,
        };
        await appendFile(file, `${JSON.stringify(record)}\n`);
        done.add(task.id);
        response.writeHead(204).end();
        return;
      }
      response.writeHead(404).end();
    })().catch((error) => {
      response.writeHead(500).end(String(error));
    });
  });
  await new Promise<void>((ok) => server.listen(options.port ?? 0, '127.0.0.1', ok));
  const address = server.address();
  options.log(
    `[meshbench] label at http://127.0.0.1:${String(typeof address === 'object' && address ? address.port : '?')}/ — ${String(remaining().length)} pairs to go. Press Ctrl+C when finished.`,
  );
  await new Promise<void>(() => undefined);
}
