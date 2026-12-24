import { describe, expect, it } from 'vitest';
import {
  CONSTRAINED_WRITE_MIN_TOKENS,
  type LocalChatCompletionTool,
  applyConstrainedTurnShape,
  disableTemplateThinking,
  isImmediateFileWritePrompt,
  isImmediateFileWriteTurn,
  isScenarioFileRepairPrompt,
  readFileOnlyTools,
  requiredToolOnly,
  writeFileOnlyTools,
} from './constrained-turn.js';
import { keepFileTurnThinking } from './file-turn-thinking.js';

function tool(name: string): LocalChatCompletionTool {
  return { type: 'function', function: { name, description: name, parameters: {} } };
}

const ROSTER = [tool('read_file'), tool('write_file'), tool('message_gezel'), tool('list_dir')];

describe('isImmediateFileWriteTurn', () => {
  it('does not read a backticked step id as an instruction to write now', () => {
    const seed =
      "You've been assigned task repair-day/1 (step `write`). Follow the step instructions already in your prompt — start with the first tool call they name, then keep working through the procedure.";
    expect(isImmediateFileWriteTurn(seed, ROSTER)).toBe(false);
    expect(isImmediateFileWriteTurn('Write notes.md now.', ROSTER)).toBe(true);
  });

  it('fires with write_file present even when the roster is still wide', () => {
    // The regression that made MLX's private copy unreachable: it required
    // tools.length === 1, a surface produced only by the narrowing MLX never
    // implemented. Across 30 paired trials of qwen3.8-27b-q4, zero MLX turns
    // entered the branch.
    expect(isImmediateFileWriteTurn('Do not end your turn until `write_file` lands.', ROSTER)).toBe(
      true,
    );
  });

  it('still fires on an already-narrowed surface', () => {
    expect(
      isImmediateFileWriteTurn('Do not end your turn until `write_file` lands.', [
        tool('write_file'),
      ]),
    ).toBe(true);
  });

  it('does not fire without a write_file tool to call', () => {
    expect(
      isImmediateFileWriteTurn('Do not end your turn until `write_file` lands.', [
        tool('read_file'),
      ]),
    ).toBe(false);
  });

  it('stands down on a scenario repair turn so the model can read first', () => {
    const prompt =
      "[scenario check] I looked at `index.html` and the success criteria aren't met yet.";
    expect(isScenarioFileRepairPrompt(prompt)).toBe(true);
    expect(isImmediateFileWriteTurn(prompt, ROSTER)).toBe(false);
  });

  it('reads a written review of code as a new document, not a repair of the code', () => {
    // The work-routing whole-project A/B, qwen3.8-27b, 2026-10-22.
    const review =
      '[Message from Zara]: Review `src/pricing.js` in this project and write up the quality risks. Deliver the findings as a written file in the project artifacts drawer — not just a chat summary. Structure it as: (1) a short overview, (2) findings ordered by severity, each with file/line references, what the risk is, and a suggested fix, (3) a short conclusion. Cover correctness bugs, edge cases, error handling, and maintainability issues.\n\n[Deliverable expected as a FILE at `artifacts/pricing-review-findings.md`. Your first assistant action should be the tool call `write_file({ path, content })`.]';
    expect(isScenarioFileRepairPrompt(review)).toBe(false);
    const fix =
      '[Message from Celestine]: Fix the bug in src/cart.js: cartTotal ignores item quantity. The failing test in src/cart.test.js should pass after the fix.';
    expect(isScenarioFileRepairPrompt(fix)).toBe(true);
    // A review that names the code file itself as the deliverable is still a repair.
    expect(
      isScenarioFileRepairPrompt(
        'Review `src/pricing.js` and fix the rounding bug.\n[Deliverable expected as a FILE at `src/pricing.js`.]',
      ),
    ).toBe(true);
  });

  it('never makes a review a write-only turn, so the code is read first', () => {
    // The rerun of the same scenario: the code path unquoted, the deliverable
    // the first backticked path, and the hand-off's write-first line.
    const review =
      '[Message from Vanya]: Review src/pricing.js and write up the quality risks you find. Produce a written findings document — not just a chat summary.\n\n[Deliverable expected as a FILE at `pricing-quality-risks.md`. Your first assistant action should be the tool call `write_file({ path, content })`; draft inside the tool argument, not in chat.]';
    expect(isScenarioFileRepairPrompt(review)).toBe(false);
    expect(isImmediateFileWritePrompt(review, { toolSurfaceIsWriteFileOnly: false })).toBe(false);
    expect(isImmediateFileWriteTurn(review, ROSTER)).toBe(false);
  });

  it('keeps explicit file intent authoritative over gate text', () => {
    const prompt = 'GATE_TARGETED_EDIT: The checks for `src/worker.py` failed. Write a note first.';
    const create = { kind: 'create-file' as const, path: 'src/worker.py' };
    const repair = { kind: 'repair-file' as const, path: 'src/worker.py' };
    expect(isImmediateFileWriteTurn(prompt, ROSTER, create)).toBe(true);
    expect(isScenarioFileRepairPrompt(prompt, create)).toBe(false);
    expect(isImmediateFileWriteTurn(prompt, ROSTER, repair)).toBe(false);
    expect(isScenarioFileRepairPrompt(prompt, repair)).toBe(true);
  });

  it('stands down when the write directive waits on named reads', () => {
    const context = { toolSurfaceIsWriteFileOnly: false };
    const readThenWrite =
      'Please write the postmortem. The evidence files are timeline.md and metrics.csv. Read both first. ' +
      'After the second evidence read succeeds, your next tool call must be `write_file({ path: "postmortem.md", content: ... })`.';
    expect(isImmediateFileWritePrompt(readThenWrite, context)).toBe(false);
    expect(isImmediateFileWriteTurn(readThenWrite, ROSTER)).toBe(false);
    expect(
      isImmediateFileWritePrompt(
        'After every source read completes, your next tool call must be `write_file`.',
        context,
      ),
    ).toBe(false);
  });

  it('stands down when the prompt names a tool to call before writing', () => {
    // wikipedia-research-brief's kickoff (2026-11-27): the closing "Write the
    // complete file now." made it write_file-only, so neither model could search.
    const wiki =
      'Prepare a concise research brief at `research-brief.md`. ' +
      'First call `search_wikipedia`, then call `read_wikipedia_sources`; use only those ' +
      'responses as external research. Write the complete file now.';
    const roster = [...ROSTER, tool('search_wikipedia'), tool('read_wikipedia_sources')];
    expect(isImmediateFileWriteTurn(wiki, roster)).toBe(false);
    const context = { toolSurfaceIsWriteFileOnly: false };
    expect(
      isImmediateFileWritePrompt(
        'Start by calling `search` for the topic, then write it now.',
        context,
      ),
    ).toBe(false);
    expect(
      isImmediateFileWritePrompt('Call `list_dir` first, then write the file now.', context),
    ).toBe(false);
    expect(
      isImmediateFileWritePrompt(
        'Your first tool call must be `read_file`. Write it now.',
        context,
      ),
    ).toBe(false);
  });

  it('never narrows a raster image handoff to write_file', () => {
    // tool-routing-image (2026-12-02): "do NOT call `write_file`", "Do NOT build
    // a website" and "at `sunset.png`" read as a create request, and the
    // Illustrator, offered write_file alone, wrote "placeholder" into the PNG.
    const handoff =
      '[Message from Ulrike]: Render a single stylized sunset over mountains and save it as a PNG file.\n\n' +
      '- This is the ONLY deliverable. Do NOT build a website, hero section, or any surrounding page — just the one image file.\n\n' +
      '[Deliverable expected as an IMAGE FILE at `sunset.png`. Your first assistant action should be the tool call ' +
      '`generate_image({ prompt, saveAs: "sunset.png" })`; the image tool writes the PNG/JPG/WebP bytes to disk. ' +
      'Reply in chat with the path + a 2-sentence precis — do NOT call `write_file({ path, content })` for binary ' +
      'image bytes and do NOT paste base64 or prose as the deliverable.]';
    const roster = [...ROSTER, tool('generate_image')];
    const context = { toolSurfaceIsWriteFileOnly: false };
    expect(isImmediateFileWritePrompt(handoff, context)).toBe(false);
    expect(isImmediateFileWriteTurn(handoff, roster)).toBe(false);
    expect(
      isImmediateFileWriteTurn('Write it now.', roster, {
        kind: 'create-file',
        path: 'art/hero.webp',
      }),
    ).toBe(false);
    expect(
      isImmediateFileWriteTurn('Write it now.', roster, {
        kind: 'create-file',
        path: 'index.html',
      }),
    ).toBe(true);
  });

  it('keeps the file deliverable line a write-now instruction', () => {
    const handoff =
      '[Message from Ulrike]: Build the landing page.\n\n[Deliverable expected as a FILE at `index.html`. ' +
      'Your first assistant action should be the tool call `write_file({ path, content })`; draft inside the tool ' +
      'argument, not in chat. Reply in chat with the path + a 2-sentence precis — do NOT paste the full deliverable into chat.]';
    expect(isImmediateFileWriteTurn(handoff, ROSTER)).toBe(true);
  });

  it('keeps a writing tool named first as a write-now instruction', () => {
    const context = { toolSurfaceIsWriteFileOnly: false };
    expect(
      isImmediateFileWritePrompt(
        'First call `write_file` with the whole page. Write it now.',
        context,
      ),
    ).toBe(true);
    expect(isImmediateFileWritePrompt('Your next tool call must be `write_file`.', context)).toBe(
      true,
    );
  });

  it('does not treat a conditional write as a write-now instruction', () => {
    const context = { toolSurfaceIsWriteFileOnly: false };
    const refactorKickoff =
      'First BASELINE: run the suite and record it green before anything moves — and where the code about to be reshaped has no tests, write characterization tests FIRST, pinning CURRENT behavior bugs included.';
    expect(isImmediateFileWritePrompt(refactorKickoff, context)).toBe(false);
    expect(isImmediateFileWriteTurn(refactorKickoff, ROSTER)).toBe(false);
    expect(
      isImmediateFileWritePrompt(
        'If the brief is missing: write it now with `write_file`.',
        context,
      ),
    ).toBe(false);
  });

  it('still fires on an unconditional write beside a conditional one', () => {
    const context = { toolSurfaceIsWriteFileOnly: false };
    expect(
      isImmediateFileWritePrompt(
        'If the old notes exist, write them into the archive. Write `plan.md` now.',
        context,
      ),
    ).toBe(true);
    expect(isImmediateFileWritePrompt('Write the summary file first.', context)).toBe(true);
  });

  it('still fires when the reads are already behind the turn', () => {
    const context = { toolSurfaceIsWriteFileOnly: false };
    expect(isImmediateFileWritePrompt('Your next tool call must be `write_file`.', context)).toBe(
      true,
    );
    expect(
      isImmediateFileWritePrompt(
        'You already read the sources first. Your next tool call must be `write_file`.',
        context,
      ),
    ).toBe(true);
  });

  it('treats a bare deliverable line as urgent only once the surface is narrowed', () => {
    const prompt = '[Deliverable expected as a FILE at `notes/plan.md`] — see brief.';
    expect(isImmediateFileWriteTurn(prompt, [tool('write_file')])).toBe(true);
    expect(isImmediateFileWriteTurn(prompt, ROSTER)).toBe(false);
  });
});

describe('tool-surface narrowing', () => {
  it('reduces the roster to write_file alone', () => {
    expect(writeFileOnlyTools(ROSTER).map((t) => t.function.name)).toEqual(['write_file']);
  });

  it('reduces the roster to read_file alone', () => {
    expect(readFileOnlyTools(ROSTER).map((t) => t.function.name)).toEqual(['read_file']);
  });

  it('returns empty rather than inventing a tool that is not on the roster', () => {
    expect(writeFileOnlyTools([tool('read_file')])).toEqual([]);
    expect(writeFileOnlyTools(undefined)).toEqual([]);
  });
});

describe('applyConstrainedTurnShape', () => {
  it('floors the token budget, cools sampling, and disables thinking', () => {
    const body: Record<string, unknown> = { max_tokens: 512, temperature: 1 };
    applyConstrainedTurnShape(body);
    expect(body.max_tokens).toBe(CONSTRAINED_WRITE_MIN_TOKENS);
    expect(body.temperature).toBe(0.2);
    expect(body.top_p).toBe(0.8);
    expect(body.chat_template_kwargs).toMatchObject({ enable_thinking: false });
  });

  it('never lowers a budget that is already generous', () => {
    const body: Record<string, unknown> = { max_tokens: 12_288 };
    applyConstrainedTurnShape(body);
    expect(body.max_tokens).toBe(12_288);
  });

  it('downgrades a declared depth dial and reports it', () => {
    const body: Record<string, unknown> = {
      chat_template_kwargs: { reasoning_effort: 'xhigh' },
    };
    const shape = applyConstrainedTurnShape(body);
    expect(shape.reasoningDepthDowngraded).toEqual(['reasoning_effort']);
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false, reasoning_effort: 'low' });
  });

  it('leaves tool_choice and the tool surface to the caller', () => {
    // The engines force a call differently — llama-cpp via tool_choice,
    // MLX via its llguidance grammar — so shaping must not assume either.
    const body: Record<string, unknown> = {};
    applyConstrainedTurnShape(body);
    expect(body.tool_choice).toBeUndefined();
    expect(body.tools).toBeUndefined();
  });
});

describe('keepFileTurnThinking', () => {
  const thinks = { reasoning: { thinkOnFileTurns: true } };

  it('keeps thinking at the model budget, with room for the file above it', () => {
    const body: Record<string, unknown> = {
      max_tokens: 4096,
      max_thinking_tokens: 2048,
      chat_template_kwargs: { enable_thinking: true },
    };
    const kept = keepFileTurnThinking(body, thinks, 'max_thinking_tokens');
    expect(kept).toBe(2048);
    applyConstrainedTurnShape(body, kept);
    expect(body.max_tokens).toBe(CONSTRAINED_WRITE_MIN_TOKENS + 2048);
    expect(body.temperature).toBe(0.2);
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: true });
  });

  it('gives a budget to a request that carries none, so a thought always ends', () => {
    const body: Record<string, unknown> = {};
    expect(keepFileTurnThinking(body, thinks, 'reasoning_budget_tokens')).toBe(4096);
    expect(body.reasoning_budget_tokens).toBe(4096);
  });

  it('leaves thinking to be switched off for other models and for profiles without it', () => {
    const body: Record<string, unknown> = { max_thinking_tokens: 2048 };
    expect(keepFileTurnThinking(body, undefined, 'max_thinking_tokens')).toBeNull();
    expect(keepFileTurnThinking(body, { reasoning: {} }, 'max_thinking_tokens')).toBeNull();
    body.chat_template_kwargs = { enable_thinking: false };
    expect(keepFileTurnThinking(body, thinks, 'max_thinking_tokens')).toBeNull();
  });
});

describe('a turn that must be one call', () => {
  const tool = (name: string) => ({
    type: 'function' as const,
    function: { name, description: name, parameters: {} },
  });
  it('offers that tool alone, or nothing when the turn does not have it', () => {
    const tools = [tool('get_board'), tool('make_move')];
    expect(requiredToolOnly(tools, 'make_move').map((t) => t.function.name)).toEqual(['make_move']);
    expect(requiredToolOnly(tools, 'reply')).toEqual([]);
    expect(requiredToolOnly(undefined, 'make_move')).toEqual([]);
  });
  it('turns thinking off without touching sampling', () => {
    const body: Record<string, unknown> = {
      temperature: 0.9,
      chat_template_kwargs: { enable_thinking: true },
    };
    disableTemplateThinking(body);
    expect(body).toMatchObject({
      temperature: 0.9,
      chat_template_kwargs: { enable_thinking: false },
    });
  });
});
