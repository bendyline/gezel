/**
 * Start a browser worker (capture or acting) as a child with an IPC channel.
 * Its environment is a script's, with every proxy variable removed so the
 * browser's only way out is the filter proxy it is handed.
 */

import { type ChildProcess, spawn } from 'node:child_process';
import { playwrightBrowsersDir } from '@bendyline/gezel/paths';
import { browserScriptEnv } from '../sandbox/runner.js';

export function spawnBrowserWorker(entry: string, home: string): ChildProcess {
  const env: Record<string, string> = browserScriptEnv(process.env);
  for (const k of Object.keys(env)) {
    if (/^(https?|all|no)_proxy$/i.test(k)) delete env[k];
  }
  env.PLAYWRIGHT_BROWSERS_PATH = playwrightBrowsersDir(home);
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
  const node = process.env.GEZEL_NODE_PATH || process.execPath;
  return spawn(node, [entry], {
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env,
    windowsHide: true,
  });
}
