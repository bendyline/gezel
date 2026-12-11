import { type GraphLayoutEngine, createWorkerLayoutEngine } from '@bendyline/squisq-graph';
import LayoutWorker from '@bendyline/squisq-graph/worker?worker';
import { useEffect } from 'react';

/** How long the worker outlives the last Diagram on screen. */
const IDLE_RELEASE_MS = 60_000;

let engine: GraphLayoutEngine | null = null;
let holders = 0;
let releaseTimer: ReturnType<typeof setTimeout> | null = null;

function currentEngine(): GraphLayoutEngine {
  engine ??= createWorkerLayoutEngine({ workerFactory: () => new LayoutWorker() });
  return engine;
}

/**
 * The one layout engine every Diagram shares. The worker starts on the first
 * layout and ends a minute after no Diagram is on screen (docs/footprint.md);
 * the next layout starts another. Components hold this wrapper, never the
 * worker engine itself, so a view kept alive while hidden still lays out
 * after its worker was released. Where a worker cannot start (tests, a
 * blocked asset) the engine lays out on this thread instead.
 */
const sharedEngine: GraphLayoutEngine = {
  get mode() {
    return currentEngine().mode;
  },
  layout: (graph, options, request) => currentEngine().layout(graph, options, request),
  dispose: () => {},
};

export function diagramLayoutEngine(): GraphLayoutEngine {
  return sharedEngine;
}

/** The shared engine, held for as long as the calling Diagram is on screen. */
export function useDiagramLayoutEngine(): GraphLayoutEngine {
  useEffect(() => {
    holders += 1;
    if (releaseTimer) {
      clearTimeout(releaseTimer);
      releaseTimer = null;
    }
    return () => {
      holders -= 1;
      if (holders > 0) return;
      releaseTimer = setTimeout(() => {
        releaseTimer = null;
        if (holders > 0 || !engine) return;
        engine.dispose();
        engine = null;
      }, IDLE_RELEASE_MS);
    };
  }, []);
  return sharedEngine;
}
