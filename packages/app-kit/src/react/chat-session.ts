/**
 * A chat with the app's AI: the session behind `<Chat>`, for an app that
 * draws its own.
 *
 * Each message runs as a tool turn where the host and model can (the model
 * reads the person's catalogs, and calls the app's tools), and as a plain chat
 * otherwise. Conversations persist through a {@link ChatStore} the app
 * supplies; the default keeps them in memory.
 *
 * An app that runs its turns elsewhere, such as in its own process where its
 * tools are, passes a {@link ChatRunner} instead of a host. The session then
 * sends only what the person wrote, and shows what the runner reports.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AI_TURN_LIMITS,
  type AiChatMessage,
  type AiTurnMessage,
  type AiTurnTool,
  type AiTurnToolCall,
  type AiTurnToolResult,
} from '../port/chat.js';
import {
  type AiChatEvidence,
  type AiChatKnowledge,
  type AiKnowledgeArticle,
  WORKSPACE_KNOWLEDGE_CATALOG_ID,
  WORKSPACE_KNOWLEDGE_NAME,
} from '../port/knowledge.js';
import {
  type ReferenceSources,
  articleListBlock,
  createReferenceRunner,
  knowledgeOf,
  referencePassagesBlock,
} from '../port/references.js';
import type { AiHost } from '../port/types.js';
import { useAiKit } from './context.js';
import type { GenerationState } from './generation.js';

/** One of the app's tools, offered to the model on every turn. */
export interface ChatTool {
  readonly definition: AiTurnTool;
  /** Run one call. A rejection reaches the model as a failed call. */
  run(args: Readonly<Record<string, unknown>>, call: AiTurnToolCall): Promise<AiTurnToolResult>;
}

/** One tool the model used in a turn, for the activity a person sees. */
export interface ChatStep {
  readonly tool: string;
  readonly isError: boolean;
  /** Zero while it runs. */
  readonly durationMs: number;
  /** Tells steps apart, so that a step reported again replaces itself. */
  readonly id?: string;
  /** Default `done`, or `error` when `isError`. */
  readonly state?: 'running' | 'done' | 'error';
  /** What it did, in a line, such as "Read src/app.ts from line 1". */
  readonly summary?: string;
  /**
   * What kind of call it was, in a word or two and without its arguments, such
   * as "Searched". A turn's count of steps lists these. Defaults to the tool's
   * name, written as words.
   */
  readonly label?: string;
  /** More about it, shown when the step is opened, such as its arguments. */
  readonly detail?: string;
  /**
   * Its arguments as named values, shown in place of `detail` when the step is
   * opened, such as a note and the files it is about.
   */
  readonly fields?: readonly ChatStepField[];
  /** Why it failed, in words for a person. Shown under the step's line. */
  readonly error?: string;
  /** Characters of result the model got. */
  readonly resultCharacters?: number;
}

/** One argument of a tool call, as the app names it. */
export interface ChatStepField {
  readonly label: string;
  /** Text, or a list such as of paths. */
  readonly value: string | readonly string[];
  /** Draw it as code, such as a path or a pattern. Default: as words. */
  readonly code?: boolean;
}

/** Something sent with a message, such as a file. The app says what it is; the kit only shows it. */
export interface ChatAttachment {
  readonly id: string;
  readonly name: string;
  /** A short fact, such as its size. */
  readonly detail?: string;
  /** What the person should know about it, such as that it holds a secret. */
  readonly warning?: string;
}

/**
 * A piece of an answer, in the order it came. A model may think, say what it
 * will do, call tools, and say more, several times in one answer.
 */
export type ChatPart =
  /** What the model said. */
  | { readonly kind: 'text'; readonly text: string }
  /** What the model thought before it went on. Not part of the answer. */
  | { readonly kind: 'reasoning'; readonly text: string }
  /** Tools called one after another, by the `id` of each step. */
  | { readonly kind: 'steps'; readonly stepIds: readonly string[] };

export interface ChatTurn {
  readonly id: string;
  readonly question: string;
  readonly answer: string;
  readonly status: 'answering' | 'done' | 'stopped' | 'error';
  readonly error: string | null;
  readonly knowledge: AiChatKnowledge | null;
  readonly steps: readonly ChatStep[];
  /** The answer stopped at the model's output limit. */
  readonly truncated: boolean;
  /** Sent with the question. */
  readonly attachments?: readonly ChatAttachment[];
  /** The question was longer than a message may be, so only its beginning was sent. */
  readonly inputCut?: boolean;
  /** When the person sent it, in milliseconds since 1970. */
  readonly askedAt?: number;
  /** Whatever a runner adds. The kit only hands it back to the app's slots. */
  readonly data?: unknown;
  /**
   * The answer as it came: thinking, text and tools, in order. Without it the
   * steps are drawn first and the answer whole.
   */
  readonly parts?: readonly ChatPart[];
}

export interface ChatConversation {
  readonly id: string;
  readonly title: string;
  readonly turns: readonly ChatTurn[];
  /** What the host returned, sent back next turn unchanged so it can reuse its prompt cache. */
  readonly transcript: readonly AiTurnMessage[];
  readonly updatedAt: number;
}

export interface ChatSummary {
  readonly id: string;
  readonly title: string;
  readonly updatedAt: number;
}

/** Where conversations live: the app's files, its database, or memory. */
export interface ChatStore {
  list(): Promise<readonly ChatSummary[]>;
  load(id: string): Promise<ChatConversation | null>;
  save(conversation: ChatConversation): Promise<void>;
  remove(id: string): Promise<void>;
}

/** Conversations kept for as long as the page lives. */
export function createMemoryChatStore(): ChatStore {
  const conversations = new Map<string, ChatConversation>();
  return {
    async list() {
      return [...conversations.values()]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map(({ id, title, updatedAt }) => ({ id, title, updatedAt }));
    },
    async load(id) {
      return conversations.get(id) ?? null;
    },
    async save(conversation) {
      conversations.set(conversation.id, conversation);
    },
    async remove(id) {
      conversations.delete(id);
    },
  };
}

/** What happens while a runner's turn runs. */
export type ChatRunEvent =
  /** More of the answer. */
  | { readonly kind: 'delta'; readonly text: string }
  /** The whole answer so far, such as when a running turn is joined, and its parts if known. */
  | { readonly kind: 'answer'; readonly text: string; readonly parts?: readonly ChatPart[] }
  /** More of what the model thinks. Not part of the answer. */
  | { readonly kind: 'reasoning'; readonly text: string }
  | { readonly kind: 'progress'; readonly progress: GenerationState['progress'] }
  /** A step started or changed. One with the `id` of an earlier step replaces it. */
  | { readonly kind: 'step'; readonly step: ChatStep }
  | { readonly kind: 'data'; readonly data: unknown };

export interface ChatRunRequest {
  readonly conversationId: string;
  /** What the person wrote. */
  readonly text: string;
  readonly attachments: readonly ChatAttachment[];
}

/** How a runner's turn ended. What is given replaces what its events said. */
export interface ChatRunOutcome {
  readonly status: 'done' | 'stopped' | 'error';
  readonly error?: string | null;
  readonly truncated?: boolean;
  readonly answer?: string;
  readonly steps?: readonly ChatStep[];
  readonly data?: unknown;
  readonly parts?: readonly ChatPart[];
}

/** A turn a runner started or joined. */
export interface ChatRun {
  readonly done: Promise<ChatRunOutcome>;
  /** Stop the turn. */
  cancel(): void;
  /** Stop listening, and leave the turn running, as when the person opens another conversation. */
  detach?(): void;
}

/**
 * Runs turns outside the page, such as in the app's own process. It keeps the
 * conversation's history and runs the tools; the page sends only what the
 * person wrote, and shows what comes back.
 */
export interface ChatRunner {
  start(request: ChatRunRequest, onEvent: (event: ChatRunEvent) => void): ChatRun;
  /**
   * Pick up a conversation's turn that is still running, such as after the
   * page reloaded. The turn is the conversation's last. Null when none runs.
   */
  join?(conversationId: string, onEvent: (event: ChatRunEvent) => void): ChatRun | null;
}

export interface ChatSessionOptions {
  /** The system prompt. Keep it the same from turn to turn: it opens every prompt. Needed without a runner. */
  readonly instructions?: string;
  readonly tools?: readonly ChatTool[];
  /** Facts for this turn only, such as today's date or what is open. */
  readonly context?: () => string | undefined;
  /** Search the person's catalogs for each message and let the model read articles. Default true. */
  readonly knowledge?: boolean;
  readonly store?: ChatStore;
  /** A model id; otherwise the person's choice. */
  readonly model?: string;
  /** The purpose a plain chat names, when tool turns are not available. Default `chat`. */
  readonly purpose?: string;
  /** Defaults to the host from `<AiProvider>`. */
  readonly host?: AiHost;
  /** How the app's own documents are named among sources. */
  readonly workspaceName?: string;
  /** Runs turns outside the page. Then no host is needed, and the options above for one are not used. */
  readonly runner?: ChatRunner;
}

export interface ChatSessionState {
  readonly conversation: ChatConversation;
  readonly chats: readonly ChatSummary[];
  readonly running: boolean;
  readonly generation: GenerationState | null;
  send(question: string, attachments?: readonly ChatAttachment[]): void;
  stop(): void;
  newChat(): void;
  open(id: string): Promise<void>;
  remove(id: string): Promise<void>;
}

const TITLE_CHARACTERS = 60;
/** Most of a turn's context catalog passages may take, leaving room for the rest. */
const REFERENCE_CHARACTERS = 16_000;

let counter = 0;
function newId(): string {
  counter = (counter + 1) % 1_000_000;
  return `chat-${Date.now().toString(36)}-${counter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function emptyConversation(): ChatConversation {
  return { id: newId(), title: '', turns: [], transcript: [], updatedAt: Date.now() };
}

/**
 * The latest part of a transcript that a turn accepts: at most as many
 * entries and characters as the port allows, starting with a person's
 * message, so that no tool result is left without its call.
 */
export function fitHistory(transcript: readonly AiTurnMessage[]): readonly AiTurnMessage[] {
  let start = transcript.length;
  let characters = 0;
  while (start > 0 && transcript.length - start < AI_TURN_LIMITS.historyEntries) {
    const entry = transcript[start - 1] as AiTurnMessage;
    characters += JSON.stringify(entry).length;
    if (characters > AI_TURN_LIMITS.historyCharacters) break;
    start -= 1;
  }
  if (start === 0) return transcript;
  while (start < transcript.length && transcript[start]?.role !== 'user') start += 1;
  return transcript.slice(start);
}

/** The steps with one more, or with one reported again in its place. */
function withStep(steps: readonly ChatStep[], step: ChatStep): readonly ChatStep[] {
  const at = step.id === undefined ? -1 : steps.findIndex((entry) => entry.id === step.id);
  return at === -1 ? [...steps, step] : steps.map((entry, index) => (index === at ? step : entry));
}

/**
 * The turn with more text or thinking. A part starts only with something to
 * show, so the break the engine puts between tool rounds starts none.
 */
function withWords(turn: ChatTurn, kind: 'text' | 'reasoning', text: string): ChatTurn {
  const answer = kind === 'text' ? turn.answer + text : turn.answer;
  const parts = turn.parts ?? [];
  const last = parts.at(-1);
  if (last?.kind === kind) {
    return { ...turn, answer, parts: [...parts.slice(0, -1), { kind, text: last.text + text }] };
  }
  const start = text.replace(/^\s+/, '');
  return start
    ? { ...turn, answer, parts: [...parts, { kind, text: start }] }
    : { ...turn, answer };
}

/** The turn with a step started or changed. One without an id gets one, by its place. */
function withStepPart(turn: ChatTurn, reported: ChatStep): ChatTurn {
  const step = reported.id ? reported : { ...reported, id: `step-${turn.steps.length + 1}` };
  const id = step.id as string;
  const steps = withStep(turn.steps, step);
  const parts = turn.parts ?? [];
  if (parts.some((part) => part.kind === 'steps' && part.stepIds.includes(id))) {
    return { ...turn, steps };
  }
  const last = parts.at(-1);
  return {
    ...turn,
    steps,
    parts:
      last?.kind === 'steps'
        ? [...parts.slice(0, -1), { kind: 'steps', stepIds: [...last.stepIds, id] }]
        : [...parts, { kind: 'steps', stepIds: [id] }],
  };
}

/**
 * How a runner's turn ended, over the turn as its events built it. An answer
 * that says something else than the text parts replaces them, after the
 * thoughts and the tools.
 */
function outcomePatch(outcome: ChatRunOutcome, turn: ChatTurn | undefined): Partial<ChatTurn> {
  const parts =
    outcome.parts ??
    (outcome.answer !== undefined && turn?.parts
      ? withAnswer(turn.parts, outcome.answer)
      : undefined);
  return {
    ...(parts === undefined ? {} : { parts }),
    status: outcome.status,
    error: outcome.error ?? null,
    truncated: outcome.truncated ?? false,
    ...(outcome.answer === undefined ? {} : { answer: outcome.answer }),
    ...(outcome.steps === undefined ? {} : { steps: outcome.steps }),
    ...('data' in outcome ? { data: outcome.data } : {}),
  };
}

function withAnswer(parts: readonly ChatPart[], answer: string): readonly ChatPart[] {
  const bare = (text: string) => text.replace(/\s+/g, '');
  const said = parts.flatMap((part) => (part.kind === 'text' ? [part.text] : [])).join('');
  if (bare(said) === bare(answer)) return parts;
  const rest = parts.filter((part) => part.kind !== 'text');
  return answer.trim() ? [...rest, { kind: 'text', text: answer.trim() }] : rest;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function titleFor(question: string): string {
  const line = question.trim().split('\n')[0] ?? '';
  return line.length > TITLE_CHARACTERS ? `${line.slice(0, TITLE_CHARACTERS - 1)}…` : line;
}

/** Numbers what one turn shows the model, as its citations name it. */
function createSources(): ReferenceSources & { evidence(): AiChatEvidence[] } {
  const keys = new Map<string, number>();
  const evidence: AiChatEvidence[] = [];
  return {
    reference(passage, characters = 4_000) {
      const key = `${passage.catalogId}:${passage.uri ?? passage.title}:${passage.text.slice(0, 200)}`;
      const known = keys.get(key);
      if (known !== undefined) return known;
      evidence.push({
        title: passage.title,
        catalogId: passage.catalogId,
        text: passage.text.slice(0, Math.min(characters, 12_000)),
        ...(passage.uri ? { uri: passage.uri } : {}),
      });
      keys.set(key, evidence.length);
      return evidence.length;
    },
    evidence: () => [...evidence],
  };
}

function useOptionalHost(): AiHost | null {
  try {
    return useAiKit().host;
  } catch {
    return null;
  }
}

/** The state and actions of one chat with the app's AI. */
export function useChatSession(options: ChatSessionOptions): ChatSessionState {
  const contextHost = useOptionalHost();
  const host = options.host ?? contextHost;
  if (!host && !options.runner)
    throw new Error(
      'useChatSession needs a host or a runner: pass one, or render inside <AiProvider>.',
    );
  const [fallbackStore] = useState(createMemoryChatStore);
  const store = options.store ?? fallbackStore;
  const [conversation, setConversation] = useState<ChatConversation>(emptyConversation);
  const [chats, setChats] = useState<readonly ChatSummary[]>([]);
  const [generation, setGeneration] = useState<GenerationState | null>(null);
  const running = generation !== null;
  /** The conversation as it is now; state mirrors it for rendering. */
  const live = useRef(conversation);
  const update = useCallback((change: (current: ChatConversation) => ChatConversation) => {
    live.current = change(live.current);
    setConversation(live.current);
  }, []);
  const cancelRef = useRef<(() => void) | null>(null);
  /** Leaves a runner's turn running when the person opens another conversation. */
  const detachRef = useRef<(() => void) | null>(null);
  /** The turn this session runs or follows now. Only its end clears the running state. */
  const activeTurn = useRef<string | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const refreshChats = useCallback(async () => {
    try {
      setChats(await store.list());
    } catch {
      // A list that cannot be read is an empty one; the conversation goes on.
    }
  }, [store]);
  useEffect(() => {
    void refreshChats();
  }, [refreshChats]);
  useEffect(
    () => () => {
      // A runner's turn goes on without the page; a turn in the page cannot.
      if (detachRef.current) detachRef.current();
      else cancelRef.current?.();
    },
    [],
  );

  const patchTurn = useCallback(
    (conversationId: string, id: string, patch: (turn: ChatTurn) => ChatTurn) => {
      // A turn of a conversation the person has left updates nothing on screen.
      if (live.current.id !== conversationId) return;
      update((current) => ({
        ...current,
        turns: current.turns.map((turn) => (turn.id === id ? patch(turn) : turn)),
      }));
    },
    [update],
  );

  const finish = useCallback(
    async (
      conversationId: string,
      turnId: string,
      patch: Partial<ChatTurn>,
      append: readonly AiTurnMessage[],
    ) => {
      if (activeTurn.current === turnId) {
        activeTurn.current = null;
        cancelRef.current = null;
        detachRef.current = null;
        setGeneration(null);
      }
      if (live.current.id !== conversationId) return;
      update((current) => ({
        ...current,
        turns: current.turns.map((turn) => (turn.id === turnId ? { ...turn, ...patch } : turn)),
        transcript: [...current.transcript, ...append],
        updatedAt: Date.now(),
      }));
      try {
        await store.save(live.current);
      } catch {
        // Unsaved is not lost: the conversation is still on screen.
      }
      await refreshChats();
    },
    [store, refreshChats, update],
  );

  const touch = useCallback(
    (progress?: GenerationState['progress']) =>
      setGeneration((state) =>
        state
          ? {
              progress: progress === undefined ? state.progress : progress,
              startedAt: state.startedAt,
              lastActivityAt: Date.now(),
            }
          : state,
      ),
    [],
  );

  /** Show a runner's turn, started here or joined, until it ends. */
  const follow = useCallback(
    (
      conversationId: string,
      turnId: string,
      start: (onEvent: (event: ChatRunEvent) => void) => ChatRun | null,
    ) => {
      const patch = (change: (turn: ChatTurn) => ChatTurn) =>
        patchTurn(conversationId, turnId, change);
      const run = start((event) => {
        if (activeTurn.current !== turnId) return;
        if (event.kind === 'progress') return touch(event.progress);
        touch();
        if (event.kind === 'delta') patch((entry) => withWords(entry, 'text', event.text));
        else if (event.kind === 'reasoning') {
          patch((entry) => withWords(entry, 'reasoning', event.text));
        } else if (event.kind === 'answer') {
          patch((entry) => ({
            ...entry,
            answer: event.text,
            parts: event.parts ?? (event.text ? [{ kind: 'text', text: event.text }] : []),
          }));
        } else if (event.kind === 'step') patch((entry) => withStepPart(entry, event.step));
        else if (event.kind === 'data') patch((entry) => ({ ...entry, data: event.data }));
      });
      if (!run) return false;
      let stopped = false;
      cancelRef.current = () => {
        stopped = true;
        run.cancel();
      };
      detachRef.current = () => run.detach?.();
      void run.done.then(
        (outcome) =>
          finish(
            conversationId,
            turnId,
            outcomePatch(
              outcome,
              live.current.turns.find((entry) => entry.id === turnId),
            ),
            [],
          ),
        (error: unknown) =>
          finish(
            conversationId,
            turnId,
            { status: stopped ? 'stopped' : 'error', error: stopped ? null : messageOf(error) },
            [],
          ),
      );
      return true;
    },
    [finish, patchTurn, touch],
  );

  /** Stop showing the turn that runs now. A runner's turn goes on; one in the page stops. */
  const leave = useCallback(() => {
    if (detachRef.current) {
      detachRef.current();
      activeTurn.current = null;
      cancelRef.current = null;
      detachRef.current = null;
      setGeneration(null);
    } else cancelRef.current?.();
  }, []);

  const send = useCallback(
    (raw: string, attachments: readonly ChatAttachment[] = []) => {
      const trimmed = raw.trim();
      const question = trimmed.slice(0, AI_TURN_LIMITS.inputCharacters);
      if (!question || cancelRef.current) return;
      const settings = optionsRef.current;
      const current = live.current;
      const turnId = newId();
      const started = Date.now();
      const turn: ChatTurn = {
        id: turnId,
        askedAt: started,
        question,
        answer: '',
        status: 'answering',
        error: null,
        knowledge: null,
        steps: [],
        truncated: false,
        ...(attachments.length > 0 ? { attachments } : {}),
        ...(trimmed.length > question.length ? { inputCut: true } : {}),
      };
      activeTurn.current = turnId;
      setGeneration({ progress: null, startedAt: started, lastActivityAt: started });
      update(() => ({
        ...current,
        title: current.title || titleFor(question),
        turns: [...current.turns, turn],
      }));

      const { runner } = settings;
      if (runner) {
        follow(current.id, turnId, (onEvent) =>
          runner.start({ conversationId: current.id, text: question, attachments }, onEvent),
        );
        return;
      }
      // Without a runner there is a host: the hook refused to start otherwise.
      const ai = host as AiHost;
      const addText = (text: string, kind: 'text' | 'reasoning' = 'text') => {
        touch();
        patchTurn(current.id, turnId, (entry) => withWords(entry, kind, text));
      };
      let stopped = false;
      let cancelRemote: () => void = () => undefined;
      cancelRef.current = () => {
        stopped = true;
        cancelRemote();
      };

      const turnsAllowed =
        ai.runTurn !== undefined &&
        (settings.tools?.length ?? 0) + (settings.knowledge === false ? 0 : 1) > 0;

      const runPlain = () => {
        if (!ai.chat) {
          void finish(
            current.id,
            turnId,
            { status: 'error', error: 'This app cannot chat right now.' },
            [],
          );
          return;
        }
        const instructions = [settings.instructions ?? '', settings.context?.()]
          .filter(Boolean)
          .join('\n\n');
        const messages: AiChatMessage[] = [
          ...(instructions ? [{ role: 'system' as const, content: instructions }] : []),
          ...current.turns.flatMap((earlier) =>
            earlier.answer
              ? [
                  { role: 'user' as const, content: earlier.question },
                  { role: 'assistant' as const, content: earlier.answer },
                ]
              : [],
          ),
          { role: 'user', content: question },
        ];
        const knowledge = settings.knowledge !== false;
        const handle = ai.chat(
          {
            messages: messages.slice(-64),
            purpose: settings.purpose ?? 'chat',
            ...(settings.model ? { model: settings.model } : {}),
            ...(knowledge
              ? { knowledgeQuery: question, knowledgeCitations: true }
              : { searchKnowledge: false }),
          },
          (event) => {
            if (event.kind === 'delta') addText(event.text);
            else if (event.kind === 'progress') touch(event.progress);
            else if (event.kind === 'knowledge') {
              patchTurn(current.id, turnId, (entry) => ({ ...entry, knowledge: event.knowledge }));
            }
          },
        );
        cancelRemote = () => handle.cancel();
        void handle.done.then((result) =>
          finish(
            current.id,
            turnId,
            result.ok
              ? {
                  status: result.value.finishReason === 'cancelled' ? 'stopped' : 'done',
                  truncated: result.value.finishReason === 'length',
                }
              : {
                  status: stopped ? 'stopped' : 'error',
                  error: stopped ? null : result.error.message,
                },
            [],
          ),
        );
      };

      const runTools = async () => {
        const knowledge = settings.knowledge !== false ? ai.knowledge : undefined;
        const names = new Map([
          [WORKSPACE_KNOWLEDGE_CATALOG_ID, settings.workspaceName ?? WORKSPACE_KNOWLEDGE_NAME],
        ]);
        // A turn's request names no knowledge query: find the passages first.
        const [found, listed] = await Promise.all([
          knowledge?.find ? knowledge.find(question).catch(() => null) : null,
          knowledge?.search && knowledge.read ? knowledge.search(question).catch(() => null) : null,
        ]);
        if (stopped) {
          void finish(current.id, turnId, { status: 'stopped' }, []);
          return;
        }
        const references = found?.ok ? found.value : null;
        const articles: readonly AiKnowledgeArticle[] | null = listed?.ok ? listed.value : null;
        const offered = references?.outcome === 'used' ? references : null;
        for (const source of offered?.sources ?? []) names.set(source.catalogId, source.name);
        for (const article of articles ?? []) {
          if (!names.has(article.catalogId)) names.set(article.catalogId, article.catalogName);
        }
        const sources = createSources();
        const runner =
          knowledge?.search && knowledge.read && articles
            ? createReferenceRunner(
                {
                  articles,
                  search: async (query) => {
                    const answer = await knowledge.search?.(query);
                    return answer?.ok ? answer.value : null;
                  },
                  read: async (request) => {
                    const answer = await knowledge.read?.(request);
                    return answer?.ok ? answer.value : null;
                  },
                },
                { sources, onStep: () => undefined },
              )
            : null;
        const base = settings.context?.() ?? '';
        const passages = referencePassagesBlock(
          offered?.evidence ?? [],
          sources,
          names,
          Math.min(REFERENCE_CHARACTERS, AI_TURN_LIMITS.contextCharacters - base.length - 2),
        );
        const list = articleListBlock(
          articles ?? [],
          AI_TURN_LIMITS.contextCharacters - base.length - passages.length - 4,
        );
        const context = [base, passages, list].filter(Boolean).join('\n\n');
        const tools = settings.tools ?? [];
        const handle = ai.runTurn?.(
          {
            ...(settings.model ? { model: settings.model } : {}),
            instructions: settings.instructions ?? '',
            history: fitHistory(current.transcript),
            input: question,
            ...(context ? { context } : {}),
            tools: [...tools.map((tool) => tool.definition), ...(runner?.tools ?? [])],
            conversationId: current.id,
          },
          {
            onEvent(event) {
              if (event.kind === 'delta') addText(event.text);
              else if (event.kind === 'reasoning') addText(event.text, 'reasoning');
              else if (event.kind === 'progress') touch(event.progress);
              else if (event.kind === 'tool-finished') {
                touch();
                const step: ChatStep = {
                  id: event.callId,
                  tool: event.name,
                  isError: event.isError,
                  durationMs: event.durationMs,
                };
                patchTurn(current.id, turnId, (entry) => withStepPart(entry, step));
              }
            },
            async onToolCall(call) {
              if (runner?.handles(call.name)) return runner.run(call);
              const tool = tools.find((entry) => entry.definition.name === call.name);
              if (!tool) return { text: `There is no tool named ${call.name}.`, isError: true };
              return tool.run(call.arguments, call);
            },
          },
        );
        if (!handle) return runPlain();
        cancelRemote = () => handle.cancel();
        const result = await handle.done;
        const shown =
          knowledgeOf(sources.evidence(), names) ??
          (references && references.outcome !== 'used' ? references : null);
        if (result.ok) {
          void finish(
            current.id,
            turnId,
            {
              status: result.value.finishReason === 'cancelled' ? 'stopped' : 'done',
              truncated: result.value.finishReason === 'length',
              knowledge: shown,
            },
            result.value.append,
          );
        } else {
          void finish(
            current.id,
            turnId,
            {
              status: stopped ? 'stopped' : 'error',
              error: stopped ? null : result.error.message,
              knowledge: shown,
            },
            [],
          );
        }
      };

      if (turnsAllowed) void runTools();
      else runPlain();
    },
    [host, finish, follow, patchTurn, touch, update],
  );

  const stop = useCallback(() => cancelRef.current?.(), []);
  const newChat = useCallback(() => {
    leave();
    update(emptyConversation);
  }, [leave, update]);
  const open = useCallback(
    async (id: string) => {
      const loaded = await store.load(id);
      if (!loaded) return;
      leave();
      update(() => loaded);
      // A turn that still runs elsewhere is followed from where it is.
      const last = loaded.turns.at(-1);
      const { runner } = optionsRef.current;
      if (last?.status !== 'answering' || !runner?.join) return;
      const started = Date.now();
      activeTurn.current = last.id;
      setGeneration({ progress: null, startedAt: started, lastActivityAt: started });
      const joined = follow(
        loaded.id,
        last.id,
        (onEvent) => runner.join?.(loaded.id, onEvent) ?? null,
      );
      if (!joined) {
        activeTurn.current = null;
        setGeneration(null);
      }
    },
    [store, update, leave, follow],
  );
  const remove = useCallback(
    async (id: string) => {
      await store.remove(id);
      if (live.current.id === id) {
        leave();
        update(emptyConversation);
      }
      await refreshChats();
    },
    [store, refreshChats, update, leave],
  );

  return useMemo(
    () => ({ conversation, chats, running, generation, send, stop, newChat, open, remove }),
    [conversation, chats, running, generation, send, stop, newChat, open, remove],
  );
}
