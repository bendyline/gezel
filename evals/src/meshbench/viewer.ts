/**
 * The meshbench viewer: compare/index.html (every case against every contestant, as thumbnails)
 * and compare/case/<id>.html (each contestant's sheet, the judge's observations, defects and
 * checklist marks, the lint findings, and how each round went). Static files; images are linked
 * from the run directory, never copied.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import type { JudgedOutcomeRecord } from './judge.ts';
import type { LoadedOutcome } from './judging.ts';
import type { ScoredOutcome } from './score.ts';

const esc = (text: string) =>
  text.replace(
    /[&<>"']/gu,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!,
  );
const pct = (v: number) => `${Math.round(v * 100)}%`;

export interface ViewerEntry {
  readonly loaded: LoadedOutcome;
  readonly scored: ScoredOutcome | null;
  readonly record: JudgedOutcomeRecord | null;
}

const STYLE = `
body{font:14px system-ui,sans-serif;margin:16px;color:#1f2328;background:#f6f8fa}
h1{font-size:20px}h2{font-size:16px;margin-top:28px}
table{border-collapse:collapse;background:#fff}
td,th{border:1px solid #d0d7de;padding:4px;vertical-align:top;font-size:12px}
th{background:#eef1f4;position:sticky;top:0}
.cell img{width:150px;height:150px;object-fit:cover;display:block}
.bad{color:#a40e26}.good{color:#116329}.muted{color:#656d76}
.badge{display:inline-block;padding:0 4px;border-radius:3px;font-size:11px;margin-right:2px;background:#eef1f4}
.badge.good{background:#dafbe1}.badge.bad{background:#ffebe9}
.card{background:#fff;border:1px solid #d0d7de;border-radius:6px;padding:10px;margin:10px 0}
.card img{max-width:100%;border:1px solid #d0d7de}
pre{white-space:pre-wrap;background:#f6f8fa;padding:6px;font-size:12px;max-height:240px;overflow:auto}
`;

function badges(entry: ViewerEntry): string {
  const s = entry.scored;
  if (!s) return '<span class="badge">infra</span>';
  if (!s.usable) return `<span class="badge bad">nothing built: ${esc(s.stage)}</span>`;
  if (!s.judged && !entry.record) return '<span class="badge">unjudged</span>';
  return [
    `<span class="badge ${s.acceptable ? 'good' : 'bad'}">${s.acceptable ? 'acceptable' : 'not acceptable'}</span>`,
    `<span class="badge ${s.identified ? 'good' : 'bad'}">${s.identified ? 'identified' : `seen as ${esc(entry.record?.identification?.choice ?? '?')}`}</span>`,
    `<span class="badge">features ${pct(s.checklist)}</span>`,
    `<span class="badge">craft ${pct(s.craft)}</span>`,
  ].join(' ');
}

export async function writeViewer(options: {
  readonly runDir: string;
  readonly cases: readonly {
    id: string;
    family: string;
    tier: number;
    prompt?: string;
    checklist?: readonly { id: string; feature: string }[];
  }[];
  readonly contestants: readonly string[];
  readonly entries: ReadonlyMap<string, readonly ViewerEntry[]>;
}): Promise<string> {
  const compare = join(options.runDir, 'compare');
  await mkdir(join(compare, 'case'), { recursive: true });
  const link = (from: string, file: string) => relative(from, file).replaceAll('\\', '/');
  const byCase = (contestant: string, caseId: string) =>
    (options.entries.get(contestant) ?? [])
      .filter((e) => e.loaded.outcome.caseId === caseId)
      .sort((a, b) => a.loaded.outcome.trial - b.loaded.outcome.trial);

  const rows = options.cases.map((c) => {
    const cells = options.contestants.map((contestant) => {
      const entries = byCase(contestant, c.id);
      if (entries.length === 0) return '<td class="muted">–</td>';
      const first = entries[0]!;
      const view = first.loaded.outcome.files?.find((f) => f.role === 'view:front3q');
      const img = view
        ? `<img loading="lazy" src="${esc(link(compare, join(dirname(first.loaded.file), view.path)))}" alt="">`
        : '';
      const acceptable = entries.filter((e) => e.scored?.acceptable).length;
      return `<td class="cell"><a href="case/${esc(c.id)}.html#${esc(contestant)}">${img}</a>${badges(first)}<div class="muted">${String(acceptable)}/${String(entries.length)} acceptable</div></td>`;
    });
    return `<tr><th style="text-align:left;position:static"><a href="case/${esc(c.id)}.html">${esc(c.id)}</a><div class="muted">${esc(c.family)} · tier ${String(c.tier)}</div></th>${cells.join('')}</tr>`;
  });
  await writeFile(
    join(compare, 'index.html'),
    `<!doctype html><meta charset="utf-8"><title>meshbench</title><style>${STYLE}</style><h1>meshbench: every case, every contestant</h1><p class="muted">The front three-quarter view of trial 0; click for every view, trial and verdict.</p><table><tr><th>Case</th>${options.contestants.map((c) => `<th>${esc(c)}</th>`).join('')}</tr>${rows.join('')}</table>`,
  );

  for (const c of options.cases) {
    const from = join(compare, 'case');
    const sections = options.contestants.map((contestant) => {
      const entries = byCase(contestant, c.id);
      if (entries.length === 0) return '';
      const cards = entries.map((entry) => {
        const o = entry.loaded.outcome;
        const sheet = entry.loaded.sheet
          ? `<img loading="lazy" src="${esc(link(from, entry.loaded.sheet))}" alt="sheet">`
          : '';
        const verdict = entry.record?.verdict;
        const rounds = (o.trace ?? [])
          .map((r) => {
            const sheetFile = o.files?.find((f) => f.role === `sheet:${String(r.round)}`);
            const thumb = sheetFile
              ? ` <a href="${esc(link(from, join(dirname(entry.loaded.file), sheetFile.path)))}">sheet</a>`
              : '';
            const reply = o.files?.find((f) => f.role === `reply:${String(r.round)}`);
            const replyLink = reply
              ? ` <a href="${esc(link(from, join(dirname(entry.loaded.file), reply.path)))}">reply</a>`
              : '';
            return `<li>round ${String(r.round)}: ${esc(r.stage)}${r.message ? ` — <span class="bad">${esc(r.message.slice(0, 300))}</span>` : ''}${r.findings?.length ? ` — ${esc(r.findings.join(' '))}` : ''}${thumb}${replyLink}</li>`;
          })
          .join('');
        return `<div class="card"><b>trial ${String(o.trial)}</b> ${badges(entry)}
${sheet}
${
  verdict
    ? `<p><b>Judge:</b> ${esc(verdict.observations)}</p><p><b>Defects:</b> ${verdict.defects.length ? esc(verdict.defects.join(', ')) : 'none'} · <b>Axes:</b> proportions ${String(verdict.axes.proportions)}, construction ${String(verdict.axes.construction)}, appearance ${String(verdict.axes.appearance)} (of 4)</p><p><b>Checklist:</b> ${Object.entries(
        verdict.checklist,
      )
        .map(
          ([k, v]) =>
            `${esc(k)} <span class="${v === 'present' ? 'good' : v === 'absent' ? 'bad' : ''}">${v}</span>`,
        )
        .join(' · ')}</p>`
    : ''
}
${entry.record?.identification ? `<p><b>Blind identification:</b> ${esc(entry.record.identification.choice)} (${esc(entry.record.identification.confidence)}): ${esc(entry.record.identification.observed)}</p>` : ''}
${entry.record?.error ? `<p class="bad">Judge error: ${esc(entry.record.error)}</p>` : ''}
${
  o.checks.filter((k) => k.score < 1).length
    ? `<p><b>Lint:</b> ${o.checks
        .filter((k) => k.score < 1)
        .map((k) => esc(k.detail ?? k.label))
        .join(' ')}</p>`
    : ''
}
<ul>${rounds}</ul>${o.error ? `<p class="bad">${esc(o.error.class)}: ${esc(o.error.message)}</p>` : ''}${o.notes.length ? `<p class="muted">${esc(o.notes.join('; '))}</p>` : ''}</div>`;
      });
      return `<h2 id="${esc(contestant)}">${esc(contestant)}</h2>${cards.join('')}`;
    });
    await writeFile(
      join(compare, 'case', `${c.id}.html`),
      `<!doctype html><meta charset="utf-8"><title>${esc(c.id)}</title><style>${STYLE}</style><p><a href="../index.html">all cases</a></p><h1>${esc(c.id)}</h1><p>${esc(c.prompt ?? '')}</p>${c.checklist ? `<p class="muted">Checklist: ${c.checklist.map((i) => esc(i.feature)).join(' · ')}</p>` : ''}${sections.join('')}`,
    );
  }
  return join(compare, 'index.html');
}
