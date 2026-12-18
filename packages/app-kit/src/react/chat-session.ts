/**
 * A chat with the app's AI: the session behind `<Chat>`, for an app that
 * draws its own.
 *
 * Each message runs as a tool turn where the host and model can (the model
 * reads the person's catalogs, and calls the app's tools), and as a plain chat
 * otherwise. Conversations persist through a {@link ChatStore} the app
 * supplies; the default keeps them in memory.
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
  readonly durationMs: number;
}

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

export interface ChatSessionOptions {
  /** The system prompt. Keep it the same from turn to turn: it opens every prompt. */
  readonly instructions: string;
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
}

export interface ChatSessionState {
  readonly conversation: ChatConversation;
  readonly chats: readonly ChatSummary[];
  readonly running: boolean;
  readonly generation: GenerationState | null;
  send(question: string): void;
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
  if (!host)
    throw new Error('useChatSession needs a host: pass one, or render inside <AiProvider>.');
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
  useEffect(() => () => cancelRef.current?.(), []);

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
      cancelRef.current = null;
      setGeneration(null);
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

  const send = useCallback(
    (raw: string) => {
      const question = raw.trim().slice(0, AI_TURN_LIMITS.inputCharacters);
      if (!question || cancelRef.current) return;
      const settings = optionsRef.current;
      const current = live.current;
      const turnId = newId();
      const turn: ChatTurn = {
        id: turnId,
        question,
        answer: '',
        status: 'answering',
        error: null,
        knowledge: null,
        steps: [],
        truncated: false,
      };
      const started = Date.now();
      setGeneration({ progress: null, startedAt: started, lastActivityAt: started });
      update(() => ({
        ...current,
        title: current.title || titleFor(question),
        turns: [...current.turns, turn],
      }));
      const touch = (progress?: GenerationState['progress']) =>
        setGeneration((state) =>
          state
            ? {
                progress: progress === undefined ? state.progress : progress,
                startedAt: state.startedAt,
                lastActivityAt: Date.now(),
              }
            : state,
        );
      const addText = (text: string) => {
        touch();
        patchTurn(current.id, turnId, (entry) => ({ ...entry, answer: entry.answer + text }));
      };
      let stopped = false;
      let cancelRemote: () => void = () => undefined;
      cancelRef.current = () => {
        stopped = true;
        cancelRemote();
      };

      const turnsAllowed =
        host.runTurn !== undefined &&
        (settings.tools?.length ?? 0) + (settings.knowledge === false ? 0 : 1) > 0;

      const runPlain = () => {
        if (!host.chat) {
          void finish(
            current.id,
            turnId,
            { status: 'error', error: 'This app cannot chat right now.' },
            [],
          );
          return;
        }
        const instructions = [settings.instructions, settings.context?.()]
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
        const handle = host.chat(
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
        const knowledge = settings.knowledge !== false ? host.knowledge : undefined;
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
        const handle = host.runTurn?.(
          {
            ...(settings.model ? { model: settings.model } : {}),
            instructions: settings.instructions,
            history: current.transcript,
            input: question,
            ...(context ? { context } : {}),
            tools: [...tools.map((tool) => tool.definition), ...(runner?.tools ?? [])],
            conversationId: current.id,
          },
          {
            onEvent(event) {
              if (event.kind === 'delta') addText(event.text);
              else if (event.kind === 'progress') touch(event.progress);
              else if (event.kind === 'tool-finished') {
                touch();
                patchTurn(current.id, turnId, (entry) => ({
                  ...entry,
                  steps: [
                    ...entry.steps,
                    { tool: event.name, isError: event.isError, durationMs: event.durationMs },
                  ],
                }));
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
    [host, finish, patchTurn, update],
  );

  const stop = useCallback(() => cancelRef.current?.(), []);
  const newChat = useCallback(() => {
    cancelRef.current?.();
    update(emptyConversation);
  }, [update]);
  const open = useCallback(
    async (id: string) => {
      const loaded = await store.load(id);
      if (!loaded) return;
      cancelRef.current?.();
      update(() => loaded);
    },
    [store, update],
  );
  const remove = useCallback(
    async (id: string) => {
      await store.remove(id);
      if (live.current.id === id) update(emptyConversation);
      await refreshChats();
    },
    [store, refreshChats, update],
  );

  return useMemo(
    () => ({ conversation, chats, running, generation, send, stop, newChat, open, remove }),
    [conversation, chats, running, generation, send, stop, newChat, open, remove],
  );
}
