import { PortableProductService, PortableStore } from '@bendyline/gezel/runtime';
import { Capacitor, SystemBarType, SystemBars, SystemBarsStyle } from '@capacitor/core';
import { version } from '../../core/package.json';
import { ProductModelSettings } from './ProductModelSettings.js';
import { createBrowserHost } from './browser-host.js';
import { createMobileCompute } from './compute.js';
import { createOfflineHtmlPreview } from './html-preview.js';
import { createNativeHost, isNativeHost } from './native.js';
import { createNativeNotifications } from './notifications.js';
import { createNativeRemoteHost, nativeRemote } from './remote.js';
import { createPreviewModuleCompiler } from './script-compiler.js';
import { createMobileScripts } from './scripts.js';
// The native host is always compact, so its stylesheet belongs in the first
// paint rather than arriving a moment later over the desktop layout.
import '../../ui/src/components/ResponsiveAppShell.mobile.css';
import './product-host.css';

// The bundled catalog is the largest part of the entry. Loaded beside the
// host and store setup instead of inside the entry, it no longer holds up the
// first script from parsing.
const contentLoad = import('virtual:gezel-portable-content').then((module) => module.default);
// The libraries this build carries for previews, by name only; their files
// load with the first preview that uses one.
const pageLibraryLinesLoad = import('virtual:gezel-page-library-lines').then(
  (module) => module.default,
);

// WKWebView exposes iOS Dynamic Type through a system font. Observe its
// measured size so a Settings change also reaches an already-open window.
// The root scales spacing as well as copy, so constrain it in the shell CSS.
function followReadingSize() {
  if (Capacitor.getPlatform() !== 'ios' || !CSS.supports('font', '-apple-system-body')) return;
  const sample = document.createElement('span');
  sample.setAttribute('aria-hidden', 'true');
  sample.style.cssText =
    'position:fixed;visibility:hidden;pointer-events:none;font:-apple-system-body;width:1em;height:1em';
  document.body.append(sample);
  const update = () => {
    const size = Number.parseFloat(getComputedStyle(sample).fontSize);
    if (!Number.isFinite(size)) return;
    const root = document.documentElement;
    const scaled = (size * 19) / 17;
    root.style.setProperty('--ios-reading-size', `${scaled}px`);
    root.toggleAttribute('data-large-reading-size', scaled >= 24);
  };
  new ResizeObserver(update).observe(sample);
  update();
}

async function boot() {
  followReadingSize();
  const host = isNativeHost() ? createNativeHost() : createBrowserHost();
  const token = crypto.randomUUID();
  const store = new PortableStore({ files: host.files, version });
  let documentHost: Promise<import('@bendyline/gezel/runtime').PortableDocumentTools> | undefined;
  const documents = () => {
    documentHost ??= import('./document-tools.js').then(({ createDocumentTools }) =>
      createDocumentTools(store),
    );
    return documentHost;
  };
  const htmlPreview = Boolean(
    host.native &&
      host.publishHtmlPreview &&
      (await host.previewAvailability?.().catch(() => false)),
  );
  const service = new PortableProductService(store, host.inference, token, {
    documents: { run: (...args) => documents().then((host) => host.run(...args)) },
    compute: createMobileCompute(),
    htmlPreview,
    pageLibraries: await pageLibraryLinesLoad.catch(() => []),
    speech: host.speech,
    vision: host.vision,
    // Conversations are read into memory by the Scribe once the engine is quiet.
    memoryExtraction: true,
    projectTypes: async () => (await import('virtual:gezel-portable-project-types')).default,
    // Another device's models, over native HTTPS; a build without the
    // plugin simply has none to offer.
    ...(host.native && Capacitor.isPluginAvailable('GezelRemote')
      ? { remote: createNativeRemoteHost(nativeRemote) }
      : {}),
  });
  service.setScripts(createMobileScripts(store));
  const content = await contentLoad;
  service.setContent(content);
  service.setNetworkCancellation(async () => {
    await host.cancelModelSourceResolution();
    for (const download of await host.listModelDownloads())
      if (['queued', 'downloading', 'verifying'].includes(download.state))
        await host.cancelModelDownload(download.id);
  });
  await service.initialize();

  // api.ts reads this synchronously on import. Install the host before loading
  // the same entry point Electron uses, including its styles/editor workers.
  window.__GEZEL__ = {
    token,
    baseUrl: 'https://gezel.local',
    fetch: service.fetch,
    platform: host.native ? 'mobile' : 'browser',
    capabilities: service.capabilities,
    saveExportedFile: host.saveExportedFile,
    earnedNotifications: host.native ? createNativeNotifications() : undefined,
    createHtmlPreview:
      htmlPreview && host.publishHtmlPreview
        ? createOfflineHtmlPreview(
            service.fetch,
            token,
            host.publishHtmlPreview,
            createPreviewModuleCompiler,
          )
        : undefined,
    renderModelSettings: (options) => (
      <ProductModelSettings
        host={host}
        service={service}
        models={content.models}
        setup={options?.setup}
      />
    ),
  };
  await import('../../ui/src/main.js');
  // The status bar sits on the title bar's sage band (product-host.css), so
  // its icons stay light in either theme. Only the status bar: the gesture
  // bar sits on the page ground and keeps the system's choice.
  if (host.native)
    void SystemBars.setStyle({ style: SystemBarsStyle.Dark, bar: SystemBarType.StatusBar }).catch(
      () => {},
    );
  const viewport = window.visualViewport;
  let viewportWidth = window.innerWidth;
  let expandedHeight = window.innerHeight;
  let observedBody: HTMLElement | null = null;
  function revealCaret() {
    const body = observedBody;
    const field = document.activeElement;
    if (!body || !body.contains(field) || !(field instanceof HTMLElement)) return;
    const selection = window.getSelection();
    const range =
      selection?.rangeCount && field.contains(selection.focusNode)
        ? selection.getRangeAt(0).cloneRange()
        : null;
    range?.collapse(false);
    const caret = range?.getBoundingClientRect();
    const target = caret?.height ? caret : field.getBoundingClientRect();
    const bounds = body.getBoundingClientRect();
    if (target.bottom > bounds.bottom) body.scrollTop += target.bottom - bounds.bottom;
    else if (target.top < bounds.top) body.scrollTop += target.top - bounds.top;
  }
  // The app frame and the editor finish resizing on different frames in WKWebView
  // and Chromium. Follow the actual draft area through the keyboard animation.
  const draftResize = new ResizeObserver(revealCaret);
  const resize = () => {
    if (!viewport || viewport.scale !== 1) return;
    const root = document.documentElement;
    if (viewportWidth !== window.innerWidth) {
      viewportWidth = window.innerWidth;
      expandedHeight = window.innerHeight;
    } else expandedHeight = Math.max(expandedHeight, window.innerHeight);
    root.style.setProperty('--app-viewport-height', `${viewport.height}px`);
    root.style.setProperty('--app-viewport-top', `${viewport.offsetTop}px`);
    // WKWebView keeps a layout-sized viewport behind the keyboard. Android's
    // native host resizes it and supplies a zero bottom inset itself.
    const field = document.activeElement;
    const editing = field?.matches('input, textarea, [contenteditable="true"]');
    root.dataset.keyboard =
      root.clientHeight - viewport.height > 120 ||
      (editing && expandedHeight - viewport.height > 120)
        ? 'open'
        : 'closed';
    const body =
      root.dataset.keyboard === 'open' && editing
        ? (field?.closest<HTMLElement>('.chat-composer-body') ?? null)
        : null;
    if (body !== observedBody) {
      draftResize.disconnect();
      observedBody = body;
      if (body) draftResize.observe(body);
    }
    if (body) window.requestAnimationFrame(revealCaret);
  };
  viewport?.addEventListener('resize', resize);
  viewport?.addEventListener('scroll', resize);
  window.addEventListener('resize', resize);
  resize();
  window.addEventListener('pagehide', () => {
    void service.suspend().catch(() => {});
  });
  window.addEventListener('pageshow', () => service.resume());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void service.suspend().catch(() => {});
    else service.resume();
  });
}
void boot().catch((error) => {
  const root = document.getElementById('root');
  if (!root) return;
  const message = document.createElement('p');
  message.setAttribute('role', 'alert');
  message.textContent = `Gezel could not open your saved work: ${error instanceof Error ? error.message : String(error)}. Close and reopen the app to try again.`;
  root.replaceChildren(message);
});
