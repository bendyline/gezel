import type { ChatSession } from '@bendyline/gezel';
import {
  CRAFTBOOK_FOCUS_BUILTIN_TOOLS,
  resolveSecurityPolicy,
  securityPolicyForLevel,
} from '@bendyline/gezel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SHELL_FOCUS_BUILTIN_TOOLS,
  availableBuiltinToolsForAllowlist,
  resolveSessionToolSurface,
  stepAllowsOnlyBuiltinTools,
  toolCapForTierAndRole,
} from './session-tool-surface.js';

const windowsMxc = vi.hoisted(() => ({ state: 'unavailable' as 'active' | 'unavailable' }));
vi.mock('../sandbox/windows-mxc.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../sandbox/windows-mxc.js')>()),
  windowsMxcState: () => ({ state: windowsMxc.state }),
}));

describe('built-in-only authored steps', () => {
  it('suppresses external servers only for a nonempty exact built-in roster', () => {
    expect(
      stepAllowsOnlyBuiltinTools({
        toolPolicy: { allowTools: ['read_artifact', 'write_artifact', 'advance_task_step'] },
      }),
    ).toBe(true);
    expect(stepAllowsOnlyBuiltinTools({ toolPolicy: { allowTools: ['draft_email'] } })).toBe(true);
    for (const step of [
      undefined,
      {},
      { toolPolicy: { outputMedium: 'artifact' as const } },
      { toolPolicy: { allowTools: ['write_artifact', 'browser_click'] } },
      { toolPolicy: { allowTools: ['constructor'] } },
      { toolPolicy: { allowTools: [] } },
    ]) {
      expect(stepAllowsOnlyBuiltinTools(step)).toBe(false);
    }
  });
});

/**
 * Pins the tier x role cap table. History that makes this worth a direct
 * test: the count-cap repeatedly rendered coordinator gezels inoperable by
 * evicting load-bearing tools while keeping incidental reads (the imara
 * office-hours kickoff loop,, was the 4th such incident). The
 * policy is now: small coordinators are capped to their complete curated
 * surface, while medium/large roles keep their full kit when the admitted
 * context can hold it. Explicit and memory-pressure coordinator diets are
 * covered independently. Implementation roles keep their broad workbench.
 */
describe('toolCapForTierAndRole', () => {
  it('by default medium/large are uncapped for every role', () => {
    for (const role of ['Meester', 'Voorman', 'Developer', 'Data Wizard', undefined] as const) {
      expect(toolCapForTierAndRole('medium', role)).toBeNull();
      expect(toolCapForTierAndRole('large', role)).toBeNull();
    }
  });

  it('small tier: coordinators capped AT their curated list length by default', () => {
    // Wild-caught (petshop, qwen3.5-9b-q4): the uncapped
    // 161-tool surface produced a ~36k-token first prompt on a 9B; the
    // meester streamed 0 visible chars for 9 minutes and the mid-stream
    // watchdog killed the kickoff turn. Capping AT list length keeps the
    // whole curated orchestration surface (incl. read_task_notes, rank
    // ~26 — the tool whose eviction under the old cap-of-13 caused the
    // imara incident), so the safety argument from the diet applies.
    for (const role of ['Meester', 'guildmaster meester', 'Voorman', 'shop foreman']) {
      const cap = toolCapForTierAndRole('small', role);
      expect(cap).not.toBeNull();
      expect(cap!).toBeGreaterThanOrEqual(27);
    }
  });

  it('small tier: implementation + custom roles stay uncapped', () => {
    expect(toolCapForTierAndRole('small', 'Developer')).toBeNull();
    expect(toolCapForTierAndRole('small', 'Data Wizard')).toBeNull();
    expect(toolCapForTierAndRole('small', undefined)).toBeNull();
  });

  describe('opt-in coordinator diet (GEZEL_MEESTER_TOOL_DIET=1)', () => {
    beforeEach(() => {
      process.env.GEZEL_MEESTER_TOOL_DIET = '1';
    });
    afterEach(() => {
      delete process.env.GEZEL_MEESTER_TOOL_DIET;
    });

    it('caps medium/large coordinators to their curated list length', () => {
      for (const tier of ['medium', 'large'] as const) {
        for (const role of ['Meester', 'guildmaster meester', 'Voorman', 'shop foreman']) {
          const cap = toolCapForTierAndRole(tier, role);
          expect(cap).not.toBeNull();
          expect(cap!).toBeGreaterThanOrEqual(27);
        }
      }
    });

    it('leaves implementation + custom roles uncapped at medium/large (diet is coordinator-only)', () => {
      expect(toolCapForTierAndRole('medium', 'Developer')).toBeNull();
      expect(toolCapForTierAndRole('large', 'Data Wizard')).toBeNull();
    });

    it('does not change the small-coordinator default cap or the tiny caps', () => {
      expect(toolCapForTierAndRole('small', 'Meester')).not.toBeNull();
      expect(toolCapForTierAndRole('tiny', 'Meester')).toBe(15);
      expect(toolCapForTierAndRole('tiny', 'Developer')).toBe(75);
    });
  });

  it('accepts an explicit coordinator-diet override for deterministic matrix coverage', () => {
    expect(
      toolCapForTierAndRole('medium', 'Meester', { coordinatorToolDiet: true }),
    ).not.toBeNull();
    expect(toolCapForTierAndRole('medium', 'Meester', { coordinatorToolDiet: false })).toBeNull();
  });

  it('automatically diets a medium coordinator when admission clamps below 48K', () => {
    const clamped = toolCapForTierAndRole('medium', 'Meester', {
      effectiveContextWindow: 35_840,
    });
    expect(clamped).not.toBeNull();
    expect(clamped!).toBeGreaterThanOrEqual(27);

    // At the full-roster floor the established medium-tier behavior remains
    // unchanged: no count cap unless the operator explicitly opts into it.
    expect(
      toolCapForTierAndRole('medium', 'Meester', { effectiveContextWindow: 49_152 }),
    ).toBeNull();
  });

  it('caps every role at its curated list in a window below the full-roster floor', () => {
    // An Ollama 9B at its 32K default, a model server whose window is
    // assumed at 16K, a 4B on a 16K Ollama: none of them is a coordinator,
    // and each was handed the whole ~75-tool roster.
    for (const tier of ['tiny', 'small', 'medium', 'large', undefined] as const) {
      for (const window of [4_096, 16_384, 32_768, 49_151]) {
        for (const role of ['Developer', 'Builder', 'Data Wizard', 'Meester', undefined]) {
          const cap = toolCapForTierAndRole(tier, role, { effectiveContextWindow: window });
          expect(cap, `${tier} ${role} ${window}`).not.toBeNull();
          // Never below the curated list a coordinator's tools depend on.
          if (role === 'Meester' && tier !== 'tiny') expect(cap!).toBeGreaterThanOrEqual(27);
        }
      }
    }
    const developer = toolCapForTierAndRole('medium', 'Developer', {
      effectiveContextWindow: 32_768,
    })!;
    expect(developer).toBeLessThan(40);
    // A tier cap already below the curated list still wins.
    expect(toolCapForTierAndRole('tiny', 'Meester', { effectiveContextWindow: 16_384 })).toBe(15);
    expect(toolCapForTierAndRole('tiny', 'Developer', { effectiveContextWindow: 16_384 })).toBe(
      developer,
    );
    // A window that holds the roster, or none reported (cloud), changes nothing.
    expect(
      toolCapForTierAndRole('medium', 'Developer', { effectiveContextWindow: 49_152 }),
    ).toBeNull();
    expect(toolCapForTierAndRole('large', 'Developer', {})).toBeNull();
    expect(toolCapForTierAndRole('tiny', 'Developer', { effectiveContextWindow: 65_536 })).toBe(75);
  });

  it('tiny tier: implementation roles keep the broad workbench (75)', () => {
    expect(toolCapForTierAndRole('tiny', 'Developer')).toBe(75);
    expect(toolCapForTierAndRole('tiny', 'senior engineer')).toBe(75);
  });

  it('tiny tier: coordinator and custom roles share the flat ceiling (15)', () => {
    expect(toolCapForTierAndRole('tiny', 'Meester')).toBe(15);
    expect(toolCapForTierAndRole('tiny', 'Voorman')).toBe(15);
    expect(toolCapForTierAndRole('tiny', 'Data Wizard')).toBe(15);
    expect(toolCapForTierAndRole('tiny', undefined)).toBe(15);
  });
});

/**
 * What survives a trim must be a decision, not a side effect of how the
 * toolset groups happened to be ordered. Before this, the slots left over
 * after a role's curated priority list were filled by `Set` iteration
 * order: `read_file` / `list_dir` reached a small-tier Meester purely as
 * residue, and reordering a group would have taken them away with nothing
 * in the code saying so.
 */
describe('tool-cap trim is deliberate, not incidental', () => {
  const surface = async (over: {
    role: string;
    toolsetsGroupOverride?: readonly string[];
  }): Promise<Set<string>> => {
    const res = await resolveSessionToolSurface({
      surface: 'bridge',
      session: {
        id: 's1',
        gezelId: 'g1',
        projectId: 'p1',
        providerName: 'llama-cpp',
        title: '',
        messages: [],
        createdAt: '2026-08-01T00:00:00.000Z',
        lastActivityAt: '2026-08-01T00:00:00.000Z',
      } as unknown as ChatSession,
      mode: 'always',
      provider: 'llama-cpp',
      modelId: 'gemma4:e4b',
      toolsetsGroupOverride: [],
      githubLinked: false,
      isGitRepo: false,
      tier: 'small',
      latestUserMessage: undefined,
      ...over,
    });
    expect(res.allowlist).not.toBeNull();
    return res.allowlist!;
  };

  it('the small-tier Meester keeps the tools its own schemas point at', async () => {
    const allow = await surface({ role: 'Meester' });
    // `craftbook_read`'s argument description reads "Craftbook id from
    // list_craftbooks" — the cap used to drop the tool it names while
    // keeping the pointer, on the one role built around craftbooks.
    expect(allow.has('craftbook_read')).toBe(true);
    expect(allow.has('craftbook_write')).toBe(true);
    expect(allow.has('list_craftbooks')).toBe(true);
    expect(allow.has('suggest_craftbook')).toBe(true);
    expect(allow.has('invoke_craftbook')).toBe(true);
  });

  it('reordering the toolset groups does not change what survives', async () => {
    const groups = [
      'memory',
      'workspace-fs-read',
      'tasks',
      'craftbooks',
      'team-management',
      'artifacts',
      'documents',
      'code-intel',
    ] as const;
    const forward = await surface({ role: 'Meester', toolsetsGroupOverride: groups });
    const reversed = await surface({
      role: 'Meester',
      toolsetsGroupOverride: [...groups].reverse(),
    });
    expect([...forward].sort()).toEqual([...reversed].sort());
  });

  it('a custom role with no curated list still gets a coherent generalist kit', async () => {
    // Tiny tier, cap 15, empty priority list — every slot comes from the
    // generic fallback ladder. Previously this was whichever group the
    // resolver visited first, so the 15 tools a custom gezel kept were
    // effectively arbitrary.
    const res = await resolveSessionToolSurface({
      surface: 'bridge',
      session: {
        id: 's1',
        gezelId: 'g1',
        projectId: 'p1',
        providerName: 'llama-cpp',
        title: '',
        messages: [],
        createdAt: '2026-08-01T00:00:00.000Z',
        lastActivityAt: '2026-08-01T00:00:00.000Z',
      } as unknown as ChatSession,
      role: 'Data Wizard',
      mode: 'always',
      provider: 'llama-cpp',
      modelId: 'llama3.2:3b',
      toolsetsGroupOverride: [],
      githubLinked: false,
      isGitRepo: false,
      tier: 'tiny',
      latestUserMessage: undefined,
    });
    const allow = res.allowlist!;
    // Read before write, then somewhere to put the result — plus the
    // load-bearing floor, which the cap never counts.
    expect(allow.has('read_file')).toBe(true);
    expect(allow.has('list_dir')).toBe(true);
    expect(allow.has('write_artifact')).toBe(true);
    expect(allow.has('search_memory')).toBe(true);
    expect(allow.has('write_file')).toBe(true);
    expect(allow.has('ask_user_question')).toBe(true);
  });

  // Wild-caught (petshop, Spark-X2.6-4B and LFM3, 2026-11): a tiny-tier
  // Illustrator kept twenty read tools and lost `generate_image`, so the crew
  // escalated for half an hour before a fixed-function image gezel drew.
  it.each([
    ['Illustrator', ['generate_image', 'render_image']],
    ['Image Generator', ['generate_image', 'render_image']],
    ['Video Generator', ['generate_video']],
  ])('a tiny-tier %s keeps the tool it exists to call', async (role, tools) => {
    const res = await resolveSessionToolSurface({
      surface: 'bridge',
      session: {
        id: 's1',
        gezelId: 'g1',
        projectId: 'p1',
        providerName: 'llama-cpp',
        title: '',
        messages: [],
        createdAt: '2026-08-01T00:00:00.000Z',
        lastActivityAt: '2026-08-01T00:00:00.000Z',
      } as unknown as ChatSession,
      role,
      mode: 'always',
      provider: 'llama-cpp',
      modelId: 'spark-x2.6-4b-q4',
      toolsetsGroupOverride: [],
      githubLinked: false,
      isGitRepo: false,
      tier: 'tiny',
      latestUserMessage: undefined,
    });
    const allow = res.allowlist!;
    for (const tool of tools) expect(allow.has(tool)).toBe(true);
  });
});

/**
 * The two safeguards that keep a step-scoped session operable regardless of
 * role kit or cap: (1) the step-completion grant, and (2) the load-bearing
 * floor across every count-capped tier.
 */
describe('resolveSessionToolSurface — step-scoped sessions', () => {
  const baseSession = (over: Partial<ChatSession>): ChatSession =>
    ({
      id: 's1',
      gezelId: 'imara',
      projectId: 'p1',
      providerName: 'llama-cpp',
      title: '',
      messages: [],
      createdAt: '2026-07-05T00:00:00.000Z',
      lastActivityAt: '2026-07-05T00:00:00.000Z',
      ...over,
    }) as unknown as ChatSession;

  const baseOpts = {
    surface: 'prompt' as const,
    role: 'Meester',
    mode: 'always' as const,
    provider: 'llama-cpp' as const,
    toolsetsGroupOverride: [] as readonly string[],
    githubLinked: false,
    isGitRepo: false,
    latestUserMessage:
      "[Message from Adwoa]: You're still assigned step `kickoff`; pick up where you left off.",
  };

  it('leanProfile collapses the builtin surface to the minimal essential set', async () => {
    // A game / chat-room gezel: even a broad-surface role (Meester here)
    // loses the whole developer workbench — only `ask_user_question`
    // survives. Its project-type script tools (make_move, get_board) aren't
    // builtins, so they pass the bridge filter separately and are never in
    // this builtin allowlist. This is what keeps a small model from drowning
    // in 60+ irrelevant tools while playing checkers.
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      session: baseSession({}),
      tier: 'medium',
      leanProfile: true,
    });
    expect(allowlist).not.toBeNull();
    expect([...allowlist!]).toEqual(['ask_user_question']);
    expect(allowlist!.has('write_file')).toBe(false);
    expect(allowlist!.has('list_tasks')).toBe(false);
  });

  it('names the shell only when the chat manager wired it', async () => {
    // The prompt surface is predicted from the groups, not from what the MCP
    // server registered, so without `agentShell` it would name a tool the
    // session cannot call (ADR 0001).
    const opts = {
      ...baseOpts,
      role: 'Developer',
      session: baseSession({}),
      tier: 'large' as const,
      securityPolicy: resolveSecurityPolicy({ securityPolicy: securityPolicyForLevel('free') }),
    };
    for (const surface of ['prompt', 'bridge'] as const) {
      const without = await resolveSessionToolSurface({ ...opts, surface });
      expect(without.allowlist?.has('run_command')).toBe(false);
      expect(without.allowlist?.has('run_nodejs_script')).toBe(true);
      const withShell = await resolveSessionToolSurface({ ...opts, surface, agentShell: true });
      expect(withShell.allowlist?.has('run_command')).toBe(true);
    }
  });

  it('gives an unattended session nothing that waits for a person', async () => {
    const opts = {
      ...baseOpts,
      role: 'Developer',
      session: baseSession({}),
      tier: 'large' as const,
    };
    for (const surface of ['prompt', 'bridge'] as const) {
      const watched = await resolveSessionToolSurface({ ...opts, surface });
      expect(watched.allowlist?.has('ask_user_question')).toBe(true);
      expect(watched.allowlist?.has('save_memory')).toBe(true);
      const unattended = await resolveSessionToolSurface({ ...opts, surface, unattended: true });
      expect(unattended.allowlist?.has('ask_user_question')).toBe(false);
      expect(unattended.allowlist?.has('save_memory')).toBe(false);
      expect(unattended.allowlist?.has('search_memory')).toBe(
        watched.allowlist?.has('search_memory'),
      );
      expect(unattended.allowlist?.has('read_file')).toBe(true);
      expect(unattended.callableAllowlist?.has('ask_user_question') ?? false).toBe(false);
    }
  });

  it('gives an unattended run with a shell the small coding roster under tools.shell-focus', async () => {
    const opts = {
      ...baseOpts,
      role: 'Builder',
      session: baseSession({}),
      tier: 'large' as const,
      securityPolicy: resolveSecurityPolicy({ securityPolicy: securityPolicyForLevel('free') }),
      agentShell: true,
      unattended: true,
    };
    const clamps: string[] = [];
    for (const surface of ['prompt', 'bridge'] as const) {
      const full = await resolveSessionToolSurface({ ...opts, surface });
      const focused = await resolveSessionToolSurface({
        ...opts,
        surface,
        shellFocus: true,
        onClamp: (kind) => clamps.push(kind),
      });
      expect(focused.allowlist?.has('run_command')).toBe(true);
      expect(focused.allowlist?.has('read_command_output')).toBe(true);
      expect(focused.allowlist?.has('replace_in_file')).toBe(true);
      expect(focused.allowlist?.has('save_memory')).toBe(false);
      expect(
        [...(focused.allowlist ?? [])].every((t) => SHELL_FOCUS_BUILTIN_TOOLS.includes(t)),
      ).toBe(true);
      expect(focused.allowlist?.size ?? 0).toBeLessThan((full.allowlist?.size ?? 0) / 2);

      // A task's gates read receipts only the package-script runners write.
      const task = await resolveSessionToolSurface({
        ...opts,
        surface,
        shellFocus: true,
        session: baseSession({ taskRef: 'p/3' }),
      });
      expect(task.allowlist?.size).not.toBe(focused.allowlist?.size);
    }
    expect(clamps).toEqual(['shell-focus', 'shell-focus']);
  });

  it('gives an unattended run with a shell the small coding roster when its window is small', async () => {
    const opts = {
      ...baseOpts,
      role: 'Builder',
      session: baseSession({}),
      tier: 'large' as const,
      securityPolicy: resolveSecurityPolicy({ securityPolicy: securityPolicyForLevel('free') }),
      agentShell: true,
      unattended: true,
    };
    for (const surface of ['prompt', 'bridge'] as const) {
      const clamps: string[] = [];
      const small = await resolveSessionToolSurface({
        ...opts,
        surface,
        effectiveContextWindow: 32_768,
        onClamp: (kind) => clamps.push(kind),
      });
      expect(clamps).toContain('shell-focus');
      expect([...(small.allowlist ?? [])].every((t) => SHELL_FOCUS_BUILTIN_TOOLS.includes(t))).toBe(
        true,
      );
      expect(small.allowlist?.has('run_command')).toBe(true);

      const roomy = await resolveSessionToolSurface({
        ...opts,
        surface,
        effectiveContextWindow: 65_536,
      });
      expect((roomy.allowlist?.size ?? 0) > (small.allowlist?.size ?? 0)).toBe(true);

      // Attended, or without a shell, the small window caps the role kit instead.
      for (const variant of [{ unattended: false }, { agentShell: false }]) {
        const variantClamps: string[] = [];
        const capped = await resolveSessionToolSurface({
          ...opts,
          ...variant,
          surface,
          effectiveContextWindow: 32_768,
          onClamp: (kind) => variantClamps.push(kind),
        });
        expect(variantClamps).not.toContain('shell-focus');
        expect(capped.allowlist?.has('run_command')).toBe(variant.agentShell !== false);
        expect(capped.allowlist?.has('grep_files')).toBe(true);
        expect(capped.allowlist?.has('list_package_scripts')).toBe(true);
      }
    }
  });

  it('keeps a Builder its working set in a window too small for the full roster', async () => {
    const opts = {
      ...baseOpts,
      role: 'Builder',
      session: baseSession({}),
      tier: 'medium' as const,
    };
    for (const surface of ['prompt', 'bridge'] as const) {
      const trims: { before: number; after: number }[] = [];
      const full = await resolveSessionToolSurface({
        ...opts,
        surface,
        effectiveContextWindow: 65_536,
      });
      const small = await resolveSessionToolSurface({
        ...opts,
        surface,
        effectiveContextWindow: 16_384,
        onCapTrim: (event) => trims.push(event),
      });
      expect(trims).toHaveLength(1);
      expect(small.allowlist!.size).toBeLessThan(full.allowlist!.size);
      for (const tool of [
        'read_file',
        'list_dir',
        'grep_files',
        'find_files',
        'write_file',
        'replace_in_file',
        'append_to_file',
        'ask_user_question',
      ]) {
        expect(small.allowlist?.has(tool), tool).toBe(full.allowlist?.has(tool));
      }
    }
  });

  it('keeps an unattended run its readers and shell when the message names a file', async () => {
    // Terminal-Bench's rstan-to-pystan: "Convert the R script to a Python
    // script named /app/pystan_analysis.py … run it and save the results".
    // The direct-file-work clamp held the whole run to file tools, with no
    // shell to run the script it wrote.
    const opts = {
      ...baseOpts,
      role: 'Builder',
      session: baseSession({}),
      tier: 'large' as const,
      securityPolicy: resolveSecurityPolicy({ securityPolicy: securityPolicyForLevel('free') }),
      agentShell: true,
      latestUserMessage:
        "Convert the R script to a Python script named '/app/pystan_analysis.py'. " +
        "Run your converted script and save the results to '/app/alpha_est.csv'.",
      forceDirectFileWork: true,
    };
    for (const surface of ['prompt', 'bridge'] as const) {
      const watched = await resolveSessionToolSurface({ ...opts, surface });
      expect(watched.allowlist?.has('grep_files')).toBe(false);
      const unattended = await resolveSessionToolSurface({ ...opts, surface, unattended: true });
      expect(unattended.allowlist?.has('run_command')).toBe(true);
      expect(unattended.allowlist?.has('grep_files')).toBe(true);
      expect(unattended.allowlist?.has('write_file')).toBe(true);
    }
  });

  it('a thread about an open document keeps the document core, whatever the role', async () => {
    // The Word pane incident: a Boekwachter beside an empty document held 120
    // tools — workspace writers, the artifacts drawer, nineteen converters —
    // asked which file "add some content" meant, and spent 171 s prefilling
    // the schemas to ask it. The document's own tools ride the bridge beside
    // this core, so nothing here may write a file or an artifact.
    const clamps: string[] = [];
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Boekwachter',
      session: baseSession({}),
      tier: 'medium',
      appItemFocus: true,
      latestUserMessage: 'Can you write a paragraph on why Gezel is awesome?',
      onClamp: (kind) => clamps.push(kind),
    });
    expect(clamps).toEqual(['app-item-focus']);
    expect(allowlist).not.toBeNull();
    for (const tool of ['ask_user_question', 'search', 'read_document', 'read_file']) {
      expect(allowlist!.has(tool)).toBe(true);
    }
    for (const tool of ['write_file', 'write_artifact', 'list_tasks', 'browser_navigate']) {
      expect(allowlist!.has(tool)).toBe(false);
    }
  });

  it('a fresh-eyes review reads the work and changes nothing, whatever the role', async () => {
    for (const role of ['Reviewer', 'Generalist', 'Developer']) {
      const clamps: string[] = [];
      const { allowlist } = await resolveSessionToolSurface({
        ...baseOpts,
        role,
        session: baseSession({ reviewFocus: true, consultationMode: true }),
        tier: 'medium',
        latestUserMessage:
          'Review the work handed in for task p/3. The request:\n\nWrite alert-rules.yaml with three rules.',
        onClamp: (kind) => clamps.push(kind),
      });
      expect(clamps).toEqual(['review-focus']);
      expect(allowlist).not.toBeNull();
      for (const tool of ['read_file', 'read_artifact', 'grep_files', 'read_doc_as_markdown']) {
        expect(allowlist!.has(tool)).toBe(true);
      }
      for (const tool of [
        'write_file',
        'replace_in_file',
        'append_to_file',
        'write_artifact',
        'delete_path',
        'run_nodejs_script',
        'run_git',
        'advance_task_step',
        'ask_user_question',
        'ask_gezel',
      ]) {
        expect(allowlist!.has(tool)).toBe(false);
      }
    }
  });

  it('a default Meester fits under the coordinator diet cap — no trim', async () => {
    // The diet exists to shed the uncurated ~127-tool workspace/execution
    // tail, not to hide half a coordinator's own roster. Before the roster
    // prune a medium-tier Meester on a clamped local engine was trimmed 74
    // -> 53 and the user got a "tool cap trimmed this session" warning on
    // "hello?" — the dropped names (`export_ai_app`, the suggested-work
    // toggles, the craftbook surgery tail) were tools she never uses, so the
    // fix was to stop registering them rather than to keep paying their
    // schemas and then dropping them. A trim warning on a stock Meester now
    // means something real: an installed toolset pushed her over.
    const trims: { before: number; after: number }[] = [];
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      session: baseSession({}),
      tier: 'medium',
      rolesAsTools: true,
      effectiveContextWindow: 32_768,
      onCapTrim: (event) => trims.push(event),
    });
    expect(trims).toEqual([]);
    for (const stripped of [
      'export_ai_app',
      'import_ai_app',
      'list_suggested_work',
      'enable_suggested_work',
      'disable_suggested_work',
      'set_step_deliverable',
      'craftbook_update',
      'export_task_craftbook',
      'write_document',
      'delete_document',
      'search_docs',
      'find_entity',
    ]) {
      expect(allowlist?.has(stripped)).toBe(false);
    }
    // The typed-project front door is the reason the prune was worth doing:
    // "I want to learn Spanish" -> the language-trainer project type is
    // concierge work, and the diet used to trim it away.
    expect(allowlist?.has('list_project_types')).toBe(true);
    expect(allowlist?.has('start_project_from_type')).toBe(true);
    expect(allowlist?.has('search_documents')).toBe(true);
    expect(allowlist?.has('read_document')).toBe(true);
  });

  it('loads the large step-patch schema only for an explicit craftbook editor session', async () => {
    const ordinary = await resolveSessionToolSurface({
      ...baseOpts,
      session: baseSession({}),
      tier: 'medium',
    });
    const editor = await resolveSessionToolSurface({
      ...baseOpts,
      session: baseSession({ craftbookRef: 'weekly-review' }),
      tier: 'medium',
    });

    expect(ordinary.allowlist?.has('craftbook_update_step')).toBe(false);
    expect(editor.allowlist?.has('craftbook_update_step')).toBe(true);
    expect(editor.allowlist?.has('craftbook_write')).toBe(true);
    expect(editor.allowlist?.has('set_step_deliverable')).toBe(true);
  });

  it('a thread pinned to a craftbook holds only the craftbook-editing kit', async () => {
    // The editor's AI assist used to carry the Meester's whole roster, so
    // "add a step that writes a PowerPoint deck" read as a deck to make. The
    // kit is the book's editors plus what helps improve it, whatever the
    // message says.
    const clamps: string[] = [];
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      session: baseSession({ craftbookRef: 'weekly-review' }),
      tier: 'medium',
      rolesAsTools: true,
      latestUserMessage: 'Add a step that writes a PowerPoint deck of the findings.',
      onClamp: (kind) => clamps.push(kind),
    });
    expect(clamps).toEqual(['craftbook-focus']);
    expect([...allowlist!].sort()).toEqual([...CRAFTBOOK_FOCUS_BUILTIN_TOOLS].sort());
    for (const tool of ['invoke_craftbook', 'create_task', 'start_project', 'write_file']) {
      expect(allowlist!.has(tool)).toBe(false);
    }
  });

  it('admits and predicts only conditionals enabled for this session', async () => {
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      session: baseSession({}),
      tier: 'medium',
      contextualBuiltinTools: ['draft_email', 'draft_connector_action'],
    });

    expect(allowlist?.has('draft_email')).toBe(true);
    expect(allowlist?.has('draft_connector_action')).toBe(true);
    expect(allowlist?.has('send_email')).toBe(false);
    expect(
      availableBuiltinToolsForAllowlist(allowlist, [
        'draft_email',
        'draft_connector_action',
        'request_tool_permission',
      ]).map((tool) => tool.name),
    ).toEqual(expect.arrayContaining(['draft_email', 'draft_connector_action']));
    expect(
      availableBuiltinToolsForAllowlist(allowlist, ['request_tool_permission']).map(
        (tool) => tool.name,
      ),
    ).not.toContain('request_tool_permission');
    expect(
      availableBuiltinToolsForAllowlist(
        allowlist,
        ['draft_email', 'draft_connector_action'],
        new Set(['draft_connector_action']),
      ).map((tool) => tool.name),
    ).toEqual(['draft_connector_action']);
  });

  it('offers the saved-page and camera tools only when the project grants them', async () => {
    const tools = [
      'list_web_pages',
      'read_web_page',
      'request_web_page',
      'look_at_camera',
      'list_lookouts',
      'propose_lookout',
    ];
    // No role kit lists these groups; the grant is the only way in.
    const ungranted = await resolveSessionToolSurface({
      ...baseOpts,
      session: baseSession({}),
      tier: 'medium',
    });
    for (const tool of tools) expect(ungranted.allowlist?.has(tool)).toBe(false);

    // They read what the person set up, so the default posture keeps them.
    const granted = await resolveSessionToolSurface({
      ...baseOpts,
      session: baseSession({}),
      tier: 'medium',
      contextualBuiltinTools: tools,
      securityPolicy: resolveSecurityPolicy({ securityPolicy: securityPolicyForLevel('lockdown') }),
    });
    for (const tool of tools) expect(granted.allowlist?.has(tool)).toBe(true);
  });

  it('predicts the deny-net script tools on any host once the policy allows the network', () => {
    // Must agree with gezel-mcp registration, which gets the same answer
    // through GEZEL_SCRIPT_NETWORK_ALLOWED.
    const allowlist = new Set(['run_nodejs_script', 'derive_file']);
    expect(
      availableBuiltinToolsForAllowlist(allowlist, [], undefined, { networkAllowed: true })
        .map((tool) => tool.name)
        .sort(),
    ).toEqual(['derive_file', 'run_nodejs_script']);
  });

  it.runIf(process.platform === 'win32')(
    'offers the deny-net script tools on Windows exactly while the container is active',
    () => {
      // Reads the state the service resolved; never probes on this path.
      const allowlist = new Set(['run_nodejs_script', 'derive_file']);
      const names = () =>
        availableBuiltinToolsForAllowlist(allowlist, [], undefined, { networkAllowed: false })
          .map((tool) => tool.name)
          .sort();
      try {
        windowsMxc.state = 'unavailable';
        expect(names()).toEqual([]);
        windowsMxc.state = 'active';
        expect(names()).toEqual(['derive_file', 'run_nodejs_script']);
      } finally {
        windowsMxc.state = 'unavailable';
      }
    },
  );

  it('admits the social post trio only when granted, and strips it under a no-services posture', async () => {
    const granted = await resolveSessionToolSurface({
      ...baseOpts,
      session: baseSession({}),
      tier: 'medium',
      contextualBuiltinTools: ['draft_post', 'queue_post', 'publish_post'],
    });
    expect(granted.allowlist?.has('draft_post')).toBe(true);
    expect(granted.allowlist?.has('queue_post')).toBe(true);
    expect(granted.allowlist?.has('publish_post')).toBe(true);

    const ungranted = await resolveSessionToolSurface({
      ...baseOpts,
      session: baseSession({}),
      tier: 'medium',
    });
    expect(ungranted.allowlist?.has('draft_post')).toBe(false);
    expect(ungranted.allowlist?.has('publish_post')).toBe(false);

    // Outbound social agency is external-service class: even a granted trio
    // is stripped by the security ceiling when services are off.
    const locked = await resolveSessionToolSurface({
      ...baseOpts,
      session: baseSession({}),
      tier: 'medium',
      contextualBuiltinTools: ['draft_post', 'queue_post', 'publish_post'],
      securityPolicy: resolveSecurityPolicy({
        securityPolicy: securityPolicyForLevel('super-lockdown'),
      }),
    });
    expect(locked.allowlist?.has('draft_post')).toBe(false);
    expect(locked.allowlist?.has('queue_post')).toBe(false);
    expect(locked.allowlist?.has('publish_post')).toBe(false);
  });

  it('grants write_task_note/advance_task_step to a Meester assigned a step', async () => {
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      session: baseSession({ taskRef: 'p1/7', stepId: 'kickoff' }),
      tier: 'medium',
    });
    expect(allowlist).not.toBeNull();
    // The meester role kit is `tasks-readonly` — these two are NOT in it,
    // so their presence proves the step-completion grant fired.
    expect(allowlist!.has('write_task_note')).toBe(true);
    expect(allowlist!.has('advance_task_step')).toBe(true);
    expect(allowlist!.has('read_task_notes')).toBe(true);
  });

  it('grants a task-scoped Planner the Markdown kit for its authored planning file', async () => {
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Planner',
      session: baseSession({ taskRef: 'p1/8', stepId: 'outline' }),
      tier: 'medium',
      activeStep: {
        advanceWhen: { file: 'notes/outline.md', minBytes: 400 },
      },
    });

    expect(allowlist).not.toBeNull();
    expect(allowlist!.has('read_file')).toBe(true);
    expect(allowlist!.has('read_files')).toBe(true);
    expect(allowlist!.has('write_file')).toBe(true);
    expect(allowlist!.has('replace_in_file')).toBe(true);
    expect(allowlist!.has('advance_task_step')).toBe(true);
  });

  it('keeps the tools that open a craftbook input, short of an exact step-policy denial', async () => {
    const input = {
      drawer: 'artifacts' as const,
      kind: 'folder' as const,
      hasOfficeDocuments: true,
    };
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Developer',
      session: baseSession({ taskRef: 'p1/8', stepId: 'build' }),
      tier: 'medium',
      activeStep: {
        name: 'Build the ebook',
        advanceWhen: { file: 'index.html', minBytes: 800 },
        toolPolicy: { outputMedium: 'workspace' },
      },
      taskInputs: [input],
    });
    expect(allowlist).not.toBeNull();
    for (const name of ['list_artifacts', 'read_artifact', 'read_doc_as_markdown']) {
      expect(allowlist!.has(name)).toBe(true);
    }

    // A group denial of `artifacts` withdraws the writer, never the reads.
    const { allowlist: groupDenied } = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Developer',
      session: baseSession({ taskRef: 'p1/8', stepId: 'build' }),
      tier: 'medium',
      activeStep: {
        name: 'Build the ebook',
        advanceWhen: { file: 'index.html', minBytes: 800 },
        toolPolicy: { outputMedium: 'workspace', disallowBuiltinToolsets: ['artifacts'] },
      },
      taskInputs: [input],
    });
    expect(groupDenied!.has('read_artifact')).toBe(true);
    expect(groupDenied!.has('list_artifacts')).toBe(true);
    expect(groupDenied!.has('write_artifact')).toBe(false);

    const { allowlist: authored } = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Developer',
      session: baseSession({ taskRef: 'p1/8', stepId: 'build' }),
      tier: 'medium',
      activeStep: {
        name: 'Build the ebook',
        advanceWhen: { file: 'index.html', minBytes: 800 },
        toolPolicy: { outputMedium: 'workspace', disallowTools: ['read_artifact'] },
      },
      taskInputs: [input],
    });
    expect(authored!.has('read_artifact')).toBe(false);
  });

  it('keeps artifact reads for a Designer on powerpoint-deck publish (1.7.12 policy)', async () => {
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Designer',
      session: baseSession({ taskRef: 'default/20', stepId: 'publish' }),
      tier: 'medium',
      activeStep: {
        name: 'Publish the PowerPoint',
        prompt:
          'Read `tasks/20/outline.md` from the artifacts drawer with `read_artifact` and the approved `powerpoint/task-20/deck.md` from the workspace with `read_file`.',
        consumes: [{ file: 'powerpoint/task-20/deck.md' }],
        advanceWhen: { file: 'powerpoint/task-20/deck.pptx', minBytes: 1 },
        toolPolicy: {
          outputMedium: 'workspace',
          additionalOutputMedia: ['task-note'],
          disallowBuiltinToolsets: ['artifacts', 'web', 'images'],
        },
      },
    });
    expect(allowlist).not.toBeNull();
    expect(allowlist!.has('read_artifact')).toBe(true);
    expect(allowlist!.has('read_file')).toBe(true);
    expect(allowlist!.has('write_artifact')).toBe(false);
  });

  it('grants any assigned role its exact step kit through the hard ceiling', async () => {
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Meester',
      session: baseSession({ taskRef: 'p1/8', stepId: 'scope' }),
      tier: 'medium',
      activeStep: {
        name: 'Lock scope',
        advanceWhen: { file: 'scope.md', minBytes: 400 },
        toolPolicy: { outputMedium: 'workspace' },
      },
    });

    expect(allowlist?.has('read_file')).toBe(true);
    expect(allowlist?.has('write_file')).toBe(true);
    expect(allowlist?.has('replace_in_file')).toBe(true);
    expect(allowlist?.has('advance_task_step')).toBe(true);
  });

  it('keeps ordinary Planner chat read-only and honors a non-writable project ceiling', async () => {
    const ordinary = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Planner',
      session: baseSession({}),
      tier: 'medium',
    });
    const lockedStep = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Planner',
      session: baseSession({ taskRef: 'p1/8', stepId: 'outline' }),
      tier: 'medium',
      workspaceWritable: false,
      activeStep: {
        advanceWhen: { file: 'notes/outline.md', minBytes: 400 },
      },
    });

    expect(ordinary.allowlist?.has('write_file')).toBe(false);
    expect(lockedStep.allowlist?.has('read_file')).toBe(true);
    expect(lockedStep.allowlist?.has('write_file')).toBe(false);
    expect(lockedStep.allowlist?.has('replace_in_file')).toBe(false);
  });

  it('a writes-off workspace step does not offer a wrong-drawer fallback', async () => {
    // A workspace gate cannot be satisfied by writing an artifact. The task
    // dispatcher diagnoses this as unsatisfiable; the chat surface must not
    // tempt the model to fabricate progress in the wrong drawer.
    const clamps: string[] = [];
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Developer',
      session: baseSession({ taskRef: 'molen/3', stepId: 'scan' }),
      tier: 'large',
      workspaceWritable: false,
      activeStep: {
        advanceWhen: { file: 'notes/scan.md', minBytes: 1, sniff: 'nonempty' },
        gate: {
          at: 'completion',
          checks: [{ kind: 'minBytes', file: 'notes/scan.md', bytes: 120 }],
          onReject: 'scan',
        },
        gateAttempts: 1,
        lastGateReject: {
          messageFingerprint: 'fp',
          message: 'notes/scan.md is 0 bytes, need >= 120',
          at: '2026-08-01T00:00:00.000Z',
        },
      },
      onClamp: (kind) => clamps.push(kind),
    });

    expect(allowlist).not.toBeNull();
    expect(allowlist!.has('write_file')).toBe(false);
    expect(allowlist!.has('replace_in_file')).toBe(false);
    expect(allowlist!.has('write_artifact')).toBe(false);
    expect(allowlist!.has('read_artifact')).toBe(true);
    expect(allowlist!.has('list_artifacts')).toBe(true);
    expect(allowlist!.has('write_task_note')).toBe(true);
    expect(allowlist!.has('advance_task_step')).toBe(true);
    expect(clamps).not.toContain('gate-repair');
  });

  it('does NOT grant step tools to a session with no active step', async () => {
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      session: baseSession({}),
      tier: 'medium',
    });
    expect(allowlist).not.toBeNull();
    // `write_task_note` is part of the Meester's own oversight kit now, so
    // the step grant is observed through the progression tools it adds.
    expect(allowlist!.has('advance_task_step')).toBe(false);
    expect(allowlist!.has('set_task_status')).toBe(false);
  });

  it.each([
    {
      medium: 'workspace' as const,
      step: { advanceWhen: { file: 'report.md' } },
      kept: 'write_file',
      removed: ['write_artifact'],
    },
    {
      medium: 'artifact' as const,
      step: { advanceWhen: { file: 'reports/audit.md', artifact: true } },
      kept: 'write_artifact',
      removed: ['write_file', 'replace_in_file', 'derive_file'],
    },
    {
      medium: 'task-note' as const,
      step: {},
      kept: 'write_task_note',
      removed: ['write_file', 'write_artifact', 'derive_file'],
    },
  ])('toolPolicy outputMedium=$medium exposes one result writer', async (row) => {
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Developer',
      session: baseSession({ taskRef: 'p1/9', stepId: 'work' }),
      tier: 'large',
      activeStep: {
        ...row.step,
        toolPolicy: { outputMedium: row.medium },
      },
    });

    expect(allowlist).not.toBeNull();
    expect(allowlist!.has(row.kept)).toBe(true);
    for (const name of row.removed) expect(allowlist!.has(name)).toBe(false);
    expect(allowlist!.has('advance_task_step')).toBe(true);
  });

  it('keeps an explicitly declared secondary workspace output beside a primary artifact', async () => {
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Developer',
      session: baseSession({ taskRef: 'p1/9', stepId: 'fix' }),
      tier: 'large',
      activeStep: {
        advanceWhen: { file: 'reports/fix-notes.md', artifact: true },
        toolPolicy: {
          outputMedium: 'artifact',
          additionalOutputMedia: ['workspace'],
        },
      },
    });

    expect(allowlist!.has('write_artifact')).toBe(true);
    expect(allowlist!.has('write_file')).toBe(true);
    expect(allowlist!.has('replace_in_file')).toBe(true);
    expect(allowlist!.has('write_task_note')).toBe(false);
  });

  it('keeps the declared writers for a user-selected destination subject to workspace policy', async () => {
    const options = {
      ...baseOpts,
      role: 'Writer',
      session: baseSession({ taskRef: 'p1/9', stepId: 'draft' }),
      tier: 'medium' as const,
      activeStep: {
        id: 'draft',
        name: 'Draft',
        prompt: 'Prepare the requested notice and record where it was saved.',
        toolPolicy: {
          outputMedium: 'task-note' as const,
          additionalOutputMedia: ['workspace', 'artifact'] as ('workspace' | 'artifact')[],
        },
      },
    };
    const result = await resolveSessionToolSurface({ ...options, workspaceWritable: true });
    expect(result.allowlist!.has('write_artifact')).toBe(true);
    expect(result.allowlist!.has('write_file')).toBe(true);
    expect(result.allowlist!.has('write_task_note')).toBe(true);
    const restricted = await resolveSessionToolSurface({ ...options, workspaceWritable: false });
    expect(restricted.allowlist!.has('write_file')).toBe(false);
    expect(restricted.allowlist!.has('write_artifact')).toBe(true);
  });

  it('keeps task-note writes required by a gate on a legacy artifact-only policy', async () => {
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Reviewer',
      session: baseSession({ taskRef: 'gezel/74', stepId: 'scope' }),
      tier: 'medium',
      activeStep: {
        advanceWhen: { file: 'tasks/74/pr-review/batches.json', artifact: true },
        gate: {
          at: 'completion',
          scripts: [{ name: 'checkTaskNoteContains', scope: 'standard' }],
        },
        toolPolicy: { outputMedium: 'artifact' },
      },
    });

    expect(allowlist).not.toBeNull();
    expect(allowlist!.has('write_artifact')).toBe(true);
    expect(allowlist!.has('write_task_note')).toBe(true);
    expect(allowlist!.has('advance_task_step')).toBe(true);
  });

  it('withholds artifact writes when onEnter owns the watched file', async () => {
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Reviewer',
      session: baseSession({ taskRef: 'gezel/74', stepId: 'scope' }),
      tier: 'medium',
      activeStep: {
        onEnter: {
          name: 'publishCorpusBatches',
          scope: 'standard',
          inputs: { outFile: 'tasks/74/pr-review/batches.json' },
        },
        advanceWhen: { file: 'tasks/74/pr-review/batches.json', artifact: true },
        gate: {
          at: 'completion',
          scripts: [{ name: 'checkTaskNoteContains', scope: 'standard' }],
        },
        toolPolicy: { outputMedium: 'artifact' },
      },
    });

    expect(allowlist).not.toBeNull();
    expect(allowlist!.has('write_artifact')).toBe(false);
    expect(allowlist!.has('read_artifact')).toBe(true);
    expect(allowlist!.has('read_artifacts')).toBe(true);
    expect(allowlist!.has('write_task_note')).toBe(true);
    expect(allowlist!.has('advance_task_step')).toBe(true);
  });

  it('keeps task-note writes implied by an older generated file policy', async () => {
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Developer',
      session: baseSession({ taskRef: 'p1/9', stepId: 'fix' }),
      tier: 'medium',
      activeStep: {
        name: 'Fix',
        prompt: 'Edit the source, then record the outcome in the task notes.',
        advanceWhen: { file: 'src/fix.ts' },
        toolPolicy: { outputMedium: 'workspace' },
      },
    });

    expect(allowlist?.has('write_file')).toBe(true);
    expect(allowlist?.has('write_task_note')).toBe(true);
  });

  it('structured built-in disallows remain a hard ceiling over a gezel override', async () => {
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Developer',
      toolsetsGroupOverride: [
        'workspace-fs-read',
        'workspace-fs-write',
        'code-execution',
        'git',
        'tasks',
      ],
      session: baseSession({ taskRef: 'p1/9', stepId: 'research' }),
      tier: 'large',
      activeStep: {
        toolPolicy: {
          disallowBuiltinToolsets: ['code-execution', 'git'],
          outputMedium: 'task-note',
        },
      },
    });

    expect(allowlist).not.toBeNull();
    expect(allowlist!.has('run_nodejs_script')).toBe(false);
    expect(allowlist!.has('run_git')).toBe(false);
    expect(allowlist!.has('write_task_note')).toBe(true);
    expect(allowlist!.has('advance_task_step')).toBe(true);
  });

  it('exact per-step disallows remove artifact search without removing exact reads', async () => {
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Reviewer',
      toolsetsGroupOverride: ['artifacts', 'doc-intel', 'tasks'],
      session: baseSession({ taskRef: 'p1/9', stepId: 'review-batch' }),
      tier: 'large',
      activeStep: {
        toolPolicy: {
          disallowTools: ['list_artifacts', 'grep_artifact', 'read_doc_as_markdown'],
          outputMedium: 'artifact',
        },
      },
    });
    expect(allowlist).not.toBeNull();
    expect(allowlist!.has('list_artifacts')).toBe(false);
    expect(allowlist!.has('grep_artifact')).toBe(false);
    expect(allowlist!.has('read_doc_as_markdown')).toBe(false);
    expect(allowlist!.has('read_artifact')).toBe(true);
    expect(allowlist!.has('read_artifacts')).toBe(true);
    expect(allowlist!.has('write_artifact')).toBe(true);
    expect(allowlist!.has('advance_task_step')).toBe(true);
  });

  it('keeps a fixed patch-open roster distinct from the later observations writer', async () => {
    const open = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Reviewer',
      toolsetsGroupOverride: ['artifacts', 'code-intel', 'security-intel', 'tasks'],
      session: baseSession({ taskRef: 'p1/9', stepId: 'open-batch' }),
      tier: 'large',
      activeStep: {
        toolPolicy: {
          allowTools: ['read_artifact', 'read_artifacts'],
          outputMedium: 'none',
        },
      },
    });
    expect([...open.allowlist!].sort()).toEqual(['read_artifact', 'read_artifacts']);

    const review = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Reviewer',
      toolsetsGroupOverride: ['artifacts', 'code-intel', 'security-intel', 'tasks'],
      session: baseSession({ taskRef: 'p1/9', stepId: 'review-batch' }),
      tier: 'large',
      activeStep: {
        toolPolicy: {
          allowTools: ['read_artifact', 'read_artifacts', 'write_artifact'],
          outputMedium: 'artifact',
        },
      },
    });
    expect([...review.allowlist!].sort()).toEqual([
      'read_artifact',
      'read_artifacts',
      'write_artifact',
    ]);
  });

  it('load-bearing floor keeps step tools alive even under the tiny cap', async () => {
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      session: baseSession({ taskRef: 'p1/7', stepId: 'kickoff' }),
      tier: 'tiny',
    });
    expect(allowlist).not.toBeNull();
    // At tiny the count-cap (15) is active and would otherwise rank these
    // below the cut for a meester; the floor protects them.
    expect(allowlist!.has('read_task_notes')).toBe(true);
    expect(allowlist!.has('write_task_note')).toBe(true);
    expect(allowlist!.has('advance_task_step')).toBe(true);
  });

  it('keeps procedure-required task tools through an urgent write_file clamp', async () => {
    const clamps: string[] = [];
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Developer',
      provider: 'mlx',
      session: baseSession({
        gezelId: 'callum',
        providerName: 'mlx',
        taskRef: 'space-wars/1',
        stepId: 'build',
      }),
      tier: 'medium',
      latestUserMessage:
        'Build a new game at `workspace/index.html`. First pass: call `write_file` with the complete file.',
      activeStep: {
        advanceWhen: { file: 'index.html', sniff: 'html-game' },
        onExit: { name: 'verify-space-war' },
        gate: {
          at: 'completion',
          checks: [{ kind: 'jsParses', file: 'index.html' }],
          onReject: 'build',
        },
      },
      forceDirectFileWork: true,
      onClamp: (kind) => clamps.push(kind),
    });

    expect(clamps).toContain('immediate-file-write');
    expect(allowlist).not.toBeNull();
    expect(allowlist!.has('write_file')).toBe(true);
    expect(allowlist!.has('read_task_notes')).toBe(true);
    expect(allowlist!.has('write_task_note')).toBe(true);
    expect(allowlist!.has('advance_task_step')).toBe(true);
    expect(allowlist!.has('set_task_status')).toBe(true);
    expect(allowlist!.has('run_installed_script')).toBe(true);
    expect(allowlist!.has('read_file')).toBe(false);
  });

  it('keeps a factual writer able to research through an immediate write_file clamp', async () => {
    const request = {
      ...baseOpts,
      role: 'Writer',
      provider: 'llama-cpp' as const,
      session: baseSession({ gezelId: 'ida', providerName: 'llama-cpp' }),
      tier: 'medium' as const,
      latestUserMessage:
        "Write a paragraph about Martha Washington's children from her first marriage.",
    };
    const clamps: string[] = [];
    const plain = await resolveSessionToolSurface({ ...request, onClamp: (k) => clamps.push(k) });
    expect(clamps).toContain('immediate-file-write');
    expect(plain.allowlist!.has('wikipedia_search')).toBe(false);

    const factual = await resolveSessionToolSurface({ ...request, factualWriting: true });
    expect(factual.allowlist!.has('write_file')).toBe(true);
    expect(factual.allowlist!.has('wikipedia_search')).toBe(true);
    expect(factual.allowlist!.has('wikipedia_read')).toBe(true);
    // Sources already in the project stay readable too: `read_document`
    // cannot open a workspace memo, so a synthesis needs `read_file`.
    expect(factual.allowlist!.has('read_file')).toBe(true);
    expect(plain.allowlist!.has('read_file')).toBe(false);
  });
});

describe('resolveSessionToolSurface — Meester routing precedence', () => {
  it('gives a tiny Meester one pre-resolved craftbook action for an exact format', async () => {
    const prompt = 'Please make a PowerPoint about Mongolia and deliver the .pptx file.';
    const { allowlist, exactCraftbookConstrained } = await resolveSessionToolSurface({
      surface: 'bridge',
      session: {
        id: 'powerpoint-tiny',
        gezelId: 'meester',
        projectId: 'default',
        providerName: 'llama-cpp',
        title: prompt,
        messages: [{ role: 'user', content: prompt, at: '2026-09-12T00:00:00.000Z' }],
        createdAt: '2026-09-12T00:00:00.000Z',
        lastActivityAt: '2026-09-12T00:00:00.000Z',
      } as ChatSession,
      role: 'Meester',
      mode: 'always',
      provider: 'llama-cpp',
      modelId: 'gemma4-e2b-q4',
      parameterSize: '2.3B',
      toolsetsGroupOverride: [],
      githubLinked: false,
      isGitRepo: false,
      tier: 'tiny',
      latestUserMessage: prompt,
    });

    expect(exactCraftbookConstrained).toBe(true);
    expect([...allowlist!]).toEqual(['invoke_craftbook']);
  });

  it('routes an exact-format PowerPoint request through the compact craftbook front door', async () => {
    const prompt = 'Create a PowerPoint presentation about D-Day and deliver the .pptx file.';
    for (const role of ['Meester', 'Voorman']) {
      const { allowlist, projectOrchestrationConstrained } = await resolveSessionToolSurface({
        surface: 'bridge',
        session: {
          id: `powerpoint-${role.toLowerCase()}`,
          gezelId: role.toLowerCase(),
          projectId: 'default',
          providerName: 'llama-cpp',
          title: prompt,
          messages: [{ role: 'user', content: prompt, at: '2026-07-27T00:00:00.000Z' }],
          createdAt: '2026-07-27T00:00:00.000Z',
          lastActivityAt: '2026-07-27T00:00:00.000Z',
        } as ChatSession,
        role,
        mode: 'always',
        provider: 'llama-cpp',
        modelId: 'qwen3.6-27b-q4',
        parameterSize: '27B',
        toolsetsGroupOverride: [],
        githubLinked: false,
        isGitRepo: false,
        tier: 'medium',
        latestUserMessage: prompt,
      });

      // Medium tier collapses to the same single pre-resolved action as tiny.
      // A 27B Meester given the shortlist tool alongside the invocation tool
      // shopped instead of invoking, looped on `ensure_gezel`, and shipped no
      // .pptx — so route confidence, not parameter count, gates the clamp.
      expect(projectOrchestrationConstrained).toBe(true);
      expect([...allowlist!]).toEqual(['invoke_craftbook']);
    }
  });

  // The clamp's promise is ONE pre-resolved action. It keeps that for builtins,
  // and third-party toolset servers are wired on a separate path — which is how
  // a routed Meester turn came to hold `invoke_craftbook` plus nineteen
  // DocBlocks tools and no craftbook lookup. The model read `describe_template`
  // as the lookup, got "Unknown template", and hand-built the deck instead.
  // ChatManager withholds `extraMcpServers` whenever this clamp fires; this
  // test pins the clamp signal that suppression keys on.
  it('reports the exact-craftbook clamp so toolset servers can be withheld too', async () => {
    const prompt = 'Can you create a PowerPoint about Alaska?';
    const clamps: string[] = [];
    const { allowlist } = await resolveSessionToolSurface({
      surface: 'bridge',
      session: {
        id: 'alaska',
        gezelId: 'wren',
        projectId: 'default',
        providerName: 'mlx',
        title: prompt,
        messages: [{ role: 'user', content: prompt, at: '2026-09-14T00:00:00.000Z' }],
        createdAt: '2026-09-14T00:00:00.000Z',
        lastActivityAt: '2026-09-14T00:00:00.000Z',
      } as ChatSession,
      role: 'Meester',
      mode: 'always',
      provider: 'mlx',
      modelId: 'qwen3.8-27b-q4',
      parameterSize: '27B',
      toolsetsGroupOverride: [],
      githubLinked: false,
      isGitRepo: false,
      tier: 'medium',
      latestUserMessage: prompt,
      onClamp: (kind: string) => clamps.push(kind),
    } as never);

    expect(clamps).toContain('exact-craftbook-invocation');
    expect([...allowlist!]).toEqual(['invoke_craftbook']);
  });

  // The composer sends `turnIntent: 'off'` after the person dismissed the
  // suggested task for this text. The clamp must honor that: forcing the
  // model into the one launch the person just declined is the wrong answer.
  it('leaves the surface intact when the send opted out of exact craftbook routing', async () => {
    const prompt = 'Can you create a PowerPoint about Alaska?';
    const clamps: string[] = [];
    const { allowlist } = await resolveSessionToolSurface({
      surface: 'bridge',
      session: {
        id: 'alaska-off',
        gezelId: 'wren',
        projectId: 'default',
        providerName: 'mlx',
        title: prompt,
        messages: [{ role: 'user', content: prompt, at: '2026-09-14T00:00:00.000Z' }],
        createdAt: '2026-09-14T00:00:00.000Z',
        lastActivityAt: '2026-09-14T00:00:00.000Z',
      } as ChatSession,
      role: 'Meester',
      mode: 'always',
      provider: 'mlx',
      modelId: 'qwen3.8-27b-q4',
      parameterSize: '27B',
      toolsetsGroupOverride: [],
      githubLinked: false,
      isGitRepo: false,
      tier: 'medium',
      latestUserMessage: prompt,
      exactCraftbookRouting: false,
      onClamp: (kind: string) => clamps.push(kind),
    } as never);

    expect(clamps).not.toContain('exact-craftbook-invocation');
    expect(!allowlist || allowlist.size > 1).toBe(true);
  });

  it('keeps the craftbook authoring surface for reusable-procedure requests', async () => {
    const prompt =
      'Create a reusable weekly procedure for reviewing project quality and invoking the right crew.';
    const { allowlist, projectOrchestrationConstrained } = await resolveSessionToolSurface({
      surface: 'prompt',
      session: {
        id: 'procedure-session',
        gezelId: 'meester',
        projectId: 'default',
        providerName: 'ollama',
        title: prompt,
        messages: [{ role: 'user', content: prompt, at: '2026-07-17T00:00:00.000Z' }],
        createdAt: '2026-07-17T00:00:00.000Z',
        lastActivityAt: '2026-07-17T00:00:00.000Z',
      } as ChatSession,
      role: 'Meester',
      mode: 'always',
      provider: 'ollama',
      modelId: 'deepseek-r1-8b-q4',
      parameterSize: '8B',
      toolsetsGroupOverride: [],
      githubLinked: false,
      isGitRepo: false,
      tier: 'small',
      latestUserMessage: prompt,
    });

    expect(projectOrchestrationConstrained).toBe(false);
    expect(allowlist?.has('suggest_craftbook')).toBe(true);
    expect(allowlist?.has('craftbook_read')).toBe(true);
    expect(allowlist?.has('craftbook_write')).toBe(true);
  });

  // The clamp answers "a user asked a coordinator to BUILD something". A
  // coordinator already assigned a craftbook step was routed by the step
  // itself, and clamping there swaps its write channel for kickoff macros —
  // leaving `message_gezel` as the only survivor, so the model tries to
  // delegate work it was itself handed.
  //
  // Wild-caught on the bundled night-shift oversight step (ornith-9b-q4):
  // the runtime's OWN handoff seed trips `asksForBuild` on "make" and
  // `namesDeliverable` on "tool" — no user request involved. The roster went
  // 10 → 5, `write_artifact` vanished while the step demanded
  // `artifacts/night-shift-report.md`, the Meester invented a `writer` gezel
  // to hand it to, 400'd twice, and advanced the step on a report that was
  // never written.
  it('does not clamp a coordinator executing a step that declares a deliverable', async () => {
    const seed =
      'The previous step has been completed and handed step `oversight` of task default/1 to ' +
      'you. Follow the step instructions already in your prompt — start with the first tool call ' +
      'they name, then keep working through the procedure. Append focused notes with `write_task_note` as you go so the next gezel ' +
      'can pick up where you left off. When the step is done, call `advance_task_step` to hand ' +
      "off to whoever's next.";
    const clamps: string[] = [];

    const { allowlist, projectOrchestrationConstrained } = await resolveSessionToolSurface({
      surface: 'bridge',
      session: {
        id: 'night-shift-session',
        gezelId: 'linnea',
        projectId: 'default',
        providerName: 'llama-cpp',
        title: '',
        messages: [],
        taskRef: 'default/1',
        stepId: 'oversight',
        createdAt: '2026-08-21T00:00:00.000Z',
        lastActivityAt: '2026-08-21T00:00:00.000Z',
      } as unknown as ChatSession,
      role: 'Meester',
      mode: 'always',
      provider: 'llama-cpp',
      modelId: 'ornith-9b-q4',
      parameterSize: '9B',
      toolsetsGroupOverride: [],
      githubLinked: false,
      isGitRepo: false,
      tier: 'small',
      activeStep: {
        id: 'oversight',
        name: 'Review active projects',
        prompt: 'write ONE consolidated report to artifacts/night-shift-report.md',
        advanceWhen: { file: 'night-shift-report.md', artifact: true, requireChange: true },
        next: 'oversight',
      } as never,
      latestUserMessage: seed,
      onClamp: (kind) => clamps.push(kind),
    });

    expect(projectOrchestrationConstrained).toBe(false);
    expect(clamps).not.toContain('project-orchestration');
    // The drawer is this step's only write channel — the Meester has no
    // workspace-fs-write group.
    expect(allowlist?.has('write_artifact')).toBe(true);
    expect(allowlist?.has('read_artifact')).toBe(true);
    // Step progression survives, as it did before.
    expect(allowlist?.has('advance_task_step')).toBe(true);
    expect(allowlist?.has('write_task_note')).toBe(true);
  });

  // The exemption is scoped to step execution: ordinary coordinator chat
  // must still route a build request instead of building it.
  it('still clamps a genuine build request outside a step-scoped session', async () => {
    const prompt = 'Build me a tetris game as an HTML app.';
    const { allowlist, projectOrchestrationConstrained } = await resolveSessionToolSurface({
      surface: 'bridge',
      session: {
        id: 'chat-session',
        gezelId: 'linnea',
        projectId: 'default',
        providerName: 'llama-cpp',
        title: prompt,
        messages: [{ role: 'user', content: prompt, at: '2026-08-21T00:00:00.000Z' }],
        createdAt: '2026-08-21T00:00:00.000Z',
        lastActivityAt: '2026-08-21T00:00:00.000Z',
      } as ChatSession,
      role: 'Meester',
      mode: 'always',
      provider: 'llama-cpp',
      modelId: 'ornith-9b-q4',
      parameterSize: '9B',
      toolsetsGroupOverride: [],
      githubLinked: false,
      isGitRepo: false,
      tier: 'small',
      latestUserMessage: prompt,
    });

    expect(projectOrchestrationConstrained).toBe(true);
    expect(allowlist?.has('write_file')).toBe(false);
  });
});

describe('resolveSessionToolSurface — project retrieval-first route', () => {
  const baseSession = (over: Partial<ChatSession>): ChatSession =>
    ({
      id: 's-retrieval',
      gezelId: 'meester',
      projectId: 'default',
      providerName: 'mlx',
      title: '',
      messages: [],
      createdAt: '2026-07-09T00:00:00.000Z',
      lastActivityAt: '2026-07-09T00:00:00.000Z',
      ...over,
    }) as unknown as ChatSession;

  it('gives a Default-scoped local Meester a handoff route instead of repo-fetch/memory tools', async () => {
    const clamps: string[] = [];
    const prompt =
      'In the "winkelwagen" project there is a bug: gift-voucher discounts come out one cent too high. ' +
      'Find where gift-voucher discounts are applied and reply in chat with the file path, line, and what is wrong. Do not fix anything.';

    const { allowlist } = await resolveSessionToolSurface({
      surface: 'bridge',
      session: baseSession({
        title: prompt,
        messages: [{ role: 'user', content: prompt, at: '2026-07-09T00:00:00.000Z' }],
      }),
      role: 'Meester',
      mode: 'always',
      provider: 'mlx',
      modelId: 'qwen3.5-9b-q4',
      toolsetsGroupOverride: [],
      githubLinked: false,
      isGitRepo: false,
      tier: 'small',
      latestUserMessage: prompt,
      onClamp: (kind) => clamps.push(kind),
    });

    expect(allowlist).not.toBeNull();
    expect(allowlist!.has('list_projects')).toBe(true);
    expect(allowlist!.has('ensure_gezel')).toBe(true);
    expect(allowlist!.has('ask_gezel')).toBe(true);
    expect(allowlist!.has('message_gezel')).toBe(true);
    expect(allowlist!.has('search_code')).toBe(false);
    expect(allowlist!.has('grep_files')).toBe(false);
    expect(allowlist!.has('find_symbol')).toBe(false);
    expect(allowlist!.has('fetch_repo')).toBe(false);
    expect(allowlist!.has('start_project')).toBe(false);
    expect(allowlist!.has('search_memory')).toBe(false);
    expect(clamps).toContain('project-retrieval-first');
  });
});

describe('resolveSessionToolSurface — direct file-work retention', () => {
  const baseSession = (over: Partial<ChatSession>): ChatSession =>
    ({
      id: 's1',
      gezelId: 'dev',
      projectId: 'p1',
      providerName: 'llama-cpp',
      title: '',
      messages: [],
      createdAt: '2026-07-05T00:00:00.000Z',
      lastActivityAt: '2026-07-05T00:00:00.000Z',
      ...over,
    }) as unknown as ChatSession;

  it('can keep an expected file deliverable on the compact file-work surface', async () => {
    const { allowlist } = await resolveSessionToolSurface({
      surface: 'bridge',
      session: baseSession({
        expectedDeliverable: { kind: 'file', filePath: 'out/customers.json' },
      }),
      role: 'Developer',
      mode: 'always',
      provider: 'llama-cpp',
      toolsetsGroupOverride: [],
      githubLinked: false,
      isGitRepo: false,
      tier: 'large',
      latestUserMessage: 'Queued validator note: keep going.',
      forceDirectFileWork: true,
    });

    expect(allowlist).not.toBeNull();
    expect(allowlist!.has('read_file')).toBe(true);
    expect(allowlist!.has('read_files')).toBe(true);
    expect(allowlist!.has('write_file')).toBe(true);
    expect(allowlist!.has('run_nodejs_script')).toBe(true);
    expect(allowlist!.has('message_gezel')).toBe(false);
    expect(allowlist!.has('start_project')).toBe(false);
  });

  it('keeps revision prompts for an existing file on the compact edit surface', async () => {
    const { allowlist } = await resolveSessionToolSurface({
      surface: 'bridge',
      session: baseSession({}),
      role: 'Developer',
      mode: 'always',
      provider: 'llama-cpp',
      toolsetsGroupOverride: [],
      githubLinked: false,
      isGitRepo: false,
      tier: 'large',
      latestUserMessage:
        'Revision 2 for `tracker.html`: remove the Add button — adding a habit should happen with the Enter key.',
    });

    expect(allowlist).not.toBeNull();
    expect(allowlist!.has('read_file')).toBe(true);
    expect(allowlist!.has('read_files')).toBe(true);
    expect(allowlist!.has('replace_in_file')).toBe(true);
    expect(allowlist!.has('replace_lines')).toBe(true);
    expect(allowlist!.has('write_file')).toBe(true);
    expect(allowlist!.has('message_gezel')).toBe(false);
    expect(allowlist!.has('start_project')).toBe(false);
  });
});

describe('resolveSessionToolSurface — D4 step kit + gate-repair clamp', () => {
  const baseSession = (over: Partial<ChatSession>): ChatSession =>
    ({
      id: 's1',
      gezelId: 'dev',
      projectId: 'p1',
      providerName: 'llama-cpp',
      title: '',
      messages: [],
      createdAt: '2026-07-07T00:00:00.000Z',
      lastActivityAt: '2026-07-07T00:00:00.000Z',
      ...over,
    }) as unknown as ChatSession;

  const baseOpts = {
    surface: 'prompt' as const,
    role: 'Developer',
    mode: 'always' as const,
    provider: 'llama-cpp' as const,
    toolsetsGroupOverride: [] as readonly string[],
    githubLinked: false,
    isGitRepo: false,
    latestUserMessage: 'Continue the step.',
  };

  const reportStep = {
    advanceWhen: { file: 'report.md' },
    gate: {
      at: 'completion' as const,
      checks: [{ kind: 'minBytes' as const, file: 'report.md', bytes: 500 }],
      onReject: 'build',
    },
  };

  it('the kit narrows a Developer report step to the file core + floors', async () => {
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      session: baseSession({ taskRef: 'p1/1', stepId: 'build' }),
      tier: 'medium',
      activeStep: reportStep,
    });
    expect(allowlist).not.toBeNull();
    expect(allowlist!.has('write_file')).toBe(true);
    expect(allowlist!.has('replace_in_file')).toBe(true);
    // Floors survive the kit.
    expect(allowlist!.has('advance_task_step')).toBe(true);
    expect(allowlist!.has('validate')).toBe(true);
    expect(allowlist!.has('ask_user_question')).toBe(true);
    // Off-kit breadth drops: a doc step needs no sandbox or delegation.
    expect(allowlist!.has('run_nodejs_script')).toBe(false);
    expect(allowlist!.has('ask_specialist')).toBe(false);
    expect(allowlist!.has('message_gezel')).toBe(false);
  });

  it('narrows a task-note evaluator to inspection and task progression', async () => {
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Reviewer',
      session: baseSession({ taskRef: 'p1/1', stepId: 'evaluate' }),
      tier: 'medium',
      activeStep: {
        name: 'Evaluate the draft',
        prompt: 'Inspect the draft, write a PASS or FAIL task note, then advance.',
        consumes: [{ file: 'draft.md' }],
        toolPolicy: { outputMedium: 'task-note' },
      },
    });

    expect(allowlist).not.toBeNull();
    expect(allowlist!.has('read_file')).toBe(true);
    expect(allowlist!.has('read_artifact')).toBe(true);
    expect(allowlist!.has('write_task_note')).toBe(true);
    expect(allowlist!.has('advance_task_step')).toBe(true);
    expect(allowlist!.has('write_file')).toBe(false);
    expect(allowlist!.has('write_artifact')).toBe(false);
    expect(allowlist!.has('run_nodejs_script')).toBe(false);
  });

  it('grants a role the exact canonical tool mandated by its assigned procedure', async () => {
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Reviewer',
      session: baseSession({ taskRef: 'p1/1', stepId: 'inspect' }),
      tier: 'medium',
      activeStep: {
        name: 'Inspect archive',
        prompt: 'Use `list_archive` before writing the inspection report.',
        advanceWhen: { file: 'reports/archive.md', artifact: true },
        toolPolicy: { outputMedium: 'artifact' },
      },
    });

    expect(allowlist?.has('list_archive')).toBe(true);
    expect(allowlist?.has('extract_archive')).toBe(false);
    expect(allowlist?.has('write_artifact')).toBe(true);
  });

  it('admits the large craftbook step editor only on the task step that mandates it', async () => {
    const ordinary = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Planner',
      session: baseSession({ taskRef: 'p1/1', stepId: 'frame' }),
      tier: 'medium',
      activeStep: {
        name: 'Frame the plan',
        prompt: 'Call `set_outcomes` for the draft, then advance.',
        toolPolicy: { outputMedium: 'none' },
      },
    });
    const editing = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Planner',
      session: baseSession({ taskRef: 'p1/1', stepId: 'outline' }),
      tier: 'medium',
      activeStep: {
        name: 'Outline the plan',
        prompt:
          'Call `craftbook_update_step` for the exact embedded task step, then `advance_task_step`.',
        toolPolicy: { outputMedium: 'none' },
      },
    });

    expect(ordinary.allowlist?.has('craftbook_update_step')).toBe(false);
    expect(editing.allowlist?.has('craftbook_update_step')).toBe(true);
  });

  it('keeps enabled connector tools only on a step that conditionally references them', async () => {
    const base = {
      ...baseOpts,
      role: 'Copywriter',
      tier: 'medium' as const,
      contextualBuiltinTools: ['draft_post', 'queue_post'],
      securityPolicy: resolveSecurityPolicy({
        securityPolicy: securityPolicyForLevel('free'),
      }),
    };
    const unrelated = await resolveSessionToolSurface({
      ...base,
      session: baseSession({ taskRef: 'p1/1', stepId: 'draft' }),
      activeStep: {
        name: 'Draft',
        prompt: 'Write the copy with `write_file`.',
        advanceWhen: { file: 'post.md' },
      },
    });
    const review = await resolveSessionToolSurface({
      ...base,
      session: baseSession({ taskRef: 'p1/1', stepId: 'review' }),
      activeStep: {
        name: 'Review',
        prompt:
          'Offer the queue choice only when `draft_post` and `queue_post` are in your function schema.',
        advanceWhen: { file: 'review.md', artifact: true },
        toolPolicy: { outputMedium: 'artifact' },
      },
    });

    expect(unrelated.allowlist?.has('draft_post')).toBe(false);
    expect(unrelated.allowlist?.has('queue_post')).toBe(false);
    expect(review.allowlist?.has('draft_post')).toBe(true);
    expect(review.allowlist?.has('queue_post')).toBe(true);
  });

  it('keeps source-acquisition tools throughout a Researcher step and gate repair', async () => {
    for (const repairing of [false, true]) {
      const { allowlist } = await resolveSessionToolSurface({
        ...baseOpts,
        role: 'Researcher',
        session: baseSession({ taskRef: 'p1/2', stepId: 'research' }),
        tier: 'medium',
        activeStep: {
          suggestedRole: 'researcher',
          advanceWhen: { file: 'notes/sources.md' },
          gate: {
            at: 'completion',
            checks: [
              { kind: 'minBytes', file: 'notes/sources.md', bytes: 500 },
              {
                kind: 'researchEvidence',
                sourcePath: '',
                tools: ['wikipedia_search', 'fetch_url', 'run_playwright_script'],
                minSuccessful: 1,
              },
            ],
            onReject: 'research',
          },
          ...(repairing
            ? {
                gateAttempts: 1,
                lastGateReject: {
                  at: '2026-07-07T00:00:00Z',
                  message: 'No successful source retrieval was observed.',
                } as never,
              }
            : {}),
        },
      });

      expect(allowlist).not.toBeNull();
      expect(allowlist!.has('wikipedia_search')).toBe(true);
      expect(allowlist!.has('fetch_url')).toBe(true);
      expect(allowlist!.has('run_playwright_script')).toBe(true);
      expect(allowlist!.has('write_file')).toBe(true);
      expect(allowlist!.has('advance_task_step')).toBe(true);
      // Research is not only external. `search` is the one tool covering the
      // shared document library, memories, artifacts, and knowledge catalogs,
      // and `read_document` opens a shared hit — without both, a research step
      // walks past whatever the user already wrote and goes straight to the
      // open web. Note the gate's `tools` list above names neither: what a
      // step may USE and what COUNTS as source-acquisition evidence are
      // deliberately different lists.
      expect(allowlist!.has('search')).toBe(true);
      expect(allowlist!.has('read_document')).toBe(true);
    }
  });

  it('keeps a fixed image-generator tool through a generic task-step kit', async () => {
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Image generator',
      session: baseSession({
        gezelId: 'image-worker',
        taskRef: 'p1/2',
        stepId: 'build',
      }),
      tier: 'large',
      requiredTool: 'generate_image',
      activeStep: {
        advanceWhen: { file: 'sunset.png' },
        gate: {
          at: 'completion',
          checks: [{ kind: 'minBytes', file: 'sunset.png', bytes: 100 }],
          onReject: 'build',
        },
      },
    });

    expect(allowlist).not.toBeNull();
    expect(allowlist!.has('generate_image')).toBe(true);
  });

  it('kit narrowing skips on toolset override and on mode never', async () => {
    const withOverride = await resolveSessionToolSurface({
      ...baseOpts,
      toolsetsGroupOverride: ['workspace-fs-read', 'workspace-fs-write', 'code-execution'],
      session: baseSession({ taskRef: 'p1/1', stepId: 'build' }),
      tier: 'medium',
      activeStep: reportStep,
    });
    expect(withOverride.allowlist?.has('run_nodejs_script')).toBe(true);

    const neverMode = await resolveSessionToolSurface({
      ...baseOpts,
      mode: 'never' as const,
      session: baseSession({ taskRef: 'p1/1', stepId: 'build' }),
      tier: 'medium',
      activeStep: reportStep,
    });
    // 'never' opts out of role reduction; gates may still shape the
    // surface, but the kit must not narrow it.
    expect(neverMode.allowlist?.has('run_nodejs_script') ?? true).toBe(true);
  });

  // Wild-caught (koray, gezel/2 "Pull Request Review", 2026-08-10): the
  // `scope` step called github_pr_* successfully with 102 tools, then the
  // `report` step dispatched with 38 and none of the tools its own first
  // action mandated. The deliverable-class kit is authored around file
  // work; it cannot know a review step must read the PR first.
  const prReviewStep = {
    prompt: [
      'Use the PR number selected in the Scope note. Call `github_pr_diff` for the complete unified diff and `github_pr_files` for the per-file patches. Use `read_file` only when you need surrounding workspace context.',
      '',
      'Do not modify source and do not call `github_pr_comment`; the user asked for a review report, not a public side effect.',
    ].join('\n'),
    advanceWhen: { file: 'pr-review.md', minBytes: 500 },
    gate: {
      at: 'completion' as const,
      checks: [
        { kind: 'minBytes' as const, file: 'pr-review.md', bytes: 500 },
        {
          kind: 'tableShape' as const,
          file: 'pr-review.md',
          requiredColumns: ['Severity', 'File', 'Finding'],
        },
      ],
      onReject: 'report',
    },
  };

  it('a step keeps the repo tools its own procedure mandates', async () => {
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Reviewer',
      githubLinked: true,
      isGitRepo: true,
      session: baseSession({ taskRef: 'p1/2', stepId: 'report' }),
      tier: 'medium',
      activeStep: prReviewStep,
    });

    expect(allowlist).not.toBeNull();
    expect(allowlist!.has('github_pr_diff')).toBe(true);
    expect(allowlist!.has('github_pr_files')).toBe(true);
    // The procedure explicitly forbids commenting — a negative mention is
    // not a mandate, so the kit still drops it.
    expect(allowlist!.has('github_pr_comment')).toBe(false);
    // Everything the kit itself provides is untouched.
    expect(allowlist!.has('write_file')).toBe(true);
    expect(allowlist!.has('read_file')).toBe(true);
    expect(allowlist!.has('advance_task_step')).toBe(true);
  });

  it('a mandate cannot resurrect what the security/workspace ceiling removed', async () => {
    // Same procedure, writes-off project: `write_file` was stripped before
    // the kit intersection and must stay stripped. The mandate widening is
    // an intersection over an already-filtered surface, never a re-grant.
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Reviewer',
      githubLinked: true,
      isGitRepo: true,
      workspaceWritable: false,
      session: baseSession({ taskRef: 'p1/2', stepId: 'report' }),
      tier: 'medium',
      activeStep: prReviewStep,
    });

    expect(allowlist).not.toBeNull();
    expect(allowlist!.has('write_file')).toBe(false);
    expect(allowlist!.has('write_artifact')).toBe(false);
    expect(allowlist!.has('read_file')).toBe(true);
    expect(allowlist!.has('read_files')).toBe(true);
    expect(allowlist!.has('list_dir')).toBe(true);
  });

  it("keeps a voorman's workspace readers when managed writes are off", async () => {
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Voorman',
      workspaceWritable: false,
      session: baseSession({}),
      tier: 'medium',
    });

    expect(allowlist).not.toBeNull();
    expect(allowlist!.has('write_file')).toBe(false);
    expect(allowlist!.has('read_file')).toBe(true);
    expect(allowlist!.has('read_files')).toBe(true);
    expect(allowlist!.has('list_dir')).toBe(true);
    expect(allowlist!.has('grep_files')).toBe(true);
  });

  it('does not offer a project voorman escalation tools that target themselves', async () => {
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Planner',
      rolesAsTools: true,
      isProjectVoorman: true,
      session: baseSession({}),
      tier: 'medium',
    });

    expect(allowlist).not.toBeNull();
    expect(allowlist!.has('delegate_voorman')).toBe(false);
    expect(allowlist!.has('consult_voorman')).toBe(false);
    expect(allowlist!.has('delegate_meester')).toBe(true);
    expect(allowlist!.has('consult_meester')).toBe(true);
  });

  it('a specialist selected as voorman holds a worker token, so no escalation tool', async () => {
    // The token's `team` bit is role-derived; every delegate_/consult_ tool
    // starts with the coordinator-only `ensure_gezel` route.
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Reviewer',
      rolesAsTools: true,
      isProjectVoorman: true,
      session: baseSession({}),
      tier: 'medium',
    });

    expect([...allowlist!].filter((name) => /^(?:delegate|consult)_/.test(name))).toEqual([]);
  });

  it('a github mandate stays stripped when the project has no repo linked', async () => {
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Reviewer',
      githubLinked: false,
      session: baseSession({ taskRef: 'p1/2', stepId: 'report' }),
      tier: 'medium',
      activeStep: prReviewStep,
    });
    expect(allowlist!.has('github_pr_diff')).toBe(false);
  });

  it('GEZEL_DISABLE_STEP_TOOL_KIT=1 leaves the full role surface', async () => {
    process.env.GEZEL_DISABLE_STEP_TOOL_KIT = '1';
    try {
      const { allowlist } = await resolveSessionToolSurface({
        ...baseOpts,
        session: baseSession({ taskRef: 'p1/1', stepId: 'build' }),
        tier: 'medium',
        activeStep: reportStep,
      });
      expect(allowlist?.has('run_nodejs_script')).toBe(true);
    } finally {
      delete process.env.GEZEL_DISABLE_STEP_TOOL_KIT;
    }
  });

  it('a rejected gate forces the repair clamp with onClamp telemetry, without any message marker', async () => {
    const clamps: string[] = [];
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      session: baseSession({ taskRef: 'p1/1', stepId: 'build' }),
      tier: 'medium',
      activeStep: {
        ...reportStep,
        gateAttempts: 1,
        lastGateReject: { at: '2026-07-07T00:00:00Z', message: 'too small' } as never,
      },
      onClamp: (kind) => clamps.push(kind),
    });
    expect(clamps).toContain('gate-repair');
    expect(allowlist).not.toBeNull();
    expect(allowlist!.has('write_file')).toBe(true);
    expect(allowlist!.has('replace_in_file')).toBe(true);
    // Repair surface drops everything outside file-core + floors.
    expect(allowlist!.has('list_dir')).toBe(true);
    expect(allowlist!.has('make_dir')).toBe(false);
  });

  it('keeps an exact procedure-mandated tool through gate repair', async () => {
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      session: baseSession({ taskRef: 'p1/1', stepId: 'test' }),
      tier: 'medium',
      activeStep: {
        name: 'Run tests',
        prompt: 'Run the suite with `run_package_script` and repair the failure.',
        advanceWhen: { file: 'reports/test.md', artifact: true },
        gate: {
          at: 'completion',
          checks: [{ kind: 'minBytes', file: 'reports/test.md', bytes: 100, artifact: true }],
          onReject: 'test',
        },
        toolPolicy: { outputMedium: 'artifact' },
        gateAttempts: 1,
        lastGateReject: { at: '2026-07-07T00:00:00Z', message: 'Tests still fail.' } as never,
      },
    });

    expect(allowlist?.has('run_package_script')).toBe(true);
    expect(allowlist?.has('write_artifact')).toBe(true);
    expect(allowlist?.has('advance_task_step')).toBe(true);
  });

  // The media review that paused on 2026-11-13: its gate counts image reads,
  // and its procedure opens the images "with read_image_as_base64", a form the
  // mandate grammar does not read. The clamp dropped the tool and the reviewer
  // refused to finish without seeing the image.
  it('keeps the tool a gate evidence check counts through gate repair', async () => {
    const clamps: string[] = [];
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      provider: 'codex-cli',
      role: 'Reviewer',
      session: baseSession({ taskRef: 'p1/1', stepId: 'review', providerName: 'codex-cli' }),
      tier: 'medium',
      // Writes off: the drawer is the one channel a repair can use.
      workspaceWritable: false,
      activeStep: {
        name: 'Inspect and relevance',
        prompt:
          'Read the input artifact, then open EVERY input.images path with read_image_as_base64 (artifact:true). Use write_artifact with jsonContent, then advance_task_step.',
        gate: {
          at: 'completion',
          checks: [
            { kind: 'sniff', file: 'item/output.json', sniff: 'json-valid', artifact: true },
            { kind: 'imageEvidence', file: 'item/input.json', imagesKey: 'images', artifact: true },
          ],
        } as never,
        toolPolicy: {
          outputMedium: 'artifact',
          allowTools: [
            'read_artifact',
            'read_image_as_base64',
            'write_artifact',
            'advance_task_step',
          ],
        },
        gateAttempts: 1,
        lastGateReject: { at: '2026-11-13T02:48:27Z', message: 'output.json not found' } as never,
      },
      onClamp: (kind) => clamps.push(kind),
    });

    expect(clamps).toContain('gate-repair');
    expect([...(allowlist ?? [])].sort()).toEqual([
      'advance_task_step',
      'read_artifact',
      'read_image_as_base64',
      'write_artifact',
    ]);
  });

  it('gateAttemptHistory alone (post-bump reset) keeps the clamp — the widen-back fix', async () => {
    const clamps: string[] = [];
    await resolveSessionToolSurface({
      ...baseOpts,
      session: baseSession({ taskRef: 'p1/1', stepId: 'build' }),
      tier: 'medium',
      activeStep: {
        ...reportStep,
        gateAttemptHistory: [{ at: 'T', signature: 'x' }] as never,
      },
      onClamp: (kind) => clamps.push(kind),
    });
    expect(clamps).toContain('gate-repair');
  });

  it('the ad-hoc deliverableGatePlateau clamps a no-step session', async () => {
    const clamps: string[] = [];
    await resolveSessionToolSurface({
      ...baseOpts,
      session: baseSession({ deliverableGatePlateau: { count: 2 } as never }),
      tier: 'medium',
      onClamp: (kind) => clamps.push(kind),
    });
    expect(clamps).toContain('gate-repair');
  });

  it('a completed step (approve) lifts the clamp', async () => {
    const clamps: string[] = [];
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      session: baseSession({ taskRef: 'p1/1', stepId: 'build' }),
      tier: 'medium',
      activeStep: {
        ...reportStep,
        gateAttempts: 2,
        completedAt: '2026-07-07T01:00:00Z',
      },
      onClamp: (kind) => clamps.push(kind),
    });
    expect(clamps).not.toContain('gate-repair');
    expect(allowlist!.has('write_file')).toBe(true);
  });

  it('starvation guard: a role with no mutation tool on its surface skips the clamp', async () => {
    const clamps: string[] = [];
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      role: 'Meester',
      // No step scope → no STEP_COMPLETION grant; meester kit is
      // tasks-readonly with no write_file.
      session: baseSession({ deliverableGatePlateau: { count: 1 } as never }),
      tier: 'medium',
      latestUserMessage: 'How are the projects doing?',
      onClamp: (kind) => clamps.push(kind),
    });
    expect(clamps).not.toContain('gate-repair');
    expect(allowlist!.has('list_projects')).toBe(true);
  });

  it('a data step keeps derive_file under the tiny cap (deliverable-aware priority)', async () => {
    const { allowlist } = await resolveSessionToolSurface({
      ...baseOpts,
      session: baseSession({ taskRef: 'p1/1', stepId: 'build' }),
      tier: 'tiny',
      activeStep: {
        advanceWhen: { file: 'out/rows.csv', sniff: 'data-table' as const },
        gate: {
          at: 'completion' as const,
          checks: [{ kind: 'minBytes' as const, file: 'out/rows.csv', bytes: 120 }],
          onReject: 'build',
        },
      },
    });
    expect(allowlist).not.toBeNull();
    expect(allowlist!.has('derive_file')).toBe(true);
    expect(allowlist!.has('run_nodejs_script')).toBe(true);
  });
});

/**
 * The count cap and the kit clamp are two different narrowings, and only
 * the clamp consulted the step's own procedure — so whether a step could
 * call the tool its text named depended on which one happened to bind.
 * Both now read the same signal.
 *
 * The tool under test is the one powerpoint-deck `publish` step 5 names:
 * DocBlocks can write only to the artifacts root, so
 * `copy_artifact_to_workspace` is the sole route to the requested
 * workspace path, and a roster without it leaves the step unable to
 * comply (ADR 0001's failure reached from the opposite side).
 */
describe('the count cap keeps what the active step positively instructs', () => {
  const WIDE_GROUPS = [
    'memory',
    'workspace-fs-read',
    'workspace-fs-write',
    'tasks',
    'craftbooks',
    'team-management',
    'artifacts',
    'documents',
    'code-execution',
    'web',
    'archives',
  ];

  const surfaceWithStepPrompt = async (prompt: string): Promise<Set<string>> => {
    const { allowlist } = await resolveSessionToolSurface({
      surface: 'bridge',
      session: {
        id: 'publish-session',
        gezelId: 'meester',
        projectId: 'p1',
        providerName: 'llama-cpp',
        title: '',
        messages: [],
        createdAt: '2026-08-26T00:00:00.000Z',
        lastActivityAt: '2026-08-26T00:00:00.000Z',
      } as unknown as ChatSession,
      role: 'Meester',
      mode: 'always',
      provider: 'llama-cpp',
      modelId: 'gemma4:e4b',
      toolsetsGroupOverride: WIDE_GROUPS,
      githubLinked: false,
      isGitRepo: false,
      tier: 'small',
      latestUserMessage: undefined,
      activeStep: {
        prompt,
        advanceWhen: { file: 'powerpoint/task-8/deck.pptx', minBytes: 1 },
      },
    } as never);
    expect(allowlist).not.toBeNull();
    return allowlist!;
  };

  const MANDATES =
    'Call `copy_artifact_to_workspace` with source `"tasks/8/deck.pptx"` and dest `"powerpoint/task-8/deck.pptx"` so the user receives the exact requested workspace file without a text/binary round-trip.';
  const SILENT = 'Publish the reviewed deck and record the result in the task notes.';

  it('keeps a step-mandated tool the cap would otherwise evict', async () => {
    expect((await surfaceWithStepPrompt(MANDATES)).has('copy_artifact_to_workspace')).toBe(true);
  });

  it('control: the same tool is evicted when no step instructs it', async () => {
    expect((await surfaceWithStepPrompt(SILENT)).has('copy_artifact_to_workspace')).toBe(false);
  });
});

describe('resolveSessionToolSurface — generalist union surface', () => {
  const session = {
    id: 's-gen',
    gezelId: 'wren',
    projectId: 'p1',
    providerName: 'anthropic',
    taskRef: 'p1/7',
    stepId: 'notes',
    title: '',
    messages: [],
    createdAt: '2026-09-18T00:00:00.000Z',
    lastActivityAt: '2026-09-18T00:00:00.000Z',
  } as unknown as ChatSession;
  const base = {
    surface: 'prompt' as const,
    session,
    role: 'Developer',
    mode: 'always' as const,
    provider: 'anthropic' as const,
    toolsetsGroupOverride: [] as readonly string[],
    githubLinked: false,
    isGitRepo: false,
    tier: 'cloud' as const,
    latestUserMessage: 'Task p1/7 has advanced to the next step — `notes`, which is yours as well.',
  };
  const notesStep = {
    name: 'Write notes',
    prompt: 'Call `write_file` to save the summary as `notes.md`.',
    advanceWhen: { file: 'notes.md', minBytes: 10 },
  };
  const heroStep = {
    name: 'Render hero',
    prompt: 'Call `generate_image` to render the hero, then call `write_task_note` with its path.',
    advanceWhen: { file: 'assets/hero.png', minBytes: 10 },
  };

  it('a single step keeps the narrow per-step surface', async () => {
    const { allowlist } = await resolveSessionToolSurface({ ...base, activeStep: notesStep });
    expect(allowlist).not.toBeNull();
    expect(allowlist!.has('write_file')).toBe(true);
    expect(allowlist!.has('generate_image')).toBe(false);
  });

  it('every step of a generalist run widens the surface to the union of their kits and mandates', async () => {
    const { allowlist } = await resolveSessionToolSurface({
      ...base,
      activeStep: notesStep,
      generalistSteps: [notesStep, heroStep],
    });
    expect(allowlist).not.toBeNull();
    expect(allowlist!.has('write_file')).toBe(true);
    expect(allowlist!.has('generate_image')).toBe(true);
    expect(allowlist!.has('write_task_note')).toBe(true);
  });

  it("the active step's authored allowTools still clamps the union", async () => {
    const fixedAction = {
      ...notesStep,
      toolPolicy: {
        outputMedium: 'none' as const,
        allowTools: ['read_artifact', 'read_artifacts'],
      },
    };
    const { allowlist } = await resolveSessionToolSurface({
      ...base,
      activeStep: fixedAction,
      generalistSteps: [fixedAction, heroStep],
    });
    expect(allowlist).not.toBeNull();
    expect([...allowlist!].sort()).toEqual(['read_artifact', 'read_artifacts']);
  });

  it("an outcome task's owner keeps its teammate tools, which a worker never gets otherwise", async () => {
    const teammates = ['consult_researcher', 'consult_reviewer'];
    const plain = await resolveSessionToolSurface({ ...base, activeStep: notesStep });
    expect(teammates.some((name) => plain.allowlist!.has(name))).toBe(false);
    const outcome = await resolveSessionToolSurface({
      ...base,
      tier: 'tiny',
      activeStep: notesStep,
      generalistSteps: [notesStep, heroStep],
      taskTeammateTools: teammates,
    });
    for (const name of teammates) expect(outcome.allowlist!.has(name)).toBe(true);
  });

  it("an owner's own installs cap the union of its steps' kits rather than replacing it", async () => {
    const toolsetsGroupOverride = [
      'workspace-fs-read',
      'workspace-fs-write',
      'code-execution',
      'web',
      'memory',
      'documents',
      'artifacts',
      'tasks',
    ];
    const generalist = await resolveSessionToolSurface({
      ...base,
      toolsetsGroupOverride,
      activeStep: notesStep,
      generalistSteps: [notesStep, heroStep],
    });
    expect(generalist.allowlist).not.toBeNull();
    expect(generalist.allowlist!.has('write_file')).toBe(true);
    expect(generalist.allowlist!.has('write_task_note')).toBe(true);
    // Installed, but no step of this task needs it.
    expect(generalist.allowlist!.has('run_nodejs_script')).toBe(false);
    // Needed by a step, but not installed: the override stays the ceiling.
    expect(generalist.allowlist!.has('generate_image')).toBe(false);

    // One step under an override keeps the override whole, as before.
    const single = await resolveSessionToolSurface({
      ...base,
      toolsetsGroupOverride,
      activeStep: notesStep,
    });
    expect(single.allowlist!.has('run_nodejs_script')).toBe(true);
  });

  it('a one-step generalist run is byte-identical to the stepwise surface', async () => {
    const stepwise = await resolveSessionToolSurface({ ...base, activeStep: notesStep });
    const generalist = await resolveSessionToolSurface({
      ...base,
      activeStep: notesStep,
      generalistSteps: [notesStep],
    });
    expect([...generalist.allowlist!].sort()).toEqual([...stepwise.allowlist!].sort());
  });
});

describe('resolveSessionToolSurface routingClamps: callable', () => {
  function meesterInputs(prompt: string) {
    return {
      surface: 'bridge' as const,
      session: {
        id: 'routing-callable',
        gezelId: 'mira',
        projectId: 'default',
        providerName: 'mlx',
        title: prompt,
        messages: [{ role: 'user', content: prompt, at: '2026-10-01T00:00:00.000Z' }],
        createdAt: '2026-10-01T00:00:00.000Z',
        lastActivityAt: '2026-10-01T00:00:00.000Z',
      } as ChatSession,
      role: 'Meester',
      mode: 'always' as const,
      provider: 'mlx' as const,
      modelId: 'gemma4-e4b-q4',
      parameterSize: '8B',
      toolsetsGroupOverride: [],
      githubLinked: false,
      isGitRepo: false,
      tier: 'small' as const,
      latestUserMessage: prompt,
    };
  }

  // A routing clamp narrowed the roster from 60 tools to 30 mid-thread and
  // rewrote the "Where work belongs" prose with it; gemma4-e4b's sliding-window
  // cache cannot trim, so the turn re-prefilled all 6,420 prompt tokens.
  it('renders the unclamped surface and reports the clamp as what is callable', async () => {
    const prompt = 'Can we build a tank combat game?';
    const narrow = await resolveSessionToolSurface(meesterInputs(prompt));
    const callable = await resolveSessionToolSurface({
      ...meesterInputs(prompt),
      routingClamps: 'callable',
    });
    const unclamped = await resolveSessionToolSurface({
      ...meesterInputs('What should we tackle first today?'),
      routingClamps: 'callable',
    });

    expect(narrow.projectOrchestrationConstrained).toBe(true);
    expect(callable.projectOrchestrationConstrained).toBe(true);
    expect(callable.callableAllowlist).toEqual(narrow.allowlist);
    expect(callable.allowlist).toEqual(unclamped.allowlist);
    expect(callable.allowlist!.size).toBeGreaterThan(narrow.allowlist!.size);
    expect(callable.allowlist!.has('write_artifact')).toBe(true);
    expect(callable.callableAllowlist!.has('write_artifact')).toBe(false);
    expect(callable.callableAllowlist!.has('start_project')).toBe(true);
  });

  it('matches narrow mode exactly when no routing clamp fires', async () => {
    const prompt = 'What should we tackle first today?';
    const narrow = await resolveSessionToolSurface(meesterInputs(prompt));
    const callable = await resolveSessionToolSurface({
      ...meesterInputs(prompt),
      routingClamps: 'callable',
    });
    expect(callable).toEqual(narrow);
    expect(callable.callableAllowlist).toBeUndefined();
  });

  it('reports the exact-craftbook clamp as a single callable action', async () => {
    const prompt = 'Can you create a PowerPoint about Alaska?';
    const callable = await resolveSessionToolSurface({
      ...meesterInputs(prompt),
      routingClamps: 'callable',
    });
    expect(callable.exactCraftbookConstrained).toBe(true);
    expect([...callable.callableAllowlist!]).toEqual(['invoke_craftbook']);
    expect(callable.allowlist!.size).toBeGreaterThan(1);
  });
});

describe('resolveSessionToolSurface — work routing', () => {
  const meesterSession = (prompt: string, id: string) =>
    ({
      id,
      gezelId: 'meester',
      projectId: 'default',
      providerName: 'llama-cpp',
      title: prompt,
      messages: [{ role: 'user', content: prompt, at: '2026-10-16T00:00:00.000Z' }],
      createdAt: '2026-10-16T00:00:00.000Z',
      lastActivityAt: '2026-10-16T00:00:00.000Z',
    }) as ChatSession;
  const base = {
    surface: 'bridge' as const,
    role: 'Meester',
    mode: 'always' as const,
    provider: 'llama-cpp' as const,
    toolsetsGroupOverride: [],
    githubLinked: false,
    isGitRepo: false,
    workRouting: true,
  };

  it('keeps both tools through the tiny-tier cut', async () => {
    const prompt = 'Plan a trip to Lisbon next spring for the four of us.';
    const { allowlist } = await resolveSessionToolSurface({
      ...base,
      session: meesterSession(prompt, 'tiny-route'),
      modelId: 'gemma4-e2b-q4',
      parameterSize: '2.3B',
      tier: 'tiny',
      latestUserMessage: prompt,
    });
    expect(allowlist!.has('suggest_work')).toBe(true);
    expect(allowlist!.has('start_work')).toBe(true);
    expect(allowlist!.has('start_project')).toBe(false);
  });

  it('clamps an exact-format request to start_work alone', async () => {
    const prompt = 'Can you create a PowerPoint about Alaska?';
    const { allowlist, exactCraftbookConstrained } = await resolveSessionToolSurface({
      ...base,
      session: meesterSession(prompt, 'exact-route'),
      modelId: 'gemma4-e4b-q4',
      parameterSize: '8B',
      tier: 'small',
      latestUserMessage: prompt,
    });
    expect(exactCraftbookConstrained).toBe(true);
    expect([...allowlist!]).toEqual(['start_work']);
  });

  it('keeps the pair on a build turn the orchestration clamp narrows', async () => {
    const prompt = 'Build me a small website for my bakery.';
    const { allowlist, projectOrchestrationConstrained } = await resolveSessionToolSurface({
      ...base,
      session: meesterSession(prompt, 'build-route'),
      modelId: 'gemma4-e4b-q4',
      parameterSize: '8B',
      tier: 'small',
      latestUserMessage: prompt,
    });
    expect(projectOrchestrationConstrained).toBe(true);
    expect(allowlist!.has('start_work')).toBe(true);
    expect(allowlist!.has('suggest_work')).toBe(true);
  });
});

// 2026-12-04 (inkling2-mini-26b Meester, a deck running in Default): a
// gezel's report-back turned the kickoff clamp on, because the thread had
// asked to "create" things earlier, and the clamp took every task tool away.
// The Meester could no longer read or steer the task it had launched.
describe('the kickoff clamp and a task the thread launched', () => {
  const ask =
    'Can you create a research presentation about the first military jetfighter aircraft?';
  const reply = '[Message from Agathe]: I hit a hard blocker on the deliverable.';
  const surfaceFor = (liveLaunchedTask: boolean) =>
    resolveSessionToolSurface({
      surface: 'bridge',
      session: {
        id: 'meester-thread',
        gezelId: 'vanya',
        projectId: 'default',
        providerName: 'llama-cpp',
        title: ask,
        messages: [
          { role: 'user', content: ask, at: '2026-12-04T22:25:08.000Z' },
          { role: 'user', content: reply, at: '2026-12-04T22:42:13.000Z' },
        ],
        createdAt: '2026-12-04T22:25:08.000Z',
        lastActivityAt: '2026-12-04T22:42:13.000Z',
      } as ChatSession,
      role: 'Meester',
      mode: 'always',
      provider: 'llama-cpp',
      modelId: 'inkling2-mini-26b-nvfp4',
      parameterSize: '26B',
      toolsetsGroupOverride: [],
      githubLinked: false,
      isGitRepo: false,
      tier: 'medium',
      workRouting: true,
      rolesAsTools: true,
      latestUserMessage: reply,
      ...(liveLaunchedTask ? { liveLaunchedTask: true } : {}),
    });
  const taskTools = [
    'list_tasks',
    'get_task',
    'read_task_notes',
    'manage_task',
    'assign_task',
    'write_task_note',
  ];

  it('keeps the task tools while that task is live', async () => {
    const { allowlist, projectOrchestrationConstrained } = await surfaceFor(true);
    expect(projectOrchestrationConstrained).toBe(true);
    for (const tool of taskTools) expect(allowlist!.has(tool)).toBe(true);
    // Still the kickoff surface otherwise: no building.
    expect(allowlist!.has('write_artifact')).toBe(false);
    expect(allowlist!.has('start_work')).toBe(true);
  });

  it('stays the plain kickoff surface without one', async () => {
    const { allowlist, projectOrchestrationConstrained } = await surfaceFor(false);
    expect(projectOrchestrationConstrained).toBe(true);
    for (const tool of taskTools) expect(allowlist!.has(tool)).toBe(false);
  });
});
