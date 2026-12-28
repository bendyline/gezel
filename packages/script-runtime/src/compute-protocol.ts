import type { CalculationLimits, CalculationResult } from './calculate.js';
import type { SqlLimits, SqlRequest, SqlResult } from './sql.js';

export type ComputeJob =
  | { kind: 'calculate'; code: string; limits: CalculationLimits & { timeoutMs: number } }
  | { kind: 'sql'; request: SqlRequest; limits: SqlLimits };

/** The worker asks for one thing at a time and waits for the answer. */
export type ComputeWorkerMessage =
  /** Sent the moment the worker has its job, before an engine starts. */
  | { type: 'started' }
  | { type: 'read'; path: string }
  | { type: 'compile'; path: string; source: string }
  | { type: 'done'; result: CalculationResult | SqlResult }
  | { type: 'failed'; message: string };

export type ComputeHostMessage =
  | { type: 'job'; job: ComputeJob }
  | { type: 'answer'; text: string }
  | { type: 'answer'; error: string };
