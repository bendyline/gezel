import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SANDBOX_COPILOT,
  DEFAULT_SECURITY_LEVEL,
  SECURITY_PRESETS,
  SECURITY_PRESET_LEVELS,
  classifySecurityLevel,
  projectManagedWorkspaceWritable,
  projectManagedWorkspaceWritePolicy,
  providerNativeWorkspaceAccess,
  resolveGezelWorkspaceAccess,
  resolveSandboxCopilot,
  resolveSecurityPolicy,
  securityCapabilitiesOf,
  securityPolicyForLevel,
} from './policy.js';

describe('resolveSandboxCopilot', () => {
  it('defaults an absent setting to the scoped MCP sandbox', () => {
    expect(DEFAULT_SANDBOX_COPILOT).toBe(true);
    expect(resolveSandboxCopilot(undefined)).toBe(true);
  });

  it('preserves explicit install and per-gezel opt-outs', () => {
    expect(resolveSandboxCopilot(false)).toBe(false);
    expect(resolveSandboxCopilot(true, false)).toBe(false);
    expect(resolveSandboxCopilot(false, true)).toBe(true);
  });
});

describe('resolveSecurityPolicy', () => {
  it('resolves an absent policy to the fail-safe lockdown posture', () => {
    const resolved = resolveSecurityPolicy({});
    expect(DEFAULT_SECURITY_LEVEL).toBe('lockdown');
    expect(resolved.level).toBe('lockdown');
    expect(resolved.allowFileEdits).toBe(true);
    expect(resolved.allowExternalChat).toBe(true);
    expect(resolved.allowExternalServices).toBe(false);
    expect(resolved.allowScriptExecution).toBe(true);
    expect(resolved.allowAppNetwork).toBe(true);
    expect(resolved.allowNonBuiltinToolsets).toBe(false);
    expect(resolved.allowModelGit).toBe(true);
    expect(resolved.allowMail).toBe(false);
  });

  it('locks everything down under super-lockdown', () => {
    const resolved = resolveSecurityPolicy({
      securityPolicy: securityPolicyForLevel('super-lockdown'),
    });
    expect(resolved.allowFileEdits).toBe(false);
    expect(resolved.allowExternalChat).toBe(false);
    expect(resolved.allowExternalServices).toBe(false);
    expect(resolved.allowScriptExecution).toBe(false);
    expect(resolved.allowAppNetwork).toBe(false);
    expect(resolved.allowNonBuiltinToolsets).toBe(false);
    expect(resolved.allowModelGit).toBe(false);
    // Mail sync + send ride on external services → off under super-lockdown.
    expect(resolved.allowMail).toBe(false);
  });

  it('enables coding posture but not open-web research under lockdown', () => {
    const resolved = resolveSecurityPolicy({
      securityPolicy: securityPolicyForLevel('lockdown'),
    });
    expect(resolved.allowFileEdits).toBe(true);
    expect(resolved.allowScriptExecution).toBe(true);
    expect(resolved.allowExternalChat).toBe(true);
    expect(resolved.allowAppNetwork).toBe(true);
    // Services off → no general web research…
    expect(resolved.allowExternalServices).toBe(false);
    // …and no unconfined third-party MCP toolsets…
    expect(resolved.allowNonBuiltinToolsets).toBe(false);
    // …but GitHub R/W rides on file edits, which is on.
    expect(resolved.allowModelGit).toBe(true);
    // Mail also rides on external services → off under lockdown.
    expect(resolved.allowMail).toBe(false);
    // Package scripts run unsandboxed with the network, so they stay off too.
    expect(resolved.allowPackageScriptExecution).toBe(false);
    expect(resolved.allowPackageScriptEdits).toBe(false);
  });

  it('turns the package-script switches on only under free', () => {
    expect(SECURITY_PRESETS['super-lockdown'].allowPackageScriptExecution).toBe(false);
    expect(SECURITY_PRESETS.free.allowPackageScriptExecution).toBe(true);
    expect(SECURITY_PRESETS.free.allowPackageScriptEdits).toBe(true);
  });

  it('allows a CLI agent its own shell only under free, the default level included', () => {
    const at = (level: 'super-lockdown' | 'lockdown' | 'connected' | 'free') =>
      resolveSecurityPolicy({ securityPolicy: securityPolicyForLevel(level) }).allowAgentShell;
    expect(at('super-lockdown')).toBe(false);
    expect(at('lockdown')).toBe(false);
    expect(at('connected')).toBe(false);
    expect(at('free')).toBe(true);
    expect(resolveSecurityPolicy({}).allowAgentShell).toBe(false);
  });

  it('opens internet services at connected and keeps everything that runs as the person shut', () => {
    const resolved = resolveSecurityPolicy({ securityPolicy: securityPolicyForLevel('connected') });
    expect(resolved.level).toBe('connected');
    expect(resolved.allowExternalServices).toBe(true);
    expect(resolved.allowMail).toBe(true);
    expect(resolved.allowFileEdits).toBe(true);
    expect(resolved.allowScriptExecution).toBe(true);
    expect(resolved.allowAgentShell).toBe(false);
    expect(resolved.allowNonBuiltinToolsets).toBe(false);
    expect(resolved.allowPackageScriptExecution).toBe(false);
    expect(resolved.allowPackageScriptEdits).toBe(false);
  });

  it('keeps the shell a switch of its own, with edits and scripts under it', () => {
    const custom = (over: Partial<ReturnType<typeof securityPolicyForLevel>>) =>
      resolveSecurityPolicy({
        securityPolicy: { ...securityPolicyForLevel('lockdown'), level: 'custom', ...over },
      });
    // A shell without web services or package scripts.
    const shellOnly = custom({ allowAgentShell: true });
    expect(shellOnly.allowAgentShell).toBe(true);
    expect(shellOnly.allowNonBuiltinToolsets).toBe(true);
    expect(shellOnly.allowExternalServices).toBe(false);
    // Everything else at Unrestricted, and no shell.
    const noShell = resolveSecurityPolicy({
      securityPolicy: {
        ...securityPolicyForLevel('free'),
        level: 'custom',
        allowAgentShell: false,
      },
    });
    expect(noShell.allowAgentShell).toBe(false);
    expect(noShell.allowNonBuiltinToolsets).toBe(false);
    expect(noShell.allowPackageScriptExecution).toBe(true);
    // A shell does what scripts and edits do, so it needs both.
    expect(custom({ allowAgentShell: true, allowScriptExecution: false }).allowAgentShell).toBe(
      false,
    );
    expect(custom({ allowAgentShell: true, allowFileEdits: false }).allowAgentShell).toBe(false);
  });

  it('gives a policy saved before the shell switch the shell and tool servers it had', () => {
    const legacy = (over: Record<string, boolean>, level: 'free' | 'custom' = 'custom') => {
      const { allowAgentShell: _drop, ...rest } = securityPolicyForLevel('free');
      return resolveSecurityPolicy({ securityPolicy: { ...rest, level, ...over } });
    };
    expect(legacy({}, 'free').allowAgentShell).toBe(true);
    expect(legacy({}, 'free').allowNonBuiltinToolsets).toBe(true);
    // Package scripts off took the shell with them, and left tool servers on.
    const noPackageScripts = legacy({ allowPackageScriptExecution: false });
    expect(noPackageScripts.allowAgentShell).toBe(false);
    expect(noPackageScripts.allowNonBuiltinToolsets).toBe(true);
    // Services off took both.
    const noServices = legacy({ allowExternalServices: false });
    expect(noServices.allowAgentShell).toBe(false);
    expect(noServices.allowNonBuiltinToolsets).toBe(false);
  });

  it('derives the package-script switches for a policy saved before they existed', () => {
    const legacy = (level: 'lockdown' | 'free' | 'custom', services: boolean, scripts: boolean) =>
      resolveSecurityPolicy({
        securityPolicy: {
          level,
          allowFileEdits: true,
          allowExternalChat: true,
          allowExternalServices: services,
          allowScriptExecution: scripts,
          allowAppNetwork: true,
        },
      });
    expect(legacy('lockdown', false, true).allowPackageScriptExecution).toBe(false);
    expect(legacy('lockdown', false, true).allowPackageScriptEdits).toBe(false);
    expect(legacy('free', true, true).allowPackageScriptExecution).toBe(true);
    expect(legacy('free', true, true).allowPackageScriptEdits).toBe(true);
    expect(legacy('custom', true, false).allowPackageScriptExecution).toBe(false);
  });

  it('keeps the package-script switches independent of each other and of scripts', () => {
    const resolved = resolveSecurityPolicy({
      securityPolicy: {
        ...securityPolicyForLevel('super-lockdown'),
        level: 'custom',
        allowPackageScriptExecution: true,
      },
    });
    expect(resolved.allowScriptExecution).toBe(false);
    expect(resolved.allowPackageScriptExecution).toBe(true);
    expect(resolved.allowPackageScriptEdits).toBe(false);
  });

  it('treats the stored booleans as authoritative over the label', () => {
    // A hand-tampered "free" label with edits actually off must NOT grant edits.
    const resolved = resolveSecurityPolicy({
      securityPolicy: {
        level: 'free',
        allowFileEdits: false,
        allowExternalChat: true,
        allowExternalServices: true,
        allowScriptExecution: true,
        allowAppNetwork: true,
      },
    });
    expect(resolved.allowFileEdits).toBe(false);
    expect(resolved.allowModelGit).toBe(false);
  });
});

describe('projectManagedWorkspaceWritable', () => {
  it('is independent of the global file-adjacent capability gate', () => {
    const policy = resolveSecurityPolicy({
      securityPolicy: securityPolicyForLevel('super-lockdown'),
    });

    expect(policy.allowFileEdits).toBe(false);
    expect(projectManagedWorkspaceWritable({})).toBe(true);
    expect(projectManagedWorkspaceWritable({ workingDir: '/home/user/repo' })).toBe(false);
    expect(
      projectManagedWorkspaceWritable({
        workingDir: '/home/user/repo',
        allowGezelWrites: true,
      }),
    ).toBe(true);
  });

  it('defaults internal workspaces to writable', () => {
    expect(projectManagedWorkspaceWritable({})).toBe(true);
    expect(projectManagedWorkspaceWritable(undefined)).toBe(true);
    expect(projectManagedWorkspaceWritable(null)).toBe(true);
  });

  it('defaults external working dirs to read-only (consent gate)', () => {
    expect(projectManagedWorkspaceWritable({ workingDir: '/home/user/repo' })).toBe(false);
  });

  it('lets the explicit flag win in both directions', () => {
    expect(
      projectManagedWorkspaceWritable({
        workingDir: '/home/user/repo',
        managedWorkspaceWritePolicy: 'allow',
      }),
    ).toBe(true);
    expect(projectManagedWorkspaceWritable({ managedWorkspaceWritePolicy: 'deny' })).toBe(false);
  });

  it('reads the legacy boolean but gives the named policy precedence', () => {
    expect(projectManagedWorkspaceWritePolicy({ allowGezelWrites: true })).toBe('allow');
    expect(projectManagedWorkspaceWritePolicy({ allowGezelWrites: false })).toBe('deny');
    expect(
      projectManagedWorkspaceWritePolicy({
        managedWorkspaceWritePolicy: 'deny',
        allowGezelWrites: true,
      }),
    ).toBe('deny');
  });
});

describe('provider-native workspace access', () => {
  it('resolves Codex posture independently from the managed-write policy', () => {
    expect(
      resolveGezelWorkspaceAccess({
        project: { workingDir: '/repo', codexPermissionMode: 'edit' },
        provider: 'codex-cli',
      }),
    ).toEqual({
      managedWritable: false,
      nativeAccess: 'edit',
      effectiveWritable: true,
    });
    expect(
      resolveGezelWorkspaceAccess({
        project: { managedWorkspaceWritePolicy: 'deny', codexPermissionMode: 'plan' },
        provider: 'codex-cli',
      }),
    ).toEqual({
      managedWritable: false,
      nativeAccess: 'read-only',
      effectiveWritable: false,
    });
  });

  it('centralizes Claude and Copilot native bypass behavior', () => {
    expect(
      providerNativeWorkspaceAccess({
        provider: 'anthropic-cli',
        gezel: {
          id: 'claude',
          name: 'Claude',
          claudePermissionMode: 'bypassPermissions',
          updatedAt: '2026-08-12T00:00:00.000Z',
        },
      }),
    ).toBe('full');
    expect(
      providerNativeWorkspaceAccess({
        provider: 'anthropic-cli',
        projectClaudeMode: 'plan',
        gezel: {
          id: 'claude',
          name: 'Claude',
          claudePermissionMode: 'bypassPermissions',
          updatedAt: '2026-08-12T00:00:00.000Z',
        },
      }),
    ).toBe('read-only');
    expect(
      providerNativeWorkspaceAccess({ provider: 'copilot', config: { sandboxCopilot: true } }),
    ).toBe('none');
    expect(
      providerNativeWorkspaceAccess({ provider: 'copilot', config: { sandboxCopilot: false } }),
    ).toBe('edit');
  });
});

describe('classifySecurityLevel', () => {
  it('round-trips each preset', () => {
    expect(SECURITY_PRESET_LEVELS).toEqual(['super-lockdown', 'lockdown', 'connected', 'free']);
    for (const level of SECURITY_PRESET_LEVELS) {
      expect(classifySecurityLevel(SECURITY_PRESETS[level])).toBe(level);
      expect(
        classifySecurityLevel(
          securityCapabilitiesOf(
            resolveSecurityPolicy({ securityPolicy: securityPolicyForLevel(level) }),
          ),
        ),
      ).toBe(level);
    }
  });

  it('reads Unrestricted without the shell as custom', () => {
    expect(classifySecurityLevel({ ...SECURITY_PRESETS.free, allowAgentShell: false })).toBe(
      'custom',
    );
  });

  it('returns custom for an off-preset mix', () => {
    expect(
      classifySecurityLevel({
        ...SECURITY_PRESETS['super-lockdown'],
        allowFileEdits: true,
      }),
    ).toBe('custom');
  });

  it('reads lockdown plus package scripts as custom, not a preset', () => {
    expect(
      classifySecurityLevel({ ...SECURITY_PRESETS.lockdown, allowPackageScriptExecution: true }),
    ).toBe('custom');
  });

  it('round-trips a resolved policy through securityCapabilitiesOf', () => {
    const caps = securityCapabilitiesOf(
      resolveSecurityPolicy({ securityPolicy: securityPolicyForLevel('free') }),
    );
    expect(caps).toEqual(SECURITY_PRESETS.free);
    expect(classifySecurityLevel(caps)).toBe('free');
  });
});
