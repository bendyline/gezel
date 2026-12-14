import type { ResultReport } from '@bendyline/gezel';
import { Suspense, lazy, useState } from 'react';
import { MessageActionIcon } from './MessageActionIcon.js';
import { useResultReportsOffered } from './useResultReportsOffered.js';

// Every chat reply renders this key, so the dialog loads only when it opens.
const ResultReportDialog = lazy(() =>
  import('./ResultReport.js').then((module) => ({ default: module.ResultReportDialog })),
);

/**
 * "Report this result" for something the AI made. Renders nothing unless
 * reports are offered here (`useResultReportsOffered`). `flag` is the icon key
 * of a reply's actions toolbar; `link` is the text key in a card's Details.
 */
export function ReportResultButton({
  kind,
  variant = 'link',
}: {
  kind: ResultReport['kind'];
  variant?: 'flag' | 'link';
}) {
  const offered = useResultReportsOffered();
  const [open, setOpen] = useState(false);
  if (!offered) return null;
  return (
    <>
      <button
        type="button"
        className={variant === 'flag' ? 'msg-action-button' : 'gz-link-button report-result'}
        title="Report this result"
        aria-label="Report this result"
        onClick={() => setOpen(true)}
      >
        {variant === 'flag' ? <MessageActionIcon name="flag" /> : 'Report this result'}
      </button>
      {open && (
        <Suspense fallback={null}>
          <ResultReportDialog
            draft={{ id: crypto.randomUUID(), kind }}
            onClose={() => setOpen(false)}
          />
        </Suspense>
      )}
    </>
  );
}
