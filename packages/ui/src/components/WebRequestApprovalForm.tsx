import type { Question, WebRequestApprovalIntent } from '@bendyline/gezel';
import type { ReactNode } from 'react';
import { api } from '../api.js';
import { PermissionIcon } from './WorkspacePermissionForm.js';
import { useQuestionDraft } from './question-drafts.js';
import '../styles/workspace-permission.css';

/**
 * A request a page sent while a gezel acted on a signed-in site, waiting for
 * the person (ADR 0037). It covers this one request: the card says where it
 * goes and what it carries, and nothing is sent until they allow it.
 */
export function WebRequestApprovalForm({
  question,
  intent,
  onAnswered,
  context,
}: {
  question: Question;
  intent: WebRequestApprovalIntent;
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
        A crew member acting on <strong>{intent.host}</strong> made the page send something. Nothing
        is sent until you allow it.
      </p>
      <dl className="workspace-permission-scope">
        <dt>Site</dt>
        <dd>{intent.host}</dd>
        <dt>Request</dt>
        <dd>
          <code>
            {intent.method} {intent.url}
          </code>
        </dd>
        {intent.action ? (
          <>
            <dt>After</dt>
            <dd>The gezel {intent.action}</dd>
          </>
        ) : null}
        <dt>Sends</dt>
        <dd>
          {intent.bodyPreview ? (
            <pre className="workspace-permission-body">{intent.bodyPreview}</pre>
          ) : (
            'Nothing beyond the address'
          )}
        </dd>
        <dt>Applies to</dt>
        <dd>This one request, as you, signed in</dd>
      </dl>
      <p className="workspace-permission-note">
        Passwords, codes and card numbers are hidden here. If no one answers within four minutes, it
        is not sent.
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
          {submitting === 0 ? 'Sending…' : 'Allow and send'}
        </button>
        <button
          type="button"
          className="pending-question-skip subtle"
          disabled={submitting !== null}
          onClick={() => void submit(1)}
        >
          {submitting === 1 ? 'Stopping…' : 'Don’t send'}
        </button>
      </div>
    </div>
  );
}
