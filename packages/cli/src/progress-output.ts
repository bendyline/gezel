/**
 * Progress text that redraws in place on a terminal and stays short in a log.
 *
 * WHY: the download and export commands report with `\r`-prefixed updates,
 * one per percent or per chunk. A terminal redraws one line; a pipe, a CI log
 * or a captured `2>` keeps every update: `gezel native install` wrote 78 KB of
 * progress for one engine (2026-10-15 npm audit), and `gezel --download run`
 * wrote hundreds of them onto one line of a redirected stderr (2026-11-11).
 *
 * Off a terminal this prints every finished line (text ending in a newline),
 * nothing twice, and of the updates in between: for a percentage, its first
 * update (which names the size), one each at 25, 50 and 75%, and one whenever
 * `heartbeatMs` passed without a line; for anything else, at most one every
 * `intervalMs`.
 *
 * The heartbeat is for slow connections: the 243 MiB engine took 20 minutes on
 * one, so the quarters alone left five minutes between lines, which reads as a
 * hang in a CI log (2026-12-13 npm ship audit).
 */
export function progressWriter(
  stream: { isTTY?: boolean; write(text: string): unknown },
  options: { intervalMs?: number; heartbeatMs?: number; now?: () => number } = {},
): (text: string) => void {
  if (stream.isTTY) {
    return (text) => {
      stream.write(text);
    };
  }
  const intervalMs = options.intervalMs ?? 60_000;
  const heartbeatMs = options.heartbeatMs ?? 30_000;
  const now = options.now ?? Date.now;
  let lastLine = '';
  let lastAt = Number.NEGATIVE_INFINITY;
  let series: { label: string; quarter: number } | undefined;
  return (text) => {
    const finished = text.endsWith('\n');
    const line = text.replace(/\r/g, '').trim();
    if (!line || line === lastLine) return;
    if (finished) {
      series = undefined;
    } else {
      const percent = /(\d{1,3})%/.exec(line);
      if (percent) {
        // The text before the figure, digits aside, names one download: a
        // model id with digits in it, or a "3/40 (" count, stays one series.
        const label = line.slice(0, percent.index).replace(/\d+/g, '#').trim();
        const quarter = Math.floor(Number(percent[1]) / 25);
        const sameSeries = series?.label === label;
        const newQuarter = !sameSeries || (quarter > (series?.quarter ?? -1) && quarter <= 3);
        const quiet = now() - lastAt >= heartbeatMs && Number(percent[1]) < 100;
        if (sameSeries && !newQuarter && !quiet) return;
        series = { label, quarter: Math.max(quarter, sameSeries ? (series?.quarter ?? 0) : 0) };
      } else if (now() - lastAt < intervalMs) {
        return;
      }
    }
    stream.write(`${line}\n`);
    lastLine = line;
    lastAt = now();
  };
}

/**
 * Await `work`, printing `notice` once if it is still running after `afterMs`.
 *
 * WHY: listing models in a new home verifies a model shared from another Gezel
 * home before it counts, which hashed 16.5 GB for 41 s while `gezel run`
 * printed nothing, then said the engine was not installed (2026-12-13 npm ship
 * audit). Silence that long reads as a hang.
 */
export async function noticeIfSlow<T>(
  work: Promise<T>,
  notice: string,
  write: (text: string) => void,
  afterMs = 3_000,
): Promise<T> {
  const timer = setTimeout(() => write(notice), afterMs);
  timer.unref?.();
  try {
    return await work;
  } finally {
    clearTimeout(timer);
  }
}

/** What {@link noticeIfSlow} prints while the models on this computer are checked. */
export const CHECKING_MODELS_NOTICE =
  'Checking the models on this computer. A model shared from another Gezel home is verified the first time, which can take a minute…\n';

/** {@link progressWriter} for the CLI's own stderr. */
export function stderrProgress(): (text: string) => void {
  return progressWriter(process.stderr);
}
