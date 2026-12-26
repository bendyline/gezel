import { type WriteStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { REDACTED, redactCredentials } from '@bendyline/gezel/base';

/** `?token=` / `&token=` values, which redactCredentials does not cover. */
const QUERY_TOKEN = /([?&]token=)[^\s&#]+/gi;

/**
 * What a line becomes on disk. A service log is what people attach to bug
 * reports, so credential shapes are scrubbed here, the same as the daemon's
 * own log file (daemon-log-file.ts) and the engine logs. This is the one
 * writer every desktop path shares: a spawned daemon's output, an embedded
 * service's tee, and supervisor diagnostics.
 */
export function redactLogLine(line: string): string {
  return redactCredentials(line).replace(QUERY_TOKEN, `$1${REDACTED}`);
}

export interface LogRotatorOptions {
  dir: string;
  /** Told once each time the log cannot be written, never per line. */
  onFailure?: (message: string) => void;
  /** How long to go without a log after a failure before trying again. */
  retryAfterMs?: number;
}

/**
 * Append-only log writer for the spawned gezeld child's stdout/stderr and
 * Electron supervisor diagnostics that must survive an unattended failure.
 *
 * - Files live at `<dir>/service-YYYY-MM-DD.log`.
 * - Rolls to `-1.log`, `-2.log`, … when the active file exceeds `maxBytes`.
 * - On construction, sweeps files older than `retentionDays` out of `dir`.
 * - Never throws or rejects. The main process treats an unhandled error as
 *   fatal, so a full disk or an unusable log folder used to close the whole
 *   app; now the lines are dropped until the log can be opened again.
 *
 * Deliberately small — no zstd, no rotation-on-signal, no compression. The
 * child already logs lines to its own stderr too (pino); this is just a
 * durable record for "what was gezeld doing at 3am last Tuesday."
 */
export class LogRotator {
  private stream: WriteStream | null = null;
  private currentDay: string | null = null;
  private rollIndex = 0;
  private bytesWritten = 0;
  /** Bytes per file before rolling. */
  private readonly maxBytes = 10 * 1024 * 1024;
  /** Files older than this are deleted. */
  private readonly retentionDays = 7;
  private readyPromise: Promise<void>;
  /** When to try the log again after it failed; null while it works. */
  private retryAt: number | null = null;

  constructor(private opts: LogRotatorOptions) {
    this.readyPromise = this.init();
  }

  private async init(): Promise<void> {
    try {
      await mkdir(this.opts.dir, { recursive: true });
      await this.sweepOldFiles();
      await this.openForToday();
    } catch (err) {
      this.suspend(err);
    }
  }

  /** Go without a log for a while. */
  private suspend(err: unknown): void {
    this.stream = null;
    this.retryAt = Date.now() + (this.opts.retryAfterMs ?? 60_000);
    const reason = err instanceof Error ? err.message : String(err);
    this.opts.onFailure?.(`cannot write the service log, so its lines are dropped: ${reason}`);
  }

  private open(path: string): void {
    const stream = createWriteStream(path, { flags: 'a' });
    stream.on('error', (err) => {
      if (this.stream === stream) this.suspend(err);
    });
    this.stream = stream;
  }

  private today(): string {
    return new Date().toISOString().slice(0, 10);
  }

  private async openForToday(): Promise<void> {
    this.currentDay = this.today();
    this.rollIndex = 0;
    const base = join(this.opts.dir, `service-${this.currentDay}.log`);
    // Pick up the existing bytes count if the file already exists so we
    // don't overshoot maxBytes across restarts.
    let existingSize = 0;
    try {
      const st = await stat(base);
      existingSize = st.size;
    } catch {
      /* not present yet */
    }
    this.bytesWritten = existingSize;
    this.open(base);
  }

  private async rollIfNeeded(): Promise<void> {
    if (this.today() !== this.currentDay) {
      await this.close();
      await this.openForToday();
      return;
    }
    if (this.bytesWritten < this.maxBytes) return;
    // Roll: close current, open service-YYYY-MM-DD-<n>.log.
    await this.close();
    this.rollIndex += 1;
    const rolled = join(this.opts.dir, `service-${this.currentDay}-${this.rollIndex}.log`);
    this.bytesWritten = 0;
    this.open(rolled);
  }

  async write(line: string): Promise<void> {
    const safe = redactLogLine(line);
    await this.readyPromise;
    if (this.retryAt !== null) {
      if (Date.now() < this.retryAt) return;
      this.retryAt = null;
      this.readyPromise = this.init();
      await this.readyPromise;
    }
    await this.rollIfNeeded();
    if (!this.stream) return;
    const buf = Buffer.from(safe.endsWith('\n') ? safe : `${safe}\n`, 'utf8');
    await new Promise<void>((resolve) => {
      this.stream!.write(buf, () => resolve());
    });
    this.bytesWritten += buf.length;
  }

  async close(): Promise<void> {
    this.retryAt = null;
    if (!this.stream) return;
    const s = this.stream;
    this.stream = null;
    await new Promise<void>((resolve) => s.end(() => resolve()));
  }

  private async sweepOldFiles(): Promise<void> {
    const horizonMs = Date.now() - this.retentionDays * 24 * 60 * 60 * 1000;
    let entries: string[];
    try {
      entries = await readdir(this.opts.dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (!name.startsWith('service-') || !name.endsWith('.log')) continue;
      const p = join(this.opts.dir, name);
      try {
        const st = await stat(p);
        if (st.mtimeMs < horizonMs) {
          await unlink(p);
        }
      } catch {
        /* best-effort */
      }
    }
  }
}
