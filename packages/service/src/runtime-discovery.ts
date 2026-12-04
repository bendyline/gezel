/**
 * The runtime discovery directory and the service-role decision.
 *
 * Both answer "what is this daemon, and how do local clients reach it?" —
 * `~/.gezel/runtime/` is the only state a machine-scope daemon exposes to
 * other accounts, so its permission handling is deliberate rather than left
 * to the service manager's umask.
 */
import { chmod, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { GEZEL_VERSION, type ServiceRole, createLogger } from '@bendyline/gezel';
import type { gezelPaths } from '@bendyline/gezel/paths';
import type { LoopbackCert } from './http/cert.js';

const log = createLogger('service');

/** Withdraw the launch credentials and endpoints while still holding the home lock. */
export async function clearRuntimeDiscovery(runtimeDir: string): Promise<void> {
  for (const name of [
    'pid',
    'port',
    'auth-token',
    'service-role',
    'cert.pem',
    'cert-fingerprint',
    'web-ui-token',
  ]) {
    await rm(join(runtimeDir, name), { force: true });
  }
}

export async function writeRuntime(args: {
  paths: ReturnType<typeof gezelPaths>;
  port: number;
  token: string;
  pid: number;
  cert: LoopbackCert | null;
  webUiToken: string | null;
  serviceRole: ServiceRole;
}): Promise<void> {
  const isSystemScope = process.env.GEZEL_SYSTEM_SCOPE === '1';
  const discoveryMode = isSystemScope ? 0o644 : 0o600;
  // Do not rely on the service manager's umask for discovery metadata.
  // Machine-wide brokers run with umask 0077 so all non-runtime state stays
  // private, while user daemons still need the discovery files to adopt the
  // loopback engine. Per-user daemons keep them owner-only.
  await writeFile(args.paths.runtime.port, `${args.port}\n`, {
    encoding: 'utf8',
    mode: discoveryMode,
  });
  await writeFile(args.paths.runtime.pid, `${args.pid}\n`, {
    encoding: 'utf8',
    mode: discoveryMode,
  });
  try {
    await chmod(args.paths.runtime.port, discoveryMode);
    await chmod(args.paths.runtime.pid, discoveryMode);
  } catch {
    /* windows, or a filesystem that doesn't care */
  }
  const rolePath = join(dirname(args.paths.runtime.port), 'service-role');
  await writeFile(rolePath, `${args.serviceRole}\n`, {
    encoding: 'utf8',
    mode: discoveryMode,
  });
  try {
    await chmod(rolePath, discoveryMode);
  } catch {
    /* windows, or a filesystem that doesn't care */
  }
  // This is the first-party client credential, never the daemon root
  // credential. Per-user installs lock it to 0600. System-scope installs
  // use 0644 on POSIX because user daemons run as different accounts; the
  // engine broker itself is deliberately unprivileged in that mode.
  // Unlink before exclusive creation. On Windows, overwriting a file keeps
  // its existing DACL and owner; a planted runtime credential could
  // otherwise retain permissions inherited before installer hardening.
  // `wx` also fails closed if another process races us with a file/symlink.
  await rm(args.paths.runtime.token, { force: true });
  await writeFile(args.paths.runtime.token, args.token, {
    encoding: 'utf8',
    mode: discoveryMode,
    flag: 'wx',
  });
  try {
    await chmod(args.paths.runtime.token, discoveryMode);
  } catch {
    /* windows, or a filesystem that doesn't care */
  }
  // Web-UI token: write it with the same first-party credential handling
  // when web mode is on, and proactively clear
  // any stale file from a prior web launch when it's off, so the runtime
  // dir never advertises a token that isn't live.
  if (args.webUiToken) {
    await rm(args.paths.runtime.webUiToken, { force: true });
    await writeFile(args.paths.runtime.webUiToken, args.webUiToken, {
      encoding: 'utf8',
      mode: discoveryMode,
      flag: 'wx',
    });
    try {
      await chmod(args.paths.runtime.webUiToken, discoveryMode);
    } catch {
      /* windows tolerance, as above */
    }
  } else {
    await rm(args.paths.runtime.webUiToken, { force: true }).catch(() => {});
  }
  if (args.cert) {
    // Public cert PEM is always world-readable — it's the trust anchor
    // any local CLI / curl needs to talk to us. The private key never
    // touches disk; it lives in process memory only and rotates with
    // the daemon. Fingerprint is what the supervisor pins in Electron.
    await writeFile(args.paths.runtime.cert, args.cert.certPem, 'utf8');
    await writeFile(args.paths.runtime.fingerprint, `${args.cert.sha256Hex}\n`, 'utf8');
    try {
      await chmod(args.paths.runtime.cert, 0o644);
      await chmod(args.paths.runtime.fingerprint, 0o644);
    } catch {
      /* same windows tolerance as above */
    }
  } else {
    // A daemon may be restarted with GEZEL_INSECURE_TRANSPORT=1 after an
    // HTTPS launch. Discovery treats cert presence as the transport signal,
    // so stale public material would make clients attempt HTTPS against the
    // new HTTP listener.
    await Promise.all([
      rm(args.paths.runtime.cert, { force: true }),
      rm(args.paths.runtime.fingerprint, { force: true }),
    ]);
  }

  await writeRendezvousMirror(args);
}

/**
 * Publish discovery metadata into a second directory a sandboxed client can
 * reach.
 *
 * A Mac App Store build lives in its own container and cannot see
 * `~/.gezel/runtime/` at all — the files are outside its sandbox, and 0600 on
 * top of that. Without a rendezvous it would always run its own daemon beside
 * the one the user already installed. The macOS answer is an App Group
 * container, which both builds may open by entitlement; `GEZEL_RUNTIME_MIRROR_DIR`
 * points at it.
 *
 * Written here, inside `writeRuntime`, rather than by anything that copies
 * later: the client credential rotates on every service start, so a mirror
 * produced out-of-band is a stale token the moment the daemon restarts.
 *
 * The pid is deliberately NOT mirrored. A store client must never manage a
 * daemon it did not spawn — it cannot signal one under the sandbox and must
 * not try — so liveness is the health probe's answer, and offering a pid
 * would only invite code that acts on it.
 */
async function writeRendezvousMirror(args: {
  paths: ReturnType<typeof gezelPaths>;
  port: number;
  token: string;
  cert: LoopbackCert | null;
  serviceRole: ServiceRole;
}): Promise<void> {
  const dir = process.env.GEZEL_RUNTIME_MIRROR_DIR;
  if (!dir) return;
  try {
    await mkdir(dir, { recursive: true });
    // Same unlink-then-exclusive-create discipline as the primary token: an
    // existing file keeps its DACL/owner on Windows, and `wx` fails closed if
    // something raced us to the path.
    await rm(join(dir, 'auth-token'), { force: true });
    await writeFile(join(dir, 'auth-token'), args.token, {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx',
    });
    await writeFile(join(dir, 'port'), `${args.port}\n`, { encoding: 'utf8', mode: 0o600 });
    await writeFile(join(dir, 'service-role'), `${args.serviceRole}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    await writeFile(join(dir, 'version'), `${GEZEL_VERSION}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    if (args.cert) {
      await writeFile(join(dir, 'cert.pem'), args.cert.certPem, 'utf8');
      await writeFile(join(dir, 'cert-fingerprint'), `${args.cert.sha256Hex}\n`, 'utf8');
    } else {
      // Mirror the cleanup too: discovery infers the transport from cert
      // presence, so stale public material sends clients at HTTPS against a
      // plain HTTP listener.
      await Promise.all([
        rm(join(dir, 'cert.pem'), { force: true }),
        rm(join(dir, 'cert-fingerprint'), { force: true }),
      ]);
    }
  } catch (err) {
    // The mirror is an optimization: without it a store client runs its own
    // daemon, which is correct behavior, just not the shared one. Never fail
    // a daemon launch over it.
    log.warn(`[service] could not publish runtime rendezvous mirror: ${String(err)}`);
  }
}

export async function resolveEffectiveServiceRole(
  explicit: ServiceRole | undefined,
  env: NodeJS.ProcessEnv,
  home: string,
): Promise<ServiceRole> {
  const configured = env.GEZEL_SERVICE_ROLE;
  const systemScope = env.GEZEL_SYSTEM_SCOPE === '1';
  const requested =
    explicit ??
    (configured === 'user' || configured === 'machine-engine' || configured === 'legacy-full'
      ? configured
      : // A system-scope launch whose host named no role is a misconfigured
        // host, not a pre-split one, and the two are indistinguishable from
        // here. Resolve to the LEAST authority and let the established-state
        // check below promote it back to legacy-full only on the evidence a
        // real pre-split home leaves behind.
        //
        // This defaulted to `legacy-full` and that failed open. v1.26217.38
        // shipped a Windows service host compiled before GEZEL_SERVICE_ROLE
        // existed (the native pin was not bumped for the release that added
        // it), so every Windows machine service silently took this branch,
        // served the full product API, and published its `ui`-scoped token at
        // the cross-account permissions the runtime directory grants — a
        // credential every local account can read. Nothing failed; the split
        // simply never engaged. Least authority is the only safe default when
        // the role is unstated.
        systemScope
        ? 'machine-engine'
        : 'user');

  if (requested !== 'machine-engine' || !systemScope) return requested;

  // If an older full-product system service already has a product layout,
  // never relabel it as engine-only: the next Electron launch would otherwise
  // show an empty per-user home while established machine-home projects remain
  // hidden behind the broker boundary.
  if (await hasEstablishedMachineProductState(home)) {
    log.warn(
      '[service] established machine-home product state detected; preserving legacy-full compatibility until an explicit per-user migration is completed',
    );
    return 'legacy-full';
  }
  return requested;
}

/**
 * Does this system home still hold pre-split product data that a broker would
 * strand?
 *
 * Directory presence alone is NOT the signal, because `legacy-full` itself
 * creates the `default` project and the system crew on every boot. Keying on
 * presence made the compatibility mode self-perpetuating: one boot in
 * legacy-full manufactured the exact evidence that pinned every later boot to
 * legacy-full, so a home could never return to the broker role even once its
 * real data had been migrated out.
 *
 * The signals are the two things only a human produces: a project beyond the
 * auto-created `default`, or a gezel with a persisted session. That is the
 * same "was this home ever actually used" question the supervisor answers in
 * `readHomeUsageSignals`, and deliberately the same answer shape.
 *
 * Deliberately NOT keyed on the machine-shared marker. The marker resolves
 * from platform convention rather than from `home`, so it reports on whatever
 * machine-wide install happens to exist rather than on the home being
 * inspected — wrong for a per-user daemon, and wrong for any home that is not
 * the conventional system one. The usage signals already answer correctly
 * after a migration, because what migration leaves behind is exactly baseline.
 */
async function hasEstablishedMachineProductState(home: string): Promise<boolean> {
  const projects = await listSubdirectories(join(home, 'projects'));
  if (projects.some((name) => name !== 'default')) return true;

  for (const gezelId of await listSubdirectories(join(home, 'gezels'))) {
    const sessions = await listFileNames(join(home, 'gezels', gezelId, 'sessions'));
    if (sessions.some((name) => name.endsWith('.json'))) return true;
  }
  return false;
}

async function listSubdirectories(path: string): Promise<string[]> {
  try {
    const entries = await readdir(path, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
}

async function listFileNames(path: string): Promise<string[]> {
  try {
    const entries = await readdir(path, { withFileTypes: true });
    return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
  } catch {
    return [];
  }
}
