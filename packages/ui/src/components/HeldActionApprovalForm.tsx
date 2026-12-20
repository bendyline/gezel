import type { ConnectorActionApprovalIntent, Question } from '@bendyline/gezel';
import type { ReactNode } from 'react';
import { api } from '../api.js';
import { PermissionIcon } from './WorkspacePermissionForm.js';
import { useQuestionDraft } from './question-drafts.js';
import '../styles/workspace-permission.css';

/**
 * A send or post a gezel prepared while no one was attending, waiting in the
 * connection's outbox. "Send it" sends it as the person's own click; "Not
 * now" leaves it in the outbox, where Tools → Connections can send or discard it.
 */
export function HeldActionApprovalForm({
  question,
  intent,
  onAnswered,
  context,
}: {
  question: Question;
  intent: ConnectorActionApprovalIntent;
  onAnswered?: (question: Question) => void;
  context: ReactNode;
}) {
  const [submitting, setSubmitting] = useQuestionDraft<number | null>(
    question.id,
    'submitting',
    () => null,
  );
  const [error, setError] = useQuestionDraft<string | null>(question.id, 'error', () => null);
  async function submit(choice: number) {
    if (submitting !== null) return;
    setSubmitting(choice);
    setError(null);
    try {
      const updated = await api.answerQuestion(question.id, { selectedChoices: [choice] });
      onAnswered?.(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send your answer.');
      setSubmitting(null);
    }
  }
  return (
    <div className="pending-question pending-question-pending workspace-permission">
      {context}
      <div className="workspace-permission-heading">
        <PermissionIcon />
        <strong>Permission request</strong>
      </div>
      <p className="pending-question-prompt">
        Gezel wants to {intent.action} through <strong>{intent.connection}</strong>. It waits until
        you say so.
      </p>
      <dl className="workspace-permission-scope">
        <dt>Connection</dt>
        <dd>{intent.connection}</dd>
        <dt>Action</dt>
        <dd>{intent.action}</dd>
        {intent.recipients?.length ? (
          <>
            <dt>To</dt>
            <dd>{intent.recipients.join(', ')}</dd>
          </>
        ) : null}
        {intent.preview ? (
          <>
            <dt>Sends</dt>
            <dd>
              <pre className="workspace-permission-body">{intent.preview}</pre>
            </dd>
          </>
        ) : null}
        <dt>Applies to</dt>
        <dd>This one {intent.action}</dd>
      </dl>
      <p className="workspace-permission-note">
        Choose Not now to keep this in the outbox. You can send or discard it later under Tools →
        Connections.
      </p>
      {error && (
        <p className="pending-question-error" role="alert">
          {error}
        </p>
      )}
      <div className="pending-question-actions">
        <button
          type="button"
          className="pending-question-submit"
          disabled={submitting !== null}
          onClick={() => void submit(0)}
        >
          <PermissionIcon />
          {submitting === 0 ? 'Sending…' : 'Send it'}
        </button>
        <button
          type="button"
          className="pending-question-skip subtle"
          disabled={submitting !== null}
          onClick={() => void submit(1)}
        >
          Not now
        </button>
      </div>
    </div>
  );
}
