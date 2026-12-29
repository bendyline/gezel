import { z } from 'zod';
import { PoppetjeSchema } from '../poppetje/schema.js';
import { GezelCharacterSchema } from './character.js';
import { ClaudePermissionModeSchema } from './claude.js';
import { CodexPermissionModeCompatSchema } from './codex.js';
import { CrewIntroductionSchema } from './crew-introduction.js';
import { LiveBindingStatusSchema } from './devices.js';
import { EntityIdSchema } from './entity-id.js';
import { FileTurnIntentSchema } from './file-turn-intent.js';
import { GezelGrowthSummarySchema } from './growth.js';
import { ChatModelTuningSchema } from './model-tuning.js';
import { PromptInclusionSchema } from './prompt-connectors.js';
import { QuestionSchema } from './question.js';
import { MessageImageDigestSchema } from './recognition.js';
import { ReferencedFileSchema, TaskDeliverableSchema } from './referenced-file.js';
import { RetrievalPolicySchema, RetrievalSourceSchema } from './retrieval.js';
import { SessionLinkSchema, SessionParentSchema } from './session-lineage.js';
import { SessionGpuTaskSchema } from './session-telemetry.js';
import { TuningProfileIdSchema } from './tuning-profile-registry.js';

export * from './referenced-file.js';

/**
 * Agent frontmatter lives at the top of `agent.md`. It describes the agent's
 * identity and model configuration. Everything is optional except the name —
 * Gezel fills in reasonable defaults elsewhere.
 */
const ProviderNameEnum = z.enum([
  'copilot',
  'openai',
  'anthropic',
  'anthropic-cli',
  'codex-cli',
  'ollama',
  'llama-cpp',
  'apple-foundation-models',
  'android-mlkit',
  'mlx',
  // DwarfStar/ds4 — antirez's specialized DeepSeek/GLM/Qwen MoE engine. Like
  // llama-cpp/mlx it serves an OpenAI-compatible HTTP API from a supervised
  // native binary, but it only loads GGUF layouts the engine explicitly
  // supports. GPU-only (Metal/CUDA/ROCm upstream); see the ds4 provider for
  // Gezel's platform availability gating.
  'ds4',
  // Inference hosted on another paired gezel daemon ("remote models"). A
  // single enum arm fronts a family of paired servers; the specific server is
  // selected by the namespaced model id `remote:<remoteId>/<bLocalId>`. Like
  // the cloud providers, the turn loop + tools run locally — only the model
  // forward-pass is remoted — so `remote` is NOT a local provider.
  'remote',
  // OpenAI-compatible servers the person adds by address ("model servers":
  // LM Studio, vLLM, llama.cpp's server, a gateway). One arm fronts every
  // configured server; the model id `<serverId>/<modelId>` picks one. The turn
  // loop and tools run here. NOT a local provider: whether a server may see
  // personal data is its own per-server switch (`modelServerRestrictsPersonalData`).
  'openai-compatible',
  // OpenRouter: one account that reaches many companies' models. The model id
  // is OpenRouter's own (`anthropic/claude-…`), so a stored reference always
  // carries the provider in front of it (`openrouter:<model>`). The turn loop
  // runs here from Gezel's transcript. NOT a local provider: everything sent
  // leaves this computer.
  'openrouter',
]);
// Retain this shared enum's name instead of expanding it in every declaration.
export interface ProviderNameZodSchema extends z.ZodEnum<(typeof ProviderNameEnum)['enum']> {}
export const ProviderNameSchema: ProviderNameZodSchema = ProviderNameEnum;
export type ProviderName = z.infer<typeof ProviderNameSchema>;

/**
 * Gezel gender — drives pronouns used when another gezel or the UI refers to
 * this one. It is deliberately not shown to the gezel itself. Three buckets
 * only; the picker assigns one at creation time from the gendered first-name
 * pools (with a ~4% non-binary conversion regardless of name).
 */
export const GezelGenderSchema = z.enum(['male', 'female', 'non-binary']);
export type GezelGender = z.infer<typeof GezelGenderSchema>;

/**
 * Providers that run the model on the user's machine rather than a
 * remote API. They share a family of behaviors that cloud providers
 * don't: we build the outgoing prompt from our locally-held message
 * history (no server-side compaction to rely on), we budget longer
 * turn timeouts for legitimately-slow big models, we throttle
 * memory-extraction so it doesn't dogpile the single-slot queue, and
 * we re-seed `priorMessages` on resume because there's no provider
 * session ID to hand back.
 *
 * Prefer this helper over hand-rolled disjunctions like
 * `p === 'ollama' || p === 'llama-cpp'` — adding a new local engine
 * should mean editing this list, not hunting down every site.
 */
export const LOCAL_PROVIDER_NAMES: readonly ProviderName[] = [
  'ollama',
  'llama-cpp',
  'mlx',
  'ds4',
  'apple-foundation-models',
  'android-mlkit',
];
/**
 * Providers whose turns Gezel runs from its own transcript, the way it runs an
 * on-device engine's: the prompt is rebuilt from the local message history,
 * compaction is Gezel's, turns get the long timeout, and prompt style follows
 * the model's size where one is known. The local engines plus model servers
 * (`openai-compatible`) and OpenRouter.
 *
 * Not a privacy test: a model server is not on this computer, and OpenRouter
 * never is. Whether data may be sent somewhere is `isLocalProvider` /
 * `modelRunsOnThisComputer` (and, for model servers, the per-server switch).
 * Not a speed test either; see {@link isSlowTurnProvider}.
 */
export function usesLocalTurnLoop(name: ProviderName): boolean {
  return isLocalProvider(name) || name === 'openai-compatible' || name === 'openrouter';
}

/**
 * Providers where one model call can hold a single engine for minutes, so
 * background chores wait for a quiet moment. OpenRouter runs Gezel's turn loop
 * but answers many requests at once.
 */
export function isSlowTurnProvider(name: ProviderName): boolean {
  return usesLocalTurnLoop(name) && name !== 'openrouter';
}

export function isLocalProvider(name: ProviderName): boolean {
  return LOCAL_PROVIDER_NAMES.includes(name);
}

/**
 * Fixed-function gezels skip the LLM entirely. When a chat message
 * comes in, the user text is forwarded straight to the named MCP tool
 * (`tool`) under the argument key `promptKey` (default `prompt`),
 * merged with `defaults` (everything else the tool needs — width,
 * height, model, etc.). The tool's text + image output becomes the
 * assistant message. There is no system prompt; `about.md` is not
 * written for these gezels and the LLM-config fields (`provider`,
 * `model`, `reasoningEffort`, etc.) are silently ignored.
 *
 * Presence of this object is the mode switch — no separate enum.
 * Templates declare it once; the user can edit `defaults` from the
 * gezel-edit dialog. The infrastructure is intentionally generic:
 * future templates can wire to any pass-through-shaped MCP tool
 * (`web_search`, `fetch_url`, …) by changing `tool` + `promptKey`.
 */
export const FixedFunctionConfigSchema = z.object({
  /** MCP tool name to forward to (e.g. `'generate_image'`). */
  tool: z.string().min(1),
  /** Argument key on the tool that receives the user's message text. */
  promptKey: z.string().min(1).default('prompt'),
  /** Defaults merged into every call; user text on `promptKey` always wins. */
  defaults: z.record(z.string(), z.unknown()).optional(),
  /**
   * The gezel works on a picture it is given. For `generate_image` it
   * changes it: the pictures attached to the message, else the one it made
   * last in the thread, go to the tool as `inputImages`. For
   * `generate_video` it animates the first picture attached. A message
   * without one is refused rather than drawn from the words alone. (A video
   * gezel without the flag still animates a picture it is sent.)
   */
  requiresInputImage: z.boolean().optional(),
});
export type FixedFunctionConfig = z.infer<typeof FixedFunctionConfigSchema>;

/**
 * One standing behavior trait. Adopted via the growth system's level-up
 * flow (`source: 'levelup'`) or hand-authored in the frontmatter
 * (`source: 'manual'` / absent).
 */
export const GezelTraitSchema = z.object({
  id: z.string(),
  /** One imperative second-person sentence, rendered as a prompt bullet. */
  text: z.string().min(1).max(200),
  adoptedAt: z.string(),
  source: z.enum(['levelup', 'manual']).optional(),
});
export type GezelTrait = z.infer<typeof GezelTraitSchema>;

export const GezelFrontmatterSchema = z.object({
  id: EntityIdSchema.optional(),
  name: z.string(),
  description: z.string().optional(),
  role: z.string().optional(),
  /**
   * Kebab-case slug derived from `role` (or `gezel-N` when role is absent),
   * globally unique across the install. Collisions get `-2`, `-3`, …
   * suffixes. Backfilled at startup for legacy gezels. Used as a secondary
   * identifier for @-mentions and as the sole rendered identifier when
   * `config.roleBasedNameOnlyMode` is enabled.
   */
  roleBasedName: z.string().optional(),
  /**
   * One of `male` / `female` / `non-binary`. Assigned at creation time
   * from the matching gendered first-name pool (with a small chance of
   * non-binary regardless of name). Drives pronouns in UI copy and in prompt
   * references made by other gezels. It is not rendered into this gezel's
   * own prompt. Absent on legacy gezels, where references omit pronouns.
   */
  gender: GezelGenderSchema.optional(),
  model: z.string().optional(),
  provider: ProviderNameSchema.optional(),
  reasoningEffort: z.string().optional(),
  /**
   * Factual writing: state facts only from evidence and cite it as `[n]`.
   * Absent follows the role (writers, researchers and reviewers are on;
   * see grounding/factual-writing.ts). A session that can write into a
   * person's document is factual whatever this says, unless it is `false`.
   */
  factualWriting: z.boolean().optional(),
  /**
   * Per-gezel sampling / reasoning / structured-output / tool-call overrides.
   * Sparse — only set fields override the catalog's recommended defaults.
   * Resolution order is gezel `tuning` > installDefault > selected
   * `tuningProfile` > catalog identity `tuning` > provider fallback. See
   * {@link ChatModelTuningSchema} for the full field list and dual-mode
   * (`samplingWhenThinking`) semantics.
   */
  tuning: ChatModelTuningSchema.optional(),
  /**
   * Named tuning preset this gezel uses against the active model. Models
   * declare which presets they implement under `tuning.profiles` in the
   * catalog manifest (e.g. `thinking-coding`, `thinking-general`, `instruct`,
   * `creative`). At request time the resolver applies the named profile as
   * a layer between `installDefault` and the model's base tuning; the
   * gezel's explicit `tuning` overrides still win per-leaf. Missing profiles
   * walk a canonical fallback chain (`thinking-coding → thinking-general →
   * instruct`). See `tuning-profile-registry.ts` for the canonical set.
   */
  tuningProfile: TuningProfileIdSchema.optional(),
  /**
   * Role/template-**suggested** tuning profile. Unlike `tuningProfile`
   * (an explicit per-gezel user pick that overrides the install preset),
   * this is a soft default a gilde template declares for its role. In the
   * resolution stack it sits BELOW both the per-gezel pick and the
   * install-wide preset, and ABOVE the app-wide fallback
   * (`thinking-general`): a gezel uses its role's suggestion unless the
   * user has explicitly chosen a profile (per-gezel or install preset).
   * Lets coordinator roles (meester / voorman / planner) default to a
   * low-temperature `thinking-precise` without locking the user out.
   */
  suggestedTuningProfile: TuningProfileIdSchema.optional(),
  tools: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  /**
   * When set, switches this gezel into "fixed-function" mode: chat
   * messages bypass the LLM and forward to the named MCP tool. See
   * {@link FixedFunctionConfigSchema}. The LLM-config fields above
   * (`model`, `provider`, etc.) are ignored for fixed-function gezels
   * and `about.md` is not used / not written.
   */
  fixedFunction: FixedFunctionConfigSchema.optional(),
  /** Ollama-only: override the context window (tokens) for this gezel. */
  numCtx: z.number().int().positive().optional(),
  /** When false, suppresses auto-recall on session start for this gezel. */
  autoRecall: z.boolean().optional(),
  /**
   * Per-gezel proactive indexed-context policy. Supersedes `autoRecall` when
   * present; absent inherits the install default. The generic `search` tool is
   * still available in `off` mode.
   */
  retrieval: RetrievalPolicySchema.optional(),
  /**
   * Chat bubble font id (one of `GEZEL_CHAT_FONTS[*].id`). When unset or
   * unrecognized, chat bubbles inherit the app default (Hanken Grotesk).
   */
  font: z.string().optional(),
  /**
   * Kokoro TTS voice id (one of `KOKORO_VOICES[*].id`, e.g. `af_heart`,
   * `bm_george`). Drives spoken audio rendering — `synthesize_speech`
   * defaults to this voice for the gezel. Assigned at creation time
   * from the gender-matched pool; users can override in the edit
   * dialog. Absent on legacy gezels — synthesize falls back to the
   * default voice (`af_heart`) when missing.
   */
  voice: z.string().optional(),
  /**
   * Provenance: the id of the gilde catalog template this gezel was
   * created from, if any. Written by exact-template or about-omitted
   * `create_gezel`, `ensure_gezel`'s template path, and the catalog route.
   * Absent on bespoke-generated or hand-authored gezels. The UI uses
   * this to offer "reset to original template" on the about editor.
   */
  templateId: z.string().optional(),
  /**
   * Provenance: the semver of the template version installed at create
   * time. Paired with `templateId`. Absent on gezels created before this
   * field existed — the "refresh template" UI treats absent as "unknown
   * source version" and offers a refresh to current latest without
   * comparing.
   */
  templateVersion: z.string().optional(),
  /**
   * Copilot-only: when true, deny the Copilot CLI's built-in tools
   * (bash, web_fetch, view, str_replace_editor, read_file, write_file,
   * grep, etc.) and force the model to work through our MCP tools. When
   * Unset inherits the install-level `GezelConfig.sandboxCopilot`, which
   * itself defaults to the sandboxed MCP surface.
   * Provider other than copilot: ignored.
   */
  sandboxCopilot: z.boolean().optional(),
  /**
   * `anthropic-cli`-only: per-gezel override for the Claude CLI permission
   * mode. Forwarded as `--permission-mode <value>` to each `claude` invocation.
   *   - `default`: prompt-aware mode the CLI uses outside scripted contexts.
   *   - `acceptEdits`: auto-approve file edits; Bash + other side-effecting
   *     tools still gate. Sensible default for a chat-driven gezel.
   *   - `plan`: read-only — useful for review-style gezels.
   *   - `bypassPermissions`: no approvals at all — every tool call, including
   *     Bash, runs unprompted. Reserve for builder gezels you trust to run
   *     shell commands.
   * When unset, inherits the project override and then
   * `config.anthropicCli.defaultPermissionMode` (which itself defaults to
   * `acceptEdits`). Other providers: ignored.
   */
  claudePermissionMode: ClaudePermissionModeSchema.optional(),
  /**
   * `codex-cli`-only execution posture. New writes use Plan / Edit /
   * Reviewed / Full; legacy Codex values remain readable for compatibility.
   * When unset, the project override and then install default apply.
   */
  codexPermissionMode: CodexPermissionModeCompatSchema.optional(),
  /**
   * When true and the gezel has a custom `icon.svg`, the UI renders that
   * abstract sigil instead of the parametric poppetje. Default (absent /
   * false) renders the poppetje everywhere. Toggled from Gezel Detail.
   */
  iconOverride: z.boolean().optional(),
  /**
   * Standing behavior traits, adopted through the growth system (or
   * hand-authored). Rendered as their own `### Traits` block in the
   * stable system-prompt prefix right after the about body. Capped at 8
   * visible slots; fully revertible (the user can retire any trait).
   * The frontmatter list is AUTHORITATIVE for what's active — growth.json
   * keeps the evidence-bearing adoption log.
   */
  traits: z.array(GezelTraitSchema).max(8).optional(),
  /**
   * Who this gezel is to talk to — temperament, quirk, style, sociability —
   * seeded from the id at creation and persisted, like the poppetje. Shown
   * to the model only in social mode. An unreadable hand edit reads as
   * absent (and is re-seeded) rather than hiding the whole gezel.
   */
  character: GezelCharacterSchema.optional().catch(undefined),
  /**
   * Overrides `config.recognition.mode` for this gezel. A gezel whose job is
   * reading screenshots sets `always`; everyone else inherits.
   *
   * Deliberately a single enum rather than a mirror of the config object —
   * frontmatter is user-edited YAML, and a nested policy struct there is a
   * support burden. Native vision is a property of the model *install*, not of
   * the gezel, so it has no frontmatter counterpart.
   */
  recognition: z.enum(['auto', 'always', 'off']).optional(),
});
export type GezelFrontmatter = z.infer<typeof GezelFrontmatterSchema>;

/**
 * A section of an agent.md, extracted by heading. Sections can carry a template
 * annotation (e.g. `## System {[instruction]}`) that tells Gezel how to
 * interpret them.
 */
export const GezelSectionSchema = z.object({
  heading: z.string(),
  /** Heading depth (1–6). Absent means `##`, the level serialization writes by default. */
  level: z.number().int().min(1).max(6).optional(),
  template: z.string().optional(),
  params: z.record(z.string(), z.string()).optional(),
  body: z.string(),
});
export type GezelSection = z.infer<typeof GezelSectionSchema>;

export const ParsedGezelSchema = z.object({
  frontmatter: GezelFrontmatterSchema,
  sections: z.array(GezelSectionSchema),
  source: z.string(),
});
export type ParsedGezel = z.infer<typeof ParsedGezelSchema>;

const GezelSummaryObject = z.object({
  id: EntityIdSchema,
  name: z.string(),
  description: z.string().optional(),
  role: z.string().optional(),
  /** Mirrors `GezelFrontmatter.roleBasedName`. */
  roleBasedName: z.string().optional(),
  /** Mirrors `GezelFrontmatter.gender`. */
  gender: GezelGenderSchema.optional(),
  model: z.string().optional(),
  provider: ProviderNameSchema.optional(),
  reasoningEffort: z.string().optional(),
  /** Mirrors `GezelFrontmatter.factualWriting`. */
  factualWriting: z.boolean().optional(),
  /**
   * Resolved: this gezel writes under the citation rule by role or setting.
   * Document surfaces default to such a gezel; computed by the daemon so no
   * client keeps its own copy of the role rules.
   */
  writesFactually: z.boolean().optional(),
  /** Mirrors `GezelFrontmatter.tuningProfile`. */
  tuningProfile: TuningProfileIdSchema.optional(),
  /** Mirrors `GezelFrontmatter.suggestedTuningProfile`. */
  suggestedTuningProfile: TuningProfileIdSchema.optional(),
  numCtx: z.number().int().positive().optional(),
  autoRecall: z.boolean().optional(),
  /** Mirrors `GezelFrontmatter.retrieval`. */
  retrieval: RetrievalPolicySchema.optional(),
  font: z.string().optional(),
  /** Mirrors `GezelFrontmatter.voice` — Kokoro TTS voice id. */
  voice: z.string().optional(),
  /** Mirrors `GezelFrontmatter.templateId` when the gezel came from a gilde template. */
  templateId: z.string().optional(),
  /** Mirrors `GezelFrontmatter.templateVersion`. */
  templateVersion: z.string().optional(),
  /** Mirrors `GezelFrontmatter.sandboxCopilot`. */
  sandboxCopilot: z.boolean().optional(),
  /** Mirrors `GezelFrontmatter.claudePermissionMode`. */
  claudePermissionMode: ClaudePermissionModeSchema.optional(),
  /** Mirrors `GezelFrontmatter.codexPermissionMode`. */
  codexPermissionMode: CodexPermissionModeCompatSchema.optional(),
  /**
   * Mirrors `GezelFrontmatter.fixedFunction`. Present means this gezel
   * skips the LLM and forwards messages to an MCP tool. The UI uses
   * its presence to render a sidebar badge, hide LLM controls in the
   * edit dialog, and replace the about pane with a "Forwards to: …"
   * affordance.
   */
  fixedFunction: FixedFunctionConfigSchema.optional(),
  icon: z.string().optional(),
  /**
   * The resolved poppetje character data for this gezel. Inlined on
   * every list/detail response so the UI can render the parametric SVG
   * figure without a follow-up round-trip. Generated from the gezel id
   * on first read; persisted thereafter (so re-rolling the catalog
   * later doesn't drift existing characters).
   */
  poppetje: PoppetjeSchema.optional(),
  /** Mirrors `GezelFrontmatter.iconOverride`. */
  iconOverride: z.boolean().optional(),
  /** Mirrors `GezelFrontmatter.recognition`. */
  recognition: z.enum(['auto', 'always', 'off']).optional(),
  /**
   * Where this gezel lives. `global` (the default when absent — back-compat
   * with every gezel on disk before this field existed) is the install-wide
   * roster under `~/.gezel/gezels/`. `project` is a project-local gezel
   * defined in a workspace `.gezel/` folder — its id is the encoded
   * `proj__<projectId>__<localId>` form (see `encodeProjectGezelId`). The UI
   * badges project-scoped gezels and the roster only surfaces them inside
   * their own project.
   */
  scope: z.enum(['global', 'project']).optional(),
  /**
   * Filesystem ownership boundary, distinct from `scope` above. Shared gezel
   * identity lives in the installer-managed machine root; chats, memories,
   * growth, credentials, and installed toolsets remain in the user home.
   */
  storageScope: z.enum(['user', 'machine-shared']).optional(),
  /** Mirrors `GezelFrontmatter.traits`. */
  traits: z.array(GezelTraitSchema).optional(),
  /** Mirrors `GezelFrontmatter.character`. */
  character: GezelCharacterSchema.optional(),
  /**
   * Lightweight growth summary (level + pending level-up flag),
   * hydrated from growth.json and inlined on list/detail responses —
   * like `poppetje` — so the roster badge and Growth-tab dot render
   * without N+1 follow-up requests.
   */
  growth: GezelGrowthSummarySchema.optional(),
  updatedAt: z.string(),
});
// Keep API response declarations referring to these shared shapes by name.
export interface GezelSummaryZodSchema extends z.ZodObject<(typeof GezelSummaryObject)['shape']> {}
export const GezelSummarySchema: GezelSummaryZodSchema = GezelSummaryObject;
export type GezelSummary = z.infer<typeof GezelSummarySchema>;

const GezelDetailObject = GezelSummarySchema.extend({
  parsed: ParsedGezelSchema,
  about: z.string(),
  /**
   * Optional contents of the per-gezel `tools.md` file. When present
   * (non-null), fully replaces the auto-injected `## Tools available
   * this turn` block in the system prompt. Power-user opt-in: the
   * gezel's owner accepts responsibility for keeping the listing
   * accurate as the install's registered tools evolve. `null` (the
   * default) means no override file exists and the runtime renders
   * the auto-block from the live MCP bridge.
   */
  toolsMd: z.string().nullable().default(null),
});
export interface GezelDetailZodSchema extends z.ZodObject<(typeof GezelDetailObject)['shape']> {}
export const GezelDetailSchema: GezelDetailZodSchema = GezelDetailObject;
export type GezelDetail = z.infer<typeof GezelDetailSchema>;

/**
 * One MCP tool invocation captured during an assistant turn. Persisted on
 * the `ChatMessage` so the UI can still show "here's the tools/thinking
 * that produced this reply" after the stream has closed and the record
 * has been reloaded from disk.
 *
 * `argsSummary` is a short human-readable preview of the non-bulky
 * arguments (e.g. `gezel: "Maya"`, `path: "tests/x.spec.ts"`). Bulky
 * fields like `content` are omitted; values are truncated.
 */
/**
 * Image content blocks returned by an MCP tool result (most commonly
 * `browser_snapshot` / `browser_take_screenshot` from `@playwright/mcp`).
 * The provider's image persister writes the bytes into the project's
 * artifacts/ tree under a per-session subfolder and stores the resulting
 * relative path here. The UI fetches the bytes via the standard
 * `/api/projects/:id/artifacts/read?path=…&raw=1` endpoint.
 */
export const ToolCallImageSchema = z.object({
  /** Path relative to the project's artifacts/ root (e.g. `sessions/2026-04-19_143015_snake-test/tool-3-img-0.png`). */
  path: z.string(),
  /** MIME type of the image, used by the UI to set the right `<img>` src URL. */
  mimeType: z.string(),
});
export type ToolCallImage = z.infer<typeof ToolCallImageSchema>;

/**
 * Audio attachment surfaced alongside a tool call. Created by
 * `synthesize_speech` (TTS narration) and `transcribe_audio`'s caller
 * when they want the source audio rendered in the chat row.
 *
 * The bridge's audio persister writes the WAV bytes into the project's
 * artifacts/ tree (per-session subfolder, parallel to ToolCallImage)
 * and stores the resulting relative path here. The UI fetches the
 * bytes via the standard artifact-blob endpoint and renders an
 * `<audio>` widget.
 */
export const ToolCallAudioSchema = z.object({
  /** Path relative to the project's artifacts/ root. */
  path: z.string(),
  /** MIME type, e.g. `audio/wav`. */
  mimeType: z.string(),
  /** Duration in seconds when known — used by the UI to show length without preloading the blob. */
  durationSeconds: z.number().optional(),
  /** Voice id used to produce this audio (TTS only). */
  voice: z.string().optional(),
});
export type ToolCallAudio = z.infer<typeof ToolCallAudioSchema>;

/**
 * Video attachment surfaced alongside a tool call. Created by
 * `generate_video` (the local diffusers engine). Unlike images/audio the
 * bytes are NOT base64-embedded in the tool result — a multi-MB mp4 in
 * the transcript would be ruinous — so the tool reports the already-
 * written artifact PATH via MCP `structuredContent`, and the UI streams
 * it from the standard artifact-blob endpoint into a `<video>` player.
 */
export const ToolCallVideoSchema = z.object({
  /** Path relative to the project's artifacts/ root (e.g. `generated/video-123.mp4`). */
  path: z.string(),
  /** MIME type, e.g. `video/mp4`. */
  mimeType: z.string(),
  /** Optional poster-frame artifact path for the `<video poster>` attribute. */
  posterPath: z.string().optional(),
});
export type ToolCallVideo = z.infer<typeof ToolCallVideoSchema>;

/**
 * One step in a tool card's roadmap snapshot. Status is resolved
 * server-side at event time from the task's step lifecycle
 * (`completedAt` / `activeStepId`) — never from step order, which lies
 * for craftbooks whose review steps loop back.
 */
export const ToolCardStepSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.enum(['done', 'active', 'pending']),
});
export type ToolCardStep = z.infer<typeof ToolCardStepSchema>;

/**
 * Rich inline card for an `invoke_craftbook` tool call: the chat
 * transcript's "a craftbook just started" receipt — craftbook identity,
 * the created task, and the step roadmap at that moment.
 */
export const CraftbookStartCardSchema = z.object({
  kind: z.literal('craftbook-start'),
  craftbookId: z.string(),
  craftbookName: z.string(),
  /** Task ref `projectId/num`. */
  taskRef: z.string(),
  /** The TASK's project — may differ from the session's when invoked cross-project. */
  projectId: z.string(),
  /** Task status at event time. */
  status: z.string(),
  activeStepId: z.string().optional(),
  steps: z.array(ToolCardStepSchema),
  /** True when the call idempotently returned an already-running task. */
  reused: z.boolean().optional(),
  /**
   * The craftbook declares it works better with the External services
   * capability. The UI nudges (with the optional author rationale) only
   * while the resolved security policy has it disabled.
   */
  recommendsExternalServices: z.object({ reason: z.string().optional() }).optional(),
});
export type CraftbookStartCard = z.infer<typeof CraftbookStartCardSchema>;

/**
 * Slimmer inline card for an `advance_task_step` tool call: which step
 * completed, which is now active, and the roadmap moved forward.
 */
export const TaskStepAdvanceCardSchema = z.object({
  kind: z.literal('task-step-advance'),
  craftbookId: z.string(),
  craftbookName: z.string(),
  taskRef: z.string(),
  projectId: z.string(),
  status: z.string(),
  completedStepId: z.string(),
  completedStepName: z.string().optional(),
  /** Absent when the advance took the task terminal (complete/canceled). */
  activeStepId: z.string().optional(),
  activeStepName: z.string().optional(),
  steps: z.array(ToolCardStepSchema),
});
export type TaskStepAdvanceCard = z.infer<typeof TaskStepAdvanceCardSchema>;

/**
 * Typed payload behind the rich inline cards the chat transcript renders
 * for specific tools, extracted server-side from MCP `structuredContent`
 * (chat/tool-cards.ts). A card is a SNAPSHOT-AT-EVENT-TIME receipt: it
 * records what was true when the tool completed and never claims to be
 * live — the task rail/tab is the live view, one click away. Add new
 * card kinds here as more tools earn rich renderings.
 */
export const ToolCallCardSchema = z.discriminatedUnion('kind', [
  CraftbookStartCardSchema,
  TaskStepAdvanceCardSchema,
]);
export type ToolCallCard = z.infer<typeof ToolCallCardSchema>;

/** One numbered piece of evidence a factual-mode gezel was shown, as `[n]`. */
export const GroundingEvidenceSchema = z.object({
  n: z.number().int().positive(),
  /** Indexed context injected with the turn, a tool result, or a file the person attached. */
  kind: z.enum(['retrieval', 'tool']),
  title: z.string().optional(),
  /** `knowledge://…`, a project path, or a web URL — whatever opens the source. */
  ref: z.string().optional(),
  /** The tool that produced it, for `kind: 'tool'`. */
  tool: z.string().optional(),
  /** The start of what the model saw, for a hover card. */
  excerpt: z.string().max(800).optional(),
  /**
   * The query that calculated it, for a table query: the person sees the
   * working behind a number instead of taking a sum on trust.
   */
  query: z.string().max(2000).optional(),
});
export type GroundingEvidence = z.infer<typeof GroundingEvidenceSchema>;

export const MessageGroundingSchema = z.object({
  /** Evidence the reply cites, plus any the turn added; numbers are session-wide. */
  evidence: z.array(GroundingEvidenceSchema),
  counts: z.object({
    supported: z.number().int().nonnegative(),
    cited: z.number().int().nonnegative(),
    unattributed: z.number().int().nonnegative(),
    uncited: z.number().int().nonnegative(),
    unsupported: z.number().int().nonnegative(),
    badCitation: z.number().int().nonnegative(),
  }),
  /** Sentences that state facts no evidence shows, worst first. */
  problems: z
    .array(
      z.object({
        text: z.string(),
        status: z.enum(['uncited', 'unsupported', 'bad-citation']),
        missing: z.array(z.string()),
      }),
    )
    .max(20),
});
export type MessageGrounding = z.infer<typeof MessageGroundingSchema>;

export const ChatMessageToolCallSchema = z.object({
  name: z.string(),
  /** Original provider operation; `name` is the canonical runtime operation. */
  providerToolName: z.string().optional(),
  /**
   * ISO timestamp of the call's START. Optional: absent on every message
   * persisted before this field existed, so readers must not assume it.
   * End time derives as `at + durationMs`. This is what gives replay
   * (run recordings, the eval movie pipeline) intra-turn ordering with
   * absolute time — array order alone cannot place calls on a timeline.
   */
  at: z.string().optional(),
  durationMs: z.number(),
  success: z.boolean(),
  errorMessage: z.string().optional(),
  /** File path the tool touched, for the References pane. */
  path: z.string().optional(),
  /** Ordered file paths touched by a batched filesystem tool. */
  paths: z.array(z.string()).optional(),
  /** Compact, human-readable one-liner ("→ Freja: update the game loop · file: workspace/index.html"). */
  argsSummary: z.string().optional(),
  /**
   * The tool call's FULL arguments, rendered as readable text (field by
   * field, bulky values shown in full — not truncated like
   * `argsSummary`). Surfaced in the UI behind an expand + copy so a user
   * can verify exactly what a handoff/edit actually sent without digging
   * through the debug log. Capped (~100 KB) server-side; longer blobs get
   * a truncation marker. Same exposure stance as `argsSummary` — MCP tool
   * arguments are not a secret vector in this codebase (secrets live in
   * the toolset-config path), so this is not separately redacted.
   */
  argsFull: z.string().optional(),
  /**
   * Names of the arguments the call was made with, in the order given. A
   * rebuilt transcript cannot replay the values, and without the names it
   * shows the call as if it took only a path, which a model then copies.
   * Absent on records written before this field existed.
   */
  argKeys: z.array(z.string()).optional(),
  /** Short full response, or a bounded beginning/end summary for a long response. */
  resultText: z.string().optional(),
  /** True when `resultText` is a bounded summary rather than the complete response. */
  resultTruncated: z.boolean().optional(),
  /** Provider context cap clipped this result; independent of the UI summary above.
   * Absent on older records or providers that do not report delivery metadata. */
  deliveredResultTruncated: z.boolean().optional(),
  /** Image artifacts the tool returned (e.g. browser_snapshot screenshots). */
  images: z.array(ToolCallImageSchema).optional(),
  /** Audio artifacts the tool returned (e.g. synthesize_speech WAV). */
  audios: z.array(ToolCallAudioSchema).optional(),
  /** Video artifacts the tool returned (e.g. generate_video mp4). */
  videos: z.array(ToolCallVideoSchema).optional(),
  /**
   * Unified diff describing the change a surgical-edit tool made
   * (`replace_in_file`, `apply_patch`, `insert_at_marker`). Used by the UI
   * to render an inline diff under the tool-call row. Capped at ~100KB
   * server-side; larger diffs are truncated with a marker line.
   */
  diff: z.string().optional(),
  addedLines: z.number().int().nonnegative().optional(),
  removedLines: z.number().int().nonnegative().optional(),
  /** Rich inline card payload for tools with special renderings — see ToolCallCardSchema. */
  card: ToolCallCardSchema.optional(),
  /**
   * Offset into the turn's `ChatMessage.reasoning` string marking where
   * this call fired — the same trick `intents[].afterChars` plays on
   * `content`. Lets the collapsed Thinking expander splice a small
   * marker into the trace at the spot the model stopped deliberating
   * and acted, so an expanded trace reads in causal order instead of as
   * one undifferentiated block above an unrelated tool list.
   *
   * Sourced from the PROVIDER's running reasoning length
   * (`LLMSession.getCurrentTurnReasoningLength`), never from a
   * manager-side count of `reasoning_delta` events: the persisted trace
   * is whatever `getLastTurnReasoning()` returns, which several local
   * providers build by extracting `<think>` blocks per tool-loop
   * iteration rather than from the delta stream. An offset into a
   * different string would drift silently.
   *
   * Absent for providers that don't implement the getter, and on every
   * message written before this field existed — the expander then
   * renders the plain trace it always did.
   */
  afterReasoningChars: z.number().int().min(0).optional(),
});
export type ChatMessageToolCall = z.infer<typeof ChatMessageToolCallSchema>;

/**
 * Provenance for a chat thread whose interaction loop is owned by another
 * application. Gezel mirrors these threads for visibility, history, and
 * memory extraction, but must never accept composer sends into them.
 */
export const ChatSessionSourceSchema = z.object({
  kind: z.literal('external'),
  /** Stable integration id, e.g. `pi`. */
  appId: z.string().min(1),
  /** Human-facing application name, e.g. `Pi`. */
  appName: z.string().min(1),
  /** The external application's stable conversation/session identifier. */
  externalConversationId: z.string().min(1),
  /** External threads are ledger views; the owning app controls replies. */
  readOnly: z.literal(true),
  /** Working-directory hint supplied by the external app, when available. */
  workingDirectory: z.string().optional(),
  /** Project id/name hint supplied by the external app, when available. */
  projectHint: z.string().optional(),
});
export type ChatSessionSource = z.infer<typeof ChatSessionSourceSchema>;

/**
 * User-facing facts about a persisted automatic context compaction.
 *
 * This metadata is deliberately display-only: the synthesized message's
 * `content` is still the only text replayed to the model. Keeping the facts
 * beside that message lets the chat timeline explain what happened after a
 * reload without injecting context-pressure narration into the model prompt.
 */
export const ContextCompactionSchema = z.object({
  removedCount: z.number().int().nonnegative(),
  contextWindow: z.number().int().positive(),
  estimatedTokensBefore: z.number().int().nonnegative(),
  compactionCount: z.number().int().positive(),
  autoCompactRatio: z.number().positive().max(1),
});
export type ContextCompaction = z.infer<typeof ContextCompactionSchema>;

/**
 * A single turn in an agent chat. Stored in memory while a chat session is
 * active; dropped when the session ends or the daemon restarts.
 *
 * `from` is set when a message was injected by another gezel via
 * `messageGezel` — the role stays `'user'` so provider schemas work
 * unchanged, but the UI uses this metadata to render the bubble as an
 * inter-gezel handoff rather than a human composer turn.
 */
const ChatMessageObject = z.object({
  /** Stable per-message identity and durable foreground turn state, when supplied by the host. */
  id: z.string().optional(),
  status: z.enum(['complete', 'streaming', 'interrupted', 'error']).optional(),
  error: z.string().optional(),
  stopReason: z.enum(['stop', 'length', 'cancelled']).optional(),
  providerId: ProviderNameSchema.optional(),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  at: z.string(),
  /** Durable per-turn execution hint; never a filesystem authorization grant. */
  fileTurnIntent: FileTurnIntentSchema.optional(),
  from: z
    .object({
      gezelId: z.string(),
      gezelName: z.string(),
      /**
       * The SENDER's session id — the durable per-edge record of which
       * thread this message came from. `session.parentSession` only says
       * which session first opened the thread (stable containment);
       * this field is the ground truth for every individual delegation
       * edge, including later senders into an existing session. Optional:
       * absent on messages persisted before the field existed.
       */
      sessionId: z.string().optional(),
      /** How the sender reached this session; mirrors SessionParent.kind. */
      kind: z.enum(['delegation', 'consultation', 'task-entry', 'task-handoff']).optional(),
    })
    .optional(),
  /**
   * Real files the assistant reply named in its body text — artifacts
   * drawer and workspace tree alike. Populated on save by the
   * server-side reference parser, and used by the chat UI to render a
   * chip row under the bubble and to linkify inline code spans that
   * match a real file. Back-stops Copilot's tool-call blindspot and any
   * "AI wrote a file outside the MCP tools" path.
   */
  referencedFiles: z.array(ReferencedFileSchema).optional(),
  /**
   * The finished file a `task-wrapup` message hands over. The chat renders
   * it as a card closing the bubble rather than one path in a list, so the
   * deck the person asked for is not buried among the sources and outlines
   * the task made on the way. Always also present in `referencedFiles`.
   */
  deliverable: TaskDeliverableSchema.optional(),
  /**
   * Pictures another gezel made in the turn this message relays (a
   * delegation's reply). The reply's words reach the sender's chat, but the
   * pictures belong to the recipient's tool calls, so without this the person
   * saw them only in the recipient's thread while the sender's model, given
   * no path, invented a link. `projectId` names the project whose artifacts
   * hold them: the recipient's, which a cross-project delegation does not share.
   */
  relayedImages: z
    .object({
      projectId: z.string(),
      images: z.array(ToolCallImageSchema).min(1),
    })
    .optional(),
  /**
   * The artifact-only projection of {@link referencedFiles}, still
   * written so an older `@bendyline/gezel-cli` (or any out-of-tree
   * reader) keeps working against a session file this daemon wrote.
   * Read `referencedFiles` in new code — this field cannot represent a
   * workspace path.
   *
   * @deprecated superseded by `referencedFiles`
   */
  referencedArtifacts: z.array(z.string()).optional(),
  /**
   * Task refs (`<projectId>/<num>`) the assistant reply mentioned. Same
   * shape as `referencedFiles` — populated on save, gated on the
   * ref actually existing in the task store, surfaced in the chat
   * bubble as click-through chips. Catches the common "I created task
   * gezel-ux-roadmap/2" mention so the user can jump to it without
   * scrolling the body for the ref.
   */
  referencedTasks: z.array(z.string()).optional(),
  /**
   * Indexed-context sources consulted for THIS user turn (proactive
   * retrieval). `injectedBytes` is the exact UTF-8 size of the complete RAG
   * block prepended to the provider prompt, including its trust-boundary
   * framing. Newer messages also keep each hit's exact injected excerpt so
   * the UI can disclose what the model saw; older citation-only messages
   * remain valid.
   */
  retrieval: z
    .object({
      injectedBytes: z.number().int().nonnegative().optional(),
      hits: z.array(
        z.object({
          source: RetrievalSourceSchema,
          projectId: z.string().optional(),
          path: z.string().optional(),
          line: z.number().int().positive().optional(),
          lineEnd: z.number().int().positive().optional(),
          score: z.number(),
          /** Knowledge-catalog provenance for non-file retrieval hits. */
          uri: z.string().optional(),
          title: z.string().optional(),
          catalogId: z.string().optional(),
          catalogVersion: z.string().optional(),
          /** Exact source excerpt included in the provider prompt. */
          injectedText: z.string().optional(),
          /** UTF-8 size of `injectedText`; avoids character/byte ambiguity. */
          injectedBytes: z.number().int().nonnegative().optional(),
        }),
      ),
    })
    .optional(),
  /**
   * What connectors brought into THIS user turn because the person named it:
   * a web address in the message that has a saved copy in the project. The
   * turn's prompt carried each one's synopsis, passages and file path; the
   * bubble links to the saved copy. An entry with a `reason` and no `path`
   * records an attempt that failed. See docs/prompt-connectors.md.
   */
  inclusions: z.array(PromptInclusionSchema).max(12).optional(),
  /**
   * Factual writing: the numbered evidence this reply's `[n]` markers refer
   * to, and what the deterministic citation check found. Present only on
   * replies from a gezel writing in factual mode.
   */
  grounding: MessageGroundingSchema.optional(),
  /**
   * Tool calls the assistant fired during this turn. Populated on the
   * final assistant message; the UI renders them as a collapsible
   * "thinking" expando above the reply body so the user can still see
   * what ran even after the live stream has closed.
   */
  toolCalls: z.array(ChatMessageToolCallSchema).optional(),
  /**
   * Phase announcements the model emitted via Copilot's `report_intent`
   * tool during this turn. Each entry carries the intent label and an
   * `afterChars` offset into `content` marking where (in the final
   * reply) the intent fired. The UI splices them back in as horizontal
   * dividers at those offsets so long multi-phase turns are visually
   * segmented. `content` itself stays free of intent text — model
   * replay and history export are unaffected. Copilot-only; other
   * providers don't emit these.
   */
  intents: z
    .array(
      z.object({
        label: z.string(),
        afterChars: z.number().int().min(0),
      }),
    )
    .optional(),
  /**
   * Set when the assistant turn invoked `ask_user_question`. Lets the
   * chat UI correlate the question card with the exact bubble that
   * asked it, mirroring how `toolCalls` is captured. The Question
   * itself lives in the per-project questions file; this id is just
   * the foreign key.
   */
  pendingQuestionId: z.string().optional(),
  /**
   * Marks the message as a system-generated synthesis rather than a real
   * model turn.
   *
   * - `'compaction-summary'` — a synthesized "[Earlier in this
   *   conversation: …]" message the compaction path inserts after the
   *   turns it summarized. It is the boundary of what the model is shown
   *   (`modelContextStart`); the turns before it stay in the thread for
   *   the person.
   * - `'context-loop-halt'` — runtime ended a runaway tool-loop turn
   *   gracefully and recorded a placeholder so the loop wouldn't keep
   *   re-entering.
   * - `'turn-aborted'` — provider threw mid-turn (repeat-tracker,
   *   failure-tracker, or any other unhandled error). Without this
   *   record the drained tool calls and the abort warning would only
   *   live in the client-side streaming slot — refreshing or copying a
   *   debug bundle would lose them. Content is whatever streamed
   *   (often empty); the abort message lives in `warnings`.
   * - `'growth-announcement'` — deterministic level-up announcement the
   *   growth engine appends to the gezel's most recent session ("I just
   *   reached level N…"). First-person and factually true, but not a
   *   real model turn.
   * - `'craftbook-launch'` — the chat composer created a craftbook task
   *   directly from the user's message. Carries one `toolCalls` entry
   *   shaped like an `invoke_craftbook` call with its start card, so the
   *   transcript shows the same receipt a model-invoked launch gets and a
   *   stateless provider's rebuild replays the task ref as evidence.
   * - `'keurmeester-notice'` — the Keurmeester stepped in on a stalled
   *   turn: one-line diagnosis + what was done, dropped into the thread
   *   before the granted recovery continuation runs.
   * - `'task-wrapup'` — a task launched from this thread finished; the
   *   thread's gezel tells the owner what was made, with the files it wrote
   *   as `referencedFiles` and the finished one as `deliverable`.
   * - `'crew-introduction'` — a gezel was hired for a task launched from
   *   this thread, or by this thread's gezel in conversation; the thread
   *   introduces them.
   *
   * UI renders these as muted bubbles; the model sees them as normal
   * assistant turns (the role label is what matters to the API).
   */
  synthetic: z
    .enum([
      'compaction-summary',
      'context-loop-halt',
      'turn-aborted',
      'growth-announcement',
      'keurmeester-notice',
      'craftbook-launch',
      'task-wrapup',
      'crew-introduction',
    ])
    .optional(),
  /**
   * Present on a synthetic `compaction-summary` message. The UI renders this
   * as an explicit context-maintenance marker (including the effective token
   * window and number of messages summarized) rather than pretending it was
   * an ordinary assistant reply.
   */
  contextCompaction: ContextCompactionSchema.optional(),
  /**
   * Present on a synthetic `crew-introduction` message: the gezels it
   * introduces, so the UI can show each as a card with their portrait. The
   * message text carries the same facts for the model.
   */
  crewIntroduction: CrewIntroductionSchema.optional(),
  /**
   * On a `task-wrapup`: the gezel who made the deliverable (the owner of the
   * step that produced it, else the task assignee), so the card can credit
   * them by face.
   */
  makerGezelId: z.string().optional(),
  /**
   * Display flag: the model sees this message as normal history, but the
   * chat transcript UI only renders it in debug mode. Set on
   * machine-authored facilitation seeds that would only be noise to the
   * reader — e.g. a project-type page's `reaction` seed ("[Checkers page]:
   * Your opponent played c3-d4. Board now: …") when the reaction opts in
   * via `hideSeed`. Unlike `synthetic` (a muted-but-visible bubble), a
   * `hidden` message is omitted from ordinary timelines while still
   * opening the assistant's streaming slot.
   */
  hidden: z.boolean().optional(),
  /**
   * This user message was delivered from the session's mid-turn queue
   * as a nudge — typed while the previous turn was still streaming and
   * held until it finished (contiguous nudges merge into one message).
   * Display-only marker: the model sees a normal user turn; the UI
   * renders a small "nudged" chip on the bubble.
   */
  nudge: z.boolean().optional(),
  /**
   * The prompt draft (`artifacts/prompts/<draftId>/`) this user message was
   * sent from. Display-only: the model never sees it, and the draft may since
   * have been swept, so the UI must treat a dangling id as "no prompt to
   * open" rather than an error.
   */
  draftId: z.string().optional(),
  /**
   * The machinery — not the human — authored this `role: 'user'` message.
   * Task dispatch seeds, step handoffs, and project-page reaction seeds
   * all arrive as user turns because that is the only role a provider
   * will accept mid-conversation, but the person never typed them.
   *
   * Display-only marker: the model still sees an ordinary user turn, and
   * the UI hides it outside debug mode and labels it **System** there. Without it the
   * flagship Home thread opened with "YOU · call `advance_task_step` to
   * hand off" — internal plumbing quoted back at the user in their own
   * voice, which reads as a bug and undoes the warm-companion framing the
   * whole product rests on.
   *
   * Set from the turn's `messageOrigin` (service-side `TurnMessageOrigin`);
   * an enum rather than a boolean so a future dispatch/reaction split can
   * widen it without a second field. Messages written before this field
   * existed are inferred at read time — see `Store.listTimeline`.
   */
  origin: z.enum(['system']).optional(),
  /**
   * Persistent warnings attached to this assistant turn — fabricated
   * tool-use detection, degraded provider state, etc. The streaming
   * `warning` events show during the live render but vanish when the
   * slot is replaced by the persisted message; this field carries the
   * same text into history so the bubble keeps showing the banner on
   * reload. Populated by the chat manager just before `events.publish`
   * fires the `complete` event.
   */
  warnings: z.array(z.string()).optional(),
  /**
   * Chain-of-thought captured during this turn. Local providers
   * (ollama, llama-cpp, mlx, ds4) extract `<think>…</think>` /
   * `<reasoning>…</reasoning>` tagged blocks during commit so they
   * don't pollute the visible reply; Copilot captures its
   * `assistant.reasoning_delta` stream; Anthropic captures
   * `thinking_delta` events. All stash the text here so the chat
   * bubble can render it behind a collapsed "Thinking" expander
   * instead of dropping it when the live stream closes. OpenAI
   * Responses hides reasoning server-side and leaves this unset.
   * Empty / whitespace-only captures are dropped.
   */
  reasoning: z.string().optional(),
  /**
   * Observed wall-clock span of the streamed private-reasoning trace,
   * measured from the first `reasoning_delta` to the last. Optional
   * because older messages and providers that only expose reasoning at
   * commit time have no trustworthy phase timing.
   */
  reasoningDurationMs: z.number().int().nonnegative().optional(),
  /** What the reply cost in US dollars, from providers that report it (OpenRouter). */
  costUsd: z.number().nonnegative().optional(),
  /**
   * Tool-call bodies the model emitted that the salvage layer
   * couldn't parse — the literal text from `<|tool_call|>` markers
   * (or prose-shaped `name(args)` attempts) that failed both the
   * structured-call channel AND the repair pipeline. Surfaced here so
   * a debug bundle for "model attempted a tool call but couldn't form
   * it correctly" turns can show what the model actually produced.
   * Without this the diagnostic disappears into provider logs.
   *
   * Populated by the MLX provider when retry budget exhausts. Other
   * providers may add their own equivalents later. Truncated to a few
   * hundred chars per body in the populator so a long fabricated body
   * doesn't blow up the session file.
   */
  attemptedToolCalls: z
    .array(
      z.object({
        body: z.string(),
        reason: z.string().optional(),
      }),
    )
    .optional(),
  /**
   * Text descriptions of images this message embedded, for models that can't
   * see. `content` keeps the user's literal markdown (so the thumbnail still
   * renders and the composer can round-trip it); the digest rides alongside and
   * is spliced into the model-visible text at send time and again on every
   * history replay.
   *
   * This has to be persisted rather than injected per-turn: `priorMessages` is
   * rebuilt from the session record for every stateless provider, so an
   * ephemeral digest would make a turn-1 screenshot vanish by turn 5 — after a
   * daemon restart, a provider reset, or a context-pressure rebuild — leaving
   * the model replaying a bare `![](attachments/9f3.png)`.
   */
  recognizedImages: z.array(MessageImageDigestSchema).optional(),
  /**
   * Everything the provider saw in front of the person's words on this turn:
   * the `[Current date and time: …]` line (see `prompt-clock.ts`) and any
   * per-turn preludes (retrieval context, live-preview errors, a budget
   * nudge, a turn-intent plan). Never shown; `content` stays the person's
   * words. A rebuilt session replays it so history is byte-identical to what
   * was sent: without it, an earlier user turn replays shorter than the
   * engine's saved KV (llama-server's per-session slot file) or Anthropic's
   * cached prefix, and everything after it is prefilled again. Can run to a
   * few KB when retrieval fired; that disk is the price of the cache hit.
   */
  sentPreamble: z.string().optional(),
});
/**
 * Named so the declarations that embed a message (sessions, stream events and
 * the responses that carry them) print this name rather than the whole shape
 * again. They held six copies, against the package's size budget. Named
 * through the object for the reason `GezelConfigZodSchema` (./api.ts) is.
 */
export interface ChatMessageZodSchema extends z.ZodObject<(typeof ChatMessageObject)['shape']> {}
export const ChatMessageSchema: ChatMessageZodSchema = ChatMessageObject;
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

/**
 * Machine-readable classification of a failed turn, carried beside the
 * human-readable `error` string on the chat event and persisted alongside
 * `ChatSession.lastTurnError`.
 *
 * Without this every field a structured error class carries — the incident
 * id, the engine, the crash class, the launch configuration that produced
 * it — is flattened into `Error.message` at the wire boundary and has to be
 * scraped back out of prose. The bug-report dialog reads this instead.
 *
 * Additive and fully optional: existing consumers read only `error`,
 * sessions written before this field simply lack it, and an older daemon
 * reading a newer session strips the key (Zod objects strip unknown
 * properties) rather than failing to parse.
 *
 * `code` is an open string, not an enum, so a daemon that learns a new
 * failure class cannot break a UI built against an older core. Known
 * values: `native-engine-crash`, `turn-aborted`, `capacity-denied` — plus
 * any Node errno, which arrives for free because Node system errors already
 * carry a string `.code`.
 */
export const ChatTurnErrorDetailSchema = z.object({
  code: z.string().max(64).optional(),
  /** Component that failed — a provider name (`llama-cpp`) or a subsystem. */
  engine: z.string().max(64).optional(),
  /** Correlation key, also written into the engine's own incident log. */
  incidentId: z.string().max(64).optional(),
  /** Native crash class from the exit snapshot, e.g. `cuda-out-of-memory`. */
  panicKind: z.string().max(64).optional(),
  exitCode: z.number().int().nullable().optional(),
  signal: z.string().max(32).nullable().optional(),
  /**
   * Request-independent launch facts copied from the crash snapshot, which
   * is contractually free of prompts, tool arguments, and secrets. Bounded
   * by the extractor. A machine profile cannot reconstruct which model at
   * which context size with which KV type crashed; this can.
   */
  diagnostics: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
});
export type ChatTurnErrorDetail = z.infer<typeof ChatTurnErrorDetailSchema>;

/**
 * Server-sent events on the chat stream — same pattern as TaskEvent.
 * `delta` messages land while the model is still streaming; `complete`
 * marks the final assistant message; `done` closes the stream.
 */
const ChatEventVariants = [
  z.object({ type: z.literal('delta'), content: z.string() }),
  /**
   * Live private-reasoning tokens (ds4's think phase), streamed on their
   * own channel so they never mix into the visible `delta` stream, the
   * committed reply body, or the external API-compat forwarders. The UI
   * renders them as a distinct "thinking" block that collapses into the
   * committed message's reasoning expander once `complete` lands.
   */
  z.object({ type: z.literal('reasoning_delta'), content: z.string() }),
  z.object({ type: z.literal('complete'), message: ChatMessageSchema }),
  /**
   * The user submitted a message, but a cold provider session is still being
   * created. Project timelines render this as a temporary pending row until
   * the durable `user_message` or a terminal `error` arrives.
   */
  z.object({ type: z.literal('user_message_pending'), preview: z.string() }),
  /**
   * Emitted right after the user's message is appended to the session
   * record. The legacy session-scoped UI inserted user messages locally
   * before POSTing, so it didn't need this — but the project + global
   * envelope streams need it so the interleaved timeline can render the
   * user's bubble immediately, before any assistant deltas.
   */
  z.object({ type: z.literal('user_message'), message: ChatMessageSchema }),
  /**
   * Emitted when the assistant invokes an MCP tool (OpenAI + Mock paths
   * only — Copilot runs tools inside its subprocess, invisible to us).
   * The UI surfaces these as "thinking" breadcrumbs.
   */
  z.object({
    type: z.literal('tool'),
    name: z.string(),
    providerToolName: z.string().optional(),
    /** ISO start-of-call timestamp; see ChatMessageToolCallSchema.at. */
    at: z.string().optional(),
    durationMs: z.number(),
    success: z.boolean(),
    errorMessage: z.string().optional(),
    /**
     * File path the tool touched (if any). Set for tools that take a `path`
     * argument: readFile, writeFile, read_artifact, write_artifact,
     * read_document, write_document. Lets the UI build a References panel
     * without guessing.
     */
    path: z.string().optional(),
    /** Ordered file paths touched by a batched filesystem tool. */
    paths: z.array(z.string()).optional(),
    /**
     * Compact human-readable preview of the non-bulky arguments. Example:
     * `gezel: "Maya", message: "what's the status of..."`. Values are
     * truncated and bulky fields like `content` are omitted. Used by the
     * UI to render a useful in-progress tool line instead of just the
     * tool name.
     */
    argsSummary: z.string().optional(),
    /** Full, readable args for the expand + copy affordance. See the persisted `ChatMessageToolCall.argsFull`. */
    argsFull: z.string().optional(),
    /** Short full response, or a bounded beginning/end summary. */
    resultText: z.string().optional(),
    /** True when `resultText` is a bounded summary rather than the complete response. */
    resultTruncated: z.boolean().optional(),
    deliveredResultTruncated: z.boolean().optional(),
    /**
     * Image artifacts the tool returned (most commonly browser screenshots).
     * Paths are relative to the project's artifacts/ root and resolved
     * to URLs by the UI via the artifact-read endpoint.
     */
    images: z.array(ToolCallImageSchema).optional(),
    /**
     * Audio artifacts the tool returned (synthesize_speech narrations,
     * voice memos transcribed via transcribe_audio). Same artifact-path
     * resolution as `images`.
     */
    audios: z.array(ToolCallAudioSchema).optional(),
    /**
     * Video artifacts the tool returned (`generate_video`). Same
     * artifact-path resolution as `images`; rendered as a `<video>`
     * player in the chat row.
     */
    videos: z.array(ToolCallVideoSchema).optional(),
    /**
     * Unified diff describing the change a surgical-edit tool made
     * (`replace_in_file`, `apply_patch`, `insert_at_marker`). Streams to the
     * UI mid-turn so the chat bubble can render an inline diff under
     * the tool-call row even before the assistant message is finalized.
     */
    diff: z.string().optional(),
    addedLines: z.number().int().nonnegative().optional(),
    removedLines: z.number().int().nonnegative().optional(),
    /** Rich inline card payload for tools with special renderings — see ToolCallCardSchema. */
    card: ToolCallCardSchema.optional(),
  }),
  z.object({
    type: z.literal('error'),
    error: z.string(),
    // Not `detail` — three sibling variants in this union already use that
    // name for free-form progress prose, and one union with two meanings for
    // one key is a trap.
    errorDetail: ChatTurnErrorDetailSchema.optional(),
  }),
  /**
   * The running turn was intentionally stopped through the cancellation
   * surface. This is terminal for the live UI, but is deliberately not an
   * error: it must not poison the session or render failure recovery UI.
   */
  z.object({ type: z.literal('cancelled') }),
  z.object({ type: z.literal('done') }),
  /**
   * Emitted when a turn ends up waiting in the provider queue for more
   * than a brief grace period (~200ms). `aheadOf` is an approximate
   * count of turns that will dispatch before this one. The UI replaces
   * its "thinking" indicator with a numbered place-in-line diagram
   * until the first `delta` or the wait clears. Sub-threshold waits don't
   * emit this event — avoids flashing the indicator on the happy path
   * where the queue is empty.
   */
  z.object({ type: z.literal('queued'), aheadOf: z.number().int().min(0) }),
  /**
   * Ollama-only: emitted for each bare framing chunk that arrives
   * on the wire without visible content / tool_calls — the
   * housekeeping pings some Ollama versions stream between actual
   * tokens. Lets the UI accumulate "···" dots in the streaming
   * bubble so the user can see "Ollama is alive on the wire" even
   * when the model isn't producing visible output. Reset on the
   * next real `delta`, `tool`, or `complete`.
   */
  z.object({ type: z.literal('wire_pulse') }),
  /**
   * Live tool-argument stream. Fired while the model is generating a
   * structured tool call — most visibly a multi-minute `write_file`
   * whose argument tokens never appear as visible `delta`s, so without
   * this channel the only signal is the accumulating wire-pulse count.
   * `name` is the tool being called ('' until the name chunk arrives);
   * `content` is the raw argument-text chunk (JSON fragments — file
   * content mid-write). The UI accumulates these into a dimmed live
   * "working" block (same pattern as `reasoning_delta`) and drops the
   * block when the corresponding `tool` event lands.
   */
  z.object({ type: z.literal('tool_args_delta'), name: z.string(), content: z.string() }),
  /**
   * Emitted when a provider tells us it's still doing work — even though
   * no visible text/tool event has arrived. Today this is wired from
   * Copilot's `session.thinking_start` / `session.thinking_stop` events,
   * which fire during server-side reasoning that otherwise looks like
   * silence. The UI treats heartbeats as activity so the "silent for Xs"
   * banner doesn't climb while the model is legitimately thinking.
   * Optional `label` carries a short phase hint ('thinking', 'tool',
   * etc.) that the streaming bubble can surface as a status line.
   */
  z.object({ type: z.literal('heartbeat'), label: z.string().optional() }),
  /**
   * Provider-side warning surfaced mid-turn (e.g. Copilot rate-limit,
   * context pressure, degraded mode). The UI renders these inline on
   * the streaming bubble so the user sees them immediately instead of
   * only finding out when the turn completes or times out.
   */
  z.object({
    type: z.literal('warning'),
    message: z.string(),
    /**
     * Optional in-app destination for a warning's inline action. Kept
     * deliberately narrow: warnings are still readable prose when an older
     * client ignores this additive field.
     */
    action: z
      .object({
        kind: z.literal('settings'),
        section: z.enum(['llamaCpp', 'mlx', 'ds4']),
        /**
         * The catalog id of the downloaded model the warning is about, when
         * it is about one (a newer version is available). A client without
         * that Settings screen names its own way to get it, such as the CLI's
         * `gezel model pull <id>`.
         */
        modelId: z.string().optional(),
      })
      .optional(),
  }),
  /**
   * Copilot-only: the model announced a phase transition via its
   * `report_intent` built-in tool (e.g. "Building cart checkout
   * flow"). UI inserts a horizontal-rule divider with the label into
   * the streaming bubble at the arrival position, then persists the
   * offset on the final assistant message so completed bubbles render
   * the same segmentation on reload.
   */
  z.object({ type: z.literal('intent'), label: z.string() }),
  /**
   * Emitted when a new message is enqueued on the per-session queue
   * because the session already has a turn in flight. The timeline
   * renders a "ghost bubble" under the session's streaming bubble
   * showing the queued text preview. Cleared via `queue_removed`.
   */
  z.object({
    type: z.literal('queue_enqueued'),
    queueId: z.string(),
    preview: z.string(),
    enqueuedAt: z.string(),
    hidden: ChatMessageSchema.shape.hidden,
    origin: ChatMessageSchema.shape.origin,
    /**
     * The entry was queued as a mid-turn nudge — the ghost bubble labels
     * it "nudge" and contiguous nudges merge into one turn on drain.
     * Full text is deliberately NOT on the event (it re-publishes on
     * every coalesce/edit); the edit affordance fetches it lazily via
     * `GET /api/sessions/:id/queue`.
     */
    nudge: z.boolean().optional(),
  }),
  /**
   * Emitted when a queued entry leaves the queue — either because
   * it started running (`reason: 'started'`, the next `user_message`
   * event follows for the same queueId / session) or because it was
   * dropped without running (`reason: 'canceled'` via user action,
   * `reason: 'rejected'` via session archive / delete / shutdown).
   */
  z.object({
    type: z.literal('queue_removed'),
    queueId: z.string(),
    reason: z.enum(['started', 'canceled', 'rejected']),
  }),
  /**
   * Effective context policy for a local or remote-local session. Emitted on
   * each turn so the live UI can show the model's token window immediately;
   * the same values are persisted on the session for reloads.
   */
  z.object({
    type: z.literal('context_window'),
    numCtx: z.number().int().positive(),
    model: z.string(),
    autoCompactRatio: z.number().positive().max(1),
    /**
     * Estimated prompt size for the turn about to run, in the same
     * chars/4 units the compaction check itself uses. Absent on older
     * daemons, which published the window without the fill.
     */
    estimatedTokens: z.number().int().nonnegative().optional(),
  }),
  /**
   * Local-provider context policy: emitted only when accumulated conversation
   * could not be compacted automatically. Normal pressure is handled without
   * a warning; this is the exceptional maintenance-failure path.
   */
  z.object({
    type: z.literal('context_warning'),
    estimatedTokens: z.number(),
    numCtx: z.number(),
    model: z.string(),
    reason: z.literal('compaction_failed').optional(),
  }),
  /**
   * Context policy: emitted right after a compaction puts a synthesized
   * "[Earlier in this conversation: …]" summary into the thread. Nothing is
   * removed from the thread: `removedCount` is how many messages the summary
   * now stands for in what the model is shown (`modelContextStart`). The UI
   * refreshes the timeline so the marker appears.
   */
  z.object({
    type: z.literal('context_compacted'),
    removedCount: z.number().int().nonnegative(),
    model: z.string(),
    /** Optional for wire compatibility with pre-context-visibility daemons. */
    numCtx: z.number().int().positive().optional(),
    estimatedTokensBefore: z.number().int().nonnegative().optional(),
    autoCompactRatio: z.number().positive().max(1).optional(),
    compactionCount: z.number().int().positive().optional(),
    mode: z.enum(['between-turn', 'mid-turn']).optional(),
  }),
  /**
   * Emitted when the chat manager detects a self-chat / compaction loop —
   * the same user-initiated send has already triggered N compactions, which
   * means the model is regenerating the same prompt → context-pressure →
   * compaction cycle without making progress. The pipeline halts the turn
   * so the user can intervene, and leaves a `context-loop-halt` message in
   * the thread, which the UI renders as a stopped-turn marker.
   */
  z.object({
    type: z.literal('context_loop'),
    compactionsThisSend: z.number().int().positive(),
    reason: z.string(),
  }),
  /**
   * Emitted when the Keurmeester (frontier quality inspector) steps in
   * on a struggling session — diagnosis delivered, action applied. The
   * UI renders a "stepped in" notice on the thread; the full case
   * record lives under `~/.gezel/keurmeester/cases/` keyed by caseId.
   */
  z.object({
    type: z.literal('keurmeester_intervention'),
    caseId: z.string(),
    gezelId: z.string(),
    gezelName: z.string(),
    action: z.string(),
    summary: z.string(),
  }),
  /**
   * Emitted once per session the first time auto-recall runs, so the UI
   * can render a "pulled N memories from prior work" chip above the first
   * assistant reply.
   */
  z.object({
    type: z.literal('recall_applied'),
    hitCount: z.number(),
    query: z.string(),
  }),
  /**
   * Emitted when a gezel posts a structured question via the
   * `ask_user_question` MCP tool. The UI re-fetches its pending
   * questions on this event so the in-chat card, Home pane, and Home
   * tab badge all light up together.
   */
  z.object({ type: z.literal('question_asked'), question: QuestionSchema }),
  /**
   * Emitted when the user submits (or declines) an answer. The UI
   * uses the same fan-out as `question_asked` to refresh every
   * surface; the chat bubble's pending card collapses to its
   * answered state.
   */
  z.object({ type: z.literal('question_answered'), question: QuestionSchema }),
  /**
   * A durable task audit event, fanned onto the project's live stream after
   * it has been appended to History. This keeps lightweight clients (most
   * notably the CLI) current without polling task files or inventing a
   * second task lifecycle bus. `task.tick` heartbeats are intentionally not
   * published; this channel is for user-meaningful changes.
   */
  z.object({
    type: z.literal('task_event'),
    eventId: z.string(),
    kind: z.string(),
    summary: z.string(),
    at: z.string(),
    taskRef: z.string().optional(),
    /**
     * Gezel responsible for the event, when History recorded one. Kept
     * separate from the human-readable summary so fixed-presentation
     * clients (notably the role-name-only CLI) can render the actor using
     * their own naming mode instead of leaking the friendly name embedded
     * in the audit prose.
     */
    gezelId: z.string().optional(),
  }),
  /**
   * Emitted when a gezel crosses a growth level threshold and a pending
   * level-up is created. The UI refreshes growth badges/dots and raises
   * a single calm OS notification when the window is hidden.
   */
  z.object({
    type: z.literal('growth_level_up'),
    gezelId: z.string(),
    gezelName: z.string(),
    toLevel: z.number().int(),
  }),
  /**
   * A gezel's XP was recomputed after it finished work. Global; the UI
   * reloads the growth surfaces for that gezel.
   */
  z.object({
    type: z.literal('growth_updated'),
    gezelId: z.string(),
    xp: z.number(),
  }),
  /**
   * llama-cpp-only: lifecycle phase of the supervised on-device engine
   * for this turn. Fills the gap between "user sent a message" and
   * "first token arrives" — long enough (up to 60-180s on a cold start)
   * that a bare "thinking" spinner reads as hung.
   *
   * Phases:
   *   - `starting`: supervisor spawned llama-server; waiting for `/health`.
   *   - `loading_model`: llama-server is mapping GGUF weights into
   *     memory / compiling Metal shaders. `progress` (0-1) is set when
   *     the stdout parser can extract a percentage.
   *   - `prefill`: request dispatched, waiting for first token.
   *   - `generating`: first token arrived; streaming in progress.
   *   - `ready`: engine is up and idle between turns. Used primarily
   *     to clear stale status labels; not expected to render prominently.
   *
   * `detail` is free-form nerdy text (e.g. "loading layer 28/40",
   * "Metal shader compile") — the UI can surface it verbatim under
   * the phase label so users who want to know what's happening can
   * see, without cluttering the happy-path status line.
   */
  z.object({
    type: z.literal('engine_phase'),
    /** Desktop engines, and a phone's on-device providers. */
    provider: z.enum(['llama-cpp', 'mlx', 'ds4', 'apple-foundation-models', 'android-mlkit']),
    phase: z.enum(['starting', 'loading_model', 'prefill', 'generating', 'ready']),
    /**
     * Human-readable subject for an ephemeral background completion. Unlike
     * `detail` (engine diagnostics), this names the user's work — for example
     * "Indexing src/app.ts". Ordinary chat turns leave it absent.
     */
    activity: z.string().optional(),
    detail: z.string().optional(),
    progress: z.number().min(0).max(1).optional(),
    ttftMs: z.number().int().nonnegative().optional(),
    /**
     * Exact cumulative completion tokens decoded so far this turn, as the
     * engine counts them (llama-server `timings.predicted_n`, MLX's
     * streamed `usage.output_tokens`). Present only on `generating`, and
     * only for engines that publish a running counter — the UI falls back
     * to an explicitly-approximate character estimate when it is absent,
     * so this field is what lets a readout drop its "≈".
     */
    outputTokens: z.number().int().nonnegative().optional(),
    /**
     * Exact decode rate right now, engine-measured over the generation
     * phase alone (llama-server `timings.predicted_per_second`, MLX's
     * `generation_tps`). Same contract as `outputTokens`: absent means the
     * UI must derive and mark its own estimate.
     */
    tokensPerSec: z.number().nonnegative().optional(),
    /**
     * The engine is holding this turn: `behind` other work, or `yielding`
     * mid-reply to a chat that goes first. Absent while it works on it.
     */
    hold: z.enum(['behind', 'yielding']).optional(),
  }),
  /**
   * Per-turn telemetry for locally-hosted providers (llama-cpp, Ollama,
   * MLX, and DS4). Emitted once at turn end with the concrete token counts
   * the UI needs for a speed readout — input tokens, output tokens,
   * wall-clock duration, and tokens-per-second on the generation
   * phase. UI accumulates these in a rolling window to show an
   * average tok/s over the last N turns.
   *
   * Cloud providers (Copilot / OpenAI) don't emit this — their usage
   * is tracked differently (`UsageSummary` via `/api/usage`); the
   * local speed metric isn't meaningful when the latency is
   * dominated by network round-trips.
   */
  z.object({
    type: z.literal('turn_stats'),
    provider: z.enum(['llama-cpp', 'ollama', 'mlx', 'ds4']),
    /**
     * Model that generated the turn, as the session recorded it. Lets the
     * UI bucket speed by model instead of averaging a 27B and a 4B into
     * one meaningless number. Optional because older daemons (and remote
     * peers on an older wire) don't send it.
     */
    model: z.string().optional(),
    promptTokens: z.number().int().nonnegative(),
    completionTokens: z.number().int().nonnegative(),
    durationMs: z.number().int().nonnegative(),
    /** Time to first token; includes more than prompt processing. */
    ttftMs: z.number().nonnegative().optional(),
    /** Engine-reported prefill rate, excluding cache hits when available. */
    promptTokensPerSec: z.number().nonnegative().optional(),
    cachedPromptTokens: z.number().int().nonnegative().optional(),
    /** Generation speed in tokens/sec — completionTokens / generationSeconds. */
    tokensPerSec: z.number().nonnegative().optional(),
  }),
  /**
   * Static engine-level metrics that don't change during a session —
   * total memory allocated for model weights + KV cache, reported
   * after the supervised engine finishes loading. llama-cpp only
   * today; Ollama doesn't expose this via its HTTP surface.
   *
   * Emitted once per engine lifecycle, fan-out identical to
   * `engine_phase` (every session waiting on the same supervisor
   * startup gets a copy).
   */
  z.object({
    type: z.literal('engine_stats'),
    provider: z.enum(['llama-cpp', 'mlx', 'ds4']),
    /** Total bytes allocated across all GGUF buffers + KV cache. */
    ramAllocBytes: z.number().nonnegative(),
  }),
  /**
   * VRAM tenancy change — a non-LLM workload has taken (or released)
   * the GPU. Fires for the local image generator (sd-cpp), the video
   * generator, and the local image-recognition engine; in the future
   * the same event will surface STT / TTS engines that share the pool.
   *
   * The user-visible point of these events: when the chat session
   * has issued a `generate_image` tool call, the LLM is actually
   * paused (and in `swap` policy, evicted from VRAM) while sd-server
   * runs. Without this signal the bubble would just say "thinking"
   * for 30+ seconds — actively wrong, and the silence-watchdog would
   * fire a "still working — silent for X seconds" reassurance that
   * doesn't apply.
   *
   * Lifecycle: a `started` event when the workload begins, optional
   * `progress` events while the engine reports per-step advancement
   * (sd-server emits `|==> | 3/20 - 18.20s/it` per sampling step), and
   * a paired `ended` event when it finishes (or errors). The UI treats
   * all three as activity signals, so the silence timer resets across
   * the swap.
   *
   * `prompt` carries the user-facing narrative for the workload — for
   * image_generation, the prompt the model passed to `generate_image`.
   * It's set on `started` so the bubble can show "Designing: <prompt>"
   * instead of just dots while sd-server runs. `progress` (0-1) and
   * `step`/`totalSteps` drive a real progress bar; `secondsPerStep`
   * lets the UI show an ETA.
   */
  z.object({
    type: z.literal('gpu_swap'),
    state: z.enum(['started', 'progress', 'ended']),
    /**
     * Shared with session telemetry so a new workload can't light up the
     * bubble while staying invisible to stall detection.
     *
     * `image_recognition` carries no `progress` — llama-server emits no
     * per-step ticks for a single vision decode, and a fabricated bar reads
     * worse than a spinner. It still has to ride this event rather than a log
     * line, because the silence watchdog treats `gpu_swap` as an activity
     * signal; without it a 6s vision pass trips "still working — silent for X
     * seconds", which reads as a bug.
     */
    task: SessionGpuTaskSchema,
    detail: z.string().optional(),
    prompt: z.string().optional(),
    progress: z.number().min(0).max(1).optional(),
    step: z.number().int().nonnegative().optional(),
    totalSteps: z.number().int().positive().optional(),
    secondsPerStep: z.number().nonnegative().optional(),
  }),
  /**
   * The turn is parked inside a synchronous `ask_gezel` /
   * `ask_specialist` consultation — this gezel's model is idle, blocked
   * on a reply from another gezel. Without this signal the asker's
   * bubble keeps showing the last "Thinking it through" label and looks
   * indistinguishable from the specialist that's actually doing the
   * work, so the user can't tell where the ball is.
   *
   * Lifecycle mirrors `gpu_swap`: a `started` event when the ask is
   * registered (before the question is even delivered), a paired
   * `ended` when the reply arrives, times out, or errors. The UI treats
   * both as activity (the silence watchdog shouldn't fire — the wait is
   * expected, not a stall) and, while `started` is unpaired, dims the
   * bubble and swaps the active "thinking" status for a passive
   * "Waiting on <name>".
   *
   * `targetGezelName` is the already-display-formatted name of the
   * gezel being consulted (role-based-name mode is resolved service-
   * side, same as the `ask_gezel` tool result), so the UI can render
   * it verbatim.
   */
  z.object({
    type: z.literal('awaiting_gezel'),
    state: z.enum(['started', 'ended']),
    targetGezelName: z.string(),
  }),
  /**
   * A new project was created (via the New Project dialog, the
   * `start_project` macro, or any other path through
   * `POST /api/projects`). Emitted on the project + global streams so
   * always-mounted surfaces — the left sidebar PROJECTS list in
   * particular — can fold the project in immediately instead of waiting
   * for the next manual refresh / tab-focus poll. Not a renderable
   * timeline event (like `growth_level_up`); the chat surfaces ignore it.
   */
  z.object({
    type: z.literal('project_created'),
    projectId: z.string(),
    name: z.string(),
  }),
  /**
   * A project was deleted (via the Project Actions menu, or an equivalent
   * path through `DELETE /api/projects/:id`). Emitted on the project +
   * global streams so always-mounted surfaces — the left sidebar PROJECTS
   * list and the Projects view rail — drop the row immediately instead of
   * waiting for the next manual refresh / tab-focus poll. Not a renderable
   * timeline event; the chat surfaces ignore it.
   */
  z.object({
    type: z.literal('project_deleted'),
    projectId: z.string(),
    name: z.string(),
  }),
  /**
   * The daemon changed a project on its own (today: moved it to a newer
   * version of its app). Emitted on the project + global streams so an open
   * project view refetches and its Output page reloads. Not a renderable
   * timeline event; the chat surfaces ignore it.
   */
  z.object({
    type: z.literal('project_updated'),
    projectId: z.string(),
    reason: z.enum(['project-type']).optional(),
  }),
  /**
   * A task the owner launched from a chat thread finished and its wrap-up
   * landed in that thread. Emitted on the project + global streams so the
   * app can raise one OS notification while the window is hidden. Only
   * owner-launched work emits it: scheduled, night-shift, and fanout-child
   * tasks settle silently. Not a renderable timeline event.
   */
  z.object({
    type: z.literal('task_settled'),
    taskRef: z.string(),
    title: z.string(),
    outcome: z.enum(['complete', 'canceled']),
    /** The thread holding the wrap-up, so a click can land on it. */
    sessionId: z.string().optional(),
    /** The gezel who did the work, so a social-mode notification can name them. */
    gezelId: z.string().optional(),
  }),
  /**
   * A project's script set or cleared its reminder. Global; the notifiers
   * re-read `/api/reminders` and reschedule.
   */
  z.object({
    type: z.literal('reminders_updated'),
    projectId: z.string(),
  }),
  /**
   * A new shared gezel joined the global roster. Emitted on the global
   * stream for every Store-backed creation path (including ensure_gezel),
   * so always-mounted roster surfaces can refresh immediately. Project-local
   * gezels deliberately do not emit this event because they do not belong in
   * the global Gezellen list.
   */
  z.object({
    type: z.literal('gezel_created'),
    gezelId: z.string(),
    name: z.string(),
  }),
  /**
   * A prompt draft was created, edited, re-filed, sent, or removed. Emitted
   * on the project stream so a thread picker open in another window folds the
   * change in. Content-only churn rides this event too (autosave fires it
   * about once a second per typing user), so consumers must debounce and
   * should ignore an event for the draft they are themselves editing.
   *
   * `gezelId` is the draft's, not the envelope's: a draft that will start a
   * new thread has no session for the envelope to be scoped by.
   */
  z.object({
    type: z.literal('prompt_draft_changed'),
    projectId: z.string(),
    gezelId: z.string(),
    draftId: z.string(),
    sessionId: z.string().nullable(),
    status: z.enum(['draft', 'sent']),
    deleted: z.boolean().optional(),
    updatedAt: z.string(),
  }),
  /**
   * Global (project-less) signal that Night Shift mode flipped ON/OFF.
   * Emitted by `NightShiftManager` on every state transition so the UI
   * menu pill reflects the live state. `source` is the active driver
   * (scheduled window vs. a manual shift), null when inactive.
   */
  z.object({
    type: z.literal('night_shift'),
    active: z.boolean(),
    source: z.enum(['scheduled', 'manual']).nullable(),
  }),
  /**
   * Global signal from the meester status generator. `started` fires
   * when a run begins (manual runs show "Meester is writing…"),
   * `ended` when a fresh report landed on disk, `failed` when the run
   * produced nothing usable — the Home greeting refetches on the
   * terminal states instead of polling.
   */
  z.object({
    type: z.literal('meester_status'),
    state: z.enum(['started', 'ended', 'failed']),
    generatedAt: z.string().optional(),
  }),
  /**
   * Global signal from the ambient dashboard generator. `ended` means a
   * fresh PNG landed on disk (filename is the dated file under
   * `~/.gezel/ambient/`); the Electron shell reacts to it by re-applying
   * the wallpaper when the user opted in, and the Settings card
   * refreshes its preview.
   */
  z.object({
    type: z.literal('ambient_dashboard'),
    state: z.enum(['started', 'ended', 'failed']),
    generatedAt: z.string().optional(),
    filename: z.string().optional(),
  }),
  /**
   * Global (history-free) heartbeat from the boekwachter indexing loops —
   * workspace scans, AI enrichment batches, weekly digests. Drives the live
   * indicator pill; complements (doesn't replace) the polled per-project
   * index status. `pending` = files still awaiting AI enrichment when known.
   */
  z.object({
    type: z.literal('index_progress'),
    phase: z.enum(['scan', 'shadow', 'enrich', 'review', 'digest']),
    state: z.enum(['started', 'progress', 'ended']),
    projectId: z.string().optional(),
    detail: z.string().optional(),
    pending: z.number().int().nonnegative().optional(),
    /** The concrete autonomous gezel doing this work, when the project has one. */
    gezelId: z.string().optional(),
    /** Snapshot of their display name so transient progress remains human-readable. */
    gezelName: z.string().optional(),
  }),
  /**
   * A device connector's live status changed (starting, watching, paused,
   * held, error) or its episode moved. Project stream; never logged.
   */
  z.object({
    type: z.literal('camera_status'),
    projectId: z.string(),
    bindingId: z.string(),
    status: LiveBindingStatusSchema,
  }),
  /**
   * A connector pass changed what is on disk (records written, refreshed,
   * quarantined or removed). Project stream; the Web pages view and the
   * Connections row refresh on it. Counts only, never record content.
   */
  z.object({
    type: z.literal('connector_synced'),
    projectId: z.string(),
    bindingId: z.string(),
    connectorType: z.string(),
    written: z.number().int().nonnegative(),
    removed: z.number().int().nonnegative(),
    /** More is due and a follow-up pass is running or scheduled. */
    continuing: z.boolean().optional(),
  }),
  /** A camera episode started, was reviewed, or ended. Project stream. */
  z.object({
    type: z.literal('camera_event'),
    projectId: z.string(),
    bindingId: z.string(),
    episodeId: z.string(),
    phase: z.enum(['started', 'reviewed', 'ended']),
    /** Artifact-relative keyframe, once the episode has one. */
    keyframe: z.string().optional(),
  }),
  /**
   * Global: which cameras are watching right now, so the shell can show
   * that a camera is on even with no project open.
   */
  z.object({
    type: z.literal('cameras_watching'),
    cameras: z.array(z.object({ projectId: z.string(), bindingId: z.string(), name: z.string() })),
  }),
  /**
   * A lookout fired. Global so the desktop shell can alert with no window
   * open. `alert` is present only when the lookout has a notify action; its
   * text is built by the daemon so every host says the same thing.
   */
  z.object({
    type: z.literal('lookout_fired'),
    projectId: z.string(),
    lookoutId: z.string(),
    firingId: z.string(),
    name: z.string(),
    at: z.string(),
    alert: z.object({ title: z.string(), body: z.string() }).optional(),
    /** Artifact-relative keyframe. */
    frame: z.string().optional(),
    test: z.boolean().optional(),
    /** A sound action is playing; the alert offers to stop it. */
    sound: z.boolean().optional(),
  }),
  /** A project's lookouts or firing log changed. Project stream. */
  z.object({
    type: z.literal('lookouts_updated'),
    projectId: z.string(),
  }),
] as const;
/**
 * Named so {@link ChatEventEnvelopeSchema} prints this name rather than every
 * event again, about 28 KB of the declarations.
 */
export interface ChatEventZodSchema
  extends z.ZodDiscriminatedUnion<typeof ChatEventVariants, 'type'> {}
export const ChatEventSchema: ChatEventZodSchema = z.discriminatedUnion('type', ChatEventVariants);
export type ChatEvent = z.infer<typeof ChatEventSchema>;

/**
 * Project-scoped + global SSE streams emit envelopes so listeners can
 * disambiguate which session/gezel/project produced the event. The bare
 * per-session stream (`/events/chat?session=`) keeps emitting `ChatEvent`
 * for back-compat — only the multiplexed streams use this shape.
 */
export const ChatEventEnvelopeSchema = z.object({
  sessionId: z.string(),
  gezelId: z.string(),
  projectId: z.string(),
  /** Present when this live session was opened by another session. */
  parentSession: SessionParentSchema.optional(),
  /** Immediate task-step session that handed work to this live session. */
  handoffFrom: SessionLinkSchema.optional(),
  /** Present for externally-owned read-only threads, including live turns. */
  sessionSource: ChatSessionSourceSchema.optional(),
  /** Present when the session works a scheduled task; Home's conversation drops these. */
  scheduledRun: z.literal(true).optional(),
  event: ChatEventSchema,
});
export type ChatEventEnvelope = z.infer<typeof ChatEventEnvelopeSchema>;
