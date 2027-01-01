#!/usr/bin/env node
/**
 * Ask the real OpenRouter what its documentation leaves open, with your own
 * key, for a few cents:
 *
 *   - does a key made by signing in through `localhost` credit an app's own
 *     address when the request carries it (`--sign-in` makes such a key)
 *   - do Claude, Gemini, GPT and an open model take their reasoning back
 *     during a tool call, joined the way Gezel joins it
 *   - are pictures and speech credited to the app too
 *   - what sample rate raw speech comes at
 *
 *   OPENROUTER_API_KEY=… node scripts/check-openrouter.mjs
 *   node scripts/check-openrouter.mjs --sign-in
 *
 * Options: `--no-image` skips the picture (the dearest step), `--out=<folder>`
 * says where the replies are saved. The key is read from the environment or
 * from the sign-in, sent only to openrouter.ai, and never printed or saved.
 *
 * Requests carry a throwaway app address, hidden from OpenRouter's public
 * pages. An address's first request creates its page, so checking under
 * gezel.com would publish Gezel's page before a release does.
 *
 * Needs a built core (`pnpm build`), for the code that joins the reasoning.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ORIGIN = 'https://openrouter.ai';
const API = `${ORIGIN}/api/v1`;
const APP_URL = 'https://openrouter-check.gezel.com';
const APP_HEADERS = {
  'HTTP-Referer': APP_URL,
  'X-OpenRouter-Title': 'Gezel integration check',
  'X-OpenRouter-App-Visibility': 'hidden',
};
/** Stop before a mistake costs more than a coffee. */
const CEILING_USD = 0.5;
const SPEECH_MODEL = 'hexgrad/kokoro-82m';
const SPEECH_VOICE = 'af_alloy';
const TRANSCRIPTION_MODEL = 'openai/whisper-large-v3-turbo';
const IMAGE_MODEL = 'google/gemini-nano-banana-2.1';
const SENTENCE = 'The quick brown fox jumps over the lazy dog.';
const ASSUMED_PCM_RATE = 24_000;

const TOOL = {
  type: 'function',
  function: {
    name: 'get_weather',
    description: 'The weather in a city right now.',
    parameters: {
      type: 'object',
      properties: { city: { type: 'string' } },
      required: ['city'],
    },
  },
};

/** One family per way of handing reasoning back; the cheapest member of each is used. */
const FAMILIES = [
  { name: 'Claude', match: /^anthropic\/claude/ },
  { name: 'Gemini', match: /^google\/gemini/ },
  { name: 'GPT', match: /^openai\/gpt-\d/ },
  { name: 'an open model', match: /^(qwen|z-ai|deepseek)\// },
];

/** The cheapest paid model of a family that thinks and uses tools. */
export function cheapestThinker(models, match) {
  const price = (model) => Number(model.pricing?.completion);
  return models
    .filter(
      (model) =>
        match.test(model.id) &&
        !/:(free|batch)$/.test(model.id) &&
        ['tools', 'reasoning'].every((field) => model.supported_parameters?.includes(field)) &&
        price(model) > 0,
    )
    .sort((a, b) => price(a) - price(b))[0]?.id;
}

/** Everything that could name the account or open it, gone from what is saved. */
export function scrub(text, key) {
  return text
    .replaceAll(key, 'sk-or-v1-removed')
    .replace(/sk-or-v1-[0-9a-f]+/gi, 'sk-or-v1-removed')
    .replace(/"(user_id|creator_user_id|label|workspace_id)":\s*"[^"]*"/g, '"$1":"removed"');
}

/** The `data:` chunks of an event stream, as objects. */
export function readChunks(text) {
  return text.split('\n').flatMap((line) => {
    if (!line.startsWith('data: ') || line.includes('[DONE]')) return [];
    return [JSON.parse(line.slice(6))];
  });
}

/** Rebuild the assistant message from its chunks, as Gezel's turn loop does. */
export function joinReply(chunks, Accumulator) {
  const reasoning = new Accumulator();
  const calls = [];
  let content = '';
  for (const chunk of chunks) {
    const delta = chunk.choices?.[0]?.delta;
    if (!delta) continue;
    content += delta.content ?? '';
    reasoning.add(delta.reasoning_details);
    for (const piece of delta.tool_calls ?? []) {
      const at = piece.index ?? 0;
      calls[at] ??= { id: '', type: 'function', function: { name: '', arguments: '' } };
      if (piece.id) calls[at].id = piece.id;
      if (piece.function?.name) calls[at].function.name = piece.function.name;
      calls[at].function.arguments += piece.function?.arguments ?? '';
    }
  }
  const details = reasoning.result();
  return {
    role: 'assistant',
    content: content || null,
    ...(calls.length > 0 ? { tool_calls: calls } : {}),
    ...(details ? { reasoning_details: details } : {}),
  };
}

function wavFrom(pcm, rate) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * Run every check. `save(name, data)` keeps a reply, already scrubbed. Each
 * finding is `{ check, answer: 'yes' | 'no' | 'unknown', detail }`.
 */
export async function runChecks({
  key,
  Accumulator,
  save = () => {},
  say = () => {},
  image = true,
  fetchImpl = fetch,
  waitMs = 3_000,
}) {
  const findings = [];
  const found = (check, answer, detail) => {
    findings.push({ check, answer, detail });
    say(
      `${answer === 'yes' ? 'ok     ' : answer === 'no' ? 'NO     ' : 'unknown'}  ${check}: ${detail}`,
    );
  };
  const keep = (name, data) => save(name, typeof data === 'string' ? scrub(data, key) : data);
  const ask = (path, body) =>
    fetchImpl(`${API}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${key}`,
        ...APP_HEADERS,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const refusal = async (res) => scrub(`${res.status} ${(await res.text()).slice(0, 400)}`, key);
  const spent = async () => (await (await ask('/key')).json()).data?.usage ?? 0;

  const keyReply = await ask('/key');
  if (!keyReply.ok) throw new Error(`OpenRouter refused the key: ${await refusal(keyReply)}`);
  const keyText = await keyReply.text();
  keep('key.json', keyText);
  const before = JSON.parse(keyText).data?.usage ?? 0;
  const underCeiling = async () => (await spent()) - before < CEILING_USD;

  /** Which app OpenRouter says a request belongs to. */
  const creditedTo = async (check, id) => {
    if (!id) return found(check, 'unknown', 'the reply carried no id to look it up by');
    for (let attempt = 0; attempt < 5; attempt++) {
      await pause(waitMs);
      const res = await ask(`/generation?id=${encodeURIComponent(id)}`);
      if (!res.ok) continue;
      const text = await res.text();
      keep(`${check.replace(/\W+/g, '-')}.json`, text);
      const { origin, http_referer: referer, app_id: appId } = JSON.parse(text).data ?? {};
      const said = [origin, referer].filter(Boolean).join(', ') || 'nothing';
      return found(
        check,
        said.includes('openrouter-check.gezel.com') ? 'yes' : 'no',
        `OpenRouter recorded ${said}${appId ? ` (app ${appId})` : ''}`,
      );
    }
    return found(check, 'unknown', 'OpenRouter had no record of the request yet');
  };

  const { data: models } = await (await ask('/models/user')).json();
  let chatId;
  for (const { name, match } of FAMILIES) {
    const check = `${name} takes its reasoning back during a tool call`;
    const model = cheapestThinker(models, match);
    if (!model) {
      found(check, 'unknown', 'this key can use no such model');
      continue;
    }
    if (!(await underCeiling())) {
      found(check, 'unknown', `stopped at $${CEILING_USD}`);
      continue;
    }
    const request = {
      model,
      stream: true,
      max_tokens: 2_000,
      reasoning: { effort: 'low' },
      tools: [TOOL],
      provider: { require_parameters: true, data_collection: 'deny' },
      session_id: `check-${randomBytes(8).toString('hex')}`,
      ...(model.startsWith('anthropic/') ? { cache_control: { type: 'ephemeral' } } : {}),
    };
    const messages = [
      {
        role: 'user',
        content:
          'Which of Utrecht and Zwolle is warmer right now? Think it through, then look up both.',
      },
    ];
    const slug = name.replace(/\W+/g, '-').toLowerCase();
    const first = await ask('/chat/completions', { ...request, messages });
    if (!first.ok) {
      found(check, 'no', `${model} refused the first request: ${await refusal(first)}`);
      continue;
    }
    const firstText = await first.text();
    keep(`chat-${slug}-1.sse`, firstText);
    const chunks = readChunks(firstText);
    chatId ??= chunks[0]?.id;
    const reply = joinReply(chunks, Accumulator);
    if (!reply.tool_calls) {
      found(check, 'unknown', `${model} answered without using the tool`);
      continue;
    }
    const blocks = (reply.reasoning_details ?? []).map((block) => block.type);
    const second = await ask('/chat/completions', {
      ...request,
      messages: [
        ...messages,
        reply,
        ...reply.tool_calls.map((call) => ({
          role: 'tool',
          tool_call_id: call.id,
          content: '11 degrees, light rain',
        })),
      ],
    });
    const secondText = second.ok ? await second.text() : '';
    if (second.ok) keep(`chat-${slug}-2.sse`, secondText);
    const failed = second.ok
      ? readChunks(secondText).find((chunk) => chunk.error)?.error?.message
      : await refusal(second);
    found(
      check,
      failed ? 'no' : blocks.length > 0 ? 'yes' : 'unknown',
      failed
        ? `${model}: ${failed}`
        : `${model} sent ${blocks.length} block(s)${blocks.length > 0 ? ` (${[...new Set(blocks)].join(', ')})` : ', so nothing was handed back'}`,
    );
  }
  await creditedTo('Chat is credited to the app address', chatId);

  const speech = await ask('/audio/speech', {
    model: SPEECH_MODEL,
    input: SENTENCE,
    voice: SPEECH_VOICE,
    response_format: 'pcm',
  });
  if (!speech.ok) {
    found('Raw speech can be read', 'no', await refusal(speech));
  } else {
    const type = speech.headers.get('content-type') ?? '';
    const pcm = Buffer.from(await speech.arrayBuffer());
    const stated = Number(/rate=(\d+)/i.exec(type)?.[1]);
    const rate = stated || ASSUMED_PCM_RATE;
    const wav = wavFrom(pcm.subarray(0, pcm.length - (pcm.length % 2)), rate);
    keep('speech.wav', wav);
    const heardReply = await ask('/audio/transcriptions', {
      model: TRANSCRIPTION_MODEL,
      input_audio: { data: wav.toString('base64'), format: 'wav' },
    });
    const heard = heardReply.ok ? ((await heardReply.json()).text ?? '') : '';
    const right = /quick brown fox/i.test(heard);
    found(
      'Raw speech is at the rate Gezel plays it',
      right ? 'yes' : heardReply.ok ? 'no' : 'unknown',
      `${stated ? `the reply says ${stated} Hz` : `the reply states no rate, so ${rate} Hz was assumed`}; ${(pcm.length / 2 / rate).toFixed(1)} s; heard back as “${heard.trim()}”`,
    );
    await creditedTo(
      'Speech is credited to the app address',
      speech.headers.get('x-generation-id') ?? undefined,
    );
    await creditedTo(
      'Transcription is credited to the app address',
      heardReply.headers.get('x-generation-id') ?? undefined,
    );
  }

  if (image && (await underCeiling())) {
    const picture = await ask('/images', {
      model: IMAGE_MODEL,
      prompt: 'A small red wooden boat.',
    });
    if (!picture.ok) {
      found('A picture can be made', 'no', await refusal(picture));
    } else {
      const answer = await picture.json();
      found(
        'A picture can be made',
        answer.data?.[0]?.b64_json ? 'yes' : 'no',
        `the reply says it cost $${answer.usage?.cost ?? '(nothing)'}`,
      );
      await creditedTo(
        'Pictures are credited to the app address',
        picture.headers.get('x-generation-id') ?? answer.id,
      );
    }
  }
  return { findings, costUsd: (await spent()) - before };
}

/** Sign in the way the desktop app does: OpenRouter sends the browser to `localhost`. */
async function signIn() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state = randomBytes(16).toString('base64url');
  let server;
  const code = await new Promise((done, fail) => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname !== '/callback') {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/plain' }).end('Done. You can close this page.');
      const given = url.searchParams.get('code');
      if (given && url.searchParams.get('state') === state) done(given);
      else fail(new Error('OpenRouter sent the browser back without a usable code.'));
    });
    server.listen(0, 'localhost', () => {
      const params = new URLSearchParams({
        callback_url: `http://localhost:${server.address().port}/callback`,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        key_label: 'Gezel integration check',
        limit: '1',
        state,
      });
      console.log(`Open this page and allow the check:\n\n  ${ORIGIN}/auth?${params}\n`);
    });
  }).finally(() => server?.close());
  const res = await fetch(`${API}/auth/keys`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
  });
  if (!res.ok) throw new Error(`OpenRouter did not give a key (${res.status}).`);
  return (await res.json()).key;
}

async function main() {
  const args = process.argv.slice(2);
  const unknown = args.find((arg) => !/^--(sign-in|no-image|out=.+)$/.test(arg));
  if (unknown) throw new Error(`Unknown option ${unknown}. Give the key in OPENROUTER_API_KEY.`);
  const key = args.includes('--sign-in') ? await signIn() : process.env.OPENROUTER_API_KEY?.trim();
  if (!key) throw new Error('Set OPENROUTER_API_KEY, or pass --sign-in.');
  const root = fileURLToPath(new URL('..', import.meta.url));
  const { ReasoningDetailsAccumulator } = await import(
    pathToFileURL(join(root, 'packages/core/dist/local-loop/index.js')).href
  );
  const out = resolve(
    args.find((arg) => arg.startsWith('--out='))?.slice('--out='.length) ??
      join(tmpdir(), 'gezel-openrouter-check'),
  );
  mkdirSync(out, { recursive: true });
  const { findings, costUsd } = await runChecks({
    key,
    Accumulator: ReasoningDetailsAccumulator,
    save: (name, data) => writeFileSync(join(out, name), data),
    say: (line) => console.log(line),
    image: !args.includes('--no-image'),
  });
  writeFileSync(join(out, 'findings.json'), `${JSON.stringify(findings, null, 2)}\n`);
  console.log(
    `\nOpenRouter has counted $${costUsd.toFixed(4)} so far. The replies are in ${out}, without the key.`,
  );
  if (args.includes('--sign-in')) {
    console.log(`Delete the key named "Gezel integration check" at ${ORIGIN}/settings/keys.`);
  }
  if (findings.some((finding) => finding.answer === 'no')) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
