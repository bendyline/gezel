import type { MeesterStatusReport } from '@bendyline/gezel';
import { LinearDocView } from '@bendyline/squisq-react';
import { markdownToDoc } from '@bendyline/squisq/doc';
import { parseMarkdown } from '@bendyline/squisq/markdown';
import { useMemo } from 'react';
import {
  gezelReadingSurfaceForMode,
  gezelReportThemeForMode,
} from '../../components/chat-theme.js';
import { formatAbsoluteTime } from '../../relative-time.js';
import { timeAgo } from './utils.js';

/**
 * The meester's dashboard report — the markdown body of the current
 * status report, rendered with squisq in the report theme. Shown as a tab
 * panel in the greeting tab, with a refresh affordance that kicks
 * a manual run (completion arrives over SSE; the parent flips
 * `running` while the meester writes).
 */
export function StatusReportPanel({
  report,
  mode,
  outOfDate = false,
  running,
  onRefresh,
}: {
  report: MeesterStatusReport;
  /** The app's theme. Without it Squisq follows the computer's instead. */
  mode: 'light' | 'dark';
  /** Something it describes as waiting on the person has been settled since. */
  outOfDate?: boolean;
  running: boolean;
  onRefresh?: () => void;
}) {
  const doc = useMemo(() => {
    try {
      return markdownToDoc(parseMarkdown(report.report), { articleId: 'meester-status' });
    } catch {
      return null;
    }
  }, [report.report]);

  return (
    <div className="home-workshop-status-report" data-testid="status-report-panel">
      <div className="home-workshop-status-body">
        {doc ? (
          // Squisq's document register: em sizes from one base the panel
          // sets. The page register sized prose and lists in rem, a size
          // above everything around the report.
          <LinearDocView
            doc={doc}
            theme={gezelReportThemeForMode(mode)}
            surface={gezelReadingSurfaceForMode(mode)}
            thinMargins
            imageDisplayMode="thumbnail"
            variant="document"
          />
        ) : (
          <p>{report.report}</p>
        )}
      </div>
      <div className="home-workshop-status-foot">
        <span className="home-workshop-status-meta" title={formatAbsoluteTime(report.generatedAt)}>
          Written {timeAgo(report.generatedAt)}
          {outOfDate ? ' · Some of this has changed since' : ''}
        </span>
        {onRefresh && (
          <button
            type="button"
            className="home-workshop-tip-action"
            onClick={onRefresh}
            disabled={running}
          >
            {running ? 'Meester is writing…' : 'Write a fresh report'}
          </button>
        )}
      </div>
    </div>
  );
}
