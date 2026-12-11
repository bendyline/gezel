/**
 * `tools.shell-focus` — marker behavior, off by default. An unattended run
 * with a shell of its own and no task gets a small coding roster (the shell,
 * file reading, searching and editing, the picture reader) in place of its
 * role kit.
 *
 * Why it was tried: an unattended Builder's first request was about 13,600
 * tokens, most of them tool definitions for some 66 tools, and on local
 * hardware every token is prefill time. On the unattended suite
 * (2026-12-09/10) it held passes equal on Qwen 35B, 9B and 4B with 17-47%
 * fewer input tokens. Why it stays off where the window holds the full
 * roster: the suite is coding work only, and this roster takes away what a
 * non-coding unattended run uses (documents, pictures, the web, memory).
 * Force it with `GEZEL_FORCE_BEHAVIORS=tools.shell-focus`. Read in
 * session-tool-surface.ts; the runs are in evals/harbor/LEVERS.md.
 *
 * The same roster applies without this behavior when the session's window
 * cannot hold the full roster (`FULL_TOOL_ROSTER_MIN_WINDOW`): there it
 * passed 26 fixes in a 32K window that the full roster failed.
 */

import type { Behavior } from '../types.js';

export const ToolsShellFocus: Behavior = {
  id: 'tools.shell-focus',
  description:
    'An unattended run with a shell and no task gets a small coding roster (shell, read, search, edit, picture reader) instead of its role kit. Off by default; automatic when the window cannot hold the full roster.',
};
