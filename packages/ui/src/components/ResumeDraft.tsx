import type { Task } from '@bendyline/gezel';
import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { runtimeCapabilities } from '../runtime-capabilities.js';
import { navigateToTab } from './nav-actions.js';

/** A key back to the newest draft task the person saved and has not started. */
export function ResumeDraft() {
  const [latest, setLatest] = useState<Task>();
  useEffect(() => {
    if (!runtimeCapabilities().tasks) return;
    let disposed = false;
    void api
      .listTasks({ status: 'draft' })
      .then(({ tasks }) => {
        if (disposed) return;
        setLatest(
          tasks
            .filter(
              (t) =>
                t.status === 'draft' &&
                !t.parentTaskRef &&
                t.origin?.kind !== 'system-job' &&
                t.createdBy?.kind === 'user',
            )
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0],
        );
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, []);
  if (!latest) return null;
  return (
    <button
      type="button"
      className="gz-key resume-draft"
      onClick={() => navigateToTab({ kind: 'task', ref: latest.ref })}
    >
      Open saved draft · {latest.title}
    </button>
  );
}
