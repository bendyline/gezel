import { join } from 'node:path';
import { z } from 'zod';
import {
  type Launch,
  type LaunchOptions,
  type Probe,
  type ReplyReader,
  type TextCli,
  TextCliError,
  type TextCliQuestion,
  unexpectedTool,
} from './types.js';

const ModelSchema = z.looseObject({
  slug: z.string().min(1).max(256),
  display_name: z.string().min(1).max(512).catch('').optional(),
  visibility: z.string().optional(),
  context_window: z.number().int().positive().optional().catch(undefined),
  effective_context_window_percent: z.number().min(1).max(100).optional().catch(undefined),
  supported_reasoning_levels: z
    .array(z.looseObject({ effort: z.string() }))
    .optional()
    .catch(undefined),
});
const ModelsSchema = z.object({ models: z.array(ModelSchema).max(1000) });
type CodexModel = z.infer<typeof ModelSchema>;

interface CodexFacts {
  models: CodexModel[];
  /** Everything that is on in this version, so that a new tool is off as well. */
  features: string[];
}

/** Holds the sign-in in the computer's key store. Without it, Codex would not find it. */
const NEEDED_FEATURES: ReadonlySet<string> = new Set(['secret_auth_storage']);

/** Leaves out what Codex tells its own models about the computer, the project and its tools. */
const QUIET = {
  web_search: 'disabled',
  project_doc_max_bytes: 0,
  include_permissions_instructions: false,
  include_environment_context: false,
  include_collaboration_mode_instructions: false,
  'skills.include_instructions': false,
  'skills.bundled.enabled': false,
  'tools.experimental_request_user_input.enabled': false,
};

/**
 * Switching features off is not enough: which tools a model gets is part of
 * Codex's description of that model. So Codex gets a description without them.
 * Measured with codex-cli 0.172.0 (ADR 0047).
 */
function withoutTools(model: CodexModel, instructions: string): object {
  return {
    ...model,
    shell_type: 'disabled',
    tool_mode: null,
    multi_agent_version: null,
    apply_patch_tool_type: null,
    experimental_supported_tools: [],
    supports_search_tool: false,
    model_messages: null,
    base_instructions: instructions,
  };
}

const LEAST_FIRST = ['none', 'minimal', 'low'];

function effortFor(model: CodexModel, effort: string | undefined): string | undefined {
  if (!effort) return undefined;
  const known = (model.supported_reasoning_levels ?? []).map((level) => level.effort);
  if (known.includes(effort)) return effort;
  return LEAST_FIRST.includes(effort)
    ? LEAST_FIRST.find((less) => known.includes(less))
    : undefined;
}

/** JSON writes a string, a number and a boolean as TOML does. */
const settings = (values: Record<string, unknown>) =>
  Object.entries(values).flatMap(([key, value]) => ['-c', `${key}=${JSON.stringify(value)}`]);

export const codexCli: TextCli<CodexFacts> = {
  name: 'codex-cli',
  title: 'Codex',
  command: 'codex',
  installHint: 'Install the Codex command line from OpenAI, then look again.',
  signInHint: 'Run "codex login" in a terminal, then look again.',
  signInVariables: [
    'CODEX_HOME',
    'CODEX_API_KEY',
    'CODEX_CA_CERTIFICATE',
    'OPENAI_API_KEY',
    'OPENAI_BASE_URL',
  ],
  answerTools: new Set(),

  programsBeside(folder) {
    const [cpu, target] = process.arch === 'arm64' ? ['arm64', 'aarch64'] : ['x64', 'x86_64'];
    const modules = join(folder, 'node_modules', '@openai');
    const program = join('vendor', `${target}-pc-windows-msvc`, 'bin', 'codex.exe');
    const own = `codex-win32-${cpu}`;
    return [
      join(modules, 'codex', 'node_modules', '@openai', own, program),
      join(modules, own, program),
    ];
  },

  async isSignedIn(probe) {
    return (await probe(['login', 'status'])).code === 0;
  },

  async inspect(probe) {
    const [features, models] = await Promise.all([
      probe(['features', 'list']),
      probe(['debug', 'models']),
    ]);
    return { features: featuresThatAreOn(features), models: readModels(models) };
  },

  models: ({ models }) =>
    models
      .filter(({ visibility }) => visibility === 'list')
      .map((model) => {
        const share = model.effective_context_window_percent ?? 100;
        return {
          id: model.slug,
          name: model.display_name || model.slug,
          ...(model.context_window
            ? { contextWindow: Math.floor((model.context_window * share) / 100) }
            : {}),
        };
      }),

  async launch({ models, features }, question, options): Promise<Launch> {
    const model = models.find(({ slug }) => slug === question.model);
    if (!model)
      throw new TextCliError('unknown-model', `Codex no longer offers "${question.model}".`);
    return { args: await codexArguments(model, features, question, options) };
  },

  reader: () => codexReader(),
};

function featuresThatAreOn({ stdout }: Awaited<ReturnType<Probe>>): string[] {
  return stdout.split(/\r?\n/).flatMap((line) => {
    const [, name, stage, state] = line.match(/^(\S+)\s+(.+?)\s+(true|false)\s*$/) ?? [];
    return name && state === 'true' && stage !== 'removed' && !NEEDED_FEATURES.has(name)
      ? [name]
      : [];
  });
}

function readModels({ stdout }: Awaited<ReturnType<Probe>>): CodexModel[] {
  try {
    return ModelsSchema.parse(JSON.parse(stdout)).models;
  } catch {
    throw new TextCliError(
      'unsuitable',
      'This version of Codex does not say which models it has. Update Codex, then look again.',
    );
  }
}

async function codexArguments(
  model: CodexModel,
  features: readonly string[],
  { instructions, schema, effort }: TextCliQuestion,
  { file, testServer }: LaunchOptions,
): Promise<string[]> {
  const depth = effortFor(model, effort);
  const catalog = { models: [withoutTools(model, instructions)] };
  return [
    'exec',
    '--json',
    '--ephemeral',
    '--ignore-user-config',
    '--ignore-rules',
    '--skip-git-repo-check',
    ...['--sandbox', 'read-only'],
    ...['-m', model.slug],
    ...(schema ? ['--output-schema', await file('schema.json', JSON.stringify(schema))] : []),
    ...features.flatMap((name) => ['--disable', name]),
    ...settings({
      ...QUIET,
      model_catalog_json: await file('models.json', JSON.stringify(catalog)),
      ...(depth ? { model_reasoning_effort: depth } : {}),
      ...(testServer
        ? {
            model_provider: 'gezel_check',
            'model_providers.gezel_check.name': 'Gezel check',
            'model_providers.gezel_check.base_url': `${testServer}/v1`,
            'model_providers.gezel_check.wire_api': 'responses',
          }
        : {}),
    }),
    // The question comes through standard input, where other programs cannot see it.
    '-',
  ];
}

const text = z.string().catch('');
const count = z.number().int().nonnegative().catch(0);
const ItemSchema = z.object({
  item: z.looseObject({ type: z.string(), text, message: text }),
});
const UsageSchema = z.object({
  usage: z.object({ input_tokens: count, cached_input_tokens: count, output_tokens: count }),
});
const FailureSchema = z.object({ message: text, error: z.object({ message: text }).optional() });

/** Parts of an answer that are no tool. `error` is also used for a mere remark. */
const HARMLESS_ITEMS: ReadonlySet<string> = new Set(['agent_message', 'reasoning', 'error']);

function codexReader(): ReplyReader {
  let answer: string | undefined;
  let failure: string | undefined;
  let usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
  return {
    read(event) {
      const type = String(event.type);
      if (type.startsWith('item.')) {
        const { item } = ItemSchema.parse(event);
        if (!HARMLESS_ITEMS.has(item.type)) throw unexpectedTool('Codex', item.type);
        if (type === 'item.completed' && item.type === 'agent_message') answer = item.text;
      } else if (type === 'turn.completed') {
        const parsed = UsageSchema.safeParse(event);
        if (!parsed.success) return;
        const { input_tokens, cached_input_tokens, output_tokens } = parsed.data.usage;
        usage = {
          inputTokens: input_tokens,
          cachedInputTokens: cached_input_tokens,
          outputTokens: output_tokens,
        };
      } else if (type === 'turn.failed' || type === 'error') {
        const parsed = FailureSchema.safeParse(event);
        if (parsed.success) failure = parsed.data.error?.message || parsed.data.message || failure;
        if (type === 'turn.failed') failure ??= 'the request failed';
      }
    },
    finish() {
      if (answer !== undefined && answer !== '') return { text: answer, usage };
      throw new TextCliError('failed', `Codex gave no answer: ${failure ?? 'it said nothing'}`);
    },
  };
}
