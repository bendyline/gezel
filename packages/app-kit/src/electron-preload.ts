/**
 * `@bendyline/gezel-app-kit/electron-preload` — the {@link AiHost} a page
 * reaches, over Electron IPC to the host in the main process.
 *
 * ```ts
 * import { contextBridge, ipcRenderer } from 'electron';
 * import { createAiHostBridge } from '@bendyline/gezel-app-kit/electron-preload';
 *
 * contextBridge.exposeInMainWorld('sentinelAi', createAiHostBridge({ ipcRenderer, appName: 'Sentinel' }));
 * ```
 *
 * Works in a sandboxed preload: it imports only the port's parsers.
 */
export type { AiHost } from './port/types.js';
export { DEFAULT_CHANNEL_PREFIX } from './electron/channels.js';
export { createAiHostBridge } from './electron/preload.js';
export type { AiHostBridgeOptions, IpcRendererLike } from './electron/preload.js';
