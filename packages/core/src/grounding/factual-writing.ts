/**
 * Factual writing: which gezels write under the citation rule, which tools
 * count as evidence, which ones put text into a person's document, and the
 * standing prompt text.
 *
 * Factual mode follows the gezel's role, not the model: a writer, researcher
 * or reviewer states facts for a living, whatever runs them. A gezel can
 * override it either way (`factualWriting` in gezel.md), and any session
 * that can write into a person's document is factual regardless of role,
 * because that is where an invented date does the most harm and is the
 * least likely to be checked.
 */
import { resolveRoleId } from '../roles/registry.js';

/** Tools that put model text into a document the person is editing. */
export const DOCUMENT_WRITE_TOOLS: ReadonlySet<string> = new Set([
  'doc_insert_text',
  'doc_replace_selection',
  'slide_insert',
]);

/**
 * Tools that save a file. A prose file (`isProseFile`) is held to the same
 * rule as a document insert: a writer that answers "write a paragraph about
 * Martha's children" by saving one from memory is the case this exists for.
 */
export const PROSE_FILE_WRITE_TOOLS: ReadonlySet<string> = new Set([
  'write_file',
  'write_artifact',
  'write_document',
]);

/**
 * Tools that change part of a saved file. What they put in is held to the
 * same rule; what they replace is not, since the file already said it.
 */
export const PROSE_FILE_EDIT_TOOLS: ReadonlySet<string> = new Set([
  'replace_in_file',
  'replace_in_artifact',
]);

const PROSE_FILE = /\.(?:md|markdown|mdx|txt|text|rst|adoc)$/i;

/** True for a path whose content is prose a person reads, not code or data. */
export function isProseFile(path: string | undefined): boolean {
  return typeof path === 'string' && PROSE_FILE.test(path.trim());
}

/**
 * Tools whose successful result is evidence the model may cite: retrieval,
 * reading, and the person's own open document.
 *
 * The batch readers belong here as much as their single-file twins. Leaving
 * `read_files` out made a writer that read all five source memos in one call
 * hold "no source evidence", get sent to `search` for text it already had,
 * and turned a 3-minute synthesis into a 20-minute one (2026-10-06).
 */
export const EVIDENCE_TOOLS: ReadonlySet<string> = new Set([
  'search',
  'search_documents',
  'search_docs',
  'search_memory',
  'read_document',
  'read_doc_as_markdown',
  'read_file',
  'read_files',
  'read_artifact',
  'read_artifacts',
  'fetch_url',
  'web_search',
  'wikipedia_search',
  'wikipedia_read',
  'office_read_selection',
  'doc_read_selection',
  'doc_read',
  'doc_search',
  'slide_read',
  'sheet_read_selection',
  'sheet_read_range',
  'sheet_describe_table',
  // A table query's result is what a calculated number is checked against.
  // Left out, a sum the engine computed read as "not found in any source"
  // while a sum the model added up by hand from read_file was never checked
  // at all (2026-11-09).
  'query_table',
  'describe_table',
  // Same reason. The ledger decides which of these results count: a value the
  // model typed into its own code is not evidence for that value.
  'calculate',
  'run_sql',
]);

/** Evidence tools that run what the model wrote, so the result can hold its own words. */
export const CALCULATION_TOOLS: ReadonlySet<string> = new Set(['calculate', 'run_sql']);

const LOOKUP_VERBS = new Set([
  'search',
  'read',
  'get',
  'fetch',
  'lookup',
  'query',
  'find',
  'browse',
  'retrieve',
  'scrape',
  'extract',
  'list',
]);
const CHANGE_VERBS = new Set([
  'write',
  'create',
  'update',
  'delete',
  'remove',
  'set',
  'save',
  'send',
  'post',
  'put',
  'insert',
  'replace',
  'append',
  'upload',
  'edit',
  'apply',
]);

/**
 * Whether a successful result is evidence the model may cite.
 *
 * Gezel's own tools count only from {@link EVIDENCE_TOOLS}: its notes and
 * drafts are the model's own words, and reading them back must not ground
 * them. A third-party server names its lookups however it likes, so there a
 * tool whose name reads as a lookup counts too. An eval's Wikipedia server
 * named its tools `search_wikipedia` and `read_wikipedia_sources`, and every
 * sentence built from them was refused as unsourced (2026-10-21).
 */
export function isEvidenceTool(tool: string, opts: { thirdParty?: boolean } = {}): boolean {
  if (EVIDENCE_TOOLS.has(tool)) return true;
  if (!opts.thirdParty) return false;
  const words = tool
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return (
    words.some((word) => LOOKUP_VERBS.has(word)) && !words.some((word) => CHANGE_VERBS.has(word))
  );
}

/** Which source family should lead a factual lookup. */
export type FactualLookupPreference = 'default' | 'knowledge' | 'wikipedia';

/** Lookup tools the guidance names, ordered by the source actually in scope. */
const LOOKUP_TOOLS: Record<FactualLookupPreference, readonly string[]> = {
  default: [
    'search',
    'wikipedia_search',
    'wikipedia_read',
    'web_search',
    'fetch_url',
    'read_document',
  ],
  knowledge: ['search', 'wikipedia_search', 'wikipedia_read', 'web_search', 'fetch_url'],
  wikipedia: ['wikipedia_search', 'wikipedia_read', 'search', 'web_search', 'fetch_url'],
};

/**
 * Readers for sources that already sit in the project. When a writer's
 * evidence came from these, a refused write is repaired from the source
 * files, not by searching for them: by reading what the writer has not yet
 * been shown, or by cutting the detail when it has been shown it all.
 */
export const WORKSPACE_SOURCE_READERS: readonly string[] = [
  'read_file',
  'read_files',
  'read_artifact',
  'read_artifacts',
  'read_document',
];

/** The lookup tools among `toolNames`, in the order a writer should try them. */
export function factualLookupTools(
  toolNames: Iterable<string>,
  preference: FactualLookupPreference = 'default',
): string[] {
  const available = new Set(toolNames);
  return LOOKUP_TOOLS[preference].filter((t) => available.has(t));
}

const FACTUAL_ROLE_IDS = new Set(['researcher', 'reviewer', 'copywriter']);
const FACTUAL_TITLE =
  /writ|author|edit|journal|report|histor|biograph|genealog|librar|archiv|boekwacht|fact|research|schrijv|verhal|omroep|redact|correspond|chronic/i;
/** Invention is the job: never hold these to the citation rule by title alone. */
const FICTION_TITLE =
  /fiction|novel|poet|screenwrit|songwrit|playwright|lyric|schrijfmaat|dichter/i;

/** True when a role's job is stating facts. */
export function isFactualRole(role: string | undefined): boolean {
  if (!role?.trim()) return false;
  if (FICTION_TITLE.test(role)) return false;
  const canonical = resolveRoleId(role);
  if (canonical && FACTUAL_ROLE_IDS.has(canonical)) return true;
  return FACTUAL_TITLE.test(role);
}

const FICTION_FORM =
  '(?:short stor(?:y|ies)|bedtime stor(?:y|ies)|fairy[- ]?tales?|stor(?:y|ies)|tales?|fables?|parables?|poems?|poetry|limericks?|haikus?|sonnets?|ballads?|nursery rhymes?|lullab(?:y|ies)|(?:song )?lyrics|fan ?fic(?:tion)?|screenplays?|novellas?)';
const FICTION_ADJECTIVES =
  "(?:short|long|little|quick|brief|funny|silly|sweet|cute|scary|spooky|sad|happy|magical|whimsical|fun|new|original|rhyming|bedtime|children'?s|kids'?|fairy)";
/**
 * A request that opens on making a story or a poem: "A story about ponies and
 * unicorns", "Write me a short poem for my mom". It must lead the request and
 * say what the piece is about or for, so "a report on short story sales",
 * "the story of the Roman Empire" and "Story points for the sprint" stay
 * factual.
 */
const FICTION_REQUEST = new RegExp(
  `(?:^|[.!?\\n]\\s*)(?:(?:now|ok|okay|so|and|then|also),?\\s+)?(?:(?:please\\s+)?(?:can|could|would) you\\s+)?(?:(?:please\\s+)?(?:write|tell|compose|make|create|draft|invent|imagine|craft|pen|give)\\s+(?:me\\s+|us\\s+)?)?(?:a|an|some|one|two|three|\\d+)?\\s*(?:${FICTION_ADJECTIVES}\\s+){0,3}${FICTION_FORM}(?=\\s*$|\\s*[,.!?:;]|\\s+(?:about|for|featuring|starring|where|in which|set in|with|that|involving|called|titled|named)\\b)`,
  'i',
);
const FICTION_WORD = /(?<!non[- ]?)\bfiction(?:al)?\b|\bmake-believe\b|\bonce upon a time\b/i;

/**
 * True when a piece of work asks for invented content: a story, a poem, a
 * fable. Nothing in it is a claim to source, so the citation rule does not
 * apply. A research craftbook launched on "A story about ponies and unicorns"
 * warned that its own task title was a quote no source showed (2026-11-06).
 */
export function asksForFiction(text: string | undefined): boolean {
  if (!text?.trim()) return false;
  return FICTION_WORD.test(text) || FICTION_REQUEST.test(text.trim());
}

export interface FactualWritingInput {
  /** `factualWriting` from gezel.md: an explicit choice wins. */
  override?: boolean;
  role?: string;
  roleBasedName?: string;
  /** Names of the tools this session can call. */
  toolNames?: Iterable<string>;
  /**
   * The session works a task whose contract asks for grounded claims. Turns
   * the rule on whoever holds the work, so a generalist or outcome owner is
   * held to it the way a stepwise researcher is.
   */
  taskGrounded?: boolean;
  /**
   * The work asks for invented content ({@link asksForFiction}). Turns the
   * rule off whatever the role, unless the gezel or the task's contract
   * asks for it explicitly.
   */
  fiction?: boolean;
}

export type FactualWritingReason = 'override' | 'role' | 'task' | 'document' | 'fiction' | 'off';

/** Whether this session writes under the citation rule, and why. */
export function resolveFactualWriting(input: FactualWritingInput): {
  on: boolean;
  reason: FactualWritingReason;
} {
  if (input.override !== undefined)
    return { on: input.override, reason: input.override ? 'override' : 'off' };
  if (input.fiction && !input.taskGrounded) return { on: false, reason: 'fiction' };
  if (isFactualRole(input.role) || isFactualRole(input.roleBasedName))
    return { on: true, reason: 'role' };
  if (input.taskGrounded) return { on: true, reason: 'task' };
  for (const name of input.toolNames ?? []) {
    if (DOCUMENT_WRITE_TOOLS.has(name)) return { on: true, reason: 'document' };
  }
  return { on: false, reason: 'off' };
}

/**
 * The standing rule. `numbered` is true where the runtime numbers evidence
 * (every provider that runs tools through gezel's bridge); elsewhere the
 * model names its source instead.
 */
export function factualWritingGuidance(opts: {
  numbered: boolean;
  toolNames?: Iterable<string>;
  lookupPreference?: FactualLookupPreference;
}): string {
  const available = new Set(opts.toolNames ?? []);
  const preference = opts.lookupPreference ?? 'default';
  const lookups = factualLookupTools(available, preference);
  const writesDocuments = [...DOCUMENT_WRITE_TOOLS].some((t) => available.has(t));
  const savesFiles = [...PROSE_FILE_WRITE_TOOLS].some((t) => available.has(t));
  const lines = [
    '## Facts and sources',
    'Memory of exact names, dates, numbers, places and quotes is often wrong, even when it feels certain.',
    '- Use the evidence you have: indexed context, a tool result, or what the person told you.',
  ];
  if (opts.numbered) {
    lines.push(
      '- Evidence arrives numbered: [1], [2], … Put the number at the end of each sentence that uses it: "They married on January 6, 1759 [3]." Cite only numbers you were given; never make one up.',
      '- The numbers exist only in this conversation. In a file you write, name the source itself (title and link or path), or follow the citation format your task gives.',
    );
  } else {
    lines.push('- After each fact, name where it came from: the document, page or result title.');
  }
  if (preference === 'wikipedia' && available.has('wikipedia_search')) {
    lines.push(
      '- No local knowledge catalog is in scope for this project. Start factual research with `wikipedia_search`; its results already include article lead text. Use `wikipedia_read` only when you need more of one exact article.',
    );
  } else if (preference === 'knowledge' && available.has('search')) {
    lines.push(
      '- A local knowledge catalog is in scope for this project. Start factual research with `search({ query, sources: ["knowledge"] })`, and preserve each returned `knowledge://` source URI in the file.',
    );
  }
  if (lookups.length > 0) {
    lines.push(
      `- Unsure of a specific detail? Look it up: ${lookups.map((t) => `\`${t}\``).join(', ')}.`,
    );
  }
  lines.push(
    '- Widely known facts you are sure of need no source. Leave out a specific detail you cannot check rather than guess it, and never invent a source.',
    '- Do not ask the person for sources to state common knowledge, and do not tag each sentence as unverified.',
    '- Keep the source\'s certainty: if it says "about", "likely" or "disputed", so do you.',
  );
  if (writesDocuments && opts.numbered) {
    lines.push(
      '- Text you insert into the document cites with the same [n] markers. gezel checks each cited fact against the evidence you cite and removes the markers before the text reaches the document.',
    );
  }
  if (savesFiles && opts.numbered) {
    lines.push(
      '- A prose file you save (.md, .txt) is checked too: a citation must point at evidence that shows what the sentence says.',
    );
  }
  return lines.join('\n');
}

/** The header line that numbers one piece of evidence for the model. */
export function evidenceLabel(n: number, tool: string, title?: string): string {
  return `[${n}] Evidence from \`${tool}\`${title ? ` — ${title}` : ''}. Cite facts from it as [${n}].`;
}
