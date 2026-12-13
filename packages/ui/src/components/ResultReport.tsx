import {
  RESULT_REPORT_DRAFT_LIMIT,
  type ResultReport,
  ResultReportSchema,
  redactReport,
  reportIssue,
} from '@bendyline/gezel';
import { useRef, useState } from 'react';
import { api } from '../api.js';
import { Dialog } from '../primitives/index.js';
import './everyday.css';

export function PrivacyAndReports() {
  return (
    <div className="new-row">
      <a href="https://gezel.com/privacy/" target="_blank" rel="noreferrer">
        Privacy policy
      </a>
      <ReportResult drafts />
    </div>
  );
}

export function ReportResult({
  kind = 'answer',
  compact,
  drafts,
}: { kind?: ResultReport['kind']; compact?: boolean; drafts?: boolean }) {
  const [open, setOpen] = useState(false);
  const title = drafts ? 'Saved result reports' : 'Report this result';
  return (
    <>
      <button
        type="button"
        title={title}
        aria-label={title}
        className={
          compact ? 'gz-link-button report-result report-flag' : 'gz-link-button report-result'
        }
        onClick={() => setOpen(true)}
      >
        {compact ? <span className="fa-regular fa-flag" aria-hidden="true" /> : title}
      </button>
      {open && <ReportEditor kind={kind} drafts={!!drafts} close={() => setOpen(false)} />}
    </>
  );
}

function ReportEditor({
  kind,
  drafts,
  close,
}: { kind: ResultReport['kind']; drafts: boolean; close: () => void }) {
  const [report, setReport] = useState<ResultReport | null>(() =>
    drafts ? null : { id: crypto.randomUUID(), kind, reason: 'Unsafe advice' },
  );
  const [saved, setSaved] = useState<ResultReport[]>();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');
  const [preview, setPreview] = useState(false);
  const lock = useRef(false);
  const issue = report && reportIssue(report);
  const [opened, setOpened] = useState(false);
  async function act(action: 'load' | 'delete' | 'save') {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setNotice('');
    try {
      const existing = await api.resultReportDrafts();
      if (!report || action === 'load') {
        setSaved(existing);
        return;
      }
      const next = existing.filter((item) => item.id !== report.id);
      const excerpt = redactReport(report.excerpt ?? '');
      const payload = {
        id: report.id,
        reason: report.reason,
        kind: report.kind,
        ...(excerpt ? { excerpt } : {}),
      };
      if (action === 'delete') {
        await api.saveResultReportDrafts(next);
        setSaved(next);
        setReport(null);
        return;
      }
      if (next.length >= RESULT_REPORT_DRAFT_LIMIT) {
        setNotice(
          `You have ${RESULT_REPORT_DRAFT_LIMIT} saved reports. Delete one in Saved result reports in General settings, then save this one.`,
        );
        return;
      }
      await api.saveResultReportDrafts([...next, payload]);
      if (action === 'save') {
        setDone('Draft saved. Open Saved result reports in General settings to review it later.');
        return;
      }
    } catch {
      setNotice('Could not access saved reports. Check storage and try again.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content className="everyday-dialog">
          <Dialog.Title>{drafts ? 'Saved result reports' : 'Report this result'}</Dialog.Title>
          <Dialog.Description>
            You can save a draft here. Only the result type and reason go into the GitHub link. No
            files, messages or notes are attached.
          </Dialog.Description>
          {done ? (
            <output>{done}</output>
          ) : report ? (
            <>
              {preview ? (
                <>
                  <strong>Public issue preview</strong>
                  <p>{issue?.title}</p>
                  <p style={{ whiteSpace: 'pre-line' }}>{issue?.body}</p>
                  {report.excerpt && <p>Private note · {redactReport(report.excerpt)}</p>}
                  {opened && (
                    <output>
                      Finish on GitHub by choosing Create. Opening the form does not publish an
                      issue.
                    </output>
                  )}
                </>
              ) : (
                <>
                  <label>
                    Reason
                    <select
                      value={report.reason}
                      onChange={(e) =>
                        setReport({
                          ...report,
                          reason: ResultReportSchema.shape.reason.parse(e.target.value),
                        })
                      }
                    >
                      {ResultReportSchema.shape.reason.options.map((reason) => (
                        <option key={reason}>{reason}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Private note or excerpt (optional)
                    <textarea
                      maxLength={800}
                      rows={4}
                      value={report.excerpt ?? ''}
                      placeholder="Remove names, private details and passwords first."
                      onChange={(e) => setReport({ ...report, excerpt: e.target.value })}
                    />
                  </label>
                </>
              )}
              <p className="small">
                Drafts stay in your Gezel profile until you delete them. GitHub issues are public
                under your GitHub account and may remain visible indefinitely. Gezel maintainers can
                review them there.
              </p>
              <Dialog.Actions>
                {drafts && (
                  <button type="button" disabled={busy} onClick={() => void act('delete')}>
                    Delete draft
                  </button>
                )}
                <button type="button" disabled={busy} onClick={() => void act('save')}>
                  Save draft
                </button>
                <button type="button" disabled={busy} onClick={() => setPreview(!preview)}>
                  {preview ? 'Edit' : 'Preview'}
                </button>
                {preview && issue && (
                  <button
                    type="button"
                    className="primary"
                    disabled={busy}
                    onClick={() => {
                      window.open(issue.url, '_blank', 'noopener,noreferrer');
                      setOpened(true);
                    }}
                  >
                    Review on GitHub
                  </button>
                )}
              </Dialog.Actions>
            </>
          ) : saved ? (
            <>
              {!saved.length && <p>No saved reports.</p>}
              {saved.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  onClick={() => {
                    setReport(item);
                    setPreview(true);
                  }}
                >
                  {item.kind} · {item.reason} · {item.id.slice(0, 6)}
                </button>
              ))}
            </>
          ) : (
            <button type="button" disabled={busy} onClick={() => void act('load')}>
              View my drafts
            </button>
          )}
          {notice && <p role="alert">{notice}</p>}
          <button type="button" className="subtle" disabled={busy} onClick={close}>
            {done ? 'Done' : 'Close'}
          </button>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
