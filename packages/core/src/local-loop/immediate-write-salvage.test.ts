import { describe, expect, it } from 'vitest';
import {
  salvageImmediateFileWriteArgs,
  tryRepairMalformedWriteToolArguments,
} from './immediate-write-salvage.js';

const WRITE = new Set(['write_file']);
const repair = (raw: string) => tryRepairMalformedWriteToolArguments('write_file', raw, WRITE);

describe('repairing a write call whose arguments are not valid JSON', () => {
  const page = [
    '<!doctype html>',
    '<html><body><script>',
    "const routes = [{ name: 'home', path: '/home' }, { path: '/about' }];",
    'const text = lines.join("\\n");',
    '</script></body></html>',
  ].join('\n');
  const escaped = JSON.stringify(page).slice(1, -1);

  it('keeps the whole file when its own code has a path key', () => {
    // An unescaped quote at the end of the call is what makes it invalid.
    expect(repair(`{"path":"index.html","content":"${escaped}""}`)).toMatchObject({
      path: 'index.html',
      content: expect.stringContaining("{ path: '/about' }];"),
    });
  });

  it('takes the path that ends the call, not one inside the file', () => {
    const repaired = repair(`"${escaped}\\n\\"\\"\\", path: \\"index.html\\" });`);
    expect(repaired).toEqual({ path: 'index.html', content: page });
  });

  it('asks for the call again when the only path belongs to the file', () => {
    const notes = "Set the route like { path: '/home' } and restart the server.";
    expect(repair(`{"content":"${notes}`)).toBeNull();
  });

  it('decodes an escaped backslash before the letter after it', () => {
    const repaired = repair(`{"path":"index.html","content":"${escaped}""}`);
    expect(repaired?.content).toContain('lines.join("\\n")');
  });

  it('keeps a quote that belongs to the file', () => {
    expect(repair('{"path":"quote.txt","content":"She wrote back: "see you there""}')).toEqual({
      path: 'quote.txt',
      content: 'She wrote back: "see you there"',
    });
  });
});

describe('saving a page the model typed as chat text', () => {
  const alert = '<script>alert("Game over\\nTry again");</script>';

  it('keeps the escapes in a page typed as itself', () => {
    const typed = `<!DOCTYPE html>\n<html><body>\n${alert}\n</body></html>`;
    expect(salvageImmediateFileWriteArgs(typed, 'Create index.html now.')).toEqual({
      path: 'index.html',
      content: typed,
    });
    const oneLine = `<!DOCTYPE html><html><body>${alert}</body></html>`;
    expect(salvageImmediateFileWriteArgs(oneLine, '', 'index.html')?.content).toBe(oneLine);
  });

  it('decodes a page typed as an escaped string', () => {
    const page = `<!DOCTYPE html>\n<html><body>${alert}</body></html>`;
    const typed = `write_file({"path": "index.html", "content": ${JSON.stringify(page)}})`;
    expect(salvageImmediateFileWriteArgs(typed, '')).toEqual({ path: 'index.html', content: page });
  });
});
