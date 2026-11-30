import { formatAnswerSeed } from '../question-format.js';
import { type AnswerQuestionRequest, AskQuestionRequestSchema } from '../schemas/api.js';
import type { ChatEvent } from '../schemas/gezel.js';
import type { ChatSession } from '../schemas/session.js';
import { HttpStatusError as ProductError } from './http/errors.js';
import { json } from './http/json.js';
import { answeredQuestion } from './questions.js';
import type { PortableStore } from './store.js';

type SessionScope = Pick<ChatSession, 'id' | 'gezelId' | 'projectId'>;

/** What the phone's `/api/questions` routes need from the product service. */
export interface PortableQuestionRouteHost {
  store: Pick<
    PortableStore,
    'listQuestions' | 'askQuestion' | 'getQuestion' | 'answerQuestion' | 'getTaskLifecycle'
  >;
  session(id: string): Promise<ChatSession>;
  emit(session: SessionScope, event: ChatEvent): void;
  /** Start the asker's turn with the answer as its seed; the answer is saved with it. */
  answerTurn(
    sessionId: string,
    message: string,
    answer: { id: string; input: AnswerQuestionRequest },
  ): Promise<unknown>;
  /** Move the question's task on once the answer turn settles. Not awaited. */
  continueTaskAfterAnswer(
    sessionId: string,
    taskRef: string,
    activationId: string | undefined,
  ): Promise<void>;
}

/** Returns null for any request these routes do not own. */
export async function handlePortableQuestionRoute(
  host: PortableQuestionRouteHost,
  method: string,
  parts: readonly (string | undefined)[],
  body: Record<string, unknown>,
  query: URLSearchParams,
): Promise<Response | null> {
  const [resource, id, action] = parts;
  if (resource !== 'questions') return null;
  if (!id && method === 'GET')
    return json({
      questions: await host.store.listQuestions({
        projectId: query.get('project') ?? undefined,
        pending: !query.get('project') || query.get('pending') === 'true',
      }),
    });
  if (!id && method === 'POST') {
    const result = await host.store.askQuestion(AskQuestionRequestSchema.parse(body));
    host.emit(await host.session(result.question.sessionId), {
      type: 'question_asked',
      question: result.question,
    });
    return json(
      { questionId: result.question.id, ...(result.deduped ? { deduped: true } : {}) },
      result.deduped ? 200 : 201,
    );
  }
  if (id && action === 'answer' && method === 'POST') {
    const current = await host.store.getQuestion(id);
    if (!current) throw new ProductError('Question not found', 404);
    if (current.answer) return json(current);
    const answered = answeredQuestion(current, body, new Date().toISOString());
    if (answered.answer!.silentSkip) {
      const saved = await host.store.answerQuestion(id, body);
      host.emit(
        { id: saved.sessionId, gezelId: saved.gezelId, projectId: saved.projectId },
        { type: 'question_answered', question: saved },
      );
      return json(saved);
    }
    const activation = current.taskRef
      ? (await host.store.getTaskLifecycle(current.taskRef))?.activationId
      : undefined;
    await host.answerTurn(current.sessionId, formatAnswerSeed(answered), { id, input: body });
    if (current.taskRef)
      void host.continueTaskAfterAnswer(current.sessionId, current.taskRef, activation);
    return json(await host.store.getQuestion(id));
  }
  return null;
}
