/// <reference lib="dom" />
/**
 * `@bendyline/gezel-sdk/page` — the Output Pane API v1 typing contract for
 * `window.gezel`, the object every served project-type page codes against.
 *
 * The runtime object is injected server-side by the daemon
 * (`packages/service/src/http/routes/page-api-shim.ts` splices the shim
 * into every `text/html` response served from the `type` preview source),
 * so hosted pages need no bundled implementation (the demo publisher/exporter supplies the same
 * components and fonts) — this module exists so gilde
 * page authors and the host UI relay share one contract. The postMessage
 * envelope behind it is validated by the zod schemas in
 * `@bendyline/gezel` (`packages/core/src/schemas/page-bridge.ts`); the
 * shapes here are mirrored, not imported, for the same reason as
 * `./types.ts` — the SDK stays runtime-dependency-free and vendor-friendly.
 *
 * Modes and what degrades outside the app:
 *  - `embedded` — the Output pane iframe. Every call relays over the v1
 *    postMessage envelope to the host, which holds the credentials; the
 *    page never sees one.
 *  - `browser` — an "Open in browser" tab with no embedding parent. Data
 *    reads fall back to same-origin capability fetches; `tools.invoke`
 *    rejects with code `'unavailable'`; `refresh()` reloads the page.
 *  - `serve` — the page is a shareable mini-site served by the daemon's
 *    app-serve head (`gezel app serve`). Nothing degrades: `tools.invoke`
 *    and `data.*` travel as same-origin fetches against the head API under
 *    the visitor's cookie; `data.watch` polls; `refresh()` reloads. The
 *    page still never sees a credential.
 *  - `demo` — a published preview or exported offline page. The shared demo
 *    bootstrap defines
 *    `window.gezel` only when the real one is absent.
 *
 * Guard accordingly: `if (window.gezel) { ... }`.
 */

/** The page-API generation this module types. Compare with `page.api`. */
export const GEZEL_PAGE_API_VERSION = 1 as const;

/**
 * Where a data call reads from: the project's editable `workspace` tree
 * or its generated-output `artifacts` store. Defaults to `'workspace'`.
 * Reads are scoped server-side to what the page's manifest declared —
 * out-of-scope paths reject with code `'not-allowed'`.
 */
export type GezelPageReadSource = 'workspace' | 'artifacts';

/** How the page is being viewed; see the module doc for what each mode degrades. */
export type GezelPageMode = 'embedded' | 'browser' | 'serve' | 'demo';

/** Error codes a rejected page-API call carries (`GezelPageError.code`). */
export type GezelPageErrorCode =
  | 'not-allowed'
  | 'invalid-input'
  | 'script-error'
  | 'timeout'
  | 'unavailable'
  | 'rate-limited';

/**
 * The error every page-API rejection carries. `code` is the stable field
 * to branch on; `message` is human-readable and may change between
 * releases.
 */
export interface GezelPageError extends Error {
  /** Machine-readable failure class. */
  code: GezelPageErrorCode;
  /** The script run that failed, when a tool invoke got far enough to start one. */
  runId?: string;
}

/**
 * Static facts about this page, baked in at serve time — the daemon is
 * authoritative, so pages never derive identity from their own URL.
 */
export interface GezelPageInfo {
  /** Page-API generation; `1` for this contract. */
  api: 1;
  /** The project this page is served for. */
  projectId: string;
  /** Always `'type'` — pages are served from an installed project type. */
  source: 'type';
  /** Entry path relative to the type version's pages/ tree, e.g. `'board/index.html'`. */
  entry: string;
  /** Name of the project type that shipped this page. */
  typeName: string;
  /** The project's adoption params (the values chosen when the type was adopted). */
  params: Record<string, unknown>;
  /** How the page is currently being viewed. */
  mode: GezelPageMode;
}

/**
 * Whether a gezel picked up the side effects of a tool invoke (e.g. a
 * record change a crew member should react to), and why not when not.
 */
export interface GezelPageToolReaction {
  /** `true` when the reaction was handed to a gezel. */
  delivered: boolean;
  /** The gezel it was delivered to, when known. */
  gezelId?: string;
  /** Why delivery was skipped, when it was. */
  reason?: string;
}

/** Resolution value of {@link GezelPageToolsApi.invoke}. */
export interface GezelPageToolResult {
  /** The value the tool's script stamped as its output. */
  output: unknown;
  /** The script run that produced the output, for correlating logs. */
  runId?: string;
  /** Gezel-reaction delivery status, when the tool declared one. */
  reaction?: GezelPageToolReaction;
}

/**
 * Project-type tools the page may invoke. Only tools the type's manifest
 * declared page-invokable are callable — everything else rejects with
 * code `'not-allowed'`.
 */
export interface GezelPageToolsApi {
  /** Names of the tools this page may invoke (a fresh copy per call). */
  list(): string[];
  /**
   * Invoke a declared tool and await its output. Rejects with a
   * {@link GezelPageError} (`'unavailable'` outside the app,
   * `'timeout'` when the run outlives the call budget, `'rate-limited'`
   * when too many calls are queued).
   *
   * @param tool - Tool name, as returned by {@link list}.
   * @param input - Tool input object; validated against the tool's declared inputs.
   */
  invoke(tool: string, input?: Record<string, unknown>): Promise<GezelPageToolResult>;
}

/** Options for {@link GezelPageDataApi.read}. */
export interface GezelPageReadOptions {
  /** Which tree to read from. Defaults to `'workspace'`. */
  source?: GezelPageReadSource;
  /**
   * Decode as `'text'` (string), `'json'` (parsed value), or `'bytes'`
   * (Uint8Array). Default derives from the extension: `.json` files parse
   * as JSON, everything else reads as text.
   */
  as?: 'text' | 'json' | 'bytes';
  /** Reject reads larger than this many bytes (host ceilings still apply). */
  maxBytes?: number;
}

/** Options for {@link GezelPageDataApi.list} and {@link GezelPageDataApi.url}. */
export interface GezelPageSourceOptions {
  /** Which tree to target. Defaults to `'workspace'`. */
  source?: GezelPageReadSource;
}

/** One entry of a directory listing. */
export interface GezelPageDirEntry {
  /** Base name of the entry (not the full path). */
  name: string;
  kind: 'file' | 'dir';
  /** Size in bytes; `0` for directories. */
  size: number;
  /** Last-modified time, milliseconds since the epoch. */
  mtime: number;
}

/** The change notification a watch callback receives. */
export interface GezelPageWatchEvent {
  /** The watched path (as passed to `watch`). */
  path: string;
  /** Opaque content stamp; changes whenever the content does. Re-read to get the new value. */
  etag: string;
}

/** Options for {@link GezelPageDataApi.watch}. */
export interface GezelPageWatchOptions {
  /** Which tree the watched path lives in. Defaults to `'workspace'`. */
  source?: GezelPageReadSource;
  /** Poll interval for browser-mode fallback polling; embedded watches push and ignore it. */
  intervalMs?: number;
}

/**
 * Read access to the project's files, scoped to what the page's
 * manifest declared readable. Out-of-scope paths reject with code
 * `'not-allowed'`. Uploads use separately declared import destinations;
 * other writes happen through {@link GezelPageToolsApi}.
 */
export interface GezelPageDataApi {
  /** Explicit manifest destinations and current workspace write availability. */
  importTargets(): Promise<GezelImportTarget[]>;
  /** Copies selected files, keeping both on name conflicts. Results include partial failures.
   * Embedded desktop only; demo adapters keep files in memory. Maximum 100 files/batch,
   * 256 MiB/file (destinations can lower this). Cancellation does not undo completed files. */
  importFiles(
    files: Iterable<File>,
    opts: {
      target: string;
      signal?: AbortSignal;
      onProgress?: (progress: { completed: number; total: number; name: string }) => void;
    },
  ): Promise<GezelImportResult[]>;
  /**
   * Open a declared file in Gezel's existing file viewer (CSV table,
   * spreadsheet, document, etc.). Checks the manifest's read scope and
   * file existence before navigating. Embedded mode only; rejects with
   * 'unavailable' in standalone browser and serve modes.
   */
  open(path: string, opts?: GezelPageSourceOptions): Promise<void>;
  /**
   * Read one file. Resolves to a string for `'text'`, a parsed value for
   * `'json'`, or a `Uint8Array` for `'bytes'` (see
   * {@link GezelPageReadOptions.as} for the default). Rejects with a
   * {@link GezelPageError} on missing files, out-of-scope paths, or
   * invalid JSON.
   */
  read(path: string, opts?: GezelPageReadOptions): Promise<unknown>;
  /** List a directory (non-recursive). */
  list(path: string, opts?: GezelPageSourceOptions): Promise<GezelPageDirEntry[]>;
  /**
   * Watch a path and get called back when its content stamp changes.
   * Callbacks carry the new etag only — `read` again for the content.
   *
   * @returns An unsubscribe function; call it to stop the watch.
   */
  watch(
    path: string,
    cb: (ev: GezelPageWatchEvent) => void,
    opts?: GezelPageWatchOptions,
  ): () => void;
  /**
   * A capability-relative URL for the file, for `<img src>` / media
   * elements — the URL embeds the page's read scope, never a credential.
   * Throws a {@link GezelPageError} (`'unavailable'`) when the document
   * URL carries no capability.
   */
  url(path: string, opts?: GezelPageSourceOptions): string;
}

/** A queryable table backed by a file/directory in the page's declared reads. */
export interface GezelPageTable {
  /** Stable SQL identifier issued by the host. Do not derive this from a filename. */
  name: string;
  title: string;
  source: GezelPageReadSource;
  /** Original workspace file, or the connector's artifact table directory. */
  path: string;
  rows: number;
  columnCount: number;
  updatedAt?: string;
  schemaInferred: boolean;
}
export interface GezelPageTableSchema {
  op: 'describe';
  table: GezelPageTable;
  columns: Array<{
    name: string;
    type: 'BOOLEAN' | 'BIGINT' | 'DOUBLE' | 'VARCHAR' | 'DATE' | 'TIMESTAMP' | 'JSON';
    role: 'time' | 'dimension' | 'measure' | 'identifier' | 'attribute';
    description?: string;
    unit?: string;
    cardinalityHint?: string;
    examples?: string[];
  }>;
  description?: string;
  grain?: string;
}
export interface GezelPageTableQuery {
  op: 'query';
  rows: Record<string, unknown>[];
  columns: string[];
  truncated: boolean;
  limit: number;
  tablesInScope: string[];
}
/** Read-only DuckDB access in embedded/serve mode on hosts with a query engine.
 * Permissions are checked again on every call; no table names grant authority. */
export interface GezelPageTablesApi {
  list(): Promise<GezelPageTable[]>;
  describe(table: string): Promise<GezelPageTableSchema>;
  /** One read-only statement. Default limit 100, max 1000 rows and 1 MiB.
   * `tables` can narrow the readable scope, never expand it. */
  query(sql: string, opts?: { tables?: string[]; limit?: number }): Promise<GezelPageTableQuery>;
}

/** The host UI theme as seen by the page. */
export interface GezelPageTheme {
  mode: 'light' | 'dark';
}

/** Host UI state the page can mirror. */
export interface GezelPageUiApi {
  components: GezelPageComponents;
  /** Fullscreen means the app's Output pane fills the Gezel window. */
  readonly layout: {
    readonly fullscreen: boolean;
    readonly width: number;
    readonly height: number;
  };
  /** Apply ui.layout at boot; subscribe to subsequent layout/size changes. */
  onLayout(cb: (layout: GezelPageUiApi['layout']) => void): () => void;
  /** The current theme. Live — reflects the host's latest pushed value. */
  theme: GezelPageTheme;
  /**
   * Subscribe to theme changes (called only on actual changes).
   *
   * @returns An unsubscribe function.
   */
  onTheme(cb: (t: GezelPageTheme) => void): () => void;
}

export interface GezelPageFile {
  source?: GezelPageReadSource;
  path: string;
  name?: string;
  size?: number;
  mtime?: number;
}
export interface GezelImportTarget {
  id: string;
  source: 'workspace';
  path: string;
  accept?: string[];
  maxFileBytes?: number;
  writable: boolean;
  reason?: string;
}
export type GezelImportResult =
  | { ok: true; name: string; file: GezelPageFile }
  | { ok: false; name: string; error: string };
export interface GezelFileCardOptions {
  file: GezelPageFile;
  variant?: 'tile' | 'row';
  thumbnail?: string | false;
  onActivate?: (file: GezelPageFile) => void | Promise<void>;
}
export interface GezelFileAdderOptions {
  /** Required for workspace imports. Ignored for an in-memory preview. */
  target?: string;
  accept?: string[];
  onPreview?: (file: File, signal: AbortSignal) => void | Promise<void>;
  onAdded?: (files: GezelPageFile[]) => void | Promise<void>;
}
export interface GezelPageComponent<T> {
  element: HTMLElement;
  update(options: Partial<T>): void;
  destroy(): void;
}
export interface GezelAppLayoutOptions {
  /** Heading and useful context above the fullscreen conversation. */
  title?: string;
  description?: string;
  /** False for a file-only app; otherwise chat appears when fullscreen. */
  chat?: GezelChatOptions | false;
}
export interface GezelActionField {
  name: string;
  label: string;
  type?: 'text' | 'number' | 'date' | 'url';
  required?: boolean;
  multiline?: boolean;
  options?: Array<string | { value: string; label: string }>;
  placeholder?: string;
  value?: string | number;
  min?: number;
  max?: number;
  step?: number;
  maxLength?: number;
  /** Hide and omit this field unless another field has this value. */
  when?: { field: string; equals: string };
}
export interface GezelActionFormOptions {
  title: string;
  description?: string;
  /** A declared page tool; ordinary validation and write policy still apply. */
  tool: string;
  fields: GezelActionField[];
  /**
   * `dialog` draws a key that opens the form in a modal; `inline` is an always-open
   * form for a settings panel; `disclosure` (the default) is an expandable card.
   * Fixed when the form is created. Hosts before component version 2 draw a disclosure.
   */
  presentation?: 'disclosure' | 'dialog' | 'inline';
  /** Dialog only: the key's label when it should differ from the dialog title. */
  buttonLabel?: string;
  /** Dialog only: draw the key as the view's one filled primary action. */
  primary?: boolean;
  /** Dialog only: false hides the key, for a dialog the page opens with `open()` from its own row controls. */
  trigger?: boolean;
  submitLabel?: string;
  successMessage?: string;
  /** Disclosure only: start expanded. */
  open?: boolean;
  clearOnSave?: boolean;
  /** Map form fields into the tool's declared input, for example one card into a cards array. */
  mapInput?: (values: Record<string, string | number>) => Record<string, unknown>;
  onSaved?: (result: GezelPageToolResult) => void | Promise<void>;
}
export interface GezelActionFormHandle extends GezelPageComponent<GezelActionFormOptions> {
  /**
   * Open the dialog (or expand the disclosure) and focus its first field. Passing
   * values first resets every field to its default, then fills the named ones, so a
   * row's Edit control can open the form for that record. Version 2.
   */
  open?(values?: Record<string, string | number>): void;
  /** Close the dialog or collapse the disclosure. Ignored while a save is pending. Version 2. */
  close?(): void;
  /** Reset every field to its default and then fill the named ones; a settings panel shows current values this way. Version 2. */
  reset?(values?: Record<string, string | number>): void;
}
export interface GezelTab {
  id: string;
  label: string;
  /** The page-owned element this tab shows; the component hides the others. */
  panel: string | HTMLElement;
  /** A short count beside the label, such as open items. Empty and 0 are not drawn. */
  badge?: string | number;
}
export interface GezelTabsOptions {
  tabs: GezelTab[];
  /** Accessible name of the tab row. */
  label?: string;
  /** The first tab when neither this nor a remembered choice applies. */
  selected?: string;
  /** False stops recording the choice in the page URL's `#tab=` fragment. */
  remember?: boolean;
  onChange?: (id: string) => void;
}
export interface GezelTabsHandle extends GezelPageComponent<GezelTabsOptions> {
  select(id: string): void;
  selected(): string | null;
}
export interface GezelCollectionFilterOptions {
  container: string | HTMLElement;
  selector: string;
  label?: string;
  placeholder?: string;
  /** Hide the search box while the collection has fewer items than this and nothing is typed. Version 2. */
  minItems?: number;
}
export interface GezelPageComponents {
  /** 2 adds dialog and inline action forms and `tabs`. */
  version: 1 | 2;
  /** Searches rendered items, retaining their controls and refreshing after data updates. */
  collectionFilter(
    target: string | HTMLElement,
    options: GezelCollectionFilterOptions,
  ): GezelPageComponent<GezelCollectionFilterOptions>;
  /** Wrap existing content, retaining its DOM, and add a responsive fullscreen companion. */
  appLayout(
    content: string | HTMLElement,
    options?: GezelAppLayoutOptions,
  ): GezelPageComponent<GezelAppLayoutOptions>;
  /** Accessible, validated form invoking one declared action, with busy/error/success states. */
  actionForm(target: string | HTMLElement, options: GezelActionFormOptions): GezelActionFormHandle;
  /** Underline tabs over page-owned panels: keyboard support, badges, and a remembered choice. Version 2. */
  tabs?(target: string | HTMLElement, options: GezelTabsOptions): GezelTabsHandle;
  /** Native, project-bound chat. No transcript or send API is exposed to page scripts. */
  chat(
    target: string | HTMLElement,
    options?: GezelChatOptions,
  ): GezelPageComponent<GezelChatOptions> & { ready: Promise<void> };
  fileCard(
    target: string | HTMLElement,
    options: GezelFileCardOptions,
  ): GezelPageComponent<GezelFileCardOptions>;
  fileAdder(
    target: string | HTMLElement,
    options: GezelFileAdderOptions,
  ): GezelPageComponent<GezelFileAdderOptions> & { refresh(): Promise<void> };
  /** Present only in standalone demo mode; releases imported object URLs on reset. */
  demo?: { files(): GezelPageFile[]; reset(): void };
}

export interface GezelChatOptions {
  /** Exact recipient, or resolve gezelRole among this project's crew. Otherwise use its lead. */
  gezelId?: string;
  gezelRole?: string;
  /** Defaults to true; also disables mention fan-out. */
  lockRecipient?: boolean;
  variant?: 'chat' | 'composer';
  showAddress?: boolean;
  showThreads?: boolean;
  placeholder?: string;
  /** Optional composer features are off by default in page components. */
  attachments?: boolean;
  dictation?: boolean;
  promptAssist?: boolean;
  expand?: boolean;
}

/** What a sample conversation's handlers may do in a standalone demo. */
export interface GezelDemoConversationContext {
  page: GezelPageInfo;
  /** A snapshot of the page's sample data, as a live read returns fresh JSON. */
  read(path: string, opts?: GezelPageReadOptions): Promise<unknown>;
  /**
   * Runs the page's demo handler for `tool` (or its `page_` alias), shows the
   * step with `summary`, repaints watches, and highlights what changed.
   */
  invoke(tool: string, input?: Record<string, unknown>, summary?: string): Promise<unknown>;
  /** Adds a companion line mid-turn. */
  say(text: string): Promise<void>;
  /** Replaces the suggestions without a reply; earlier wording may be offered again. */
  suggest(next: string[]): void;
}

/** A reply: one message, several, or a message with fresh suggestions. */
export type GezelDemoReply =
  | string
  | string[]
  | { reply: string | string[]; suggestions?: string[] }
  | null
  | undefined;

/**
 * The scripted companion a standalone demo shows where Gezel's chat would be.
 * Replies never reach a model; the composer says they are scripted.
 */
export interface GezelDemoConversation {
  /** A sample first name; live crew members are named when they are hired. */
  name?: string;
  /** The crew template's plain-English role. */
  role?: string;
  /** Image URL for the companion's avatar; an initial otherwise. */
  avatar?: string;
  greeting?: string;
  suggestions?: string[];
  /** Answer the person. Return null for the shared "sample requests only" reply. */
  respond?(
    text: string,
    ctx: GezelDemoConversationContext,
  ): GezelDemoReply | Promise<GezelDemoReply>;
  /** Keyed by page tool: the demo form of a manifest `reaction`. Return null to stay quiet. */
  reactions?: Record<
    string,
    (
      input: Record<string, unknown>,
      output: unknown,
      ctx: GezelDemoConversationContext,
    ) => GezelDemoReply | Promise<GezelDemoReply>
  >;
}

/** Sample handlers the page passes to `makeDemoGezel` when no host injected `window.gezel`. */
export interface GezelDemoOptions {
  page?: Partial<Pick<GezelPageInfo, 'entry' | 'typeName' | 'params'>>;
  tools?: Record<string, (input: Record<string, unknown>) => unknown>;
  data?: Record<string, (opts: Record<string, unknown>) => unknown>;
  existingPaths?: string[];
  chat?: GezelDemoConversation;
}

/**
 * The `window.gezel` object a served project-type page codes against.
 * Installed non-writable before any page script runs; absent entirely in
 * demo contexts (see module doc), so feature-detect with `window.gezel`.
 */
export interface GezelPageApi {
  /** Static facts about this page (identity, params, mode). */
  page: GezelPageInfo;
  /** Invoke the project type's declared tools. */
  tools: GezelPageToolsApi;
  /** Read and watch project files within the page's declared scope. */
  data: GezelPageDataApi;
  tables: GezelPageTablesApi;
  /** Mirror host UI state (theme). */
  ui: GezelPageUiApi;
  /** Ask the host to re-serve the page (embedded); reloads the tab in browser mode. */
  refresh(): void;
}

declare global {
  interface Window {
    /** Present when the page is served (or stubbed) with the gezel page API. */
    gezel?: GezelPageApi;
    /** Present only where the shared demo bootstrap was injected. */
    makeDemoGezel?: (options: GezelDemoOptions) => GezelPageApi;
  }
}
