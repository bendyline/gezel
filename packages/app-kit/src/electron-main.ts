/**
 * `@bendyline/gezel-app-kit/electron-main` — serve an {@link AiHost} to the
 * app's renderers over Electron IPC.
 *
 * ```ts
 * import { BrowserWindow, ipcMain } from 'electron';
 * import { registerAiHostIpc } from '@bendyline/gezel-app-kit/electron-main';
 *
 * registerAiHostIpc({
 *   host: ai,
 *   ipcMain,
 *   isTrustedSender: (event) => event.senderFrame?.url.startsWith('app://main/') === true,
 *   renderers: () => BrowserWindow.getAllWindows().map((window) => window.webContents),
 * });
 * ```
 */
export type { AiHost } from './port/types.js';
export { DEFAULT_CHANNEL_PREFIX, aiChannels } from './electron/channels.js';
export { registerAiHostIpc } from './electron/main.js';
export type {
  AiHostIpc,
  AiHostIpcOptions,
  IpcMainEventLike,
  IpcMainLike,
  WebContentsLike,
} from './electron/main.js';
