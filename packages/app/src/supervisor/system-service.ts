/**
 * Compatibility barrel for the supervisor. The shared implementation lives
 * in the Node client package so Electron and the CLI use exactly the same
 * platform paths, TLS metadata, and runtime-file parsing.
 */
export {
  readSystemServiceRuntime,
  systemServiceHome,
} from '@bendyline/gezel-client/node';
export type { SystemServiceRuntime } from '@bendyline/gezel-client/node';
