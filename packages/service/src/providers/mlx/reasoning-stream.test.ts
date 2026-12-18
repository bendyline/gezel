import { extractReasoning } from '@bendyline/gezel';
import {
  StreamingReasoningSplit,
  engineOpensReasoning,
  reopenTemplateReasoning,
  requestOpensReasoning,
  templateTextOpensReasoning,
} from '@bendyline/gezel-inference/internal/providers/mlx/reasoning-stream';
import { describe, expect, it } from 'vitest';

/** Drive a split across arbitrary chunk boundaries and total the two channels. */
function run(
  chunks: string[],
  opts: { opensInReasoning: boolean; enabled?: boolean },
): { visible: string; reasoning: string } {
  const split = new StreamingReasoningSplit(opts);
  let visible = '';
  let reasoning = '';
  for (const chunk of chunks) {
    const out = split.push(chunk);
    visible += out.visible;
    reasoning += out.reasoning;
  }
  const tail = split.flush();
  return { visible: visible + tail.visible, reasoning: reasoning + tail.reasoning };
}

describe('templateTextOpensReasoning', () => {
  it('detects a generation prompt that opens thinking for the model', () => {
    // The real LFM2.5 shape: the last thing the template emits is a bare
    // opener, so the model's output starts mid-reasoning whatever it is sent.
    expect(
      templateTextOpensReasoning(
        '{%- if add_generation_prompt -%}{{- "<|im_start|>assistant\\n<think>" -}}{%- endif -%}',
      ),
    ).toBe('always');
  });

  it('marks an opener gated on enable_thinking as request-dependent', () => {
    // Qwen 3.8's shipped generation branch, verbatim.
    expect(
      templateTextOpensReasoning(
        '{%- if add_generation_prompt %}\n' +
          "    {{- '<|im_start|>assistant\\n' }}\n" +
          '    {%- if enable_thinking is defined and enable_thinking is false %}\n' +
          "        {{- '<think>\\n\\n</think>\\n\\n' }}\n" +
          '    {%- else %}\n' +
          "        {{- '<think>\\n' }}\n" +
          '    {%- endif %}\n' +
          '{%- endif %}',
      ),
    ).toBe('unless-thinking-off');
  });

  it('ignores an opener that the template itself closes', () => {
    expect(
      templateTextOpensReasoning(
        '{%- if add_generation_prompt -%}{{- "<|im_start|>assistant\\n<think>\\n</think>\\n" -}}{%- endif -%}',
      ),
    ).toBeUndefined();
  });

  it('ignores openers outside the generation prompt', () => {
    // A replayed assistant turn may carry think tags; only the branch that
    // ends the prompt decides how the *next* turn starts.
    expect(
      templateTextOpensReasoning(
        '{%- for message in messages -%}{{- "<think>" + message.thinking + "</think>" -}}{%- endfor -%}' +
          '{%- if add_generation_prompt -%}{{- "<|im_start|>assistant\\n" -}}{%- endif -%}',
      ),
    ).toBeUndefined();
  });

  it('is false for a template with no generation prompt at all', () => {
    expect(templateTextOpensReasoning('{{ messages }}')).toBeUndefined();
  });
});

describe('requestOpensReasoning', () => {
  const off = { chat_template_kwargs: { enable_thinking: false } };

  it('follows enable_thinking for a switch-aware template', () => {
    expect(requestOpensReasoning('unless-thinking-off', off)).toBe(false);
    expect(
      requestOpensReasoning('unless-thinking-off', {
        chat_template_kwargs: { enable_thinking: true },
      }),
    ).toBe(true);
    // The engine renders with thinking on unless told otherwise.
    expect(requestOpensReasoning('unless-thinking-off', {})).toBe(true);
    expect(
      requestOpensReasoning('unless-thinking-off', {
        chat_template_kwargs: { reasoning_effort: 'medium' },
      }),
    ).toBe(true);
  });

  it('ignores the switch when the template opens unconditionally', () => {
    // Constrained turns send `enable_thinking: false` to every model; a
    // template that never reads it still starts the model mid-thought.
    expect(requestOpensReasoning('always', off)).toBe(true);
  });

  it('is false when the template opens nothing', () => {
    expect(requestOpensReasoning(undefined, {})).toBe(false);
  });
});

describe('engineOpensReasoning', () => {
  it('reads the sidecar header and is undefined without one', () => {
    expect(engineOpensReasoning('1')).toBe(true);
    expect(engineOpensReasoning('0')).toBe(false);
    expect(engineOpensReasoning(null)).toBeUndefined();
    expect(engineOpensReasoning('yes')).toBeUndefined();
  });
});

describe('StreamingReasoningSplit', () => {
  it('routes a template-opened block to reasoning and the reply to visible', () => {
    expect(
      run(['The user wants ', 'a greeting. ', '</think>', 'Hello!'], { opensInReasoning: true }),
    ).toEqual({ visible: 'Hello!', reasoning: 'The user wants a greeting. ' });
  });

  it('splits a close marker straddling a chunk boundary', () => {
    // The engine chunks on tokens, so `</think>` routinely arrives in pieces.
    expect(run(['thinking</th', 'ink>answer'], { opensInReasoning: true })).toEqual({
      visible: 'answer',
      reasoning: 'thinking',
    });
    expect(run(['thinking<', '/', 'think', '>', 'answer'], { opensInReasoning: true })).toEqual({
      visible: 'answer',
      reasoning: 'thinking',
    });
  });

  it('handles an explicit paired block when the template opens nothing', () => {
    expect(
      run(['Sure. ', '<think>', 'weighing it', '</think>', 'Done.'], { opensInReasoning: false }),
    ).toEqual({ visible: 'Sure. Done.', reasoning: 'weighing it' });
  });

  it('streams a thinking-off tool call as reply text, not reasoning', () => {
    // Wild-caught 2026-09-24 on qwen3.8-27b-q4: a Writer gezel under the
    // `creative` profile (thinking off) streamed its whole `write_file` call
    // into the reasoning pane, because the prompt had already closed the
    // block and no `</think>` ever arrived.
    const opensInReasoning = requestOpensReasoning('unless-thinking-off', {
      chat_template_kwargs: { enable_thinking: false },
    });
    const call =
      '<tool_call>\n<function=write_file>\n<parameter=path>\npowerpoint/task-18/deck.md\n' +
      '</parameter>\n<parameter=content>\n# Valencia\n</parameter>\n</function>\n</tool_call>';
    expect(run([call.slice(0, 40), call.slice(40)], { opensInReasoning })).toEqual({
      visible: call,
      reasoning: '',
    });
  });

  it('streams a plain reply untouched when no reasoning appears', () => {
    // The case that must never regress: a model that simply answers keeps
    // streaming token by token rather than being withheld.
    const split = new StreamingReasoningSplit({ opensInReasoning: false });
    expect(split.push('Hello ').visible).toBe('Hello ');
    expect(split.push('there').visible).toBe('there');
    expect(split.flush()).toEqual({ visible: '', reasoning: '', parts: [] });
  });

  it('reports a chunk that ends a thought and starts the reply in stream order', () => {
    // qwen3.8-27b-q4 with MTP, 2026-12-17: one five-token cycle carried the
    // thought's last newline, the closer and the reply's first words. Sent as
    // reply-then-reasoning, the live bubble split "The saved" from
    // "binary opens cleanly…" into two blocks.
    const split = new StreamingReasoningSplit({ opensInReasoning: true });
    expect(split.push('I will grep the docx.').parts).toEqual([
      { channel: 'reasoning', text: 'I will grep the docx.' },
    ]);
    expect(split.push('\n</think>\n\nThe saved').parts).toEqual([
      { channel: 'reasoning', text: '\n' },
      { channel: 'visible', text: 'The saved' },
    ]);
    expect(split.push(' binary opens').parts).toEqual([
      { channel: 'visible', text: ' binary opens' },
    ]);
  });

  it('keeps reply-then-thought order when the reply comes first', () => {
    const split = new StreamingReasoningSplit({ opensInReasoning: false });
    expect(split.push('Sure. <think>weighing').parts).toEqual([
      { channel: 'visible', text: 'Sure. ' },
      { channel: 'reasoning', text: 'weighing' },
    ]);
  });

  it('keeps an unclosed reasoning block out of the reply', () => {
    // Truncated mid-thought: promoting the buffer to visible would publish
    // exactly the chain-of-thought this exists to withhold.
    expect(run(['still thinking when the stream died'], { opensInReasoning: true })).toEqual({
      visible: '',
      reasoning: 'still thinking when the stream died',
    });
  });

  it('passes everything through when disabled', () => {
    expect(run(['<think>a</think>b'], { opensInReasoning: true, enabled: false })).toEqual({
      visible: '<think>a</think>b',
      reasoning: '',
    });
  });

  it('does not hold back text that merely looks like a marker start', () => {
    const split = new StreamingReasoningSplit({ opensInReasoning: false });
    // `<` could begin `<think>`, so it is held until the next chunk proves otherwise.
    expect(split.push('a < b').visible).toBe('a < b');
    expect(split.push('c').visible).toBe('c');
  });

  it("routes Gemma's thought channel to reasoning, name and all", () => {
    // gemma4-12b-q4 on `gezel run` printed the channel markers and its
    // thoughts as the reply (npm audit, 2026-10-13).
    const thought = '<|channel>thought\nThe user wants a greeting.<channel|>Hello!';
    expect(run([thought], { opensInReasoning: false })).toEqual({
      visible: 'Hello!',
      reasoning: 'The user wants a greeting.',
    });
    // Token chunking splits the marker, the channel name, and the closer.
    expect(
      run(['<|chan', 'nel>tho', 'ught', '\nweighing it', '<chan', 'nel|>', 'Done.'], {
        opensInReasoning: false,
      }),
    ).toEqual({ visible: 'Done.', reasoning: 'weighing it' });
    // Wild-caught Gemma 4 26B drops the opener's leading pipe.
    expect(run(['<channel>thought\nhmm<channel|>Yes.'], { opensInReasoning: false })).toEqual({
      visible: 'Yes.',
      reasoning: 'hmm',
    });
  });

  it('closes a channel the prompt opened', () => {
    // After a tool response Gemma 4's template ends with `<|channel>thought\n`.
    expect(
      run(['weighing the result', '<channel|>', 'It is 21°C.'], { opensInReasoning: true }),
    ).toEqual({ visible: 'It is 21°C.', reasoning: 'weighing the result' });
  });

  it('drops the blank lines a model leaves after its reasoning', () => {
    expect(run(['Thinking.', '</think>', '\n\n', 'Hi there.'], { opensInReasoning: true })).toEqual(
      { visible: 'Hi there.', reasoning: 'Thinking.' },
    );
    // Mid-reply, the space between words survives.
    expect(
      run(['Sure, ', '<think>', 'x', '</think>', ' done.'], { opensInReasoning: false }),
    ).toEqual({ visible: 'Sure,  done.', reasoning: 'x' });
  });

  it('drops a closer that arrives with no opener', () => {
    // A template-opened block the engine did not report: the text before it
    // has already streamed, but the bare tag need not follow.
    expect(run(['Answer.', '</thi', 'nk>', ' More.'], { opensInReasoning: false })).toEqual({
      visible: 'Answer. More.',
      reasoning: '',
    });
  });
});

describe('reopenTemplateReasoning', () => {
  /** The end-of-turn pass: restore the template's opener, then split. */
  const endOfTurn = (text: string, opensInReasoning: boolean) =>
    extractReasoning(reopenTemplateReasoning(text, opensInReasoning));

  it("keeps Gemma 4's post-tool thoughts out of the reply when the template opened the channel", () => {
    // Raw text Gemma 4 E4B streamed after a tool response: the template ended
    // the prompt with `<|channel>thought\n`, so only the closer appears.
    const raw =
      'The user wants the launch day.\n\nI need to combine this into a single sentence as requested.<channel|>The launch is on Friday, October 24.';
    expect(endOfTurn(raw, true)).toEqual({
      visible: 'The launch is on Friday, October 24.',
      reasoning:
        'The user wants the launch day.\n\nI need to combine this into a single sentence as requested.',
    });
  });

  it('pairs a template-opened think block the same way', () => {
    expect(endOfTurn('Short plan.</think>Answer.', true)).toEqual({
      visible: 'Answer.',
      reasoning: 'Short plan.',
    });
  });

  it('leaves text alone when the turn did not open in reasoning', () => {
    const raw = 'Answer.<channel|>';
    expect(reopenTemplateReasoning(raw, false)).toBe(raw);
  });

  it('leaves a block the model opened itself alone', () => {
    const raw = '<|channel>thought\nPlan.<channel|>Answer.';
    expect(reopenTemplateReasoning(raw, true)).toBe(raw);
    expect(endOfTurn(raw, true)).toEqual({ visible: 'Answer.', reasoning: 'Plan.' });
  });

  it('leaves text with no closer alone rather than hiding a reply', () => {
    const raw = 'The launch is on Friday.';
    expect(reopenTemplateReasoning(raw, true)).toBe(raw);
  });
});
