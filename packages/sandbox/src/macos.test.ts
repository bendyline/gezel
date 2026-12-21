import { describe, expect, it } from 'vitest';
import { macPolicy, quote } from './macos.js';

const input = {
  program: '/opt/scanner/bin/scan',
  programs: [],
  read: ['/Users/ana/project'],
  write: '/private/var/folders/xy/out',
  scratch: '/private/var/folders/xy/scratch',
  hidden: ['/Users', '/private/var/folders', '/Users/ana'],
};

describe('macPolicy', () => {
  const policy = macPolicy(input);

  it('denies everything it does not allow', () => {
    expect(policy).toMatch(/^\(version 1\)\n\(deny default\)/);
    for (const kind of ['network', 'mach-lookup', 'ipc-', 'iokit', 'process-fork']) {
      expect(policy).not.toContain(`(allow ${kind}`);
    }
  });

  it('hides the person’s folders, then shows what the run may read', () => {
    const lines = policy.split('\n');
    const hide = lines.findIndex((line) => line.startsWith('(deny file-read*'));
    const show = lines.findIndex((line) => line.startsWith('(allow file-read* (subpath'));
    expect(hide).toBeGreaterThan(-1);
    expect(show).toBeGreaterThan(hide);
    expect(lines[show]).toContain('(subpath "/Users/ana/project")');
    expect(lines[show]).toContain('(subpath "/opt/scanner/bin")');
  });

  it('shows the attributes of the hidden folders above, not what is in them', () => {
    expect(policy).toContain(
      '(allow file-read-metadata (literal "/Users/ana") (literal "/Users") (literal "/private/var/folders/xy") (literal "/private/var/folders"))',
    );
  });

  it('writes only to the write folder and its own scratch', () => {
    expect(policy).toContain(
      '(allow file-write* (subpath "/private/var/folders/xy/out") (subpath "/private/var/folders/xy/scratch"))',
    );
  });

  it('runs only the program, unless others are named', () => {
    expect(policy).toContain('(allow process-exec (literal "/opt/scanner/bin/scan"))');
    const more = macPolicy({ ...input, programs: ['/usr/bin/git'] });
    expect(more).toContain('(allow process-fork)');
    expect(more).toContain(
      '(allow process-exec (literal "/opt/scanner/bin/scan") (literal "/usr/bin/git"))',
    );
  });
});

describe('quote', () => {
  it('escapes what would end the string', () => {
    expect(quote('/a "b" \\c')).toBe('"/a \\"b\\" \\\\c"');
  });
});
