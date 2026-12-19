import { describe, expect, it } from 'vitest';
import { ReplyPrinter } from './visible-reply.js';

function printer() {
  let out = '';
  const reply = new ReplyPrinter((text) => {
    out += text;
  });
  return { reply, out: () => out };
}

describe('ReplyPrinter in a turn', () => {
  it('drops a call left open at the end of a round, once it has run', () => {
    // A call with no close is withheld while it might still close. Once a tool
    // ran, it was that call, and must not hold back the rest of the reply.
    const { reply, out } = printer();
    reply.push('Let me search.\n<tool_call>\n<function=grep>\n<parameter=pattern>\nauth');
    expect(out()).toBe('Let me search.');
    reply.toolCalled();
    reply.push('The login route checks no password.');
    expect(out()).toBe('Let me search.\n\nThe login route checks no password.');
    reply.finish();
    expect(reply.shown).toBe(out());
  });

  it('keeps text that follows a closed call in the same round', () => {
    const { reply, out } = printer();
    reply.push('One. <tool_call>{"name":"a"}</tool_call> Two.');
    reply.toolCalled();
    reply.push('Three.');
    reply.finish();
    expect(out()).toBe('One.\n\nTwo.\n\nThree.');
  });

  it('drops a tag begun just before the round ended', () => {
    const { reply, out } = printer();
    reply.push('Checking.<fun');
    reply.toolCalled();
    reply.push('Done.');
    reply.finish();
    expect(out()).toBe('Checking.\n\nDone.');
  });
});
