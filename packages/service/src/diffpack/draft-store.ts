import { createHash } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import {
  type DiffpackDraftOperation,
  DiffpackDraftOperationSchema,
  createLogger,
} from '@bendyline/gezel';
import { writeFileAtomic } from '@bendyline/gezel-inference/internal/fs/atomic';
import {
  assertNotAgentCliSettingsDestination,
  assertNotAgentCliSettingsPath,
  assertNotGitControlPath,
  resolveInside,
  safeJoin,
} from '@bendyline/gezel-inference/internal/fs/safe-paths';
import {
  type StoredRows,
  UnreadableFileError,
  isPresent,
  readBytesIfPresent,
  readDirIfPresent,
  readFileIfPresent,
  readJsonToUpdate,
  splitStoredRows,
} from '../fs/state-file.js';
import type { Store } from '../fs/store.js';
import {
  type WorkspaceEditResult,
  buildWorkspaceEditResult,
  computeInsertAtMarker,
  computeReplaceInFile,
  computeReplaceLines,
} from '../workspace/edit.js';
import { WorkspaceEditError } from '../workspace/errors.js';

const log = createLogger('diffpack');

/**
 * The read side of a draft overlay, as consumed by gate evaluation and the
 * advanceWhen deliverable watcher. A drafting task's workspace-path checks
 * must judge the PROPOSED tree — the drafted copy where one exists, the live
 * file otherwise, and nothing for a tombstoned path — or a gate would reject
 * a new file forever and approve a stale original. `DiffpackDraftStore`
 * satisfies this structurally; TaskManager/ChatManager hold it behind this
 * interface so neither owns the diffpack module.
 */
export interface DraftOverlayReader {
  read(projectId: string, packId: string, path: string): Promise<string | null>;
  readBinary(projectId: string, packId: string, path: string): Promise<Uint8Array | null>;
  listDraftedPaths(projectId: string, packId: string): Promise<string[]>;
  listDeletions(projectId: string, packId: string): Promise<string[]>;
}

/**
 * The copy-on-write draft tree behind one diffpack.
 *
 * A drafting session's workspace-write tools are re-rooted here instead of at
 * the project workspace: `read` falls through to the real file until the pack
 * has its own copy, and every write lands under
 * `artifacts/diffpacks/<packId>/after/`. The workspace is never opened for
 * writing, which is what lets a developer gezel work on a folder gezels hold
 * no write grant for — and what lets the night shift run against a read-only
 * checkout.
 *
 * The transforms themselves (`computeReplaceInFile` and friends) are the
 * SAME functions the workspace path uses. That is deliberate: models are
 * trained by repetition on those error strings, and a second implementation
 * would drift into being the untested one.
 *
 * Nothing here consults `assertWorkspaceWritable` — there is nothing to gate.
 * The artifacts drawer is always project-owned, and a draft is a proposal.
 *
 * A file of the draft that will not open is never "not drafted yet". Falling
 * through to the workspace then starts the next edit from the old text and
 * saves it over every edit the draft held.
 */
export class DiffpackDraftStore {
  constructor(private readonly store: Store) {}

  /**
   * `artifacts/diffpacks/<packId>/after` — absolute, pure. `packId` is a path
   * segment, so it goes through `safeJoin` even though every caller today
   * mints it from a task number.
   */
  private afterDir(projectId: string, packId: string): string {
    const dir = safeJoin(
      this.store.projectArtifactsDir(projectId),
      join('diffpacks', packId, 'after'),
    );
    if (!dir) throw new WorkspaceEditError(`invalid diffpack id "${packId}"`, 'invalid-range');
    return dir;
  }

  /**
   * Absolute path of one file inside the draft tree.
   *
   * `resolveInside` realpaths the base to catch symlink escape, which means
   * the base has to exist — so writes create the pack folder first. Reads
   * take the `create: false` path and the caller falls through to the
   * workspace when the folder isn't there yet, rather than conjuring an empty
   * pack directory as a side effect of reading a file.
   */
  private async draftPath(
    projectId: string,
    packId: string,
    path: string,
    opts: { create: boolean },
  ): Promise<string | null> {
    const base = this.afterDir(projectId, packId);
    if (opts.create) await mkdir(base, { recursive: true });
    else if (!(await isPresent(base))) return null;
    return resolveInside(base, path);
  }

  /**
   * Read the pack's view of a file: the drafted copy when one exists,
   * otherwise the live workspace file. Null when the file exists in neither
   * (and is not tombstoned) — the caller turns that into the model-facing
   * "use write_file to create it" error.
   */
  async read(projectId: string, packId: string, path: string): Promise<string | null> {
    if (await this.isDeleted(projectId, packId, path)) return null;
    const full = await this.draftPath(projectId, packId, path, { create: false });
    const drafted = full === null ? null : await draftedFile(readFileIfPresent(full));
    return drafted ?? this.readWorkspace(projectId, path);
  }

  /**
   * The live file, or null only when there is none. The store answers null
   * for one it could not open as well, and an append or a seal that took that
   * for a new file would propose replacing the one that is there.
   */
  async readWorkspace(projectId: string, path: string): Promise<string | null> {
    const content = await this.store.readProjectWorkspaceFile(projectId, path);
    if (content !== null) return content;
    const { kind } = await this.store.statProjectWorkspacePath(projectId, path);
    if (kind === 'file') throw new UnreadableFileError(path, undefined);
    return null;
  }

  /**
   * Binary sibling of `read` — same draft-first/tombstone semantics, for the
   * gate checks that verify real bytes (`fileCount.verifyImageBytes`).
   */
  async readBinary(projectId: string, packId: string, path: string): Promise<Uint8Array | null> {
    if (await this.isDeleted(projectId, packId, path)) return null;
    const full = await this.draftPath(projectId, packId, path, { create: false });
    const drafted = full === null ? null : await draftedFile(readBytesIfPresent(full));
    return drafted ?? this.store.readProjectWorkspaceBinary(projectId, path);
  }

  /**
   * Read for editing. Mirrors `readFileForEditOrThrow` — the error text
   * matters, because it is what teaches a model to reach for `write_file`
   * on a file that does not exist yet.
   */
  private async readForEdit(projectId: string, packId: string, path: string): Promise<string> {
    const content = await this.read(projectId, packId, path);
    if (content === null) {
      throw new WorkspaceEditError(
        `Cannot edit ${path}: file does not exist. Use \`write_file\` to create it first.`,
        'file-not-found',
      );
    }
    return content;
  }

  /** Full replacement — also the "create a new file" path. */
  async write(
    projectId: string,
    packId: string,
    path: string,
    content: string,
  ): Promise<WorkspaceEditResult> {
    const before = (await this.read(projectId, packId, path)) ?? '';
    await this.clearTombstone(projectId, packId, path);
    await this.commit(projectId, packId, path, content);
    return buildWorkspaceEditResult(path, before, content);
  }

  async replaceIn(
    projectId: string,
    packId: string,
    args: { path: string; find: string; replace: string; occurrence?: number | 'all' },
  ): Promise<WorkspaceEditResult> {
    const oldContent = await this.readForEdit(projectId, packId, args.path);
    const newContent = computeReplaceInFile(oldContent, args);
    await this.commit(projectId, packId, args.path, newContent);
    return buildWorkspaceEditResult(args.path, oldContent, newContent);
  }

  async replaceLines(
    projectId: string,
    packId: string,
    args: { path: string; startLine: number; endLine: number; content: string },
  ): Promise<WorkspaceEditResult> {
    const oldContent = await this.readForEdit(projectId, packId, args.path);
    const newContent = computeReplaceLines(oldContent, args);
    await this.commit(projectId, packId, args.path, newContent);
    return buildWorkspaceEditResult(args.path, oldContent, newContent);
  }

  async insertAtMarker(
    projectId: string,
    packId: string,
    args: { path: string; marker: string; content: string; where?: 'before' | 'after' },
  ): Promise<WorkspaceEditResult> {
    const oldContent = await this.readForEdit(projectId, packId, args.path);
    const newContent = computeInsertAtMarker(oldContent, args);
    await this.commit(projectId, packId, args.path, newContent);
    return buildWorkspaceEditResult(args.path, oldContent, newContent);
  }

  async appendTo(
    projectId: string,
    packId: string,
    path: string,
    content: string,
  ): Promise<WorkspaceEditResult> {
    const oldContent = (await this.read(projectId, packId, path)) ?? '';
    const separator = oldContent === '' || oldContent.endsWith('\n') ? '' : '\n';
    const newContent = oldContent + separator + content;
    await this.commit(projectId, packId, path, newContent);
    return buildWorkspaceEditResult(path, oldContent, newContent);
  }

  /**
   * Refused while drafting, not only at apply: a proposal that touches `.git`
   * could never be applied (the Store refuses it), and the gezel should hear
   * so now rather than after the person reviewed it. An agent CLI's project
   * settings are refused here too: applying is the person's click, which the
   * Store lets through, but the text is a gezel's.
   */
  private async refuseGitControl(projectId: string, ...paths: string[]): Promise<void> {
    const workspaceDir = await this.store.projectWorkspaceDir(projectId);
    for (const path of paths) {
      await assertNotGitControlPath(workspaceDir, path);
      await assertNotAgentCliSettingsPath(workspaceDir, path);
    }
  }

  private async commit(
    projectId: string,
    packId: string,
    path: string,
    content: string,
  ): Promise<void> {
    await this.refuseGitControl(projectId, path);
    const landing = (await this.listOperations(projectId, packId)).find(
      (op) => op.to === normalizeDraftPath(path),
    );
    if (landing) {
      throw new WorkspaceEditError(
        `${path} is where a proposed ${landing.op === 'mkdir' ? 'new folder' : landing.op} lands. Edit the file at its current path; the ${landing.op} is applied after the edits.`,
        'invalid-range',
      );
    }
    const full = await this.draftPath(projectId, packId, path, { create: true });
    if (full === null) throw new WorkspaceEditError(`invalid path ${path}`, 'invalid-range');
    await mkdir(dirname(full), { recursive: true });
    await writeFileAtomic(full, content);
  }

  /* ─── Deletions ──────────────────────────────────────────────────── */
  //
  // A proposed deletion has no diff sidecar. A unified diff that removes
  // every line applies fine, but it leaves an empty file behind rather than
  // removing it — so deletions are carried as an explicit tombstone list and
  // executed by the apply route.

  private tombstoneFile(projectId: string, packId: string): string {
    return join(dirname(this.afterDir(projectId, packId)), 'deletions.json');
  }

  async listDeletions(projectId: string, packId: string): Promise<string[]> {
    const paths = await readJsonToUpdate(this.tombstoneFile(projectId, packId), (value) => {
      if (!Array.isArray(value)) throw new Error('expected a list');
      return value.filter((p): p is string => typeof p === 'string');
    });
    return paths ?? [];
  }

  async isDeleted(projectId: string, packId: string, path: string): Promise<boolean> {
    return (await this.listDeletions(projectId, packId)).includes(normalizeDraftPath(path));
  }

  /**
   * Propose deleting a workspace file. Refuses a path the workspace does not
   * have — otherwise a model that mistyped a name gets a silent success and
   * the pack carries a deletion for a file nobody will ever find.
   *
   * Copying a file and then deleting the original is a move, so it is recorded
   * as one: a separate deletion would take the file before the copy is made.
   */
  async delete(projectId: string, packId: string, path: string): Promise<void> {
    await this.refuseGitControl(projectId, path);
    const normalized = normalizeDraftPath(path);
    const existsInWorkspace = (await this.readWorkspace(projectId, path)) !== null;
    const draftFull = await this.draftPath(projectId, packId, path, { create: false });
    const draftExists = draftFull !== null && (await isPresent(draftFull));
    if (!existsInWorkspace && !draftExists) {
      throw new WorkspaceEditError(
        `Cannot delete ${path}: no such file in the workspace or this change set.`,
        'file-not-found',
      );
    }
    const operations = await this.listOperations(projectId, packId);
    const move = operations.find((op) => op.op === 'move' && op.from === normalized);
    if (move) {
      throw new WorkspaceEditError(
        `Cannot delete ${path}: this proposal already moves it to ${move.to}, so nothing is left there.`,
        'invalid-range',
      );
    }
    const lastCopy = operations
      .map((op) => op.op === 'copy' && op.from === normalized)
      .lastIndexOf(true);
    if (lastCopy !== -1) {
      await this.writeOperations(
        projectId,
        packId,
        operations.map((op, i) => (i === lastCopy ? { ...op, op: 'move' } : op)),
      );
      return;
    }
    const current = existsInWorkspace ? await this.listDeletions(projectId, packId) : [];
    // A file this pack created and then deleted is simply dropped: there is
    // nothing in the workspace to tombstone.
    if (draftExists && draftFull) await rm(draftFull, { force: true });
    if (!existsInWorkspace || current.includes(normalized)) return;
    await this.writeDeletions(projectId, packId, [...current, normalized]);
  }

  private async clearTombstone(projectId: string, packId: string, path: string): Promise<void> {
    const normalized = normalizeDraftPath(path);
    const current = await this.listDeletions(projectId, packId);
    if (!current.includes(normalized)) return;
    await this.writeDeletions(
      projectId,
      packId,
      current.filter((p) => p !== normalized),
    );
  }

  private async writeDeletions(projectId: string, packId: string, paths: string[]): Promise<void> {
    const file = this.tombstoneFile(projectId, packId);
    await mkdir(dirname(file), { recursive: true });
    await writeFileAtomic(file, `${JSON.stringify(paths, null, 2)}\n`);
  }

  /* ─── File operations ────────────────────────────────────────────── */
  //
  // Moves, copies and new folders have no diff either. They are proposed in
  // order, checked against the workspace as it stands, and applied after
  // every content edit — so a gezel edits a file where it is now and moves
  // it in the same proposal.

  private operationsFile(projectId: string, packId: string): string {
    return join(dirname(this.afterDir(projectId, packId)), 'operations.json');
  }

  async listOperations(projectId: string, packId: string): Promise<DiffpackDraftOperation[]> {
    return (await this.readOperations(projectId, packId)).rows;
  }

  private async readOperations(
    projectId: string,
    packId: string,
  ): Promise<StoredRows<DiffpackDraftOperation>> {
    const stored = await readJsonToUpdate(this.operationsFile(projectId, packId), (value) =>
      splitStoredRows(value, DiffpackDraftOperationSchema),
    );
    return stored ?? { rows: [], unread: [] };
  }

  /**
   * Propose moving or copying `from` to `to`, or creating the folder `to`.
   * Refused with the reason when the source is missing, the destination is
   * taken (in the workspace or by this proposal), or a folder would land
   * inside itself: an approved proposal never replaces a file.
   */
  async proposeOperation(
    projectId: string,
    packId: string,
    input: DiffpackDraftOperation,
  ): Promise<{ op: DiffpackDraftOperation; message: string }> {
    const to = normalizeDraftPath(input.to);
    const from = input.from ? normalizeDraftPath(input.from) : undefined;
    if (!to || to === '.' || safeJoin('/w', to) === null) {
      throw new WorkspaceEditError(`invalid destination "${input.to}"`, 'invalid-range');
    }
    await this.refuseGitControl(projectId, to, ...(from ? [from] : []));
    // A folder moved or copied to `.claude` brings any `settings.json` it holds.
    if (from) {
      await assertNotAgentCliSettingsDestination(
        await this.store.projectWorkspaceDir(projectId),
        to,
      );
    }
    const current = await this.listOperations(projectId, packId);
    const drafted = await this.listDraftedPaths(projectId, packId);
    const deletions = await this.listDeletions(projectId, packId);
    const targetStat = await this.store.statProjectWorkspacePath(projectId, to);

    if (input.op === 'mkdir') {
      if (targetStat.kind === 'dir') {
        return { op: { op: 'mkdir', to }, message: `${to} already exists.` };
      }
      if (targetStat.kind === 'file') {
        throw new WorkspaceEditError(
          `Cannot create folder ${to}: a file has that name.`,
          'invalid-range',
        );
      }
      if (!current.some((op) => op.to === to)) {
        await this.writeOperations(projectId, packId, [...current, { op: 'mkdir', to }]);
      }
      return { op: { op: 'mkdir', to }, message: `Proposed a new folder ${to}.` };
    }

    if (!from || safeJoin('/w', from) === null) {
      throw new WorkspaceEditError(`a ${input.op} needs the path it comes from`, 'invalid-range');
    }
    const source = await this.store.statProjectWorkspacePath(projectId, from);
    if (source.kind === 'missing') {
      throw new WorkspaceEditError(
        `Cannot ${input.op} ${from}: no such file or folder in the workspace.`,
        'file-not-found',
      );
    }
    if (deletions.includes(from)) {
      throw new WorkspaceEditError(
        `Cannot ${input.op} ${from}: this proposal deletes it.`,
        'invalid-range',
      );
    }
    if (targetStat.kind !== 'missing' || drafted.includes(to)) {
      throw new WorkspaceEditError(
        `Cannot ${input.op} ${from} to ${to}: ${to} already exists. Pick a name nothing has.`,
        'invalid-range',
      );
    }
    if (current.some((op) => op.to === to)) {
      throw new WorkspaceEditError(
        `Cannot ${input.op} ${from} to ${to}: this proposal already puts something there.`,
        'invalid-range',
      );
    }
    if (to === from || to.startsWith(`${from}/`)) {
      throw new WorkspaceEditError(`Cannot ${input.op} ${from} into itself.`, 'invalid-range');
    }
    if (input.op === 'move' && current.some((op) => op.op === 'move' && op.from === from)) {
      throw new WorkspaceEditError(`This proposal already moves ${from}.`, 'invalid-range');
    }
    const op: DiffpackDraftOperation = { op: input.op, from, to };
    await this.writeOperations(projectId, packId, [...current, op]);
    return {
      op,
      message: `Proposed ${input.op === 'move' ? 'moving' : 'copying'} ${from} to ${to}. Nothing changes until the person applies the proposal.`,
    };
  }

  private async writeOperations(
    projectId: string,
    packId: string,
    ops: DiffpackDraftOperation[],
  ): Promise<void> {
    const file = this.operationsFile(projectId, packId);
    const { unread } = await this.readOperations(projectId, packId);
    await mkdir(dirname(file), { recursive: true });
    await writeFileAtomic(file, `${JSON.stringify([...ops, ...unread], null, 2)}\n`);
  }

  /**
   * Write a sealed diff sidecar into `diffpacks/<packId>/files/`.
   *
   * Goes straight to disk rather than through `writeProjectArtifact`, for the
   * same reason the indexer's shadow converter does: that subtree is
   * write-denied at the artifact store so a model cannot forge a diff it never
   * drafted, and the guard is only meaningful if it has no opt-out flag.
   */
  async writeSidecar(
    projectId: string,
    packId: string,
    name: string,
    content: string,
  ): Promise<void> {
    const dir = join(dirname(this.afterDir(projectId, packId)), 'files');
    await mkdir(dir, { recursive: true });
    const full = await resolveInside(dir, name);
    await writeFileAtomic(full, content);
  }

  /**
   * Write the pack's `manifest.json` beside its notes. Straight to disk like
   * the sidecars: the artifact store refuses that name so no tool can rewrite
   * what a proposal says it contains.
   */
  async writeManifest(projectId: string, packId: string, content: string): Promise<void> {
    const dir = dirname(this.afterDir(projectId, packId));
    await mkdir(dir, { recursive: true });
    await writeFileAtomic(await resolveInside(dir, 'manifest.json'), content);
  }

  /** Drop stale sidecars so a re-seal never leaves a previous run's diffs behind. */
  async clearSidecars(projectId: string, packId: string): Promise<void> {
    const dir = join(dirname(this.afterDir(projectId, packId)), 'files');
    await rm(dir, { recursive: true, force: true });
  }

  /* ─── Inspection ─────────────────────────────────────────────────── */

  /** Workspace-relative paths this pack has drafted content for. */
  async listDraftedPaths(projectId: string, packId: string): Promise<string[]> {
    const root = this.afterDir(projectId, packId);
    const out: string[] = [];
    await walk(root, root, out);
    return out.sort();
  }

  /**
   * True when the pack has produced no proposal at all. The gate script
   * behind the drafting step asks this — a step that "succeeded" with an
   * empty tree is the one failure a deliverable check would otherwise miss,
   * because `notes.md` exists and reads perfectly well.
   */
  async isEmpty(projectId: string, packId: string): Promise<boolean> {
    const [drafted, deletions, operations] = await Promise.all([
      this.listDraftedPaths(projectId, packId),
      this.listDeletions(projectId, packId),
      this.listOperations(projectId, packId),
    ]);
    if (deletions.length > 0 || operations.length > 0) return false;
    for (const path of drafted) {
      const before = await this.readWorkspace(projectId, path);
      const after = await this.read(projectId, packId, path);
      if (after !== before) return false;
    }
    return true;
  }

  /** Drop the whole draft tree — used when a drafting task is canceled. */
  async discard(projectId: string, packId: string): Promise<void> {
    const after = this.afterDir(projectId, packId);
    await rm(dirname(after), { recursive: true, force: true }).catch((err) => {
      log.warn(`[diffpack] could not discard draft ${packId}: ${String(err)}`);
    });
  }
}

/** A drafted file's content. A folder of the draft is not a drafted file. */
async function draftedFile<T>(reading: Promise<T | null>): Promise<T | null> {
  try {
    return await reading;
  } catch (err) {
    if (err instanceof UnreadableFileError && err.code === 'EISDIR') return null;
    throw err;
  }
}

export function normalizeDraftPath(path: string): string {
  return path.replaceAll('\\', '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

export function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

async function walk(root: string, dir: string, out: string[]): Promise<void> {
  for (const entry of (await readDirIfPresent(dir)) ?? []) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await walk(root, full, out);
    else if (entry.isFile()) out.push(relative(root, full).split(sep).join('/'));
  }
}
