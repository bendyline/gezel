import { describe, expect, it, vi } from 'vitest';
import { gateResult, jsonValid, receiptFolderSources, workspaceFromGezel } from './checks.js';
import type { ArtifactEntry, FsEntry, GezelSDK } from './portable.js';

type ReceiptSdk = Pick<GezelSDK, 'artifacts' | 'fs'>;

function receiptSdk(opts: {
  workspace?: Array<Pick<FsEntry, 'name' | 'isDirectory'>>;
  artifacts?: Array<Pick<ArtifactEntry, 'path'> & { isDirectory?: boolean }>;
}) {
  const fsList = vi.fn(async () => opts.workspace ?? []);
  const artifactList = vi.fn(async () => opts.artifacts ?? []);
  const sdk = { fs: { list: fsList }, artifacts: { list: artifactList } } as unknown as ReceiptSdk;
  return { sdk, fsList, artifactList };
}

describe('receiptFolderSources', () => {
  it('lists the scans directly inside a workspace folder, sorted', async () => {
    const { sdk, fsList } = receiptSdk({
      workspace: [
        { name: 'b.PDF', isDirectory: false },
        { name: 'a.jpeg', isDirectory: false },
        { name: 'notes.txt', isDirectory: false },
        { name: 'older.png', isDirectory: true },
        { name: 'c.heic', isDirectory: false },
      ],
    });
    await expect(receiptFolderSources(sdk, 'receipts/2026/', 'workspace')).resolves.toEqual([
      { surface: 'workspace', path: 'receipts/2026/a.jpeg' },
      { surface: 'workspace', path: 'receipts/2026/b.PDF' },
      { surface: 'workspace', path: 'receipts/2026/c.heic' },
    ]);
    expect(fsList).toHaveBeenCalledWith('receipts/2026');
  });

  it('reads the workspace root for "."', async () => {
    const { sdk, fsList } = receiptSdk({ workspace: [{ name: 'scan.tif', isDirectory: false }] });
    await expect(receiptFolderSources(sdk, '.', 'workspace')).resolves.toEqual([
      { surface: 'workspace', path: 'scan.tif' },
    ]);
    expect(fsList).toHaveBeenCalledWith('');
  });

  it('keeps only drawer files directly inside the folder', async () => {
    const { sdk, artifactList } = receiptSdk({
      artifacts: [
        { path: 'scans/b.webp' },
        { path: 'scans/a.gif' },
        { path: 'scans/nested/c.png' },
        { path: 'scans/folder.png', isDirectory: true },
        { path: 'elsewhere/d.png' },
        { path: 'scans/e.docx' },
      ],
    });
    await expect(receiptFolderSources(sdk, 'scans', 'artifact')).resolves.toEqual([
      { surface: 'artifact', path: 'scans/a.gif' },
      { surface: 'artifact', path: 'scans/b.webp' },
    ]);
    expect(artifactList).toHaveBeenCalledWith('scans');
  });

  it('refuses a surface other than the drawer or the workspace', async () => {
    const { sdk, fsList, artifactList } = receiptSdk({});
    await expect(receiptFolderSources(sdk, 'scans', 'documents')).rejects.toThrow(
      'Choose the drawer or the workspace for the receipt folder.',
    );
    expect(fsList).not.toHaveBeenCalled();
    expect(artifactList).not.toHaveBeenCalled();
  });

  it.each(['', '/', 'a//b', '../scans', 'scans/./2026', 'scans/..', 'a\\b', 'c:', 'a\0b'])(
    'refuses a folder that is not project-relative: %j',
    async (folder) => {
      const { sdk, fsList } = receiptSdk({});
      await expect(receiptFolderSources(sdk, folder, 'workspace')).rejects.toThrow(
        'Choose a project-relative receipt folder.',
      );
      expect(fsList).not.toHaveBeenCalled();
    },
  );

  it('says where it looked when the folder holds no scans', async () => {
    const { sdk } = receiptSdk({ artifacts: [{ path: 'scans/notes.md' }] });
    await expect(receiptFolderSources(sdk, 'scans', 'artifact')).rejects.toThrow(
      'No receipt scans found in the selected artifact folder "scans".',
    );
  });
});

describe('gate script helpers', () => {
  it('creates stable approve and reject envelopes', () => {
    expect(gateResult(true, 'all good')).toEqual({ decision: 'approve', message: 'all good' });
    expect(gateResult(false, 'missing file')).toEqual({
      decision: 'reject',
      message: 'missing file',
    });
  });

  it('joins a list of failure lines into one message', () => {
    // Qwen 4 passed its problems array (2026-12-29); the result failed the
    // runtime's string check and paused the task.
    expect(gateResult(false, ['missing: out/report.json', 'fewer than 4 sections'])).toEqual({
      decision: 'reject',
      message: 'missing: out/report.json\nfewer than 4 sections',
    });
  });

  it.each([['false'], [1], [0], [null], [undefined], [[{ pass: true }]], [[{ ok: 'yes' }]]])(
    'rejects anything that is not a verdict: %j',
    (value) => {
      expect(gateResult(value as never, 'looks good')).toMatchObject({
        decision: 'reject',
        message: expect.stringContaining('expects a boolean'),
      });
    },
  );

  it('rejects an empty list of checks rather than approving nothing', () => {
    expect(gateResult([], 'looks good')).toMatchObject({
      decision: 'reject',
      message: expect.stringContaining('empty list of checks'),
    });
  });

  it('approves a list of checks only when every check passed', () => {
    // DeepSeek, Qwen 3.8 27B and five other arms wrote this call in the
    // 2026-12-23 scorecard and lost every attempt to "expects a boolean".
    const checks = [
      { name: 'parses', ok: true, message: 'report parses' },
      { name: 'covers', ok: true },
    ];
    expect(gateResult(checks, 'Stock-health report verified.')).toEqual({
      decision: 'approve',
      message: 'Stock-health report verified.',
    });
    expect(gateResult(checks)).toEqual({ decision: 'approve', message: 'parses: report parses' });
    expect(gateResult([{ ok: true }, { ok: true }])).toEqual({
      decision: 'approve',
      message: 'All 2 checks passed.',
    });
  });

  it('names each failed check in the rejection', () => {
    expect(
      gateResult(
        [
          { name: 'parses', ok: true, message: 'report parses' },
          { name: 'itemCount', ok: false, message: 'totals.itemCount is 9, the inventory has 10' },
          { label: 'lowStock', ok: false },
          { ok: false },
        ],
        'Stock-health report verified.',
      ),
    ).toEqual({
      decision: 'reject',
      message:
        'itemCount: totals.itemCount is 9, the inventory has 10\nlowStock failed\ncheck 4 of 4 failed',
    });
  });

  it('takes one check result as the SDK predicates return it', () => {
    expect(gateResult({ ok: false, detail: 'out/report.json is 0 bytes, need 200' })).toEqual({
      decision: 'reject',
      message: 'out/report.json is 0 bytes, need 200',
    });
    expect(gateResult({ ok: true, detail: 'out/report.json is 592 bytes' })).toEqual({
      decision: 'approve',
      message: 'out/report.json is 592 bytes',
    });
  });

  it('never rejects without a reason', () => {
    expect(gateResult(false, '')).toEqual({
      decision: 'reject',
      message: 'The gate’s check failed and gave no reason.',
    });
  });

  it('adapts gezel filesystem reads and listings', async () => {
    const read = vi.fn(async (path: string) => `content:${path}`);
    const listAll = vi.fn(async () => ['a.md', 'nested/b.md']);
    const workspace = workspaceFromGezel({ fs: { read, listAll } });

    await expect(workspace.read('a.md')).resolves.toBe('content:a.md');
    await expect(workspace.list()).resolves.toEqual(['a.md', 'nested/b.md']);
  });

  it('normalizes missing or unreadable files to null', async () => {
    const workspace = workspaceFromGezel({
      fs: {
        read: async () => {
          throw new Error('ENOENT');
        },
        listAll: async () => [],
      },
    });

    await expect(workspace.read('missing.md')).resolves.toBeNull();
  });

  it('re-exports the core predicates used by standard scripts', () => {
    expect(jsonValid('{"ok":true}')).toMatchObject({ ok: true });
    expect(jsonValid('{broken')).toMatchObject({ ok: false });
  });
});
