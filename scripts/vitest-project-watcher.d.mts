export function noProjectFileWatcher(): {
  name: string;
  configResolved(config: { server: { watch?: unknown } }): void;
};
