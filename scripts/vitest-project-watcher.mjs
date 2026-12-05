/**
 * Gives a Vitest project's Vite server no file watcher. Add it to each entry of
 * `test.projects`, never to the root config: the root server's watcher is what
 * `vitest --watch` reruns from, and Vitest already removes it in run mode.
 *
 * Vitest closes every project server's watcher at startup and asks for none
 * (`server.watch: null`), but Vite's config merge drops a null, so each project
 * still gets a chokidar watcher. Closing it does not stick: chokidar's `add()`
 * reopens a closed watcher, and Vite adds every module it transforms from
 * outside the package root (the workspace packages' `dist/`, `packages/mobile`
 * sources). A full run therefore held an inotify watch per such file per
 * project, and on 2026-12-04 the UI suite died at startup with ENOSPC while
 * another app held nearly all of the account's 65,536 watches.
 */
export function noProjectFileWatcher() {
  return {
    name: 'gezel-no-project-file-watcher',
    configResolved(config) {
      config.server.watch = null;
    },
  };
}
