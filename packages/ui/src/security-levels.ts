import type { SecurityPresetLevel } from '@bendyline/gezel';

/**
 * Canonical security-posture presets: the pill label + the scenario copy
 * shown under it. Single source of truth so the first-run onboarding
 * (HomeView) and the Settings → Security & compliance tab
 * (SecurityComplianceSettings) render identical descriptions and never drift.
 *
 * Descriptions render in a `white-space: pre-line` block, so a blank line in
 * the string is a paragraph break on screen.
 */
export interface SecurityLevelPreset {
  id: SecurityPresetLevel;
  label: string;
  description: string;
  /** The ★-marked "good default" — highlighted in the first-run picker. */
  recommended?: boolean;
}

export const SECURITY_LEVEL_PRESETS: ReadonlyArray<SecurityLevelPreset> = [
  {
    id: 'super-lockdown',
    label: 'Super Lockdown',
    description:
      'Your work stays on your machine. Local models only — no external services, no connectors, no script execution, no model git, and no background traffic such as update checks. Gezel goes online only when you start something yourself, like downloading a model or a knowledge catalog. You can still do a lot in Super Lockdown mode, though: review, scan, index, chat, and build reports, prototypes, PowerPoints, images as well as do code reviews, and more. Gezel can edit files in internal project workspaces; folders you open stay read-only unless you opt them in per project. Safest to get started, and you can move to more permissive modes later.',
  },
  {
    id: 'lockdown',
    label: 'Lockdown',
    description:
      'A posture for trusted work. Edit files directly, run sandboxed scripts, use cloud chat providers, and do GitHub read/write. Package scripts such as npm run test stay off, because they run outside the sandbox with network access. Settings can turn them on by themselves.\n\nCloud chat providers like Claude and ChatGPT are available to use; keep in mind that cloud chat providers are not really constrained in what they can do, if you decide to use them.\n\nConnectors that you can use to pass data locally to Gezel are allowed — they sync when you ask, not on their own. Auto-update is allowed.',
    recommended: true,
  },
  {
    id: 'connected',
    label: 'Connected',
    description:
      'Lockdown, plus the internet: Gezel can search and read the web, send email and post through the connections you set up, and connectors keep themselves up to date in the background. Each of these goes through a tool of Gezel’s own that checks it and records it.\n\nNothing runs as you: no shell, no third-party tool servers, no package scripts. Choose it when you want help with the web and your accounts, and have no use for a terminal.',
  },
  {
    id: 'free',
    label: 'Unrestricted',
    description:
      'Everything: internet research, the full toolset gallery, cloud providers, scripts and package scripts, file edits, and a shell that runs commands as you. The most capable posture — choose it when you trust the work and the models doing it.',
  },
];
