/** What a run may use before it is stopped. */
export interface SandboxLimits {
  /** From start to end, in milliseconds. */
  wallMs: number;
  /** Processor time of every process in the run together, in milliseconds. */
  cpuMs: number;
  /** Resident memory of every process in the run together, in bytes. */
  memoryBytes: number;
  /** Bytes the program may print to standard output. */
  stdoutBytes: number;
  /** Bytes the program may print to standard error. */
  stderrBytes: number;
  /** Bytes in the write folder, counted while the program runs. */
  writeBytes: number;
}

export type SandboxLimit = keyof SandboxLimits;

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** What a run gets when the caller names no limit. */
export const DEFAULT_LIMITS: Readonly<SandboxLimits> = Object.freeze({
  wallMs: 10 * MINUTE,
  cpuMs: 10 * MINUTE,
  memoryBytes: 2 * GiB,
  stdoutBytes: 16 * MiB,
  stderrBytes: 1 * MiB,
  writeBytes: 256 * MiB,
});

/** No caller may ask for more than this. */
export const LIMIT_CEILINGS: Readonly<SandboxLimits> = Object.freeze({
  wallMs: 6 * HOUR,
  cpuMs: 24 * HOUR,
  memoryBytes: 32 * GiB,
  stdoutBytes: 256 * MiB,
  stderrBytes: 16 * MiB,
  writeBytes: 8 * GiB,
});

const NAMES = Object.keys(DEFAULT_LIMITS) as SandboxLimit[];

/** The limits for a run, or why the ones asked for cannot be had. */
export function resolveLimits(
  given: Partial<SandboxLimits> | undefined,
): { ok: true; limits: SandboxLimits } | { ok: false; reason: string } {
  const limits: SandboxLimits = { ...DEFAULT_LIMITS };
  for (const [name, value] of Object.entries(given ?? {})) {
    if (!NAMES.includes(name as SandboxLimit)) {
      return { ok: false, reason: `There is no limit called ${name}.` };
    }
    if (value === undefined) continue;
    const limit = name as SandboxLimit;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
      return { ok: false, reason: `The limit ${limit} must be a positive whole number.` };
    }
    if (value > LIMIT_CEILINGS[limit]) {
      return {
        ok: false,
        reason: `The limit ${limit} can be at most ${LIMIT_CEILINGS[limit]}, not ${value}.`,
      };
    }
    limits[limit] = value;
  }
  return { ok: true, limits };
}
