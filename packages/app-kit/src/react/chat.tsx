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
  useMemo,
  useRef,
  useState,
} from 'react';
import type { WorkspacePassageReference } from '../port/knowledge.js';
import {
  type ChatAttachment,
  type ChatPart,
  type ChatSessionOptions,
  type ChatStep,
  type ChatStepField,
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
  /** Beside the count of steps, when some failed. */
  readonly stepsFailed: (count: number) => string;
  readonly chats: string;
  readonly newChat: string;
  readonly untitled: string;
  readonly remove: (title: string) => string;
  /** The name of the picker's list of conversations. */
  readonly pickChat: string;
  /** In the picker, while the next message starts a new conversation. */
  readonly unstarted: string;
  /** The picker's button that deletes the open conversation. */
  readonly deleteChat: string;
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
  /** How much it thought, beside `thought`. */
  readonly thoughtWords: (count: number) => string;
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
  stepsFailed: (count: number) => `${count.toLocaleString('en-US')} failed`,
  chats: 'Chats',
  newChat: 'New chat',
  untitled: 'Untitled chat',
  remove: (title: string) => `Delete ${title}`,
  pickChat: 'Conversation',
  unstarted: 'Not started yet',
  deleteChat: 'Delete',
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
  thoughtWords: (count: number) =>
    count === 1 ? '1 word' : `${count.toLocaleString('en-US')} words`,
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
  /** When a message was sent, as words. Defaults to the time, and the date unless it is today. */
  readonly formatTime?: (at: number) => string;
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
  formatTime = timeOfDay,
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
                <div className="gk-chat-question-head">
                  <span className="gk-chat-speaker">{words.you}</span>
                  {turn.askedAt !== undefined && Number.isFinite(turn.askedAt) && (
                    <time
                      className="gk-chat-time"
                      dateTime={new Date(turn.askedAt).toISOString()}
                      title={new Date(turn.askedAt).toLocaleString()}
                    >
                      {formatTime(turn.askedAt)}
                    </time>
                  )}
                </div>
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

/** The time a message was sent, with its date unless that is today, as this computer writes them. */
function timeOfDay(at: number): string {
  const when = new Date(at);
  const now = new Date();
  const time = when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (when.toDateString() === now.toDateString()) return time;
  const date = when.toLocaleDateString(
    undefined,
    when.getFullYear() === now.getFullYear()
      ? { month: 'short', day: 'numeric' }
      : { year: 'numeric', month: 'short', day: 'numeric' },
  );
  return `${date}, ${time}`;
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
  // Counted once the model has gone on, not at every word it adds.
  const count = useMemo(() => (live ? 0 : countWords(thoughts)), [live, thoughts]);
  if (!thoughts) return null;
  const latest =
    thoughts
      .split('\n')
      .filter((line) => line.trim())
      .at(-1) ?? '';
  return (
    <details className="gk-chat-thinking" data-live={live ? 'true' : undefined}>
      <summary className="gk-hint">
        <span className="gk-chat-thinking-label">{live ? words.thinking : words.thought}</span>{' '}
        {live ? (
          <span className="gk-chat-thinking-now">{latest}</span>
        ) : (
          <span className="gk-chat-thinking-size">{words.thoughtWords(count)}</span>
        )}
      </summary>
      <div className="gk-chat-thinking-text">{thoughts}</div>
    </details>
  );
}

let wordSegmenter: Intl.Segmenter | null | undefined;

/** Words in a text, in any language, as the browser tells them apart. */
function countWords(text: string): number {
  if (wordSegmenter === undefined) {
    wordSegmenter =
      typeof Intl.Segmenter === 'function'
        ? new Intl.Segmenter(undefined, { granularity: 'word' })
        : null;
  }
  if (!wordSegmenter) return text.split(/\s+/).filter(Boolean).length;
  let count = 0;
  for (const piece of wordSegmenter.segment(text)) if (piece.isWordLike) count += 1;
  return count;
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
  const failed = steps.filter((step) => stateOf(step) === 'error').length;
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
          {failed > 0 && (
            <>
              {' '}
              <span className="gk-chat-steps-failed">{words.stepsFailed(failed)}</span>
            </>
          )}
        </summary>
        <ol className="gk-chat-step-list">
          {steps.map((step, index) => (
            <li key={step.id ?? index} className="gk-chat-step" data-state={stateOf(step)}>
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

function stateOf(step: ChatStep): 'running' | 'done' | 'error' {
  return step.state ?? (step.isError ? 'error' : 'done');
}

/**
 * One call: a line that says what it did, why it failed when it did, and its
 * arguments when opened, as named values or else as the app's `detail`.
 */
function DefaultStep({ step, words }: { readonly step: ChatStep; readonly words: ChatLabels }) {
  const state = stateOf(step);
  const facts = [
    state === 'running' ? words.stepRunning : null,
    state === 'error' ? words.stepFailed : null,
    state !== 'running' && step.durationMs > 0 ? `${(step.durationMs / 1000).toFixed(1)} s` : null,
    step.resultCharacters === undefined ? null : words.stepCharacters(step.resultCharacters),
  ].filter(Boolean);
  const error = state === 'error' ? step.error?.trim() : undefined;
  const line = (
    <>
      <span className="gk-chat-step-line">
        <span className="gk-chat-step-summary">{step.summary ?? step.tool}</span>
        {facts.length > 0 && <span className="gk-chat-step-facts"> · {facts.join(' · ')}</span>}
      </span>
      {error && <span className="gk-chat-step-error">{error}</span>}
    </>
  );
  const fields = step.fields?.filter(hasValue) ?? [];
  if (fields.length === 0 && !step.detail) return <div className="gk-chat-step-head">{line}</div>;
  return (
    <details>
      <summary className="gk-chat-step-head">{line}</summary>
      {fields.length > 0 ? (
        <dl className="gk-chat-step-fields">
          {fields.map((field, index) => (
            <StepField key={`${field.label} ${index}`} field={field} />
          ))}
        </dl>
      ) : (
        <pre className="gk-chat-step-detail">{step.detail}</pre>
      )}
    </details>
  );
}

function hasValue(field: ChatStepField): boolean {
  return typeof field.value === 'string' ? field.value.trim() !== '' : field.value.length > 0;
}

function StepField({ field }: { readonly field: ChatStepField }) {
  const Value = field.code ? 'code' : 'span';
  return (
    <>
      <dt>{field.label}</dt>
      <dd data-code={field.code ? '' : undefined}>
        {typeof field.value === 'string' ? (
          <Value className="gk-chat-step-value">{field.value}</Value>
        ) : (
          <ul>
            {[...new Set(field.value)].map((item) => (
              <li key={item}>
                <Value className="gk-chat-step-value">{item}</Value>
              </li>
            ))}
          </ul>
        )}
      </dd>
    </>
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
  /** At the top of the composer's frame, on a tint of its own, such as a `ChatPicker`. */
  readonly header?: ReactNode;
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
  header,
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
      {header && <div className="gk-chat-composer-header">{header}</div>}
      <div className="gk-chat-composer-body">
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
            <button
              type="button"
              className="gk-chat-icon-button"
              aria-label={words.attach}
              title={words.attach}
              disabled={disabled}
              onClick={onAttach}
            >
              <PaperclipIcon />
            </button>
          )}
          {running ? (
            <button
              type="button"
              className="gk-chat-icon-button"
              aria-label={words.stop}
              title={words.stop}
              onClick={onStop}
            >
              <StopIcon />
            </button>
          ) : (
            <button
              type="submit"
              className="gk-chat-icon-button gk-chat-send"
              aria-label={words.send}
              title={words.send}
              disabled={disabled || !draft.trim()}
            >
              <SendIcon />
            </button>
          )}
        </div>
        {disabled && disabledReason && (
          <p id={reasonId} className="gk-hint">
            {disabledReason}
          </p>
        )}
      </div>
    </form>
  );
}

/** Icons for the composer's buttons, whose names the buttons carry. */
function ChatIcon({ children }: { readonly children: ReactNode }) {
  return (
    <svg
      className="gk-chat-icon"
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

function PaperclipIcon() {
  return (
    <ChatIcon>
      <path
        d="M17 8v8.5a5 5 0 0 1-10 0V6a3.5 3.5 0 0 1 7 0v9.5a1.5 1.5 0 0 1-3 0V8"
        strokeWidth="1.75"
        transform="rotate(45 12 12)"
      />
    </ChatIcon>
  );
}

function SendIcon() {
  return (
    <ChatIcon>
      <path d="M12 19V5M6 11l6-6 6 6" />
    </ChatIcon>
  );
}

function StopIcon() {
  return (
    <ChatIcon>
      <rect x="7" y="7" width="10" height="10" fill="currentColor" stroke="none" />
    </ChatIcon>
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

export interface ChatPickerProps<Chat extends ChatSummary = ChatSummary> {
  readonly chats: readonly Chat[];
  /** The open conversation, or null while the next message starts a new one. */
  readonly current: string | null;
  readonly onOpen: (id: string) => void;
  readonly onNew: () => void;
  /** Delete the open conversation. Without it there is no button to. */
  readonly onRemove?: (id: string) => void;
  /** A short fact after a conversation's title, such as how many messages it has. */
  readonly detail?: (chat: Chat) => string | null | undefined;
  readonly labels?: Partial<ChatLabels>;
}

/**
 * The person's conversations in one line, for a pane with no room for a list:
 * open one, start another, or delete the open one. It sits well just above
 * the composer, and is set apart from it by a faint tint.
 */
export function ChatPicker<Chat extends ChatSummary>({
  chats,
  current,
  onOpen,
  onNew,
  onRemove,
  detail,
  labels,
}: ChatPickerProps<Chat>) {
  const words = { ...DEFAULT_CHAT_LABELS, ...labels };
  const open = current !== null && chats.some(({ id }) => id === current) ? current : null;
  return (
    <div className="gk-chat-picker">
      <select
        className="gk-select gk-chat-picker-select"
        aria-label={words.pickChat}
        value={open ?? ''}
        onChange={(event) => {
          const id = event.target.value;
          if (id) onOpen(id);
          else onNew();
        }}
      >
        {open === null && <option value="">{words.unstarted}</option>}
        {chats.map((chat) => {
          const fact = detail?.(chat);
          return (
            <option key={chat.id} value={chat.id}>
              {`${chat.title || words.untitled}${fact ? ` (${fact})` : ''}`}
            </option>
          );
        })}
      </select>
      <button type="button" className="gk-button" onClick={onNew}>
        {words.newChat}
      </button>
      {open !== null && onRemove && (
        <button type="button" className="gk-button" onClick={() => onRemove(open)}>
          {words.deleteChat}
        </button>
      )}
    </div>
  );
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
