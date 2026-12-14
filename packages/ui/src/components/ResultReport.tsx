import {
  GEZEL_VERSION,
  RESULT_REPORT_REASONS,
  type ResultReport,
  resultReportIssue,
} from '@bendyline/gezel';
import { useEffect, useState } from 'react';
import { apiErrorMessage } from '../api-error.js';
import { api } from '../api.js';
import { Dialog } from '../primitives/index.js';
import { onRadioKeyDown } from '../primitives/radio-keyboard.js';
import { SettingsSection } from './SettingsSection.js';
import { useResultReportsOffered } from './useResultReportsOffered.js';
import './result-report.css';

type Kind = ResultReport['kind'];
type Reason = ResultReport['reason'];

/** What the person is writing: a report not yet saved has no reason chosen. */
interface ReportDraft {
  id: string;
  kind: Kind;
  reason?: Reason;
  excerpt?: string;
}

const KIND_LABELS: Record<Kind, string> = {
  answer: 'Answer',
  file: 'File',
  media: 'Picture or media',
};

/**
 * Settings → Result reports: the reports saved on this device, each opened
 * again to finish on GitHub or deleted. Renders nothing unless offered.
 */
export function SavedResultReports() {
  const offered = useResultReportsOffered();
  const [reports, setReports] = useState<ResultReport[] | null>(null);
  const [error, setError] = useState('');
  const [opened, setOpened] = useState<ResultReport | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    if (!offered) return;
    let disposed = false;
    api
      .listResultReports()
      .then((list) => {
        if (!disposed) setReports(list);
      })
      .catch((err) => {
        if (!disposed) setError(apiErrorMessage(err));
      });
    return () => {
      disposed = true;
    };
  }, [offered]);
  if (!offered) return null;
  const remove = async (id: string) => {
    setBusy(id);
    setError('');
    try {
      await api.deleteResultReport(id);
      setReports((list) => list?.filter((report) => report.id !== id) ?? null);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(null);
    }
  };
  return (
    <SettingsSection
      id="settings-result-reports"
      title="Result reports"
      hint="Reports you saved about something the AI made. Your notes stay on this device."
      className="result-report-list"
    >
      {reports === null && !error && <output>Loading saved reports…</output>}
      {reports?.length === 0 && <p>No saved reports.</p>}
      {reports && reports.length > 0 && (
        <ul>
          {[...reports].reverse().map((report) => (
            <li key={report.id}>
              <span>
                {KIND_LABELS[report.kind]} · {report.reason}
                {report.savedAt && (
                  <span className="muted"> · {new Date(report.savedAt).toLocaleDateString()}</span>
                )}
              </span>
              <span className="result-report-list-keys">
                <button type="button" className="gz-key" onClick={() => setOpened(report)}>
                  Open
                </button>
                <button
                  type="button"
                  className="gz-key"
                  disabled={busy === report.id}
                  onClick={() => void remove(report.id)}
                >
                  Delete
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {error && <p role="alert">{error}</p>}
      {opened && (
        <ResultReportDialog
          draft={opened}
          saved
          onClose={() => setOpened(null)}
          onSaved={(saved) =>
            setReports(
              (list) => list?.map((report) => (report.id === saved.id ? saved : report)) ?? null,
            )
          }
        />
      )}
    </SettingsSection>
  );
}

/**
 * Writing a report: a reason from a fixed list and an optional private note.
 * Only the reason, the kind and the app version go into the public issue,
 * and the dialog shows exactly that text before anything opens.
 */
export function ResultReportDialog({
  draft: initial,
  saved: wasSaved = false,
  onClose,
  onSaved,
}: {
  draft: ReportDraft;
  saved?: boolean;
  onClose: () => void;
  onSaved?: (report: ResultReport) => void;
}) {
  const [draft, setDraft] = useState<ReportDraft>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const reason = draft.reason;
  const issue = reason ? resultReportIssue({ kind: draft.kind, reason }, GEZEL_VERSION) : null;

  async function save(): Promise<boolean> {
    if (!reason || busy) return false;
    setBusy(true);
    setError('');
    try {
      const saved = await api.saveResultReport({
        id: draft.id,
        kind: draft.kind,
        reason,
        ...(draft.excerpt?.trim() ? { excerpt: draft.excerpt } : {}),
      });
      setDraft({ ...draft, ...(saved.excerpt !== undefined ? { excerpt: saved.excerpt } : {}) });
      onSaved?.(saved);
      return true;
    } catch (err) {
      setError(apiErrorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content className="result-report-dialog">
          <Dialog.Title>Report this result</Dialog.Title>
          <Dialog.Description>
            Tell us what is wrong with this {KIND_LABELS[draft.kind].toLowerCase()}. You can save
            the report here and open a public GitHub issue for the Gezel team.
          </Dialog.Description>
          <div className="result-report-field">
            <span id={`${draft.id}-reason`}>Reason</span>
            <div
              className="gz-tray result-report-reasons"
              role="radiogroup"
              aria-labelledby={`${draft.id}-reason`}
              onKeyDown={onRadioKeyDown}
            >
              {RESULT_REPORT_REASONS.map((option, index) => (
                <button
                  key={option}
                  type="button"
                  // biome-ignore lint/a11y/useSemanticElements: WAI-ARIA radiogroup of key buttons; a native radio cannot carry the keys-in-trays treatment.
                  role="radio"
                  aria-checked={reason === option}
                  tabIndex={reason === option || (!reason && index === 0) ? 0 : -1}
                  className={`gz-key${reason === option ? ' gz-key-active' : ''}`}
                  onClick={() => setDraft({ ...draft, reason: option })}
                >
                  {option}
                </button>
              ))}
            </div>
          </div>
          <label className="result-report-field">
            Private note (optional)
            <textarea
              maxLength={800}
              rows={3}
              value={draft.excerpt ?? ''}
              placeholder="What went wrong, in your words"
              onChange={(e) => setDraft({ ...draft, excerpt: e.target.value })}
            />
            <span className="gz-setting-hint">
              Stays on this device and is never sent. Email addresses, phone numbers and keys are
              taken out when you save.
            </span>
          </label>
          {issue && (
            <div className="result-report-preview">
              <strong>What the GitHub issue will say</strong>
              <p>{issue.title}</p>
              <p className="result-report-preview-body">{issue.body}</p>
              <span className="gz-setting-hint">
                GitHub issues are public and posted under your GitHub account.
              </span>
            </div>
          )}
          {notice && <output>{notice}</output>}
          {error && <p role="alert">{error}</p>}
          <Dialog.Actions>
            <button type="button" className="gz-key" disabled={busy} onClick={onClose}>
              Close
            </button>
            <button
              type="button"
              className="gz-key"
              disabled={!reason || busy}
              onClick={() =>
                void save().then((ok) => {
                  if (ok) setNotice('Saved. Find it later under Result reports in Settings.');
                })
              }
            >
              {wasSaved ? 'Save changes' : 'Save for later'}
            </button>
            <button
              type="button"
              className="gz-key gz-key--primary"
              disabled={!issue || busy}
              onClick={() => {
                if (!issue) return;
                // Opened inside the click, before the save: a browser blocks a
                // window opened after an await. Electron routes it to the
                // system browser.
                window.open(issue.url, '_blank', 'noopener,noreferrer');
                void save().then((ok) => {
                  if (ok)
                    setNotice(
                      'Saved. Finish on GitHub by choosing Create; opening the page posts nothing.',
                    );
                });
              }}
            >
              Open GitHub issue
            </button>
          </Dialog.Actions>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
