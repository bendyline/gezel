/**
 * A chat surface for an app's AI: the transcript, the composer and the list
 * of conversations, drawn over {@link useChatSession}. Each piece can be
 * placed in the app's own layout; `<Chat>` puts the usual ones together.
 */

import { type FormEvent, type KeyboardEvent, type ReactNode, useId, useState } from 'react';
import type { WorkspacePassageReference } from '../port/knowledge.js';
import {
  type ChatSessionOptions,
  type ChatSummary,
  type ChatTurn,
  useChatSession,
} from './chat-session.js';
import { GenerationStatus } from './generation.js';
import { KnowledgeSources } from './knowledge.js';

export interface ChatLabels {
  readonly transcript: string;
  readonly empty: string;
  readonly you: string;
  readonly assistant: string;
  readonly placeholder: string;
  readonly send: string;
  readonly stop: string;
  readonly stopped: string;
  readonly truncated: string;
  readonly steps: (count: number) => string;
  readonly chats: string;
  readonly newChat: string;
  readonly untitled: string;
  readonly remove: (title: string) => string;
}

export const DEFAULT_CHAT_LABELS: ChatLabels = Object.freeze({
  transcript: 'Conversation',
  empty: 'Ask a question to start.',
  you: 'You',
  assistant: 'Assistant',
  placeholder: 'Ask anything…',
  send: 'Send',
  stop: 'Stop',
  stopped: 'Stopped.',
  truncated: 'The answer stopped at the model’s length limit.',
  steps: (count: number) => (count === 1 ? 'Used 1 tool' : `Used ${count} tools`),
  chats: 'Chats',
  newChat: 'New chat',
  untitled: 'Untitled chat',
  remove: (title: string) => `Delete ${title}`,
});

export interface ChatTranscriptProps {
  readonly turns: readonly ChatTurn[];
  /** Draw an answer, such as with the app's Markdown renderer. Defaults to plain text. */
  readonly renderAnswer?: (turn: ChatTurn) => ReactNode;
  readonly onOpenNote?: (reference: WorkspacePassageReference) => void;
  readonly labels?: Partial<ChatLabels>;
}

/** The turns of one conversation, newest last. */
export function ChatTranscript({ turns, renderAnswer, onOpenNote, labels }: ChatTranscriptProps) {
  const words = { ...DEFAULT_CHAT_LABELS, ...labels };
  if (turns.length === 0) return <p className="gk-hint gk-chat-empty">{words.empty}</p>;
  return (
    <ol className="gk-chat-transcript" aria-label={words.transcript}>
      {turns.map((turn) => (
        <li key={turn.id} className="gk-chat-turn">
          <div className="gk-chat-question">
            <span className="gk-chat-speaker">{words.you}</span>
            <p>{turn.question}</p>
          </div>
          <div className="gk-chat-answer" aria-busy={turn.status === 'answering'}>
            <span className="gk-chat-speaker">{words.assistant}</span>
            {turn.answer &&
              (renderAnswer ? renderAnswer(turn) : <p className="gk-chat-text">{turn.answer}</p>)}
            {turn.steps.length > 0 && (
              <p className="gk-hint gk-chat-steps">{words.steps(turn.steps.length)}</p>
            )}
            {turn.status === 'stopped' && <p className="gk-hint">{words.stopped}</p>}
            {turn.truncated && <p className="gk-hint gk-hint--warning">{words.truncated}</p>}
            {turn.error && (
              <p className="gk-hint gk-hint--error" role="alert">
                {turn.error}
              </p>
            )}
            {turn.status !== 'answering' && (
              <KnowledgeSources
                knowledge={turn.knowledge}
                {...(onOpenNote ? { onOpenNote } : {})}
              />
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

export interface ChatComposerProps {
  readonly onSend: (text: string) => void;
  readonly onStop: () => void;
  readonly running: boolean;
  readonly disabled?: boolean;
  readonly labels?: Partial<ChatLabels>;
}

/** Where the person writes. Enter sends; Shift+Enter starts a new line. */
export function ChatComposer({ onSend, onStop, running, disabled, labels }: ChatComposerProps) {
  const words = { ...DEFAULT_CHAT_LABELS, ...labels };
  const [draft, setDraft] = useState('');
  const inputId = useId();
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (running || disabled || !draft.trim()) return;
    onSend(draft);
    setDraft('');
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) submit(event);
  };
  return (
    <form className="gk-chat-composer" onSubmit={submit}>
      <label className="gk-visually-hidden" htmlFor={inputId}>
        {words.placeholder}
      </label>
      <textarea
        id={inputId}
        className="gk-input gk-chat-input"
        rows={2}
        placeholder={words.placeholder}
        value={draft}
        disabled={disabled}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onKeyDown={onKeyDown}
      />
      {running ? (
        <button type="button" className="gk-button" onClick={onStop}>
          {words.stop}
        </button>
      ) : (
        <button
          type="submit"
          className="gk-button gk-button--primary"
          disabled={disabled || !draft.trim()}
        >
          {words.send}
        </button>
      )}
    </form>
  );
}

export interface ChatListProps {
  readonly chats: readonly ChatSummary[];
  readonly current: string | null;
  readonly onOpen: (id: string) => void;
  readonly onNew: () => void;
  readonly onRemove?: (id: string) => void;
  readonly labels?: Partial<ChatLabels>;
}

/** The person's conversations, newest first. */
export function ChatList({ chats, current, onOpen, onNew, onRemove, labels }: ChatListProps) {
  const words = { ...DEFAULT_CHAT_LABELS, ...labels };
  const headingId = useId();
  return (
    <nav className="gk-chat-list" aria-labelledby={headingId}>
      <div className="gk-chat-list-header">
        <h3 id={headingId} className="gk-heading">
          {words.chats}
        </h3>
        <button type="button" className="gk-button" onClick={onNew}>
          {words.newChat}
        </button>
      </div>
      <ul>
        {chats.map((chat) => {
          const title = chat.title || words.untitled;
          return (
            <li key={chat.id} className="gk-chat-list-item">
              <button
                type="button"
                className="gk-chat-list-open"
                aria-current={chat.id === current ? 'true' : undefined}
                onClick={() => onOpen(chat.id)}
              >
                {title}
              </button>
              {onRemove && (
                <button
                  type="button"
                  className="gk-link-button"
                  aria-label={words.remove(title)}
                  onClick={() => onRemove(chat.id)}
                >
                  ×
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export interface ChatProps extends ChatSessionOptions {
  readonly renderAnswer?: (turn: ChatTurn) => ReactNode;
  readonly onOpenNote?: (reference: WorkspacePassageReference) => void;
  readonly labels?: Partial<ChatLabels>;
  /** Show the conversation list beside the chat. Default false. */
  readonly showChats?: boolean;
  /** The label of the model answering, for the status line. */
  readonly modelLabel?: string | null;
}

/** A complete chat: the transcript, what the model is doing, and the composer. */
export function Chat({
  renderAnswer,
  onOpenNote,
  labels,
  showChats = false,
  modelLabel,
  ...options
}: ChatProps) {
  const session = useChatSession(options);
  const answering = session.conversation.turns.at(-1);
  return (
    <div className="gk-chat">
      {showChats && (
        <ChatList
          chats={session.chats}
          current={session.conversation.id}
          onOpen={(id) => void session.open(id)}
          onNew={session.newChat}
          onRemove={(id) => void session.remove(id)}
          {...(labels ? { labels } : {})}
        />
      )}
      <div className="gk-chat-main">
        <ChatTranscript
          turns={session.conversation.turns}
          {...(renderAnswer ? { renderAnswer } : {})}
          {...(onOpenNote ? { onOpenNote } : {})}
          {...(labels ? { labels } : {})}
        />
        {session.generation && (
          <GenerationStatus
            state={session.generation}
            characters={answering?.answer.length ?? 0}
            model={modelLabel ?? null}
          />
        )}
        <ChatComposer
          onSend={session.send}
          onStop={session.stop}
          running={session.running}
          {...(labels ? { labels } : {})}
        />
      </div>
    </div>
  );
}
