export {
  type FolderScope,
  defaultRootForScope,
  sourceRootForScope,
} from './scope.js';
export { summarizeBackups } from './backups.js';
export { planMove } from './plan.js';
export type { MoveJob } from './job-manager.js';
export { runMove } from './move-worker.js';
