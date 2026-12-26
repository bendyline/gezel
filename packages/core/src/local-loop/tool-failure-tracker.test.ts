import { describe, expect, it } from 'vitest';
import { ToolFailureTracker } from './tool-failure-tracker.js';
import { TurnAbortError } from './turn-abort-error.js';

describe('ToolFailureTracker', () => {
  it('preserves research-first recovery through warning and abort', () => {
    const t = new ToolFailureTracker({ softWarningAt: 2, hardAbortAt: 5 });
    const output =
      'Not saved: no source evidence has been collected. Your next tool call must be `wikipedia_search`.';
    const first = t.recordResult('write_file', output);
    expect(first).toMatchObject({ shouldAbort: false, sourceFailureKind: 'grounding-required' });
    const soft = t.recordResult('write_file', output);
    expect(soft.sourceFailureKind).toBe('grounding-required');
    expect(soft.output).toContain('Follow the lookup instruction above now');
    expect(soft.output).not.toContain('complete corrected source file');

    const hard = t.recordResult('write_file', output);
    expect(hard).toMatchObject({ shouldAbort: true, sourceFailureKind: 'grounding-required' });
    const message = ToolFailureTracker.buildAbortMessage({
      providerLabel: 'llama.cpp',
      toolName: 'write_file',
      count: hard.count,
      sourceFailureKind: hard.sourceFailureKind,
    });
    expect(message).toContain('call the research or search tool named in the latest refusal first');
    expect(message).not.toContain('one complete `write_file');
  });

  it('passes successful tool output through unchanged with count 0', () => {
    const t = new ToolFailureTracker();
    const r = t.recordResult('create_task', 'Created tk-1 — "Build x" with 3 phases.');
    expect(r.output).toContain('Created tk-1');
    expect(r.shouldAbort).toBe(false);
    expect(r.count).toBe(0);
  });

  it('counts ERROR-prefixed outputs as failures and increments per tool', () => {
    const t = new ToolFailureTracker();
    expect(t.recordResult('create_task', 'ERROR: validation x').count).toBe(1);
    expect(t.recordResult('create_task', 'ERROR: validation x').count).toBe(2);
  });

  it('lets a shell command fail in new ways, and stops one that keeps failing the same way', () => {
    const exit = (code: number, stderr: string) =>
      `ERROR: ✗ $ gcc -O2 dom_eig.c -o _dom_eig.so failed (exit ${code})\nstderr:\n${stderr}`;
    const t = new ToolFailureTracker();
    for (const [i, stderr] of [
      'no numpy header',
      'incompatible types',
      'too few arguments',
      'undefined symbol',
      'Segmentation fault',
      'bad output',
    ].entries()) {
      const r = t.recordResult('run_command', exit(i + 1, stderr));
      expect(r.shouldAbort).toBe(false);
      expect(r.output).not.toContain('[runtime]');
    }

    const same = new ToolFailureTracker();
    expect(same.recordResult('run_command', exit(1, 'same')).shouldAbort).toBe(false);
    expect(same.recordResult('run_command', exit(1, 'same')).shouldAbort).toBe(false);
    expect(same.recordResult('run_command', exit(1, 'same')).output).toContain(
      'failed the same way 3 times',
    );
    same.recordResult('run_command', exit(1, 'same'));
    expect(same.recordResult('run_command', exit(1, 'same')).shouldAbort).toBe(true);
  });

  it('still counts a shell refusal or timeout as a failure of the tool', () => {
    const t = new ToolFailureTracker();
    for (let i = 1; i <= 4; i += 1) {
      expect(t.recordResult('run_command', `ERROR: ✗ $ sleep ${i}00 timed out`).shouldAbort).toBe(
        false,
      );
    }
    expect(t.recordResult('run_command', 'ERROR: ✗ $ sleep 500 timed out').shouldAbort).toBe(true);
  });

  it('counts plain MCP teaching errors as failures too', () => {
    const t = new ToolFailureTracker({ surgicalEditsAvailable: true, delegationAvailable: true });
    t.recordResult(
      'replace_lines',
      'replace_lines was rejected because src/game.ts failed validation',
    );
    t.recordResult(
      'replace_lines',
      'replace_lines was rejected because src/game.ts failed validation',
    );
    const r = t.recordResult(
      'replace_lines',
      'replace_lines was rejected because src/game.ts failed validation',
    );
    expect(r.count).toBe(3);
    expect(r.output).toContain('3rd consecutive failure of `replace_lines`');
    expect(r.output).toContain('delegate_meester');
  });

  it('counts Write failed transport errors as failures', () => {
    const t = new ToolFailureTracker();
    expect(t.recordResult('delegate_meester', 'Write failed: fetch failed').count).toBe(1);
  });

  it('uses one shared transport circuit across different tool names', () => {
    const t = new ToolFailureTracker();
    const first = t.recordResult('delegate_researcher', 'Write failed: fetch failed');
    expect(first.shouldAbort).toBe(false);
    expect(first.transportFailure).toBe(true);
    expect(first.output).toContain('share the same connection');

    const second = t.recordResult('message_gezel', 'ERROR: fetch failed');
    expect(second.shouldAbort).toBe(true);
    expect(second.transportFailure).toBe(true);
    expect(second.count).toBe(2);
  });

  it('does not take a command’s own refused connection for Gezel’s', () => {
    const t = new ToolFailureTracker();
    for (const output of [
      'ERROR: ✗ $ node test.js failed (exit 1)\nstderr:\nError: connect ECONNREFUSED 127.0.0.1:3000',
      'ERROR: ✗ $ python check.py timed out\nstderr:\nConnection refused',
      'ERROR: ✗ npm run e2e failed (exit 1)\nstdout:\nTypeError: fetch failed',
    ]) {
      const result = t.recordResult('run_command', output);
      expect(result.transportFailure).toBeUndefined();
      expect(result.shouldAbort).toBe(false);
      expect(result.output).not.toContain('internal tool connection');
    }
    expect(t.recordResult('run_command', 'ERROR: run_command: fetch failed').transportFailure).toBe(
      true,
    );
  });

  it('surfaces transport aborts as an internal connection problem', () => {
    const err = ToolFailureTracker.buildAbort({
      providerLabel: 'llama.cpp',
      toolName: 'message_gezel',
      count: 2,
      transportFailure: true,
    });
    expect(err.message).toContain('internal tool connection');
    expect(err.userMessage).toContain('lost its internal tool connection');
    expect(err.userMessage).not.toContain('message_gezel');
  });

  it('counts draft-plan set_task_status refusals and redirects to set_step_deliverable immediately', () => {
    const t = new ToolFailureTracker();
    const refusal = [
      'Cannot change draft task plan-eval/1 with set_task_status.',
      'Draft plans stay in draft while you author about, outcomes, gated build steps, and verification.',
      'Ungated build steps: implement.',
      'Do not call set_task_status or activate_task yet. Attach gates to the draft plan first:',
      'set_step_deliverable({ task: "plan-eval/1", stepId: "implement", path: "index.html", kind: "html-page" })',
    ].join('\n');
    const r = t.recordResult('set_task_status', refusal);

    expect(r.count).toBe(1);
    expect(r.shouldAbort).toBe(false);
    expect(r.output).toContain('[runtime]');
    expect(r.output).toContain('STOP calling `set_task_status`');
    expect(r.output).toContain('Your next tool call must be `set_step_deliverable`');
  });

  it('appends a soft warning at the soft threshold (default 3)', () => {
    const t = new ToolFailureTracker();
    t.recordResult('create_task', 'ERROR: x');
    t.recordResult('create_task', 'ERROR: x');
    const r = t.recordResult('create_task', 'ERROR: x');
    expect(r.count).toBe(3);
    expect(r.shouldAbort).toBe(false);
    expect(r.output).toContain('[runtime]');
    expect(r.output).toContain('3rd consecutive failure of `create_task`');
    expect(r.output).toContain('STOP retrying');
  });

  it('redirects a stale project reference immediately and aborts a repeated failure', () => {
    const t = new ToolFailureTracker();
    const missing =
      'ERROR: project "Battle of Ypres Presentation" does not exist. ' +
      '[runtime: non-retryable] Do not retry this same project reference. Call `list_projects`.';

    const first = t.recordResult('message_gezel', missing);
    expect(first.count).toBe(1);
    expect(first.shouldAbort).toBe(false);
    expect(first.output).toContain('This reference is stale');
    expect(first.output).toContain('Do not call `message_gezel` again');

    const second = t.recordResult('message_gezel', missing);
    expect(second.count).toBe(2);
    expect(second.shouldAbort).toBe(true);
  });

  it('uses a full-source soft warning for repeated source edit failures', () => {
    const t = new ToolFailureTracker();
    t.recordResult('write_file', 'ERROR: truncated');
    t.recordResult('write_file', 'ERROR: truncated');
    const r = t.recordResult('write_file', 'ERROR: truncated');

    expect(r.count).toBe(3);
    expect(r.shouldAbort).toBe(false);
    expect(r.output).toContain('STOP retrying fragments');
    expect(r.output).toContain('complete corrected source file');
    expect(r.output).toContain('write_file');
  });

  it('steers to a targeted line-number patch (replace_lines) when surgical edits are available', () => {
    const t = new ToolFailureTracker({ surgicalEditsAvailable: true });
    t.recordResult('write_file', 'ERROR: truncated');
    t.recordResult('write_file', 'ERROR: truncated');
    const r = t.recordResult('write_file', 'ERROR: truncated');

    // No "re-emit the whole file" advice — point at replace_lines (edit by
    // line number), the surgical tool a small model can actually drive.
    expect(r.output).toContain('replace_lines');
    expect(r.output).not.toContain('complete corrected source file');
    expect(r.output).toContain('TARGETED');
  });

  it('escalates to delegation on repeated source-edit failure when delegation is available', () => {
    const t = new ToolFailureTracker({ surgicalEditsAvailable: true, delegationAvailable: true });
    t.recordResult('replace_in_file', 'ERROR: pattern not found');
    t.recordResult('replace_in_file', 'ERROR: pattern not found');
    const r = t.recordResult('replace_in_file', 'ERROR: pattern not found');
    // Soft nudge still offers the better tool first, plus the handoff hint.
    expect(r.output).toContain('replace_lines');
    expect(r.output).toContain('delegate_meester');
  });

  it('treats replace_lines as a source-edit tool (its failures get the source-edit corrective)', () => {
    const t = new ToolFailureTracker({ surgicalEditsAvailable: true, delegationAvailable: true });
    t.recordResult('replace_lines', 'ERROR: bad range');
    t.recordResult('replace_lines', 'ERROR: bad range');
    const r = t.recordResult('replace_lines', 'ERROR: bad range');
    expect(r.output).toContain('delegate_meester');
  });

  it('keeps complete-write advice for truncated source writes even when surgical edits are available', () => {
    const t = new ToolFailureTracker({ surgicalEditsAvailable: true });
    const err =
      'ERROR: Refusing to write `index.html` because the content looks truncated (the final HTML tag is incomplete). Call `write_file` again with the complete file contents in one tool call.';
    t.recordResult('write_file', err);
    t.recordResult('write_file', err);
    const r = t.recordResult('write_file', err);

    expect(r.sourceFailureKind).toBe('truncated');
    expect(r.output).toContain('complete corrected source file');
    expect(r.output).not.toContain('TARGETED');
  });

  it('keeps complete-write advice when an atomic source write persisted no draft', () => {
    const t = new ToolFailureTracker({ surgicalEditsAvailable: true });
    const err =
      'ERROR: scripts/clean_data.mjs: syntax error. This write was rejected atomically; THE FILE WAS NOT WRITTEN and no bytes from this call were persisted.';
    t.recordResult('write_file', err);
    t.recordResult('write_file', err);
    const r = t.recordResult('write_file', err);

    expect(r.sourceFailureKind).toBe('not-persisted');
    expect(r.output).toContain('complete corrected source file');
    expect(r.output).not.toContain('TARGETED');
    expect(r.output).not.toContain('replace_lines');
  });

  it('buildAbortMessage steers to a targeted line-number patch when surgical edits are available', () => {
    const msg = ToolFailureTracker.buildAbortMessage({
      providerLabel: 'Mac AI',
      toolName: 'write_file',
      count: 5,
      surgicalEditsAvailable: true,
    });
    expect(msg).toContain('replace_lines');
    expect(msg).not.toContain('entire corrected source file');
  });

  it('buildAbortMessage hands off to a more capable model when delegation is available', () => {
    const msg = ToolFailureTracker.buildAbortMessage({
      providerLabel: 'llama.cpp',
      toolName: 'replace_in_file',
      count: 5,
      surgicalEditsAvailable: true,
      delegationAvailable: true,
    });
    expect(msg).toContain('delegate_meester');
    // Escalation takes precedence over edit-tool advice once the budget's spent.
    expect(msg).not.toContain('replace_lines');
  });

  it('buildAbortMessage keeps complete-write advice for truncated source writes', () => {
    const msg = ToolFailureTracker.buildAbortMessage({
      providerLabel: 'Mac AI',
      toolName: 'write_file',
      count: 5,
      surgicalEditsAvailable: true,
      sourceFailureKind: 'truncated',
    });
    expect(msg).toContain('complete `write_file');
    expect(msg).not.toContain('replace_in_file');
  });

  it('buildUserMessage is plain — no provider prefix, no model-coaching imperatives', () => {
    const msg = ToolFailureTracker.buildUserMessage({ toolName: 'replace_in_file', count: 5 });
    expect(msg).not.toContain('[');
    expect(msg).not.toContain('replace_lines');
    expect(msg).not.toContain('write_file');
    expect(msg).not.toMatch(/your next message/i);
    expect(msg).toContain('file edit');
    expect(msg).toContain('5');
  });

  it('buildUserMessage names the failing tool for a non-edit structured failure', () => {
    const msg = ToolFailureTracker.buildUserMessage({ toolName: 'create_task', count: 5 });
    expect(msg).toContain('create_task');
    expect(msg).not.toContain('[');
  });

  it('buildAbort carries the model corrective on message and the user summary on userMessage', () => {
    const err = ToolFailureTracker.buildAbort({
      providerLabel: 'llama.cpp',
      toolName: 'replace_in_file',
      count: 5,
      surgicalEditsAvailable: true,
    });
    expect(err).toBeInstanceOf(TurnAbortError);
    // model-facing on .message — keeps the provider label + tool steering
    expect(err.message).toContain('[llama.cpp]');
    expect(err.message).toContain('replace_lines');
    // user-facing on .userMessage — neither leaks to the banner
    expect(err.userMessage).not.toContain('[llama.cpp]');
    expect(err.userMessage).not.toContain('replace_lines');
  });

  it('hard-aborts at the hard threshold (default 5) without augmenting output further', () => {
    const t = new ToolFailureTracker();
    for (let i = 0; i < 4; i++) t.recordResult('create_task', 'ERROR: x');
    const r = t.recordResult('create_task', 'ERROR: x');
    expect(r.count).toBe(5);
    expect(r.shouldAbort).toBe(true);
    // Hard-abort returns the raw output — caller is expected to throw,
    // not push the augmented string to the model (it'll never run again).
    expect(r.output).toBe('ERROR: x');
  });

  it('resets the counter when the SAME tool succeeds', () => {
    const t = new ToolFailureTracker();
    t.recordResult('create_task', 'ERROR: x');
    t.recordResult('create_task', 'ERROR: x');
    t.recordResult('create_task', 'Created tk-1 — ok');
    const r = t.recordResult('create_task', 'ERROR: x');
    expect(r.count).toBe(1);
  });

  it('does NOT reset when a DIFFERENT tool succeeds (catches ping-pong loops)', () => {
    const t = new ToolFailureTracker();
    t.recordResult('create_task', 'ERROR: x');
    t.recordResult('create_task', 'ERROR: x');
    t.recordResult('list_gezels', 'Maya, Leo, Ada');
    const r = t.recordResult('create_task', 'ERROR: x');
    expect(r.count).toBe(3);
    expect(r.shouldAbort).toBe(false);
    expect(r.output).toContain('3rd consecutive failure');
  });

  it('tracks each tool independently', () => {
    const t = new ToolFailureTracker();
    t.recordResult('create_task', 'ERROR: x');
    t.recordResult('update_project', 'ERROR: y');
    expect(t.recordResult('create_task', 'ERROR: x').count).toBe(2);
    expect(t.recordResult('update_project', 'ERROR: y').count).toBe(2);
  });

  it('honors custom thresholds', () => {
    const t = new ToolFailureTracker({ softWarningAt: 2, hardAbortAt: 3 });
    t.recordResult('x', 'ERROR: 1');
    const soft = t.recordResult('x', 'ERROR: 2');
    expect(soft.shouldAbort).toBe(false);
    expect(soft.output).toContain('2nd consecutive');
    const hard = t.recordResult('x', 'ERROR: 3');
    expect(hard.shouldAbort).toBe(true);
  });

  it('uses correct ordinals for 11th/12th/13th edge cases', () => {
    const t = new ToolFailureTracker({ softWarningAt: 11, hardAbortAt: 100 });
    for (let i = 0; i < 10; i++) t.recordResult('x', 'ERROR: y');
    const r = t.recordResult('x', 'ERROR: y');
    expect(r.output).toContain('11th consecutive');
  });

  it('builds a user-facing abort message with provider label', () => {
    const msg = ToolFailureTracker.buildAbortMessage({
      providerLabel: 'Mac AI',
      toolName: 'create_task',
      count: 5,
    });
    expect(msg).toContain('[Mac AI]');
    expect(msg).toContain('`create_task` failed 5 times');
    expect(msg).toContain('preserved');
  });

  it('nudges toward a handoff on the FIRST write_artifact workspace-collision refusal', () => {
    const t = new ToolFailureTracker();
    const r = t.recordResult(
      'write_artifact',
      'ERROR: Refusing write_artifact("script.js") because a workspace file already exists at that path. write_artifact would create a side-drawer copy, not update the project.',
    );
    // Unlike the generic soft warning (which only fires at the 3rd failure
    // and tells the model to "pick a different call shape"), the collision
    // nudge is immediate and points at the only valid move: a handoff.
    expect(r.count).toBe(1);
    expect(r.shouldAbort).toBe(false);
    expect(r.output).toContain('[runtime]');
    expect(r.output).toContain('WORKSPACE file');
    expect(r.output).toContain('hand off');
    expect(r.output).toContain('delegate_developer');
  });

  it('aborts a write_artifact workspace-collision after 3, sooner than the generic 5', () => {
    const t = new ToolFailureTracker();
    const collision =
      'ERROR: Refusing write_artifact("script.js") because a workspace file already exists at that path.';
    expect(t.recordResult('write_artifact', collision).shouldAbort).toBe(false); // 1
    expect(t.recordResult('write_artifact', collision).shouldAbort).toBe(false); // 2
    const third = t.recordResult('write_artifact', collision); // 3
    expect(third.count).toBe(3);
    expect(third.shouldAbort).toBe(true);
  });

  it('does NOT fast-abort a non-collision write_artifact error (keeps the generic budget)', () => {
    const t = new ToolFailureTracker();
    const malformed = 'ERROR: write_artifact validation failed: content is required';
    t.recordResult('write_artifact', malformed); // 1
    t.recordResult('write_artifact', malformed); // 2
    const third = t.recordResult('write_artifact', malformed); // 3 — generic soft warning
    expect(third.count).toBe(3);
    expect(third.shouldAbort).toBe(false);
    expect(third.output).toContain('STOP retrying');
    expect(third.output).not.toContain('WORKSPACE file');
    expect(t.recordResult('write_artifact', malformed).shouldAbort).toBe(false); // 4
    expect(t.recordResult('write_artifact', malformed).shouldAbort).toBe(true); // 5 — generic abort
  });

  it('uses a full-source hard abort message for source edit failures', () => {
    const msg = ToolFailureTracker.buildAbortMessage({
      providerLabel: 'llama.cpp',
      toolName: 'replace_in_file',
      count: 5,
    });
    expect(msg).toContain('`replace_in_file` failed 5 times');
    expect(msg).toContain('Stop emitting source fragments');
    expect(msg).toContain('entire corrected source file');
    expect(msg).toContain('write_file({ path, content })');
    expect(msg).not.toContain('Ask the gezel');
  });

  it('lets missing deliverable feedback redirect a source edit failure', () => {
    const msg = ToolFailureTracker.buildAbortMessage({
      providerLabel: 'llama.cpp',
      toolName: 'write_file',
      count: 5,
    });
    expect(msg).toContain('different missing deliverable path');
    expect(msg).toContain('write that exact path next');
    expect(msg).toContain('Otherwise');
  });
});

describe('ToolFailureTracker — a refused fragment write', () => {
  const refusal =
    'ERROR: Not written: this is a much shorter source file (676 bytes) than `index.html` (5921 bytes), so it reads as part of the file, not all of it. The file is unchanged.';

  it('says nothing was written from the first refusal and never claims corruption', () => {
    const t = new ToolFailureTracker({ surgicalEditsAvailable: true });
    const first = t.recordResult('write_file', refusal);
    expect(first).toMatchObject({ shouldAbort: false, sourceFailureKind: 'fragment' });
    expect(first.output).toContain('Nothing was written, and the file on disk is unchanged');
    expect(first.output).toContain('replace_lines');
    expect(first.output).not.toMatch(/corrupt/i);
  });

  it('stops at the third identical refusal instead of the fifth', () => {
    const t = new ToolFailureTracker();
    expect(t.recordResult('write_file', refusal).shouldAbort).toBe(false);
    expect(t.recordResult('write_file', refusal).shouldAbort).toBe(false);
    const third = t.recordResult('write_file', refusal);
    expect(third).toMatchObject({ shouldAbort: true, sourceFailureKind: 'fragment' });
    const abort = ToolFailureTracker.buildAbort({
      providerLabel: 'llama.cpp',
      toolName: 'write_file',
      count: third.count,
      sourceFailureKind: 'fragment',
    });
    expect(abort.message).toContain('was refused 3 times');
    expect(abort.message).not.toContain('replace_lines');
    expect(abort.message).not.toMatch(/corrupt/i);
    expect(abort.userMessage).toContain('Nothing was overwritten');
  });

  it('keeps going while each refused fragment differs', () => {
    const t = new ToolFailureTracker();
    for (const bytes of [676, 702, 731]) {
      const result = t.recordResult('write_file', refusal.replace('676', String(bytes)));
      expect(result.shouldAbort).toBe(false);
    }
  });
});

describe('ToolFailureTracker — text written to an image path', () => {
  const refusal =
    'ERROR: sunset.png is a raster image, and text written to it is not an image. To make it, render it with `generate_image({ prompt, saveAs: "sunset.png" })`, or copy an existing image with `copy_artifact_to_workspace`. When vector art will do, write SVG markup to a .svg path instead.';

  it('names the image tool from the first refusal and never prescribes a line edit', () => {
    const t = new ToolFailureTracker({ surgicalEditsAvailable: true });
    const first = t.recordResult('write_file', refusal);
    expect(first).toMatchObject({
      shouldAbort: false,
      count: 1,
      sourceFailureKind: 'raster-image',
    });
    expect(first.output).toContain('Nothing was written');
    expect(first.output).toContain('next call must be `generate_image`');
    expect(first.output).not.toContain('replace_lines');
  });

  it('stops the turn at the second refusal with an image-shaped abort', () => {
    const t = new ToolFailureTracker({ surgicalEditsAvailable: true });
    t.recordResult('write_file', refusal);
    const second = t.recordResult('write_file', refusal);
    expect(second).toMatchObject({
      shouldAbort: true,
      count: 2,
      sourceFailureKind: 'raster-image',
    });
    const abort = ToolFailureTracker.buildAbort({
      providerLabel: 'Mac AI',
      toolName: 'write_file',
      count: second.count,
      surgicalEditsAvailable: true,
      sourceFailureKind: 'raster-image',
    });
    expect(abort.message).toContain('was refused 2 times');
    expect(abort.message).toContain('the tool the refusal named');
    expect(abort.message).not.toContain('replace_lines');
    expect(abort.message).not.toMatch(/corrupt/i);
    expect(abort.userMessage).toContain('writing text into an image file');
  });

  it('names no image tool when the refusal offered none', () => {
    const t = new ToolFailureTracker();
    const first = t.recordResult(
      'write_artifact',
      'ERROR: logo.png is a raster image, and text written to it is not an image. No tool on your roster this turn can make one; say so in your reply. When vector art will do, write SVG markup to a .svg path instead.',
    );
    expect(first.sourceFailureKind).toBe('raster-image');
    expect(first.output).not.toContain('generate_image');
    expect(first.output).toContain('no tool on your roster can make the image');
  });
});

describe('ToolFailureTracker — reads of a path that does not exist', () => {
  const notFound = 'ERROR: read_file "tasks/1/scope.md": not found';

  it('names the wired artifact writer instead of blaming the call shape', () => {
    const t = new ToolFailureTracker({
      artifactWriterAvailable: true,
      workspaceWriterAvailable: true,
    });
    t.recordResult('read_file', notFound);
    t.recordResult('read_file', notFound);
    const third = t.recordResult('read_file', notFound);
    expect(third.missingPath).toBe(true);
    expect(third.output).toContain('does not exist');
    expect(third.output).toContain('write_artifact');
    expect(third.output).not.toContain('call shape will keep failing');
    t.recordResult('read_file', notFound);
    const fifth = t.recordResult('read_file', notFound);
    expect(fifth.shouldAbort).toBe(true);
    const abort = ToolFailureTracker.buildAbortMessage({
      providerLabel: 'Mac AI',
      toolName: 'read_file',
      count: fifth.count,
      missingPath: true,
      artifactWriterAvailable: true,
      workspaceWriterAvailable: false,
    });
    expect(abort).toContain('answered "not found" 5 times');
    expect(abort).toContain('write_artifact');
    expect(abort).not.toContain('write_file');
    expect(abort).not.toContain('working call shape');
  });

  it('never prescribes a writer the roster lacks', () => {
    const t = new ToolFailureTracker();
    const missing = 'ERROR: Artifact "tasks/1/sites.md" not found.';
    t.recordResult('read_artifact', missing);
    t.recordResult('read_artifact', missing);
    const third = t.recordResult('read_artifact', missing);
    expect(third.output).toContain('cannot create files');
    expect(third.output).not.toContain('write_artifact');
    expect(third.output).not.toContain('write_file');
  });

  it('says to list the directory only when the roster can list one', () => {
    const missing = 'ERROR: Artifact "data/github-pulls/pr-52/pr-52.json" not found.';
    const withLister = new ToolFailureTracker({
      artifactWriterAvailable: true,
      listerAvailable: true,
    });
    const without = new ToolFailureTracker({ artifactWriterAvailable: true });
    for (let i = 0; i < 2; i++) {
      withLister.recordResult('read_artifact', missing);
      without.recordResult('read_artifact', missing);
    }
    expect(withLister.recordResult('read_artifact', missing).output).toContain(
      'list the directory once',
    );
    const third = without.recordResult('read_artifact', missing).output;
    expect(third).not.toContain('list the directory');
    expect(third).toContain('stop guessing');

    const abort = ToolFailureTracker.buildLoopAbort({
      providerLabel: 'Mac AI',
      loop: { tool: 'read_artifact', count: 5, missingPath: true },
      surgicalEditsAvailable: false,
      delegationAvailable: false,
      artifactWriterAvailable: true,
      workspaceWriterAvailable: false,
    });
    expect(abort.message).toContain('stop guessing');
    expect(abort.message).not.toContain('list the directory');
  });

  it('leaves genuine shape failures on the generic corrective', () => {
    const t = new ToolFailureTracker();
    for (let i = 0; i < 2; i++)
      t.recordResult('read_file', 'ERROR: `read_file` rejected by validator. Missing `path`.');
    const third = t.recordResult(
      'read_file',
      'ERROR: `read_file` rejected by validator. Missing `path`.',
    );
    expect(third.missingPath).toBeUndefined();
    expect(third.output).toContain('call shape will keep failing');
  });
});
