/**
 * Run any program in the operating system's sandbox: it reads only what it is
 * given, writes to one folder, reaches no network and starts no other program,
 * within limits of time, memory and output. A run that this computer cannot
 * confine is refused, never weakened. See docs/decisions/0048.
 */
import { type RunInSandboxOptions, prepareRun } from './options.js';
import { type SandboxResult, runPrepared } from './run.js';
import { hiddenRoots, sandboxSupport } from './support.js';

export {
  DEFAULT_LIMITS,
  LIMIT_CEILINGS,
  type SandboxLimit,
  type SandboxLimits,
} from './limits.js';
export type { RunInSandboxOptions } from './options.js';
export type { SandboxBoundary, SandboxResult, StopReason } from './run.js';
export {
  type SandboxConfiguration,
  type SandboxSupport,
  configureSandbox,
  sandboxSupport,
} from './support.js';

/** Run one program in the sandbox, and wait for it to end. */
export async function runInSandbox(options: RunInSandboxOptions): Promise<SandboxResult> {
  const support = await sandboxSupport();
  if (!support.supported) return { outcome: 'refused', reason: support.reason };
  const hidden = await hiddenRoots();
  const prepared = await prepareRun(options, hidden);
  if (!prepared.ok) return { outcome: 'refused', reason: prepared.reason };
  return await runPrepared(prepared.run, hidden, options.signal);
}
