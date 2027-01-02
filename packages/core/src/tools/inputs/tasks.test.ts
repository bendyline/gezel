import { describe, expect, it } from 'vitest';
import { WriteTaskNoteInputSchema, taskNoteBody } from './tasks.js';

describe('WriteTaskNoteInputSchema', () => {
  // llama.cpp's grammar takes optional arguments only in declared order, and
  // models write the short scoping argument before the body.
  it('declares stepId before every body field', () => {
    const keys = Object.keys(WriteTaskNoteInputSchema.shape);
    for (const body of ['text', 'note', 'content']) {
      expect(keys.indexOf('stepId')).toBeLessThan(keys.indexOf(body));
    }
  });
});

describe('taskNoteBody', () => {
  it('takes whichever single field was sent', () => {
    expect(taskNoteBody({ text: 'Built the page.' })).toBe('Built the page.');
    expect(taskNoteBody({ note: 'Built the page.' })).toBe('Built the page.');
    expect(taskNoteBody({ content: 'Built the page.' })).toBe('Built the page.');
  });

  it('keeps a title sent in `note` and the body sent in `content`', () => {
    const checklist = '1. The game loads.\n2. Arrow keys move the craft.';
    expect(taskNoteBody({ note: 'Acceptance Criteria Locked', content: checklist })).toBe(
      `Acceptance Criteria Locked\n\n${checklist}`,
    );
  });

  it('puts the title first whichever field carried it', () => {
    const body = 'Line one.\nLine two.';
    expect(taskNoteBody({ text: body, note: 'Summary' })).toBe(`Summary\n\n${body}`);
  });

  it('does not repeat a value another field already contains', () => {
    expect(taskNoteBody({ text: 'Gap 1', content: 'Gap 1 — no cooldown' })).toBe(
      'Gap 1 — no cooldown',
    );
    expect(taskNoteBody({ text: 'Same note', note: 'Same note' })).toBe('Same note');
  });

  it('answers undefined when nothing usable was sent', () => {
    expect(taskNoteBody({})).toBeUndefined();
    expect(taskNoteBody({ text: '   ', note: 7 })).toBeUndefined();
  });
});
