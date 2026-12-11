import { z } from 'zod';

/**
 * Responsiveness telemetry — the wire shapes for `GET /api/system/perf`
 * (what the daemon's main thread has been doing) and
 * `POST /api/system/perf/client` (what the renderer measured on its side).
 *
 * Local-only diagnostics: nothing here leaves the machine, and none of it is
 * part of the privacy-bounded `/api/system/diagnostics` report.
 */

/** A slice of daemon work — an HTTP request or a named background job. */
export const PerfWorkSchema = z.object({
  label: z.string(),
  durationMs: z.number().nonnegative(),
});
export type PerfWork = z.infer<typeof PerfWorkSchema>;

/** One observed block of the daemon's main thread. */
export const PerfStallSchema = z.object({
  /** ISO time the main thread last showed signs of life before the block. */
  at: z.string(),
  durationMs: z.number().nonnegative(),
  /**
   * Work that was running while the thread was blocked, longest first. A
   * suspect list, not a verdict: a request waiting on the blocked thread
   * shows up here too. The CPU profile is the verdict.
   */
  during: z.array(PerfWorkSchema),
  /** File name under `logs/perf/` when a CPU profile of the block was saved. */
  profile: z.string().optional(),
  /**
   * CPU the main thread used during the block, where the runtime reports it
   * per thread. Far below `durationMs` means it was not running code.
   */
  cpuMs: z.number().nonnegative().optional(),
  /** Major page faults across the process during the block: pages read back from disk or swap. */
  pageFaults: z.number().int().nonnegative().optional(),
  /** What the main thread was mostly doing, from `cpuMs` and `pageFaults`. */
  verdict: z.enum(['running code', 'paging', 'blocked waiting']).optional(),
});
export type PerfStall = z.infer<typeof PerfStallSchema>;

export const PerfSlowRequestSchema = z.object({
  at: z.string(),
  method: z.string(),
  path: z.string(),
  status: z.number().int(),
  durationMs: z.number().nonnegative(),
});
export type PerfSlowRequest = z.infer<typeof PerfSlowRequestSchema>;

export const ClientPerfRequestSchema = z.object({
  method: z.string().max(16),
  path: z.string().max(300),
  /** Time until response headers, as the renderer saw it. */
  ms: z.number().nonnegative(),
  /** The daemon's own handling time from `Server-Timing`, when it sent one. */
  serverMs: z.number().nonnegative().optional(),
});
export type ClientPerfRequest = z.infer<typeof ClientPerfRequestSchema>;

export const ClientLongTasksSchema = z.object({
  count: z.number().int().nonnegative(),
  totalMs: z.number().nonnegative(),
  maxMs: z.number().nonnegative(),
});
export type ClientLongTasks = z.infer<typeof ClientLongTasksSchema>;

/**
 * What the renderer measured. `navigation`: one move between views (or, with
 * `scope: 'part'`, inside one, such as a project's tab), from the click to the
 * moment the new view stopped fetching. `long-task`: a renderer main-thread
 * block outside any navigation.
 */
export const ClientPerfReportSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('navigation'),
    view: z.string().max(200),
    /** `part`: a move inside one view. Absent for a move between views. */
    scope: z.enum(['view', 'part']).optional(),
    /** Click to first frame of the new view (chunk load + first render). */
    firstFrameMs: z.number().nonnegative(),
    /** Click to the last API response the new view waited on. */
    settledMs: z.number().nonnegative(),
    /** Click to the frame after the view drew the last response it read. */
    paintedMs: z.number().nonnegative().optional(),
    /** Click to the first frame showing the view's main content (a chat's messages). */
    contentMs: z.number().nonnegative().optional(),
    /**
     * How far content moved while the view filled in, in Chromium layout-shift
     * units (0.1 is noticeable, 0.25 is poor). The direct measure of pop-in.
     */
    layoutShift: z.number().nonnegative().optional(),
    /** True when the view was still fetching when measurement gave up. */
    unsettled: z.boolean().optional(),
    requests: z.number().int().nonnegative(),
    /** Polling requests that ran meanwhile; not counted in `requests`. */
    backgroundRequests: z.number().int().nonnegative().optional(),
    slowest: z.array(ClientPerfRequestSchema).max(5),
    longTasks: ClientLongTasksSchema,
  }),
  z.object({
    kind: z.literal('long-task'),
    view: z.string().max(200),
    durationMs: z.number().nonnegative(),
    /** The script Chromium blamed for the frame, when it named one. */
    source: z.string().max(300).optional(),
  }),
]);
export type ClientPerfReport = z.infer<typeof ClientPerfReportSchema>;

/**
 * What the daemon holds right now. The counts let tests and a person check
 * that idle things are given back (docs/footprint.md).
 */
export const PerfFootprintSchema = z.object({
  memory: z.object({
    rssBytes: z.number().nonnegative(),
    heapUsedBytes: z.number().nonnegative(),
    heapTotalBytes: z.number().nonnegative(),
    externalBytes: z.number().nonnegative(),
    arrayBuffersBytes: z.number().nonnegative(),
  }),
  /** Sessions whose record is cached in memory. */
  cachedSessions: z.number().int().nonnegative(),
  /** Sessions holding a live provider session, and with it their tool servers. */
  liveSessions: z.number().int().nonnegative(),
  /** Tool-server bridges held outside a provider session, by kind. */
  toolBridges: z.object({
    fixedFunction: z.number().int().nonnegative(),
    cliTool: z.number().int().nonnegative(),
    projectTerminal: z.number().int().nonnegative(),
  }),
  evidenceLedgers: z.number().int().nonnegative(),
  /** Long-lived model and indexing workers by name: true while one is running. */
  workers: z.record(z.string(), z.boolean()),
});
export type PerfFootprint = z.infer<typeof PerfFootprintSchema>;

export const PerfSnapshotSchema = z.object({
  running: z.boolean(),
  startedAt: z.string().nullable(),
  /** Whether a CPU profile is being recorded so the next stall can be explained. */
  profiling: z.boolean(),
  /** Event-loop delay over the current sampling window (reset every few minutes). */
  eventLoopDelay: z
    .object({
      windowStartedAt: z.string(),
      p50Ms: z.number(),
      p99Ms: z.number(),
      maxMs: z.number(),
    })
    .nullable(),
  stalls: z.array(PerfStallSchema),
  slowRequests: z.array(PerfSlowRequestSchema),
  inflight: z.array(PerfWorkSchema),
  clientReports: z.array(z.object({ receivedAt: z.string(), report: ClientPerfReportSchema })),
  /** Absent from hosts that keep no chat state (the phone, an engine-only daemon). */
  footprint: PerfFootprintSchema.optional(),
});
export type PerfSnapshot = z.infer<typeof PerfSnapshotSchema>;
