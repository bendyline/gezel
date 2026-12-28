/**
 * Public surface of the MLX provider package. Other parts of the
 * service import from this barrel rather than reaching into sub-files;
 * the layout (`provider.ts`, `models.ts`, `config-parser.ts`,
 * `stdout-parser.ts`) is internal.
 */

export {
  MlxModelManager,
  type MlxInstallEvent,
  type InstalledMlxModel,
} from './models.js';
export { mlxVenvSpec } from './venv.js';
