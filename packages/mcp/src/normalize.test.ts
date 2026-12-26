import { describe, expect, it } from 'vitest';
import { normalizeDocumentText, normalizeMarkdown } from './normalize.js';

describe('normalizeMarkdown', () => {
  it('collapses intra-paragraph line breaks to spaces', () => {
    const input = 'You are a reviewer who cares\ndeeply about correctness\nand clear feedback.';
    expect(normalizeMarkdown(input)).toBe(
      'You are a reviewer who cares deeply about correctness and clear feedback.',
    );
  });

  it('preserves blank lines between paragraphs', () => {
    const input = 'First paragraph\nwraps across lines.\n\nSecond paragraph\nalso wraps.';
    expect(normalizeMarkdown(input)).toBe(
      'First paragraph wraps across lines.\n\nSecond paragraph also wraps.',
    );
  });

  it('preserves headings on their own line', () => {
    const input = '## Identity\nYou are a\nreviewer.';
    expect(normalizeMarkdown(input)).toBe('## Identity\nYou are a reviewer.');
  });

  it('keeps each list item on its own line and collapses continuation lines into it', () => {
    const input = '- First item that\n  wraps across lines.\n- Second item that\n  also wraps.';
    expect(normalizeMarkdown(input)).toBe(
      '- First item that wraps across lines.\n- Second item that also wraps.',
    );
  });

  it('preserves fenced code blocks verbatim', () => {
    const input = 'Text before.\n\n```ts\nconst x = 1;\nconst y = 2;\n```\n\nText after\nwraps.';
    expect(normalizeMarkdown(input)).toBe(
      'Text before.\n\n```ts\nconst x = 1;\nconst y = 2;\n```\n\nText after wraps.',
    );
  });

  it('preserves ordered-list markers', () => {
    const input = '1. Step one\n   continues.\n2. Step two.';
    expect(normalizeMarkdown(input)).toBe('1. Step one continues.\n2. Step two.');
  });

  it('preserves blockquotes and horizontal rules on their own lines', () => {
    const input = '> quoted\n> line\n\n---\n\nAfter';
    expect(normalizeMarkdown(input)).toBe('> quoted\n> line\n\n---\n\nAfter');
  });

  it('starts a new line at a list item or heading that ends in two spaces', () => {
    expect(normalizeMarkdown('- First\n- Second  \n- Third')).toBe('- First\n- Second  \n- Third');
    expect(normalizeMarkdown('Some text\n## Heading  \nMore')).toBe('Some text\n## Heading\nMore');
  });

  it('keeps a hard break after a joined line', () => {
    expect(normalizeMarkdown('one\ntwo  \nthree\nfour')).toBe('one two  \nthree four');
  });

  it('keeps YAML frontmatter as written', () => {
    const frontmatter = '---\ntitle: Plan\nauthor: Ada\ntags:\n  - a\n  - b\n---\n';
    expect(normalizeMarkdown(`${frontmatter}\nOne\ntwo`)).toBe(`${frontmatter}\nOne two`);
  });

  it('still joins prose between two horizontal rules', () => {
    expect(normalizeMarkdown('---\nOne\ntwo\n---\nAfter')).toBe('---\nOne two\n---\nAfter');
  });

  it('is a no-op on empty input', () => {
    expect(normalizeMarkdown('')).toBe('');
  });
});

describe('normalizeDocumentText', () => {
  it('reflows Markdown and leaves every other format as written', () => {
    const rows = 'item,price\nbread,3\nmilk,2';
    expect(normalizeDocumentText('rates.csv', rows)).toBe(rows);
    expect(normalizeDocumentText('config.yaml', 'a: 1\nb: 2')).toBe('a: 1\nb: 2');
    expect(normalizeDocumentText('notes/Plan.MD', 'One\ntwo')).toBe('One two');
  });
});
