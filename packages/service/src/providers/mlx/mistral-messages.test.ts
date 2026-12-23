import {
  createMessageStream,
  messageFormatOfTemplate,
} from '@bendyline/gezel-inference/internal/providers/mlx/message-format';
import {
  MistralMessageStream,
  templateTextUsesMistralToolCalls,
} from '@bendyline/gezel-inference/internal/providers/mlx/mistral-messages';
import { MlxProvider } from '@bendyline/gezel-inference/internal/providers/mlx/provider';
import { LeakyToolCallStripper } from '@bendyline/gezel-inference/internal/providers/mlx/tool-call-stripper';
import type { LLMSession } from '@bendyline/gezel-inference/internal/providers/types';
import { parseGemmaToolCall } from '@bendyline/gezel/local-loop';
import { afterEach, describe, expect, it, vi } from 'vitest';

const KNOWN = new Set(['get_weather', 'write_file', 'list_tasks']);
const THOUGHT = 'Need the weather tool.';
const CALL = `<think>\n${THOUGHT}</think>[TOOL_CALLS]get_weather[ARGS]{"city": "Paris", "unit": "celsius"}`;

function translate(chunks: string[]): string {
  const stream = new MistralMessageStream();
  return chunks.map((chunk) => stream.push(chunk)).join('') + stream.flush();
}

/** Every way of cutting `text` into two chunks, plus one character at a time. */
function splits(text: string): string[][] {
  const out: string[][] = [[...text]];
  for (let i = 1; i < text.length; i++) out.push([text.slice(0, i), text.slice(i)]);
  return out;
}

/** The provider's order: translator, then stripper. */
function calls(chunks: string[]) {
  const stream = new MistralMessageStream();
  const stripper = new LeakyToolCallStripper();
  let visible = chunks.map((chunk) => stripper.push(stream.push(chunk))).join('');
  visible += stripper.push(stream.flush()) + stripper.flush();
  const bodies = stripper.getStrippedBodies();
  return {
    visible,
    parsed: bodies.map((body) => parseGemmaToolCall(body, KNOWN)),
    cutOff: [...stripper.getEosFlushedBodyIndices()],
  };
}

describe('MistralMessageStream', () => {
  it('turns a call into the marker the stripper captures, however it is chunked', () => {
    const whole = `<think>\n${THOUGHT}</think><|tool_call|>get_weather{"city": "Paris", "unit": "celsius"}<tool_call|>`;
    expect(translate([CALL])).toBe(whole);
    for (const chunks of splits(CALL)) expect(translate(chunks)).toBe(whole);
  });

  it('reads several calls in a row, and a reply before them', () => {
    const text =
      'Checking.[TOOL_CALLS]get_weather[ARGS]{"city":"Paris"}[TOOL_CALLS]list_tasks[ARGS]{}';
    for (const chunks of splits(text)) {
      const out = calls(chunks);
      expect(out.visible).toBe('Checking.');
      expect(out.parsed).toEqual([
        { name: 'get_weather', arguments: { city: 'Paris' } },
        { name: 'list_tasks', arguments: {} },
      ]);
      expect(out.cutOff).toEqual([]);
    }
  });

  it('keeps an argument that mentions tool-call markup or braces intact', () => {
    const content =
      'Mistral writes [TOOL_CALLS]name[ARGS]{…}; Gemma ends calls with <tool_call|>. "}" \\ {';
    const text = `[TOOL_CALLS]write_file[ARGS]${JSON.stringify({ path: 'a.md', content })}`;
    for (const chunks of splits(text)) {
      expect(calls(chunks).parsed).toEqual([
        { name: 'write_file', arguments: { path: 'a.md', content } },
      ]);
    }
  });

  it('records a call the turn ended inside as cut off', () => {
    const out = calls(['[TOOL_CALLS]write_file[ARGS]{"path":"a.md","content":"half of']);
    expect(out.visible).toBe('');
    expect(out.cutOff).toEqual([0]);
    expect(calls(['[TOOL_CALLS]write_f']).cutOff).toEqual([0]);
  });

  it('treats empty arguments as a call that takes none', () => {
    for (const chunks of [['[TOOL_CALLS]list_tasks[ARGS]'], ['[TOOL_CALLS]list_tasks', '[ARGS]']]) {
      const out = calls(chunks);
      expect(out.parsed).toEqual([{ name: 'list_tasks', arguments: {} }]);
      expect(out.cutOff).toEqual([]);
    }
  });

  it('skips the call id older Mistral templates write', () => {
    expect(calls(['[TOOL_CALLS]list_tasks[CALL_ID]a1B2c3D4e[ARGS]{}']).parsed).toEqual([
      { name: 'list_tasks', arguments: {} },
    ]);
  });

  it('leaves a reply about the format alone', () => {
    for (const text of [
      'A call opens with [TOOL_CALLS] and then names the function.',
      'The markers are [TOOL_CALLS], [ARGS] and [/THINK].',
      'It ends with [TOOL',
      'const tags = ["[TOOL_CALLS]"];',
    ]) {
      for (const chunks of splits(text)) expect(translate(chunks)).toBe(text);
    }
  });
});

describe('message formats', () => {
  it('are told apart by chat template', () => {
    const mistral = "{{- '[TOOL_CALLS]' + fn['name'] + '[ARGS]' + args -}}";
    expect(templateTextUsesMistralToolCalls(mistral)).toBe(true);
    expect(messageFormatOfTemplate(mistral)).toBe('mistral');
    expect(messageFormatOfTemplate('<|message_model|><|content_invoke_tool_json|>')).toBe(
      'inkling',
    );
    // Mistral 7B's older template writes a JSON list and no [ARGS].
    expect(messageFormatOfTemplate("{{ '[TOOL_CALLS] [' }}")).toBeUndefined();
    expect(messageFormatOfTemplate('<|im_start|>assistant\n<think>\n')).toBeUndefined();
    expect(createMessageStream('mistral')).toBeInstanceOf(MistralMessageStream);
  });
});

describe('MlxProvider with a Mistral model', () => {
  const sessions: LLMSession[] = [];
  afterEach(async () => {
    await Promise.all(sessions.splice(0).map((session) => session.disconnect()));
  });

  it('captures the call, streams none of its markup, and keeps thinking apart', async () => {
    const frames = (CALL.match(/[\s\S]{1,7}/g) ?? []).map(
      (content) =>
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`,
    );
    frames.push(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '' }, finish_reason: 'stop' }] })}\n\n`,
      'data: [DONE]\n\n',
    );
    const provider = new MlxProvider({
      baseUrl: 'http://engine.test',
      fetchImpl: vi
        .fn()
        .mockResolvedValue(
          new Response(frames.join(''), { headers: { 'content-type': 'text/event-stream' } }),
        ) as unknown as typeof fetch,
      messageFormat: 'mistral',
    });
    const session = await provider.createSession({
      systemMessage: 'Be brief.',
      profile: {
        catalogId: 'mistral-5-nano-95b-a7b-mxfp4',
        tier: 'large',
        style: { family: 'mistral', reasoningFormat: 'think', toolCallFormat: 'function-call' },
        behaviors: [],
      },
      externalTools: [
        {
          name: 'get_weather',
          description: 'Get the current weather for a city.',
          parameters: {
            type: 'object',
            properties: { city: { type: 'string' }, unit: { type: 'string' } },
            required: ['city'],
          },
        },
      ],
    });
    sessions.push(session);
    let visible = '';
    let reasoning = '';
    session.onDelta((chunk) => {
      visible += chunk;
    });
    session.onReasoningDelta?.((chunk) => {
      reasoning += chunk;
    });
    await session.sendAndWait('Go.', { timeoutMs: 5_000 });
    const captured = session.capturedToolCalls?.() ?? [];
    expect(visible).toBe('');
    expect(reasoning.trim()).toBe(THOUGHT);
    expect(captured).toHaveLength(1);
    expect(captured[0]!.name).toBe('get_weather');
    expect(JSON.parse(captured[0]!.arguments)).toEqual({ city: 'Paris', unit: 'celsius' });
  });
});
