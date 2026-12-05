import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import { type TaskMenuSummary, taskMenuSummary } from './task-menu.js';

/**
 * The title, number and last update of each task in `refs`, for the chat
 * rail's task menu. Each ref is read once per mount; a ref that fails to
 * read is asked again only when the ref list next changes.
 */
export function useTaskMenuSummaries(
  refs: readonly string[],
  enabled: boolean,
): ReadonlyMap<string, TaskMenuSummary> {
  const [summaries, setSummaries] = useState<ReadonlyMap<string, TaskMenuSummary>>(() => new Map());
  const requested = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Sorted and joined so a re-render that rebuilds the same list asks nothing.
  const key = useMemo(() => [...new Set(refs)].sort().join('\n'), [refs]);

  useEffect(() => {
    if (!enabled || !key) return;
    // A read already under way finishes into state even if the list changes
    // meanwhile, so it is never cancelled here, only dropped after unmount.
    for (const ref of key.split('\n')) {
      if (requested.current.has(ref)) continue;
      requested.current.add(ref);
      api.getTaskByRef(ref).then(
        (task) => {
          if (!mounted.current) return;
          setSummaries((prev) => new Map(prev).set(ref, taskMenuSummary(task)));
        },
        () => {
          requested.current.delete(ref);
        },
      );
    }
  }, [key, enabled]);

  return summaries;
}
