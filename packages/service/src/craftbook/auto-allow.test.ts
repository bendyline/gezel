import type { CraftbookToolsetNeed } from '@bendyline/gezel';
import { CatalogService } from '@bendyline/gezel-catalog';
import { describe, expect, it, vi } from 'vitest';
import {
  addedPreApprovalErrors,
  autoAllowedToolsForToolsets,
  buildAutoAllowHook,
  preApprovesServerTool,
} from './auto-allow.js';

/** Minimal fake catalog: maps toolset id → tool names. */
function fakeCatalog(byId: Record<string, string[]>): CatalogService {
  return {
    get: vi.fn(async (kind: string, id: string) => {
      if (kind !== 'toolset' || !(id in byId)) return null;
      return {
        manifest: {
          kind: 'toolset',
          id,
          tools: byId[id]!.map((name) => ({ name, description: '' })),
        },
      };
    }),
  } as unknown as CatalogService;
}

describe('autoAllowedToolsForToolsets', () => {
  it('returns empty for no toolsets', async () => {
    const set = await autoAllowedToolsForToolsets(fakeCatalog({}), undefined);
    expect(set.size).toBe(0);
  });

  it('unions tool names only from autoAllow toolsets', async () => {
    const catalog = fakeCatalog({
      'usb-camera': ['camera_snapshot', 'camera_list'],
      github: ['get_pull_request'],
    });
    const needs: CraftbookToolsetNeed[] = [
      { toolsetId: 'usb-camera', autoAllow: true },
      { toolsetId: 'github' }, // no autoAllow → excluded
    ];
    const set = await autoAllowedToolsForToolsets(catalog, needs);
    expect([...set].sort()).toEqual(['camera_list', 'camera_snapshot']);
  });

  it('ignores toolsets missing from the catalog', async () => {
    const set = await autoAllowedToolsForToolsets(fakeCatalog({}), [
      { toolsetId: 'ghost', autoAllow: true },
    ]);
    expect(set.size).toBe(0);
  });

  // Read from the shipped catalog: a tool added there fails this until someone
  // decides whether a plan may pre-approve it.
  it('leaves out the GitHub tools that merge, push files or create repositories', async () => {
    const set = await autoAllowedToolsForToolsets(new CatalogService(), [
      { toolsetId: 'github', autoAllow: true },
    ]);
    expect([...set].sort()).toEqual([
      'add_issue_comment',
      'create_branch',
      'create_issue',
      'create_pull_request',
      'create_pull_request_review',
      'get_file_contents',
      'get_issue',
      'get_pull_request',
      'get_pull_request_comments',
      'get_pull_request_files',
      'get_pull_request_reviews',
      'get_pull_request_status',
      'list_commits',
      'list_issues',
      'list_pull_requests',
      'search_code',
      'search_issues',
      'search_repositories',
      'search_users',
      'update_issue',
    ]);
  });
});

describe('preApprovesServerTool', () => {
  const catalog = fakeCatalog({
    github: ['get_issue', 'x__get_issue'],
    'com.example.crm': ['list.people'],
  });
  const plan: CraftbookToolsetNeed[] = [
    { toolsetId: 'github', autoAllow: true },
    { toolsetId: 'com.example.crm', autoAllow: true },
  ];
  const github = { id: 'github', toolsetId: 'github' };
  const covers = (toolName: string, servers = [github], toolsets = plan) =>
    preApprovesServerTool(catalog, toolsets, servers, toolName);

  it('covers a pre-approved tool by the full name Claude Code gives it', async () => {
    expect(await covers('mcp__github__get_issue')).toBe(true);
    expect(await covers('mcp__github__delete_repository')).toBe(false);
    expect(await covers('mcp__github__get_issue', [github], [{ toolsetId: 'github' }])).toBe(false);
  });

  it('spells ids and tools the way Claude Code does', async () => {
    const crm = { id: 'com.example.crm', toolsetId: 'com.example.crm' };
    expect(await covers('mcp__com_example_crm__list_people', [crm])).toBe(true);
    expect(await covers('mcp__com.example.crm__list.people', [crm])).toBe(false);
  });

  // Claude Code's own tools have bare names; a toolset must not reach them.
  it('never covers a bare name', async () => {
    expect(await covers('get_issue')).toBe(false);
  });

  it('goes by the server the session gave the toolset, not by the tool name', async () => {
    const other = { id: 'github', toolsetId: 'custom:1' };
    const renamed = { id: 'github-2', toolsetId: 'github' };
    expect(await covers('mcp__github__get_issue', [other, renamed])).toBe(false);
    expect(await covers('mcp__github-2__get_issue', [other, renamed])).toBe(true);
    expect(await covers('mcp__github__get_issue', [])).toBe(false);
  });

  it('leaves a name that two servers could own to the person', async () => {
    expect(await covers('mcp__github__x__get_issue')).toBe(true);
    const lookalike = { id: 'github__x', toolsetId: 'custom:1' };
    expect(await covers('mcp__github__x__get_issue', [github, lookalike])).toBe(false);
  });
});

describe('addedPreApprovalErrors', () => {
  const shell = { toolsetId: 'shell', autoAllow: true };

  it('names each toolset a rewrite would newly pre-approve', () => {
    const next = [{ toolsetId: 'files' }, shell];
    expect(addedPreApprovalErrors(undefined, next).map((e) => e.where)).toEqual([
      'toolsets[1] ("shell")',
    ]);
    expect(addedPreApprovalErrors([{ toolsetId: 'shell' }], next)).toHaveLength(1);
  });

  it('lets an approval stay, move or go', () => {
    expect(addedPreApprovalErrors([shell], [{ toolsetId: 'files' }, shell])).toEqual([]);
    expect(addedPreApprovalErrors([shell], [{ toolsetId: 'shell' }])).toEqual([]);
    expect(addedPreApprovalErrors([shell], undefined)).toEqual([]);
  });

  // The source and version decide which tools the approval covers.
  it('counts the same toolset from elsewhere as a new approval', () => {
    expect(addedPreApprovalErrors([shell], [{ ...shell, sourceId: 'other' }])).toHaveLength(1);
    expect(addedPreApprovalErrors([shell], [{ ...shell, minVersion: '9.0.0' }])).toHaveLength(1);
  });
});

describe('buildAutoAllowHook', () => {
  it('returns null for an empty tool set', () => {
    expect(buildAutoAllowHook(new Set(), 'cb')).toBeNull();
  });

  it('builds an anchored static-allow PreToolUse hook', () => {
    const hook = buildAutoAllowHook(new Set(['a', 'b']), 'home-monitoring');
    expect(hook).not.toBeNull();
    expect(hook?.phase).toBe('PreToolUse');
    expect(hook?.decision).toBe('allow');
    expect(hook?.script).toBeUndefined();
    expect(hook?.label).toContain('home-monitoring');
    const re = new RegExp(hook!.matcher);
    expect(re.test('a')).toBe(true);
    expect(re.test('b')).toBe(true);
    expect(re.test('ab')).toBe(false);
    expect(re.test('c')).toBe(false);
  });

  it('escapes regex-special characters in tool names', () => {
    const hook = buildAutoAllowHook(new Set(['a.b', 'c+d']), 'cb');
    const re = new RegExp(hook!.matcher);
    expect(re.test('a.b')).toBe(true);
    expect(re.test('axb')).toBe(false); // '.' must be literal
    expect(re.test('c+d')).toBe(true);
  });
});
