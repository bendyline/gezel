/**
 * Public surface of the native-engine discovery module.
 *
 * Lives in core (not service) because the Electron supervisor must
 * static-import the probe from `app.asar/dist/main.js` before the
 * service starts. Importing from `@bendyline/gezel-service` would
 * force electron-builder to copy the service's ~100 transitive deps
 * into app.asar, conflicting with the canonical service-bundle tree
 * under app.asar.unpacked (the same kind of failure docs/engineering/hosting-and-runtime.md flags
 * for the embedded path). The probe uses only Node built-ins, so core
 * is a clean home for it.
 *
 * Two consumers share the surface:
 *   1. The service — calls `discoverNativeBinaries` from `startService`
 *      so system-service launches (Windows GezelService NSSM-wrapped
 *      daemon, macOS LaunchDaemon, Linux systemd unit) can find the
 *      bundled engines they never got in their env.
 *   2. The Electron supervisor — calls `detectLlamaBackend` directly
 *      and resolves the binary itself via its own
 *      `packages/app/src/supervisor/native-bin.ts` helper (which
 *      knows about `app.asar.unpacked/native-bin/` via `import.meta.url`).
 */

export type {
  DetectInput,
  DetectResult,
  GpuVendorHint,
  LlamaBackend,
  ResolvedLlamaBinary,
} from './llama-backend.js';
export { detectLlamaBackend, resolveAvailableLlamaBinary } from './llama-backend.js';
export type {
  LlamaQuarantineEntry,
  LlamaQuarantineStrike,
  QuarantineIo,
} from './llama-quarantine.js';
export {
  LLAMA_QUARANTINE_STRIKES,
  binaryFingerprint,
  clearLlamaQuarantine,
  clearLlamaStartupStrikes,
  isBinaryQuarantined,
  llamaQuarantinePath,
  llamaVariantBinaryPath,
  readLlamaQuarantine,
  readLlamaQuarantineStrikes,
  recordLlamaQuarantine,
  recordLlamaStartupCrash,
  resolveLlamaFallbackBinary,
  resolveLlamaVariantBinary,
} from './llama-quarantine.js';
export type { EngineExit, StartupCrashVerdict, UnrunnableBuild } from './unrunnable-build.js';
export { formatExitCode, unrunnableBuildExit } from './unrunnable-build.js';
export type {
  DllCheck,
  DllFiles,
  DllLoadFailure,
  DllLoadFailureKind,
  MissingDll,
  PeArch,
} from './missing-dll.js';
export {
  WINDOWS_DLL_LOAD_STATUSES,
  checkEngineDlls,
  diagnoseDllLoadFailure,
  explainDllLoadFailure,
  missingMachineRuntime,
  vcRedistributableUrl,
  windowsPathDirs,
} from './missing-dll.js';
export type {
  RocmBlocker,
  RocmBlockerKind,
  RocmCheck,
  RocmDevice,
  RocmProbeIo,
} from './rocm-devices.js';
export {
  LLAMA_ROCM_BLOCKER_ENV,
  ROCM_GFX_TARGETS,
  ROCM_KPACK_DIR,
  checkRocmBuild,
  checkRocmBuildAsync,
  gfxFromTargetVersion,
  linuxKfdGfxTargets,
  parseRocmDeviceLog,
  publishRocmCheck,
  readRocmBlocker,
  rocmBuildTargets,
  rocmCheckFromDevices,
  rocmDeviceCachePath,
  rocmEngineEnv,
  rocmKpackFiles,
  rocmLaunchEnv,
  rocmWorthDownloading,
} from './rocm-devices.js';
export type { LlamaBuildCheck } from './llama-build-check.js';
export {
  LLAMA_CUDA_BLOCKER_ENV,
  createLlamaBuildCheck,
  publishLlamaCudaBlocker,
  readLlamaCudaBlocker,
} from './llama-build-check.js';
export type {
  NvidiaCudaBlocker,
  NvidiaCudaBlockerKind,
  NvidiaDriverIo,
} from './nvidia-driver.js';
export {
  compareDriverVersions,
  linuxCudaBuildBlocker,
  minimumNvidiaDriverForCuda,
  nvidiaCudaBlocker,
  nvidiaLibraryVersion,
  parseNvidiaModuleVersion,
} from './nvidia-driver.js';
export type {
  DiscoverInput,
  DiscoverResult,
  NativeBinaryName,
} from './discover.js';
export {
  discoverNativeBinaries,
  isCudaArchivePath,
  resolveNativeBinaryUnder,
  cudaArchiveCarries,
  warmRocmDeviceCheck,
} from './discover.js';
export {
  windowsDetachedSpawnOptions,
  windowsHeadlessSpawnOptions,
} from './console-detach.js';
export { DISABLE_DEBUG_SIGNAL_FLAG, debugSignalLockArgs } from './debug-signal.js';
export {
  isInheritedEngineSetting,
  nativeEngineEnv,
  withoutInheritedEngineSettings,
} from './engine-env.js';
export type { FileFingerprint } from './file-fingerprint.js';
export { fileFingerprint, sameFileFingerprint } from './file-fingerprint.js';
export type { LockIdentity } from './lock-identity.js';
export {
  LOCK_HEARTBEAT_INTERVAL_MS,
  LOCK_STALE_AFTER_MS,
  currentLockIdentity,
  foreignHolderMessage,
  parseLockFile,
  procStartTicks,
  sharesPidNamespace,
} from './lock-identity.js';
export { LLAMA_ENGINE_VERSION } from './llama-engine-version.js';
export { ORT_DISABLE_TELEMETRY_ENV, disableOnnxRuntimeTelemetry } from './onnx-telemetry.js';
export { resolvePlatformKey } from './platform-key.js';
export {
  SUPPORTED_ON_DEVICE_PLATFORMS,
  isSupportedOnDevicePlatform,
  resolveOnDeviceProvider,
} from './on-device-platform.js';
export type { OnDeviceProvider } from './on-device-platform.js';
export type {
  CommandResult,
  DeviceHealthCommandRunner,
  DeviceHealthDecision,
  DeviceHealthGateOptions,
  DeviceHealthProbe,
  DeviceHealthReading,
  DeviceHealthSample,
  DeviceHealthState,
  DeviceHealthStatusSnapshot,
  DeviceSafetyMode,
  DeviceSafetyPolicyInput,
  DeviceTelemetryFailurePolicy,
  DeviceGpuAdapter,
  DeviceSystemFacts,
  DeviceVendor,
  ResolvedDeviceSafetyPolicy,
  SystemDeviceHealthProbeOptions,
} from './device-health.js';
export {
  createSystemDeviceHealthProbe,
  DEFAULT_DEVICE_SAFETY_POLICY,
  DEVICE_HARD_TEMPERATURE_C,
  DeviceHealthGate,
  evaluateDeviceHealth,
  parseAmdSmiJson,
  parseDeviceSystemFactsJson,
  parseNvidiaSmiCsv,
  readDeviceSystemFacts,
  resolveDeviceSafetyPolicy,
} from './device-health.js';
export type { FindGpuPanicOptions, GpuPanicRecord } from './gpu-panic.js';
export { findRecentGpuPanics, GPU_PANIC_RE } from './gpu-panic.js';
export type { DuckdbPlatformKey } from './duckdb-pin.js';
export {
  DUCKDB_APPLE_TEAM_ID,
  DUCKDB_ARCHIVE_SHA256,
  DUCKDB_ASSET,
  DUCKDB_BINARY_SHA256,
  DUCKDB_COMMIT,
  DUCKDB_LICENSE_SHA256,
  DUCKDB_VERSION,
  DUCKDB_WINDOWS_PUBLISHER,
  duckdbAssetUrl,
  duckdbBinaryName,
  duckdbInstallDir,
  duckdbInstalledBinary,
  duckdbPlatformKey,
} from './duckdb-pin.js';
export type { MxcArch, MxcVerifiedSentinel } from './mxc-pin.js';
export {
  MXC_EXECUTOR_NAME,
  MXC_EXECUTOR_SHA256,
  MXC_LICENSE_SHA256,
  MXC_NPM_PACKAGE,
  MXC_TARBALL_INTEGRITY,
  MXC_TARBALL_LICENSE_ENTRY,
  MXC_TARBALL_SHA256,
  MXC_TARBALL_URL,
  MXC_VERIFIED_SENTINEL,
  MXC_VERSION,
  MXC_WINDOWS_PUBLISHER,
  mxcArch,
  mxcInstallDir,
  mxcInstalledExecutor,
  mxcTarballEntry,
  readVerifiedMxcExecutor,
} from './mxc-pin.js';
