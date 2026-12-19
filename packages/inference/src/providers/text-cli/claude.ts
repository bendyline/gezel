import { join } from 'node:path';
import { z } from 'zod';
import {
  type Launch,
  type ReplyReader,
  type TextCli,
  TextCliError,
  unexpectedTool,
} from './types.js';

/** The only tool that a question may have: it takes the answer in its fixed shape. */
const ANSWER_TOOL = 'StructuredOutput';

/**
 * Names that mean the newest model of each family, which Claude Code resolves.
 * Which of them a person can use depends on their plan, so adding one asks it
 * a short question first.
 */
const MODELS = [
  { id: 'opus', name: 'Claude Opus' },
  { id: 'sonnet', name: 'Claude Sonnet' },
  { id: 'haiku', name: 'Claude Haiku' },
  { id: 'fable', name: 'Claude Fable' },
].map((model) => ({ ...model, contextWindow: 200_000 }));

/** A question in an argument has to fit in one, and Windows takes the least. */
const MAX_SCHEMA_CHARS = 16_000;

const LEAST_EFFORT: ReadonlySet<string> = new Set(['none', 'minimal', 'low']);
const EFFORTS: ReadonlySet<string> = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

/** Measured with Claude Code 2.1.353 (ADR 0047). */
export const claudeCli: TextCli<null> = {
  name: 'anthropic-cli',
  title: 'Claude Code',
  command: 'claude',
  installHint: 'Install Claude Code from Anthropic, then look again.',
  signInHint: 'Run "claude auth login" in a terminal, then look again.',
  signInVariables: [
    'CLAUDE_CONFIG_DIR',
    'CLAUDE_CODE_OAUTH_TOKEN',
    'CLAUDE_CODE_USE_BEDROCK',
    'CLAUDE_CODE_USE_VERTEX',
    'CLAUDE_CODE_USE_FOUNDRY',
    'CLAUDE_CODE_GIT_BASH_PATH',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_BASE_URL',
    'ANTHROPIC_VERTEX_PROJECT_ID',
    'ANTHROPIC_FOUNDRY_RESOURCE',
    'ANTHROPIC_FOUNDRY_API_KEY',
    'CLOUD_ML_REGION',
    'AWS_REGION',
    'AWS_PROFILE',
    'AWS_ACCESS_KEY_ID',
    'AWS_SECRET_ACCESS_KEY',
    'AWS_SESSION_TOKEN',
    'AWS_BEARER_TOKEN_BEDROCK',
    'GOOGLE_APPLICATION_CREDENTIALS',
  ],
  // The second one is a stand-in that Claude Code sends along. It does nothing.
  answerTools: new Set([ANSWER_TOOL, 'DeferredToolPlaceholder']),

  programsBeside: (folder) => [
    join(folder, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
  ],

  async isSignedIn(probe) {
    return (await probe(['auth', 'status'])).code === 0;
  },
  async inspect() {
    return null;
  },
  models: () => MODELS,

  async launch(_facts, { model, instructions, schema, effort }, options): Promise<Launch> {
    const shape = schema && JSON.stringify(schema);
    if (shape && shape.length > MAX_SCHEMA_CHARS)
      throw new TextCliError('failed', 'The form of the answer is too long for Claude Code.');
    const depth = effort && LEAST_EFFORT.has(effort) ? 'low' : effort;
    return {
      args: [
        '--print',
        ...['--output-format', 'stream-json', '--verbose'],
        ...['--model', model],
        // No tools: none of its own, and none from a server.
        ...['--tools', '', '--disallowedTools', 'mcp__*', '--strict-mcp-config'],
        ...['--disable-slash-commands', '--permission-mode', 'dontAsk'],
        // Nothing of the person's: no instructions, hooks, plugins or saved conversation.
        ...['--setting-sources', '', '--no-session-persistence'],
        ...['--settings', '{"disableAllHooks":true,"disableClaudeAiConnectors":true}'],
        ...['--system-prompt-file', await options.file('instructions.txt', instructions)],
        ...(shape ? ['--json-schema', shape] : []),
        ...(depth && EFFORTS.has(depth) ? ['--effort', depth] : []),
      ],
      env: {
        ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
        CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
        ...(options.testServer
          ? {
              ANTHROPIC_BASE_URL: options.testServer,
              // Made up, and stronger than the person's sign-in, which stays out of the check.
              ANTHROPIC_API_KEY: 'sk-ant-gezel-check',
              CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
            }
          : {}),
      },
    };
  },

  reader: () => claudeReader(),
};

const StartSchema = z.object({
  tools: z.array(z.string()),
  mcp_servers: z.array(z.unknown()).default([]),
  slash_commands: z.array(z.unknown()).default([]),
});
const BlockSchema = z.looseObject({ type: z.string(), name: z.string().catch('') });
const MessageSchema = z.object({
  message: z.object({ content: z.union([z.string(), z.array(BlockSchema)]) }),
});
const count = z.number().int().nonnegative().catch(0);
const ResultSchema = z.object({
  is_error: z.boolean(),
  subtype: z.string().catch(''),
  result: z.string().catch(''),
  errors: z.array(z.string()).catch([]),
  structured_output: z.unknown().optional(),
  usage: z
    .object({
      input_tokens: count,
      cache_creation_input_tokens: count,
      cache_read_input_tokens: count,
      output_tokens: count,
    })
    .optional()
    .catch(undefined),
});

function claudeReader(): ReplyReader {
  let hasStarted = false;
  let result: z.infer<typeof ResultSchema> | undefined;
  return {
    read(event) {
      if (event.type === 'system' && event.subtype === 'init') {
        const { tools, mcp_servers, slash_commands } = StartSchema.parse(event);
        const other = tools.find((tool) => !claudeCli.answerTools.has(tool));
        if (other) throw unexpectedTool('Claude Code', other);
        if (mcp_servers.length) throw unexpectedTool('Claude Code', 'a tool server');
        if (slash_commands.length) throw unexpectedTool('Claude Code', 'a command');
        hasStarted = true;
      } else if (event.type === 'assistant') {
        const { content } = MessageSchema.parse(event).message;
        // It says which tools there are before anything else. An answer without that cannot be trusted.
        if (!hasStarted) throw unexpectedTool('Claude Code', 'unknown');
        if (typeof content === 'string') return;
        const used = content.find(
          ({ type, name }) => type.endsWith('tool_use') && !claudeCli.answerTools.has(name),
        );
        if (used) throw unexpectedTool('Claude Code', used.name || used.type);
      } else if (event.type === 'result') {
        result = ResultSchema.parse(event);
      }
    },
    finish() {
      const said = result && (result.result || result.errors.join(' ') || result.subtype);
      if (!result || result.is_error || !hasStarted)
        throw new TextCliError(
          'failed',
          `Claude Code gave no answer: ${said || 'it said nothing'}`,
        );
      const { usage, structured_output: answer } = result;
      const cached = usage?.cache_read_input_tokens ?? 0;
      return {
        text: answer === undefined || answer === null ? result.result : JSON.stringify(answer),
        usage: {
          inputTokens:
            (usage?.input_tokens ?? 0) + (usage?.cache_creation_input_tokens ?? 0) + cached,
          outputTokens: usage?.output_tokens ?? 0,
          cachedInputTokens: cached,
        },
      };
    },
  };
}
