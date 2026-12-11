import { z } from 'zod';

// Its own file so Electron's main process can read the policy without loading every API schema.

/**
 * Centralized security & compliance policy. The `level` is the
 * user-facing slider position; the capability booleans are the authoritative
 * capability set the rest of the system enforces. A preset level
 * (`super-lockdown` / `lockdown` / `connected` / `free`) keeps the booleans in lockstep
 * with {@link SECURITY_PRESETS}; `custom` is set automatically when the
 * user flips an individual toggle off-preset.
 *
 * Resolution and the preset table live in
 * `packages/core/src/security/policy.ts` — when this field is **absent**,
 * `resolveSecurityPolicy` returns the fail-safe `lockdown` posture. The
 * first-run migration persists `free` for an existing configured install
 * that predates this field, and `lockdown` for a genuinely new install.
 */
export const SecurityPolicySchema = z.object({
  level: z.enum(['super-lockdown', 'lockdown', 'connected', 'free', 'custom']),
  /** Gate model Git/GitHub tools and script-declared shared-document writes. Managed project-workspace writes use the per-project managed-write policy; artifacts and builtin document tools remain available. */
  allowFileEdits: z.boolean(),
  /** Expose non-local (cloud) chat providers — Copilot, OpenAI, Anthropic, the CLIs. When false, only local engines are offered. */
  allowExternalChat: z.boolean(),
  /** Allow model-initiated outbound services — web/Wikipedia search, URL fetch, toolset downloads. User-initiated HF model pulls are exempt. */
  allowExternalServices: z.boolean(),
  /** Allow model-initiated script execution — `script.run`, the code-execution tools, and craftbook script steps. App-driven npm/node/CLI/MCP runs are exempt. */
  allowScriptExecution: z.boolean(),
  /** Desktop-shell network gate: updater/background traffic and renderer-originated off-daemon requests. */
  allowAppNetwork: z.boolean(),
  /**
   * Allow gezels to change the `scripts` of a package manifest (`package.json`,
   * `package.json5`, `package.yaml`) anywhere in a workspace. Absent on a
   * policy saved before the switch existed; `resolveSecurityPolicy` derives it.
   */
  allowPackageScriptEdits: z.boolean().optional(),
  /**
   * Allow gezels to run package scripts and installed package binaries
   * (`run_package_script`, `run_npx`). These run outside the script sandbox,
   * as the person's account, with network access. Absent on a policy saved
   * before the switch existed; `resolveSecurityPolicy` derives it.
   */
  allowPackageScriptExecution: z.boolean().optional(),
  /**
   * Allow models to run commands as the person: Gezel's own `run_command`,
   * a CLI agent's own shell and its no-sandbox modes, Copilot without its
   * sandbox, and third-party tool servers (unconfined code all). Needs file
   * edits and script execution. Absent on a policy saved before the switch
   * existed (ADR 0040); `resolveSecurityPolicy` derives it the old way.
   */
  allowAgentShell: z.boolean().optional(),
});
export type SecurityPolicy = z.infer<typeof SecurityPolicySchema>;
