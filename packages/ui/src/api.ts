import type {
  GezelDeepLink,
  GezmodelEngine,
  GezmodelImportProgress,
  GezmodelImportReview,
  LibreOfficeSetupStatusResponse,
  OfficeSetupStatusResponse,
  RuntimeCapabilities,
  SecurityPolicy,
} from '@bendyline/gezel';
import { GezelClient } from '@bendyline/gezel-client';
import type { ReactNode } from 'react';
import { installApiReads } from './data/api-reads.js';
import { watchProductChangeEvents, withReadInvalidation } from './data/invalidation.js';
import { readAppSurface, withAppSurface } from './embedded/app-surface.js';
import type { HostHtmlPreview, HostHtmlPreviewRequest } from './html-preview-host.js';
import { instrumentFetch, setPerfReportSink } from './nav-timing.js';
import { SIGNED_OUT_EVENT, TOKEN_STORAGE_KEY, isSignedOutResponse } from './sign-in/gate.js';

/**
 * Where an app update has got to. Mirrors the union the Electron main process
 * pushes over `gezel:update-state`.
 */
export type UpdateState =
  | { kind: 'checking' }
  | { kind: 'up-to-date'; version: string }
  /** A Linux release discovered for manual, provenance-verified installation. */
  | { kind: 'available'; version: string }
  | {
      kind: 'downloading';
      version: string;
      percent?: number;
      transferred?: number;
      total?: number;
      bytesPerSecond?: number;
    }
  | { kind: 'ready'; version: string }
  /** macOS: Installer.app has the verified package open; Gezel waits for it to finish. */
  | { kind: 'installing'; version: string }
  /**
   * A newer release finished installing while this app kept running the old
   * one. `restarting` is true when the shell is relaunching into it by itself.
   */
  | { kind: 'installed'; version: string; restarting: boolean }
  /**
   * `stage` tells a failed version *check* (often just offline), download, and
   * installer handoff apart. Optional because an older Electron shell may
   * still be driving this renderer; absent is read as 'check', the quieter
   * outcome.
   */
  | {
      kind: 'error';
      stage?: 'check' | 'download' | 'install';
      version?: string;
      message: string;
    };

export type ModelBundleExportProgress = {
  exportId: string;
  filename: string;
} & (
  | { phase: 'preparing' }
  | {
      phase: 'writing' | 'verifying';
      bytesCompleted: number;
      bytesTotal?: number;
    }
);

/** What the desktop app's Office / LibreOffice bridges return. */
export type OfficeBridgeResult<T> = { ok: true; status: T } | { ok: false; error: string };

export type ModelBundleImportProgress = {
  scanId: string;
  filename: string;
} & GezmodelImportProgress;

/**
 * Build a client against the daemon that served this HTML. When the Electron
 * shell hosts us, it injects a preload variable with the token; otherwise we
 * fall back to a `?token=` query-string parameter (handy for local dev).
 */
declare global {
  interface Window {
    __GEZEL__?: {
      startupHome?: import('./startup/types.js').StartupHomeBridge;
      token: string;
      /** Runtime operations, not viewport-dependent product variants. */
      capabilities?: Readonly<RuntimeCapabilities>;
      /** Host-owned model acquisition and system-provider controls. */
      renderModelSettings?: (options?: { setup?: boolean }) => ReactNode;
      /** Portable hosts supply isolated, revocable local HTML snapshots. */
      createHtmlPreview?: (request: HostHtmlPreviewRequest) => Promise<HostHtmlPreview>;
      /** Let a native host present its OS file export/share picker. */
      saveExportedFile?: (file: {
        name: string;
        mimeType: string;
        bytes: Uint8Array;
      }) => Promise<void>;
      baseUrl?: string;
      platform?: 'darwin' | 'win32' | 'linux' | string;
      /**
       * Set by the Electron supervisor when the service situation is
       * degraded — usually because it fell back to embedded mode after
       * repeated spawn failures. The UI shows a persistent banner so the
       * user understands why packaged-mode behavior changed.
       */
      fallbackReason?: string | null;
      /**
       * Which degraded situation `fallbackReason` describes. Not every one
       * is an embedded fallback: `system-service-version-mismatch` means we
       * stayed connected to the machine service but it is running a
       * different release than this app, which only the installer can fix.
       * The banner branches on this so the copy matches what happened.
       */
      fallbackCode?: string | null;
      /**
       * How the Electron shell connected to gezeld this launch. "Cold"
       * modes (embedded, local-spawn-*) mean the service just booted and
       * initial probes may lag; "warm" modes (remote, local-adopt,
       * system-service) are already up and should respond quickly. Null
       * when running outside Electron (browser dev harness).
       */
      mode?:
        | 'remote'
        | 'system-service'
        | 'local-adopt'
        | 'local-spawn-packaged'
        | 'local-spawn-dev'
        | 'embedded'
        | null;
      selectDirectory?: (opts?: {
        title?: string;
        defaultPath?: string;
      }) => Promise<string | null>;
      /** Native open dialog filtered to .gezk knowledge catalogs. */
      selectKnowledgeArchive?: () => Promise<string | null>;
      /**
       * Mailbox OAuth (desktop shell). `mailOAuthListen` opens a loopback
       * redirect listener and returns its URI to feed into the service's
       * `/mail/oauth/start`; `mailOAuthAwait` opens the consent page in the
       * browser and resolves the captured authorization `code` + `state`.
       * `opts.port` pins the listener to a fixed port for providers that
       * match redirect URIs exactly (X, Meta) — declared by the connector
       * manifest's `clientSetup.redirectPort`; omitted, the OS picks an
       * ephemeral port. Absent outside Electron — the renderer falls back
       * to finishing the link from the project's Mail tab.
       */
      mailOAuthListen?: (opts?: {
        port?: number;
        /** Spell the address `localhost` instead of `127.0.0.1` (OpenRouter). */
        localhost?: boolean;
        /** A name for this sign-in. Starting another with the same name ends this one. */
        only?: string;
        /** How long the port stays open. Five minutes unless given. */
        waitMs?: number;
      }) => Promise<{ requestId: string; redirectUri: string }>;
      mailOAuthAwait?: (
        requestId: string,
        authUrl: string,
      ) => Promise<{ code: string; state: string } | { error: string }>;
      /** Stop waiting for that sign-in: its pending `mailOAuthAwait` resolves `{ error: 'cancelled' }`. */
      mailOAuthCancel?: (requestId: string) => Promise<{ ok: boolean }>;
      /** Start the app hidden at login (packaged desktop only; `supported: false` elsewhere). */
      startAtLogin?: {
        get(): Promise<{ supported: boolean; enabled: boolean }>;
        set(enabled: boolean): Promise<{ supported: boolean; enabled: boolean }>;
      };
      autostart?: {
        status(): Promise<{ ok: true; installed: boolean } | { ok: false; error: string }>;
        install(): Promise<{ ok: true } | { ok: false; error: string }>;
        uninstall(): Promise<{ ok: true } | { ok: false; error: string }>;
      };
      /**
       * Word / Excel / PowerPoint add-ins (Settings -> Integrations).
       * Absent outside Electron: the web UI shows status only. Each action
       * performs the per-user OS steps and returns the daemon's status.
       */
      officeHost?: {
        verify(): Promise<OfficeBridgeResult<OfficeSetupStatusResponse>>;
        enable(
          apps: Array<'word' | 'excel' | 'powerpoint'>,
        ): Promise<OfficeBridgeResult<OfficeSetupStatusResponse>>;
        repair(): Promise<OfficeBridgeResult<OfficeSetupStatusResponse>>;
        disable(): Promise<OfficeBridgeResult<OfficeSetupStatusResponse>>;
        clearCache(): Promise<{ ok: true } | { ok: false; error: string }>;
      };
      /** LibreOffice extension install via unopkg. Absent outside Electron. */
      libreoffice?: {
        verify(): Promise<OfficeBridgeResult<LibreOfficeSetupStatusResponse>>;
        enable(): Promise<OfficeBridgeResult<LibreOfficeSetupStatusResponse>>;
        disable(): Promise<OfficeBridgeResult<LibreOfficeSetupStatusResponse>>;
      };
      /**
       * Ambient display (wallpaper) surface. Absent outside Electron —
       * the web UI shows the folder path and manual instructions only.
       * The renderer never supplies paths; the main process resolves
       * everything from GEZEL_HOME.
       */
      ambient?: {
        status(): Promise<
          | {
              ok: true;
              capability: {
                supported: boolean;
                reason?: 'unsupported-platform' | 'unknown-desktop' | 'command-missing';
                desktop?: string;
                canRestore: boolean;
              };
              enabled: boolean;
              folder: string;
              lastApplied: { source: string; slot: string; mtimeMs: number } | null;
              latestImageAt: string | null;
            }
          | { ok: false; error: string }
        >;
        enable(): Promise<{ ok: true; applied: boolean } | { ok: false; error: string }>;
        disable(): Promise<
          | { ok: true; restored: boolean; reason?: 'nothing-captured' | 'restore-failed' }
          | { ok: false; error: string }
        >;
        applyNow(): Promise<{ ok: true; applied: boolean } | { ok: false; error: string }>;
        openFolder(): Promise<string>;
      };
      /**
       * macOS PKG uninstall surface. Boolean choices are intentionally the
       * entire renderer contract; paths and privileged arguments are resolved
       * by the Electron main process from the signed app bundle.
       */
      uninstall?: {
        start(selection: {
          removeMachineData: boolean;
          removeSharedData: boolean;
          removeCurrentUserData: boolean;
        }): Promise<{ ok: true } | { ok: false; error: string; canceled?: boolean }>;
        onShowRequested(callback: () => void): () => void;
      };
      /**
       * Where a content backup should be written or read from. The renderer
       * only resolves a path; the daemon streams the archive itself, so a
       * multi-gigabyte file never passes through this process.
       */
      backupFile?: {
        chooseSavePath(defaultName?: string): Promise<{ path?: string }>;
        chooseOpenPath(): Promise<{ path?: string }>;
      };
      /**
       * App update status from the Electron shell. On macOS `install` opens a
       * downloaded, signature- and notarization-verified PKG so Installer.app
       * can authenticate the user. Windows hands off its signed NSIS package.
       * Linux is notification-only and never calls `install`.
       */
      update?: {
        state(): Promise<UpdateState | null>;
        install(): Promise<{ ok: true } | { ok: false; error: string }>;
        /**
         * Relaunch into an `installed` update. Optional: the UI is served by
         * the daemon, so it can run inside an older shell that lacks it.
         */
        restart?(): Promise<{ ok: true } | { ok: false; error: string }>;
        onStateChanged(callback: (state: UpdateState) => void): void;
      };
      /**
       * Open the service's `~/.gezel/logs/` folder in the OS file
       * manager. Returns an empty string on success, an error message
       * otherwise (matches Electron's `shell.openPath` semantics).
       */
      openLogsFolder?: () => Promise<string>;
      /**
       * Open an arbitrary folder in the OS file manager. Returns an empty
       * string on success, an error message otherwise (matches Electron's
       * `shell.openPath` semantics).
       */
      openPath?: (target: string) => Promise<string>;
      /** Save a daemon-scoped References file through the native Save dialog. */
      saveReferenceCopy?: (request: {
        projectId: string;
        kind: 'artifact' | 'document' | 'workspace';
        path: string;
        /** The name the dialog offers, for a file better known by its work's title. */
        suggestedName?: string;
      }) => Promise<{ ok: true; path?: string } | { ok: false; error: string }>;
      /** Reveal a daemon-scoped References file in Finder/Explorer/the Linux file manager. */
      showReferenceInFolder?: (request: {
        projectId: string;
        kind: 'artifact' | 'document' | 'workspace';
        path: string;
      }) => Promise<{ ok: true } | { ok: false; error: string }>;
      onNavigate?: (callback: (view: string) => void) => void;
      /** Stream an installed local model into a user-selected `.gezmodel` file. */
      exportModelBundle?: (
        engine: GezmodelEngine,
        id: string,
        exportId: string,
      ) => Promise<
        | { ok: true; canceled: true }
        | {
            ok: true;
            canceled?: false;
            path: string;
            bytesWritten: number;
            verified: boolean;
          }
        | { ok: false; error: string }
      >;
      /** Stop an active native export and remove its unpublished partial file. */
      cancelModelBundleExport?: (
        exportId: string,
      ) => Promise<{ ok: true } | { ok: false; error: string }>;
      /**
       * End the read-back checksum pass early and keep the written file. Unlike
       * cancelling, the export still publishes — verification moves to import.
       */
      skipModelBundleExportVerification?: (
        exportId: string,
      ) => Promise<{ ok: true } | { ok: false; error: string }>;
      onModelBundleExportProgress?: (
        callback: (progress: ModelBundleExportProgress) => void,
      ) => () => void;
      /**
       * Scan an OS-opened bundle identified by an opaque main-process request
       * id. The renderer never receives an arbitrary local filesystem path.
       */
      scanOpenedModelBundle?: (
        requestId: string,
        scanId: string,
      ) => Promise<
        | { ok: true; review: GezmodelImportReview }
        | { ok: true; canceled: true }
        | { ok: false; error: string }
      >;
      cancelModelBundleImport?: (
        scanId: string,
      ) => Promise<{ ok: true } | { ok: false; error: string }>;
      onModelBundleImportProgress?: (
        callback: (progress: ModelBundleImportProgress) => void,
      ) => () => void;
      /** Receive `.gezmodel` double-click/open-file handoffs from the OS. */
      onOpenModelBundle?: (
        callback: (request: { requestId: string; filename: string }) => void,
      ) => void;
      /**
       * Receive `gezel://` links opened from a browser (docs/deep-links.md).
       * Main parses and validates them; the latest one waits here until a
       * subscriber arrives.
       */
      onDeepLink?: (callback: (link: GezelDeepLink) => void) => () => void;
      /**
       * Restart the gezel service. Used by Settings → Folders after a
       * successful externalization move. The supervisor handles
       * embedded vs. spawned modes; the BrowserWindow auto-reloads
       * when the service comes back up.
       */
      restartService?: (reason?: string) => Promise<{ ok: true } | { ok: false; error: string }>;
      /**
       * Push the latest config to the Electron main process so the system
       * tray's engagement-mode radio stays in sync and the tray is
       * created/destroyed when `showSystemTray` flips. No-op outside the
       * desktop shell.
       */
      syncConfig?: (cfg: {
        aiEngagementMode?: 'proactive' | 'scheduled' | 'reactive' | 'off';
        showSystemTray?: boolean;
        quitOnClose?: boolean;
        securityPolicy?: SecurityPolicy;
        ambientDisplay?: { applyWallpaper?: boolean };
      }) => void;
      /**
       * Hand the app's theme preference to Chromium itself, so
       * `prefers-color-scheme` answers with the user's gezel choice rather
       * than the operating system's.
       *
       * This is the only channel that reaches inside the sandboxed preview
       * iframe. Project-type pages are a separate, null-origin document, so
       * neither our CSS variables nor a `color-scheme` on the frame element
       * reach them (both measured); the browser-level preference does. No-op
       * outside the desktop shell.
       */
      setNativeTheme?: (pref: 'system' | 'light' | 'dark') => void;
      /** Keep a window closed to the tray from being released while `held`. */
      setWindowReleaseHold?: (name: string, held: boolean) => void;
      /**
       * Register a callback fired when the engagement mode is changed from
       * the tray menu, so the in-app UI can reflect it. Mirrors
       * `onNavigate`.
       */
      onEngagementModeChanged?: (
        callback: (mode: 'proactive' | 'scheduled' | 'reactive' | 'off') => void,
      ) => void;
      /**
       * A host whose own notifications the UI drives (the phone): the app
       * runs its earned-notification policy here and hands the results to
       * the OS. Electron leaves this out — its main process owns them.
       */
      earnedNotifications?: {
        notify(opts: { title: string; body: string; view: string }): Promise<void>;
        /** Replace every scheduled reminder with these. */
        scheduleReminders(
          reminders: ReadonlyArray<{ id: number; at: string; title: string; body: string }>,
        ): Promise<void>;
        /** The person is back: clear what the notification tray still shows. */
        clearDelivered(): Promise<void>;
        /** Ask the OS for permission, if it has not been asked; only while in the app. */
        requestPermission(): Promise<void>;
      };
      /**
       * Screenshot a region of the renderer page (CSS/DIP pixels, matching
       * `getBoundingClientRect`) as a PNG data URL. The output pane uses
       * this to capture its sandboxed preview iframe — the iframe runs
       * null-origin so the renderer can't rasterize it directly, but it's
       * composited into the page, so a region capture grabs its pixels.
       * Omit `rect` to capture the whole page. No-op outside the desktop
       * shell (undefined).
       */
      capturePageRegion?: (rect?: {
        x: number;
        y: number;
        width: number;
        height: number;
      }) => Promise<{ ok: true; dataUrl: string } | { ok: false; error: string }>;
      /**
       * Optional `fetch` impl injected by an embedding host. Used by the
       * VS Code extension's chat webview to route every daemon call
       * through a postMessage RPC bridge — the webview can't accept the
       * daemon's per-launch self-signed cert directly, but the
       * extension host owns a TLS-trusting undici fetch and proxies on
       * the webview's behalf. Absent for the desktop SPA, which uses
       * the browser's native fetch.
       */
      fetch?: typeof fetch;
      /**
       * Pre-selected project for embedded surfaces (VS Code webview).
       * The desktop SPA derives this from its own navigation; embedded
       * hosts pass it explicitly via the boot contract so the chat
       * panel can mount on the right project without an extra hop.
       */
      projectId?: string;
      /** Pre-selected gezel for embedded surfaces. See `projectId`. */
      gezelId?: string;
      /**
       * Ask an embedding editor to open a workspace-relative file. VS Code
       * supplies this through its webview bridge; standalone/Electron builds
       * omit it and keep using Gezel's in-app file viewer.
       */
      openWorkspaceFile?: (path: string, line?: number) => void;
    };
  }
}

function resolveToken(): string {
  const injected = window.__GEZEL__?.token;
  if (injected) return injected;
  const fromQuery = new URLSearchParams(window.location.search).get('token');
  if (fromQuery) {
    // One-time token URL — `gezel start --web` prints
    // `http://127.0.0.1:<port>/?token=…`. Persist it so reloads and
    // client-side navigation stay authed (localStorage is origin-scoped,
    // so this survives across launches only when the daemon claimed the
    // same port — guaranteed only on installs without a machine service),
    // then scrub it from the URL so the secret doesn't linger in the
    // address bar / browser history.
    try {
      window.localStorage.setItem('gezel:token', fromQuery);
    } catch {
      /* private mode / storage disabled — fall through to in-memory use */
    }
    scrubTokenFromUrl();
    return fromQuery;
  }
  const fromStorage = window.localStorage.getItem('gezel:token');
  if (fromStorage) return fromStorage;
  return '';
}

function scrubTokenFromUrl(): void {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('token')) return;
    url.searchParams.delete('token');
    window.history.replaceState(window.history.state, '', url.toString());
  } catch {
    /* replaceState unavailable (non-browser/test env) — best-effort */
  }
}

function resolveBaseUrl(): string {
  return window.__GEZEL__?.baseUrl ?? window.location.origin;
}

const injectedFetch = window.__GEZEL__?.fetch;
const baseFetch: typeof fetch = injectedFetch ?? ((input, init) => globalThis.fetch(input, init));
const appSurface = readAppSurface(window.location.search);

/**
 * An account session (ADR 0029) can end while the page is open: signed out
 * from another browser, its password changed, or simply expired. Tell the
 * sign-in gate so the person sees "Sign in again" instead of a wall of
 * failed requests.
 */
function watchSignedOut(inner: typeof fetch): typeof fetch {
  return async (input, init) => {
    const res = await inner(input, init);
    if (res.status === 401) {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      let token: string | null = null;
      try {
        token = window.localStorage.getItem(TOKEN_STORAGE_KEY);
      } catch {
        token = null;
      }
      if (isSignedOutResponse(res.status, url, token)) {
        window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
      }
    }
    return res;
  };
}

export const api = new GezelClient({
  baseUrl: resolveBaseUrl(),
  token: resolveToken(),
  fetch: withReadInvalidation(
    instrumentFetch(watchSignedOut(appSurface ? withAppSurface(baseFetch, appSurface) : baseFetch)),
  ),
});
installApiReads(api);
watchProductChangeEvents();

if (window.__GEZEL__?.capabilities?.perfReports !== false) {
  setPerfReportSink((report) => {
    api.reportClientPerf(report).catch(() => {
      /* an older daemon without the endpoint — timing is best-effort */
    });
  });
}
