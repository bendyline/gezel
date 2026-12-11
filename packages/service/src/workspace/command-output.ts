import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

/**
 * Output a command printed, read by position so a reader can ask for what is
 * new since its last look. A command still running after its call returns
 * keeps writing here (or to its log file), and `read_command_output` reads on.
 */
export interface OutputSlice {
  text: string;
  /** Earlier output left out: dropped from memory, or more than one read returns. */
  skipped: boolean;
  /** Where the next read starts. */
  next: number;
}

/** stdout and stderr in the order they arrived, the last `keep` characters kept. */
export class CombinedOutput {
  private text = '';
  private dropped = 0;

  constructor(private readonly keep: number) {}

  append(chunk: string): void {
    this.text += chunk;
    if (this.text.length > this.keep) {
      const cut = this.text.length - this.keep;
      this.text = this.text.slice(cut);
      this.dropped += cut;
    }
  }

  /** Characters written so far, including those no longer kept. */
  get total(): number {
    return this.dropped + this.text.length;
  }

  since(offset: number, maxChars: number): OutputSlice {
    const start = Math.max(offset, this.dropped);
    let slice = this.text.slice(start - this.dropped);
    let skipped = start > offset;
    if (slice.length > maxChars) {
      slice = slice.slice(-maxChars);
      skipped = true;
    }
    return { text: slice, skipped, next: this.total };
  }
}

/**
 * What a log file holds past `offset` bytes, at most about `maxChars`
 * characters of it (the newest). Offsets are bytes; a cut that lands inside a
 * multi-byte character shows one replacement character, which is harmless in
 * a log.
 */
export function readLogSince(path: string, offset: number, maxChars: number): OutputSlice {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    return { text: '', skipped: false, next: offset };
  }
  try {
    const size = fstatSync(fd).size;
    if (size <= offset) return { text: '', skipped: false, next: size };
    const maxBytes = maxChars * 4;
    const start = Math.max(offset, size - maxBytes);
    const buffer = Buffer.alloc(size - start);
    readSync(fd, buffer, 0, buffer.length, start);
    let text = buffer.toString('utf8');
    let skipped = start > offset;
    if (text.length > maxChars) {
      text = text.slice(-maxChars);
      skipped = true;
    }
    return { text, skipped, next: size };
  } finally {
    closeSync(fd);
  }
}
