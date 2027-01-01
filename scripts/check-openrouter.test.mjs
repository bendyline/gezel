import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cheapestThinker, joinReply, readChunks, runChecks, scrub } from './check-openrouter.mjs';

const KEY = `sk-or-v1-${'a1'.repeat(32)}`;
const CHECK_APP = 'https://openrouter-check.gezel.com';

class Accumulator {
  blocks = [];
  add(pieces) {
    this.blocks.push(...(pieces ?? []));
  }
  result() {
    return this.blocks.length > 0 ? this.blocks : undefined;
  }
}

const thinker = (id, completion) => ({
  id,
  pricing: { completion },
  supported_parameters: ['tools', 'reasoning'],
});
const MODELS = [
  thinker('anthropic/claude-dear', '0.00005'),
  thinker('anthropic/claude-cheap', '0.000005'),
  thinker('google/gemini-x', '0.000001'),
  thinker('anthropic/claude-cheap:batch', '0.0000025'),
  thinker('openai/gpt-6-x', '0.000001'),
  thinker('openai/gpt-oss-20b', '0.0000001'),
  thinker('qwen/x:free', '0'),
  { ...thinker('qwen/no-tools', '0.000001'), supported_parameters: ['reasoning'] },
];

const stream = (...chunks) =>
  new Response(
    `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}`).join('\n')}\ndata: [DONE]\n`,
  );
const BLOCK = { type: 'reasoning.text', text: 'hm', signature: 'sig', index: 0 };

/** OpenRouter as its documentation describes it; `over` replaces one path's answer. */
function fakeFetch(calls, over = {}) {
  return async (url, init) => {
    const path = url.replace('https://openrouter.ai/api/v1', '');
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ path, body, headers: init.headers });
    const name = path.split('?')[0];
    if (over[name]) return over[name](body);
    if (name === '/key') return Response.json({ data: { usage: 1, label: KEY } });
    if (name === '/models/user') return Response.json({ data: MODELS });
    if (name === '/generation') return Response.json({ data: { http_referer: CHECK_APP } });
    if (name === '/images') {
      return Response.json({ id: 'gen-i', data: [{ b64_json: 'AA==' }], usage: { cost: 0.03 } });
    }
    const headers = { 'x-generation-id': 'gen-a', 'content-type': 'audio/pcm' };
    if (name === '/audio/speech') {
      return body.voice
        ? new Response(Buffer.alloc(48_000), { headers })
        : new Response('voice is required', { status: 400 });
    }
    if (name === '/audio/transcriptions') {
      return Response.json({ text: 'The quick brown fox.' }, { headers });
    }
    if (body.messages.length > 1)
      return stream({ id: 'g2', choices: [{ delta: { content: '11' } }] });
    return stream(
      { id: 'g1', choices: [{ delta: { reasoning_details: [BLOCK] } }] },
      {
        id: 'g1',
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, id: 'c1', function: { name: 'get_weather', arguments: '{}' } },
              ],
            },
          },
        ],
      },
    );
  };
}

test('answers every open question against a service that does what it documents', async () => {
  const calls = [];
  const saved = new Map();
  const { findings, costUsd } = await runChecks({
    key: KEY,
    Accumulator,
    fetchImpl: fakeFetch(calls),
    save: (name, data) => saved.set(name, data),
    waitMs: 0,
  });
  assert.equal(costUsd, 0);
  assert.deepEqual(
    findings.filter((finding) => finding.answer !== 'yes').map((finding) => finding.check),
    ['an open model takes its reasoning back during a tool call'],
  );
  // The model gets back exactly the blocks it sent.
  const second = calls.find((call) => call.body?.messages?.length > 1);
  assert.deepEqual(second.body.messages[1].reasoning_details, [BLOCK]);
  for (const { headers } of calls) {
    assert.equal(headers['HTTP-Referer'], CHECK_APP);
    assert.equal(headers['X-OpenRouter-App-Visibility'], 'hidden');
  }
  for (const data of saved.values()) assert.ok(!String(data).includes(KEY));
});

test('reports a refused second round, and never prints the key', async () => {
  const lines = [];
  const { findings } = await runChecks({
    key: KEY,
    Accumulator,
    image: false,
    fetchImpl: fakeFetch([], {
      '/audio/speech': () => new Response(`no voice for ${KEY}`, { status: 400 }),
      '/generation': () => new Response('', { status: 404 }),
    }),
    say: (line) => lines.push(line),
    waitMs: 0,
  });
  assert.equal(findings.find((finding) => finding.check === 'Raw speech can be read').answer, 'no');
  assert.equal(
    findings.find((finding) => finding.check === 'Chat is credited to the app address').answer,
    'unknown',
  );
  assert.ok(!lines.join('\n').includes(KEY));
});

test('stops at once when the key is refused', async () => {
  const fetchImpl = fakeFetch([], { '/key': () => new Response('bad', { status: 401 }) });
  await assert.rejects(runChecks({ key: KEY, Accumulator, fetchImpl }), /refused the key: 401 bad/);
});

test('picks the cheapest model of a family that can do the check', () => {
  assert.equal(cheapestThinker(MODELS, /^anthropic\/claude/), 'anthropic/claude-cheap');
  assert.equal(cheapestThinker(MODELS, /^qwen\//), undefined);
});

test('checks a GPT that OpenAI runs, not its open weights', async () => {
  const calls = [];
  await runChecks({ key: KEY, Accumulator, image: false, fetchImpl: fakeFetch(calls), waitMs: 0 });
  const asked = new Set(calls.map((call) => call.body?.model).filter(Boolean));
  assert.ok(asked.has('openai/gpt-6-x'));
  assert.ok(!asked.has('openai/gpt-oss-20b'));
});

test('removes the key and the account from what it saves', () => {
  const text = scrub(`{"user_id": "user_1", "label":"mine", "x":"${KEY}"}`, KEY);
  assert.equal(text, '{"user_id":"removed", "label":"removed", "x":"sk-or-v1-removed"}');
});

test('joins a tool call that arrives in pieces', () => {
  const piece = (part) =>
    `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [part] } }] })}`;
  const text = [
    piece({ index: 0, id: 'c', function: { name: 'f', arguments: '{"a"' } }),
    piece({ index: 0, function: { arguments: ':1}' } }),
    'data: [DONE]',
  ].join('\n');
  assert.deepEqual(joinReply(readChunks(text), Accumulator), {
    role: 'assistant',
    content: null,
    tool_calls: [{ id: 'c', type: 'function', function: { name: 'f', arguments: '{"a":1}' } }],
  });
});
