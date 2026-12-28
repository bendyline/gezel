export type Band = 'ship-ready' | 'capability-bound' | 'systemic-issue' | string;

export type ArtifactKind = 'html' | 'image' | 'plan';

export interface Artifact {
  kind: ArtifactKind;
  relPath: string;
  url: string;
  bytes: number;
  mtimeMs: number;
}

export interface Trial {
  trialId: string;
  scenarioId: string | null;
  modelId: string | null;
  runUrl: string;
  group: string;
  groupKind: 'matrix' | 'batch' | 'standalone';
  startedAt: string | null;
  dayKey: string | null;
  durationMs: number | null;
  /** True while the trial is in flight (status.json present, no result.json yet). */
  running: boolean;
  success: boolean;
  reason: string | null;
  failureMode: string | null;
  composite: number | null;
  band: Band | null;
  hasPostmortem: boolean;
  /** True when `recording/transcript.json` exists — the Movie tab's gate. */
  hasRecording?: boolean;
  host: {
    cpuModel: string | null;
    totalRamGb: number | null;
    framework: string | null;
  } | null;
  perf: {
    peakRssMb: number | null;
  } | null;
  artifacts: Artifact[];
}

export interface RunsIndex {
  counts: { trials: number; running: number; scored: number; passed: number };
  scenarios: string[];
  models: string[];
  trials: Trial[];
}
