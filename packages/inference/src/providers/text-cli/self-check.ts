import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { brotliDecompressSync, gunzipSync, zstdDecompressSync } from 'node:zlib';

const MAX_REQUEST_BYTES = 8 * 1024 * 1024;
/** The question of the check, which is also how its own request is told from others. */
export const CHECK_QUESTION = 'Say that you are ready.';
export const CHECK_SCHEMA = {
  type: 'object',
  properties: { ready: { type: 'boolean' } },
  required: ['ready'],
  additionalProperties: false,
};
const ANSWER = '{"ready":true}';

/**
 * The tools that a command line hands to its model, found by being that model:
 * `ask` runs the command line against a server on this computer, which keeps
 * the names of the tools in each request and gives a fixed answer. Nothing
 * leaves the computer. Headers are never read, as they can hold a sign-in.
 *
 * The flags of a command line say what it should do. This says what it does,
 * in the version that is installed. Null when it sent no question at all.
 */
export async function toolsOffered(
  ask: (server: string) => Promise<void>,
): Promise<string[] | null> {
  const tools = new Set<string>();
  let wasAsked = false;
  const server = createServer((request, response) => {
    void respond(request, response, (body) => {
      wasAsked ||= JSON.stringify(body).includes(CHECK_QUESTION);
      for (const tool of toolsIn(body)) tools.add(tool);
    }).catch(() => response.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    await ask(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  return wasAsked ? [...tools] : null;
}

/**
 * Every tool in a request, wherever it is. Codex puts some of them into the
 * conversation and not into the list that is meant for them.
 */
export function toolsIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(toolsIn);
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, inner]) => {
    if (key !== 'tools' || !Array.isArray(inner)) return toolsIn(inner);
    return inner.flatMap((tool) => {
      const nested = toolsIn(tool);
      return nested.length ? nested : [nameOf(tool)];
    });
  });
}

function nameOf(tool: unknown): string {
  if (!tool || typeof tool !== 'object') return String(tool);
  const { name, type, function: inner } = tool as Record<string, unknown>;
  const own = (inner as { name?: unknown } | undefined)?.name;
  return String(name ?? own ?? type ?? 'unnamed');
}

async function respond(
  request: IncomingMessage,
  response: ServerResponse,
  look: (body: unknown) => void,
): Promise<void> {
  const path = request.url ?? '';
  const body = await readBody(request);
  const isQuestion = /\/(responses|messages)(\?|$)/.test(path);
  if (!isQuestion || !body) {
    response.writeHead(404, { 'content-type': 'application/json' }).end('{}');
    return;
  }
  look(body);
  const events = path.includes('/responses') ? responsesAnswer(body) : messagesAnswer(body);
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const event of events)
    response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  response.end();
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown> | null> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > MAX_REQUEST_BYTES) throw new Error('The request is too long');
    parts.push(part);
  }
  const bytes = Buffer.concat(parts);
  const limit = { maxOutputLength: MAX_REQUEST_BYTES };
  const encoding = request.headers['content-encoding'];
  const plain =
    encoding === 'zstd'
      ? zstdDecompressSync(bytes, limit)
      : encoding === 'gzip'
        ? gunzipSync(bytes, limit)
        : encoding === 'br'
          ? brotliDecompressSync(bytes, limit)
          : bytes;
  try {
    const body: unknown = JSON.parse(plain.toString('utf8'));
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

type Event = { type: string } & Record<string, unknown>;

/** A complete answer in the form of OpenAI's Responses API, which Codex speaks. */
function responsesAnswer({ model }: Record<string, unknown>): Event[] {
  const part = { type: 'output_text', text: ANSWER, annotations: [] };
  const item = { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed' };
  const done = { ...item, content: [part] };
  const response = {
    ...{ id: 'resp_1', object: 'response', created_at: 0, status: 'completed', model },
    output: [done],
    usage: {
      ...{ input_tokens: 1, output_tokens: 1, total_tokens: 2 },
      input_tokens_details: { cached_tokens: 0 },
      output_tokens_details: { reasoning_tokens: 0 },
    },
  };
  return [
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [] } },
    { type: 'response.output_item.done', output_index: 0, item: done },
    { type: 'response.completed', response },
  ];
}

/** The same in the form of Anthropic's Messages API, through the tool for answers if there is one. */
function messagesAnswer({ model, tools, messages }: Record<string, unknown>): Event[] {
  const answers = Array.isArray(tools) && JSON.stringify(tools).includes('"StructuredOutput"');
  const isDone = JSON.stringify(messages).includes('"tool_result"');
  const uses = answers && !isDone;
  const block = uses
    ? { type: 'tool_use', id: 'toolu_1', name: 'StructuredOutput', input: {} }
    : { type: 'text', text: '' };
  const delta = uses
    ? { type: 'input_json_delta', partial_json: ANSWER }
    : { type: 'text_delta', text: ANSWER };
  const message = {
    ...{ id: 'msg_1', type: 'message', role: 'assistant', model, content: [] },
    ...{ stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } },
  };
  return [
    { type: 'message_start', message },
    { type: 'content_block_start', index: 0, content_block: block },
    { type: 'content_block_delta', index: 0, delta },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: uses ? 'tool_use' : 'end_turn', stop_sequence: null },
      usage: { output_tokens: 1 },
    },
    { type: 'message_stop' },
  ];
}
