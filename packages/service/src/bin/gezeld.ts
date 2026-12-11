import { existsSync } from 'node:fs';
import { dirname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type FatalProcessErrorSource,
  installProcessErrorHandlers,
  setLogSink,
  writeProcessOutput,
} from '@bendyline/gezel';
// Self-reference, kept external in tsup.config.ts: the daemon runs from the
// same dist/index.js bundle the embedded Electron path imports. Bundling
// ../service.js here shipped a second ~7.5 MB copy of the whole daemon in
// every tarball (2026-09-26 npm ship audit), and made two bundles whose
// import.meta.url-relative asset probes both had to stay correct.
import { systemSharedAssetsDir } from '@bendyline/gezel-client/node';
import { startService } from '@bendyline/gezel-service';
import { gezelHome } from '@bendyline/gezel/paths';
import { type DaemonLogFile, installDaemonLogFile } from './daemon-log-file.js';
import {
  applyAutostartRuntimeArguments,
  applyAutostartSharedAssets,
  isAutostartLaunch,
} from './runtime-args.js';

let stopRunningService: (() => Promise<void>) | null = null;
let fatalExitInFlight = false;
let daemonLog: DaemonLogFile | null = null;

async function stopServiceOnce(): Promise<void> {
  const stop = stopRunningService;
  stopRunningService = null;
  await stop?.();
}

async function exitAfterFatalError(error: Error, source: FatalProcessErrorSource | 'startup') {
  if (fatalExitInFlight) {
    process.exit(1);
    return;
  }
  fatalExitInFlight = true;
  try {
    writeProcessOutput(process.stderr, `gezeld ${source}: ${error.stack ?? error.message}\n`);
    await stopServiceOnce();
  } catch (shutdownError) {
    try {
      writeProcessOutput(
        process.stderr,
        `gezeld failed while stopping after a fatal error: ${shutdownError instanceof Error ? shutdownError.message : String(shutdownError)}\n`,
      );
    } catch {
      /* there may be no usable stderr left */
    }
  } finally {
    // The fatal line above is the one a log file exists for.
    await daemonLog?.flush();
    process.exit(1);
  }
}

// The standalone daemon is headless, but it still needs a top-level boundary:
// stop the HTTP listener and exit deterministically instead of leaving an
// unhandled rejection or a partially alive process behind.
installProcessErrorHandlers(process, exitAfterFatalError);

async function main() {
  // A daemon started while its spawner sent records to a sink inherits
  // GEZEL_LOG_SINK, which would keep it to errors; its output is its own.
  setLogSink(null);
  applyAutostartRuntimeArguments(process.argv.slice(2));
  applyAutostartSharedAssets(process.argv.slice(2), process.env, () => systemSharedAssetsDir());
  // After the autostart home is applied, so the log lands in the home
  // startService() resolves.
  daemonLog = installDaemonLogFile();
  const portArg = process.env.GEZEL_PORT ? Number.parseInt(process.env.GEZEL_PORT, 10) : undefined;
  // Normalize because the env var may carry doubled separators when set by
  // installers (NSIS' nssm wiring on Windows historically wrote
  // `C:\Program Files\gezel\\resources\\...`). `normalize` collapses those
  // to single separators so the UI router's path-prefix safety check
  // (`file.startsWith(uiDir)`) doesn't false-negative on every request.
  const rawUiDir = process.env.GEZEL_UI_DIR ?? findBundledUi();
  const uiDir = rawUiDir ? normalize(rawUiDir) : undefined;
  // No explicit GEZEL_PORT → claim the canonical fixed port (with
  // ephemeral fallback) so third-party OpenAI-compatible clients have a
  // stable base URL. A valid GEZEL_PORT forces that exact port.
  const explicitPort = Number.isFinite(portArg) ? portArg : undefined;
  const running = await startService({
    port: explicitPort,
    preferCanonicalPort: explicitPort === undefined,
    uiDir,
    // This process is only the daemon, so its stdout is free for info records.
    // The supervisor reads stdout as info and stderr as warnings.
    logOutput: 'split',
    // Set by an app SDK host that asked for inference only: the narrow
    // embedded profile, with no secrets, device identity, or remote surface.
    ...(process.env.GEZEL_EMBEDDED_INFERENCE_ONLY === '1' ? { embeddedInferenceOnly: true } : {}),
  });
  stopRunningService = () => running.stop();

  // More than one channel can request a stop (the service host closes
  // stdin *and* may send CTRL_BREAK), and `running.stop()` is not safe to
  // run twice — latch the first request and ignore the rest.
  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    writeProcessOutput(process.stderr, `\ngezeld received ${signal}, shutting down\n`);
    await stopServiceOnce();
    await daemonLog?.flush();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  // Windows: kill('SIGTERM') is an abrupt TerminateProcess, so a signal
  // is not a usable stop channel under the machine service. CTRL_BREAK
  // (surfaced as SIGBREAK) works only when the host has a console, which
  // the restricted service SID prevents — so stdin EOF below is the
  // primary path and this is the secondary.
  process.on('SIGBREAK', () => void shutdown('SIGBREAK'));

  // gezel-service-host hands us the read end of a pipe as stdin and holds
  // the write end; closing it is how the service requests a graceful
  // stop. Opt-in via env because a foreground `gezel start` inherits a
  // terminal whose stdin can end for reasons that are not a stop request.
  if (process.env.GEZEL_SHUTDOWN_ON_STDIN_EOF === '1') {
    process.stdin.on('end', () => void shutdown('stdin EOF'));
    process.stdin.on('error', () => void shutdown('stdin error'));
    // Flowing mode is what makes 'end' fire; resume() alone is enough
    // since we never care about the bytes. unref() keeps this handle from
    // being the reason the loop stays alive.
    process.stdin.resume();
    process.stdin.unref();
  }

  const scheme = running.cert ? 'https' : 'http';
  writeProcessOutput(
    process.stderr,
    `gezeld listening on ${scheme}://127.0.0.1:${running.port} (home=${gezelHome()})\n`,
  );
  // Web mode: surface the per-launch browser URL on the daemon's own
  // stdout so foreground (`gezel start --web --foreground`) users see it
  // directly. The detached CLI path reads the same token from
  // `runtime/web-ui-token` to print + optionally open a browser.
  if (running.webUiToken) {
    writeProcessOutput(
      process.stderr,
      `\n  Gezel web UI →  ${scheme}://127.0.0.1:${running.port}/?token=${running.webUiToken}\n\n`,
    );
  }
}

/**
 * When the service is packaged with a bundled UI, `@bendyline/gezel-ui` is copied
 * into `dist/ui/` at build time. In dev we look for a sibling `packages/ui/dist`
 * directory as a convenience.
 */
function findBundledUi(): string | undefined {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, '../ui'),
    resolve(here, '../../ui'),
    resolve(here, '../../../ui/dist'),
  ];
  for (const c of candidates) {
    if (existsSync(join(c, 'index.html'))) return c;
  }
  return undefined;
}

main().catch((err) => {
  // SingleInstanceError is an expected, actionable refusal (another daemon
  // already owns this home) — print just its message, not a stack.
  if (err instanceof Error && err.name === 'SingleInstanceError') {
    const standDown = isAutostartLaunch(process.argv.slice(2));
    writeProcessOutput(
      process.stderr,
      `${err.message}${standDown ? ' Autostart is standing down until the next login or until the app hands over.' : ''}\n`,
    );
    void (daemonLog?.flush() ?? Promise.resolve()).finally(() => process.exit(standDown ? 0 : 1));
  } else {
    void exitAfterFatalError(err instanceof Error ? err : new Error(String(err)), 'startup');
  }
});
