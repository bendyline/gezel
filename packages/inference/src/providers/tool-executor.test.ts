import { describe, expect, it } from 'vitest';
import { IMAGE_INSPECTION_TOOL, withoutImageInspection } from './tool-executor.js';
import type { SessionOpts } from './types.js';

describe('withoutImageInspection', () => {
  it('withholds the picture reader everywhere a session learns its tools', () => {
    const opts: SessionOpts = {
      systemMessage: 'sys',
      toolAllowlist: new Set(['read_file', IMAGE_INSPECTION_TOOL]),
      toolNamePolicy: { deny: new Set(['run_command']) },
      mcpServer: {
        command: 'node',
        args: ['server.js'],
        env: { GEZEL_MCP_AUTHORIZED_TOOLS: `read_file,${IMAGE_INSPECTION_TOOL}`, OTHER: '1' },
      },
    };

    const narrowed = withoutImageInspection(opts);

    expect([...narrowed.toolAllowlist!]).toEqual(['read_file']);
    expect([...narrowed.toolNamePolicy!.deny!].sort()).toEqual([
      IMAGE_INSPECTION_TOOL,
      'run_command',
    ]);
    expect(narrowed.mcpServer!.env).toEqual({
      GEZEL_MCP_AUTHORIZED_TOOLS: 'read_file',
      OTHER: '1',
    });
    // The caller's options are not changed.
    expect(opts.toolAllowlist!.has(IMAGE_INSPECTION_TOOL)).toBe(true);
    expect(opts.mcpServer!.env.GEZEL_MCP_AUTHORIZED_TOOLS).toContain(IMAGE_INSPECTION_TOOL);
  });

  it('denies it by name when the session has no allowlist', () => {
    const narrowed = withoutImageInspection({ systemMessage: 'sys' });
    expect(narrowed.toolAllowlist).toBeUndefined();
    expect(narrowed.toolNamePolicy?.deny?.has(IMAGE_INSPECTION_TOOL)).toBe(true);
    expect(narrowed.mcpServer).toBeUndefined();
  });
});
