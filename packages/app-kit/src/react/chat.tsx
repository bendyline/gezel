/**
 * A chat surface for an app's AI: the transcript, the composer and the list
 * of conversations, drawn over {@link useChatSession}. Each piece can be
 * placed in the app's own layout; `<Chat>` puts the usual ones together.
 */

import {
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import type { WorkspacePassageReference } from '../port/knowledge.js';
import {
  type ChatAttachment,
  type ChatPart,
  type ChatSessionOptions,
  type ChatStep,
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
  readonly attach: string;
  readonly attached: string;
  readonly removeAttachment: (name: string) => string;
  readonly dropFiles: string;
  readonly inputCut: string;
  readonly stepRunning: string;
  readonly stepFailed: string;
  readonly stepCharacters: (count: number) => string;
  /** Over the model's thoughts while it thinks. */
  readonly thinking: string;
  /** Over them once it has gone on. */
  readonly thought: string;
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
  attach: 'Attach files',
  attached: 'Attached',
  removeAttachment: (name: string) => `Remove ${name}`,
  dropFiles: 'Drop files to attach them',
  inputCut: 'The message was too long, so only its beginning was sent.',
  stepRunning: 'running',
  stepFailed: 'failed',
  stepCharacters: (count: number) => `${count.toLocaleString()} characters`,
  thinking: 'Thinking…',
  thought: 'Thoughts',
});

export interface ChatTranscriptProps {
  readonly turns: readonly ChatTurn[];
  /**
   * Draw an answer, such as with the app's Markdown renderer. Defaults to plain
   * text. For a turn with `parts` it draws each text part, as a turn whose
   * `answer` is that part, unless `renderText` is given.
   */
  readonly renderAnswer?: (turn: ChatTurn) => ReactNode;
  /** Draw one text part of an answer that came in parts. */
  readonly renderText?: (text: string, turn: ChatTurn) => ReactNode;
  /** Draw one step in the list of a turn's steps. Defaults to its summary and timing. */
  readonly renderStep?: (step: ChatStep, turn: ChatTurn) => ReactNode;
  /** Something of the app's under each answer, such as what the turn found. */
  readonly renderTurnFooter?: (turn: ChatTurn) => ReactNode;
  /** Who answered a turn, such as the model's name. Defaults to `labels.assistant`. */
  readonly assistantName?: (turn: ChatTurn) => string | null | undefined;
  readonly onOpenNote?: (reference: WorkspacePassageReference) => void;
  readonly labels?: Partial<ChatLabels>;
  /** Keep the end in view while an answer arrives, unless the person scrolled away. Default true. */
  readonly follow?: boolean;
}

/** The turns of one conversation, newest last. */
export function ChatTranscript({
  turns,
  renderAnswer,
  renderText,
  renderStep,
  renderTurnFooter,
  assistantName,
  onOpenNote,
  labels,
  follow = true,
}: ChatTranscriptProps) {
  const words = { ...DEFAULT_CHAT_LABELS, ...labels };
  const end = useRef<HTMLDivElement | null>(null);
  /** Whether the end was in view when last seen. Scrolling away stops the following. */
  const atEnd = useRef(true);
  const observer = useRef<IntersectionObserver | null>(null);
  const watchEnd = useCallback((node: HTMLDivElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    end.current = node;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    observer.current = new IntersectionObserver(([entry]) => {
      atEnd.current = entry?.isIntersecting ?? true;
    });
    observer.current.observe(node);
  }, []);
  const last = turns.at(-1);
  /** Changes as the answer arrives, and is null when none does. */
  const arriving =
    last?.status === 'answering'
      ? `${last.answer.length} ${last.steps.length} ${partsLength(last.parts)}`
      : null;
  const drawText = (text: string, turn: ChatTurn): ReactNode =>
    renderText ? (
      renderText(text, turn)
    ) : renderAnswer ? (
      renderAnswer({ ...turn, answer: text })
    ) : (
      <p className="gk-chat-text">{text}</p>
    );
  useEffect(() => {
    if (follow && arriving !== null && atEnd.current) {
      end.current?.scrollIntoView?.({ block: 'end' });
    }
  }, [follow, arriving]);

  if (turns.length === 0) return <p className="gk-hint gk-chat-empty">{words.empty}</p>;
  return (
    <>
      <ol className="gk-chat-transcript" aria-label={words.transcript}>
        {turns.map((turn) => {
          const answering = turn.status === 'answering';
          return (
            <li key={turn.id} className="gk-chat-turn">
              <div className="gk-chat-question">
                <span className="gk-chat-speaker">{words.you}</span>
                <p>{turn.question}</p>
                {turn.inputCut && <p className="gk-hint gk-hint--warning">{words.inputCut}</p>}
                {turn.attachments && turn.attachments.length > 0 && (
                  <AttachmentChips attachments={turn.attachments} label={words.attached} />
                )}
              </div>
              <div
                className="gk-chat-answer"
                aria-busy={answering}
                aria-live={answering ? 'polite' : undefined}
              >
                <span className="gk-chat-speaker">{assistantName?.(turn) || words.assistant}</span>
                {turn.parts && turn.parts.length > 0 ? (
                  <ChatParts
                    turn={turn}
                    parts={turn.parts}
                    drawText={drawText}
                    renderStep={renderStep}
                    words={words}
                  />
                ) : (
                  <>
                    {turn.steps.length > 0 && (
                      <ChatSteps
                        turn={turn}
                        steps={turn.steps}
                        renderStep={renderStep}
                        words={words}
                      />
                    )}
                    {turn.answer &&
                      (renderAnswer ? (
                        renderAnswer(turn)
                      ) : (
                        <p className="gk-chat-text">{turn.answer}</p>
                      ))}
                  </>
                )}
                {turn.status === 'stopped' && <p className="gk-hint">{words.stopped}</p>}
                {turn.truncated && <p className="gk-hint gk-hint--warning">{words.truncated}</p>}
                {turn.error && (
                  <p className="gk-hint gk-hint--error" role="alert">
                    {turn.error}
                  </p>
                )}
                {renderTurnFooter?.(turn)}
                {!answering && (
                  <KnowledgeSources
                    knowledge={turn.knowledge}
                    {...(onOpenNote ? { onOpenNote } : {})}
                  />
                )}
              </div>
            </li>
          );
        })}
      </ol>
      <div ref={watchEnd} className="gk-chat-end" aria-hidden="true" />
    </>
  );
}

function partsLength(parts: readonly ChatPart[] | undefined): number {
  let length = 0;
  for (const part of parts ?? [])
    length += part.kind === 'steps' ? part.stepIds.length : part.text.length;
  return length;
}

/** An answer as it came: thoughts, text and tool calls, in order. */
function ChatParts({
  turn,
  parts,
  drawText,
  renderStep,
  words,
}: {
  readonly turn: ChatTurn;
  readonly parts: readonly ChatPart[];
  readonly drawText: (text: string, turn: ChatTurn) => ReactNode;
  readonly renderStep: ChatTranscriptProps['renderStep'];
  readonly words: ChatLabels;
}) {
  const answering = turn.status === 'answering';
  const byId = new Map(turn.steps.map((step) => [step.id, step]));
  return (
    <>
      {parts.map((part, index) => {
        const key = `${part.kind}-${index}`;
        const latest = answering && index === parts.length - 1;
        if (part.kind === 'reasoning') {
          return <ChatThinking key={key} text={part.text} live={latest} words={words} />;
        }
        if (part.kind === 'text') {
          return (
            <div key={key} className="gk-chat-part">
              {drawText(part.text, turn)}
            </div>
          );
        }
        const steps = part.stepIds.flatMap((id) => {
          const step = byId.get(id);
          return step ? [step] : [];
        });
        return steps.length > 0 ? (
          <ChatSteps key={key} turn={turn} steps={steps} renderStep={renderStep} words={words} />
        ) : null;
      })}
    </>
  );
}

/**
 * What the model thought. While it thinks, its latest line shows beside the
 * label; the rest opens on request.
 */
function ChatThinking({
  text,
  live,
  words,
}: {
  readonly text: string;
  readonly live: boolean;
  readonly words: ChatLabels;
}) {
  const thoughts = text.trim();
  if (!thoughts) return null;
  const latest =
    thoughts
      .split('\n')
      .filter((line) => line.trim())
      .at(-1) ?? '';
  return (
    <details className="gk-chat-thinking" data-live={live ? 'true' : undefined}>
      <summary className="gk-hint">
        <span className="gk-chat-thinking-label">{live ? words.thinking : words.thought}</span>
        {live && <span className="gk-chat-thinking-now">{latest}</span>}
      </summary>
      <div className="gk-chat-thinking-text">{thoughts}</div>
    </details>
  );
}

/** Tool calls: a line that counts them, which opens to the list. */
function ChatSteps({
  turn,
  steps,
  renderStep,
  words,
}: {
  readonly turn: ChatTurn;
  readonly steps: readonly ChatStep[];
  readonly renderStep: ChatTranscriptProps['renderStep'];
  readonly words: ChatLabels;
}) {
  const running = turn.status === 'answering' ? [...steps].reverse().find(isRunning) : undefined;
  const names = [...new Set(steps.map(stepLabel))].join(', ');
  return (
    <div className="gk-chat-steps">
      <details>
        <summary className="gk-hint">
          <span className="gk-chat-steps-label">
            {words.steps(steps.length)}
            {names && (
              <>
                {': '}
                <span className="gk-chat-steps-names">{names}</span>
              </>
            )}
          </span>
        </summary>
        <ol className="gk-chat-step-list">
          {steps.map((step, index) => (
            <li
              key={step.id ?? index}
              className="gk-chat-step"
              data-state={step.state ?? (step.isError ? 'error' : 'done')}
            >
              {renderStep ? renderStep(step, turn) : <DefaultStep step={step} words={words} />}
            </li>
          ))}
        </ol>
      </details>
      {running && <p className="gk-hint gk-chat-step-now">{running.summary ?? running.tool}</p>}
    </div>
  );
}

/** What kind of call a step was, as the app names it, or else its tool's name as words. */
function stepLabel(step: ChatStep): string {
  if (step.label?.trim()) return step.label.trim();
  const words = step.tool.replace(/[_\s-]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function isRunning(step: ChatStep): boolean {
  return step.state === 'running';
}

function DefaultStep({ step, words }: { readonly step: ChatStep; readonly words: ChatLabels }) {
  const state = step.state ?? (step.isError ? 'error' : 'done');
  const facts = [
    state === 'running' ? words.stepRunning : null,
    state === 'error' ? words.stepFailed : null,
    state !== 'running' && step.durationMs > 0 ? `${(step.durationMs / 1000).toFixed(1)} s` : null,
    step.resultCharacters === undefined ? null : words.stepCharacters(step.resultCharacters),
  ].filter(Boolean);
  const line = (
    <>
      <span className="gk-chat-step-summary">{step.summary ?? step.tool}</span>
      {facts.length > 0 && <span className="gk-hint"> · {facts.join(' · ')}</span>}
    </>
  );
  if (!step.detail) return line;
  return (
    <details>
      <summary>{line}</summary>
      <pre className="gk-chat-step-detail">{step.detail}</pre>
    </details>
  );
}

function AttachmentChips({
  attachments,
  label,
  onRemove,
  removeLabel,
}: {
  readonly attachments: readonly ChatAttachment[];
  readonly label: string;
  readonly onRemove?: ((id: string) => void) | undefined;
  readonly removeLabel?: ((name: string) => string) | undefined;
}) {
  return (
    <ul className="gk-chat-attachments" aria-label={label}>
      {attachments.map((attachment) => (
        <li
          key={attachment.id}
          className="gk-chat-attachment"
          data-warning={attachment.warning ? 'true' : undefined}
          title={attachment.warning}
        >
          <span className="gk-chat-attachment-name">{attachment.name}</span>
          {attachment.detail && <span className="gk-hint"> {attachment.detail}</span>}
          {onRemove && (
            <button
              type="button"
              className="gk-link-button"
              aria-label={removeLabel?.(attachment.name) ?? attachment.name}
              onClick={() => onRemove(attachment.id)}
            >
              ×
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

export interface ChatComposerProps {
  /** Sends the text, with the attachments waiting to go with it. */
  readonly onSend: (text: string, attachments: readonly ChatAttachment[]) => void;
  readonly onStop: () => void;
  readonly running: boolean;
  readonly disabled?: boolean;
  /** Why the person cannot write now, shown under the composer. */
  readonly disabledReason?: string;
  readonly labels?: Partial<ChatLabels>;
  /** Waiting to be sent with the next message. */
  readonly attachments?: readonly ChatAttachment[];
  /** Shows a button to attach files. The app opens its own picker. */
  readonly onAttach?: () => void;
  readonly onRemoveAttachment?: (id: string) => void;
  /** Files dropped on the composer. The app decides what becomes of them. */
  readonly onDropFiles?: (files: readonly File[]) => void;
  /** Beside the buttons, such as the name of the model. */
  readonly accessory?: ReactNode;
  /** The text, for an app that holds it, such as to fill it in. */
  readonly value?: string;
  readonly onValueChange?: (text: string) => void;
  readonly inputRef?: Ref<HTMLTextAreaElement>;
}

/** Where the person writes. Enter sends; Shift+Enter starts a new line. */
export function ChatComposer({
  onSend,
  onStop,
  running,
  disabled,
  disabledReason,
  labels,
  attachments = [],
  onAttach,
  onRemoveAttachment,
  onDropFiles,
  accessory,
  value,
  onValueChange,
  inputRef,
}: ChatComposerProps) {
  const words = { ...DEFAULT_CHAT_LABELS, ...labels };
  const [ownDraft, setOwnDraft] = useState('');
  const [dragging, setDragging] = useState(false);
  const draft = value ?? ownDraft;
  const setDraft = (text: string) => {
    if (value === undefined) setOwnDraft(text);
    onValueChange?.(text);
  };
  const inputId = useId();
  const reasonId = useId();
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (running || disabled || !draft.trim()) return;
    onSend(draft, attachments);
    setDraft('');
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) submit(event);
  };
  const carriesFiles = (event: DragEvent) =>
    onDropFiles !== undefined && !disabled && [...event.dataTransfer.types].includes('Files');
  const drop = onDropFiles
    ? {
        onDragOver: (event: DragEvent) => {
          if (!carriesFiles(event)) return;
          event.preventDefault();
          setDragging(true);
        },
        onDragLeave: () => setDragging(false),
        onDrop: (event: DragEvent) => {
          setDragging(false);
          if (!carriesFiles(event)) return;
          event.preventDefault();
          const files = [...event.dataTransfer.files];
          if (files.length > 0) onDropFiles(files);
        },
      }
    : {};
  return (
    <form
      className="gk-chat-composer"
      data-dragging={dragging ? 'true' : undefined}
      onSubmit={submit}
      {...drop}
    >
      {attachments.length > 0 && (
        <AttachmentChips
          attachments={attachments}
          label={words.attached}
          onRemove={onRemoveAttachment}
          removeLabel={words.removeAttachment}
        />
      )}
      <div className="gk-chat-composer-row">
        <label className="gk-visually-hidden" htmlFor={inputId}>
          {words.placeholder}
        </label>
        <textarea
          id={inputId}
          ref={inputRef}
          className="gk-input gk-chat-input"
          rows={2}
          placeholder={dragging ? words.dropFiles : words.placeholder}
          value={draft}
          disabled={disabled}
          aria-describedby={disabled && disabledReason ? reasonId : undefined}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={onKeyDown}
        />
        {accessory}
        {onAttach && (
          <button type="button" className="gk-button" disabled={disabled} onClick={onAttach}>
            {words.attach}
          </button>
        )}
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
      </div>
      {disabled && disabledReason && (
        <p id={reasonId} className="gk-hint">
          {disabledReason}
        </p>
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

export interface ChatProps
  extends ChatSessionOptions,
    Pick<
      ChatComposerProps,
      'attachments' | 'onAttach' | 'onRemoveAttachment' | 'onDropFiles' | 'disabledReason'
    >,
    Pick<ChatTranscriptProps, 'renderStep' | 'renderTurnFooter' | 'renderText'> {
  readonly renderAnswer?: (turn: ChatTurn) => ReactNode;
  /** A message went, with the attachments that waited; the app can let them go. */
  readonly onSent?: () => void;
  /** The composer cannot send now. */
  readonly composerDisabled?: boolean;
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
  renderText,
  renderStep,
  renderTurnFooter,
  onOpenNote,
  labels,
  showChats = false,
  modelLabel,
  attachments,
  onAttach,
  onRemoveAttachment,
  onDropFiles,
  disabledReason,
  composerDisabled,
  onSent,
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
          {...(renderText ? { renderText } : {})}
          {...(renderStep ? { renderStep } : {})}
          {...(renderTurnFooter ? { renderTurnFooter } : {})}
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
          onSend={(text, sent) => {
            session.send(text, sent);
            onSent?.();
          }}
          onStop={session.stop}
          running={session.running}
          {...(labels ? { labels } : {})}
          {...(attachments ? { attachments } : {})}
          {...(onAttach ? { onAttach } : {})}
          {...(onRemoveAttachment ? { onRemoveAttachment } : {})}
          {...(onDropFiles ? { onDropFiles } : {})}
          {...(disabledReason ? { disabledReason } : {})}
          {...(composerDisabled ? { disabled: true } : {})}
        />
      </div>
    </div>
  );
}
