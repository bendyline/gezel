import {
  type ChatModelManifest,
  isImportedChatModel,
  llamaCppBackendExclusion,
  resolveDistributionProfile,
} from '@bendyline/gezel';
import type { AppModel } from '@bendyline/gezel/app-models';
import { resolveOnDeviceProvider } from '@bendyline/gezel/native';
import { isEnginePinned } from '../../engines/native-manifest.js';
import { currentLlamaCppBackend } from '../../providers/llama-cpp/backend-health.js';

export type CatalogBackend = 'llama-cpp' | 'mlx' | 'ds4';

/** One engine's weights for a catalog model, and whether they run here. */
export interface CatalogBuild {
  engine: CatalogBackend;
  source: { approxSizeBytes: number; residentBytes?: number; quantization?: string };
  /** Why this computer, or this app, cannot run it. Null when it can. */
  unusable: string | null;
}

/** The parts of this computer that decide which engines run. Passed in by tests. */
export interface BuildHost {
  platform: NodeJS.Platform;
  arch: string;
  /** A store build gets no Python runtime and downloads no engines. */
  store: boolean;
  llamaBackend: string | undefined;
  hasDs4: boolean;
  canDownloadEngines: boolean;
}

export function thisBuildHost(): BuildHost {
  const store = resolveDistributionProfile().pythonProvisioning === 'frozen-only';
  return {
    platform: process.platform,
    arch: process.arch,
    store,
    llamaBackend: currentLlamaCppBackend(),
    // Stamped by `discoverNativeBinaries` only where a build for this host is on disk.
    hasDs4: Boolean(process.env.GEZEL_DS4_SERVER_BIN),
    canDownloadEngines: !store && isEnginePinned(),
  };
}

const isAppleSilicon = ({ platform, arch }: BuildHost) => platform === 'darwin' && arch === 'arm64';

function mlxProblem(host: BuildHost, disabled: string | undefined): string | null {
  if (!isAppleSilicon(host)) return 'MLX needs a Mac with Apple silicon.';
  if (host.store) return 'This app comes without the MLX runtime.';
  return disabled ?? null;
}

function ds4Problem(host: BuildHost): string | null {
  if (host.hasDs4) return null;
  // Linux has a CUDA build only.
  const runsHere =
    isAppleSilicon(host) || (host.platform === 'linux' && host.llamaBackend === 'cuda');
  if (!runsHere) return 'DS4 needs a Mac with Apple silicon, or Linux with an NVIDIA card.';
  return host.canDownloadEngines ? null : 'This app comes without the DS4 engine.';
}

/** Every engine the catalog has weights for, whether or not it runs here. */
export function catalogBuilds(
  manifest: ChatModelManifest,
  host: BuildHost = thisBuildHost(),
): CatalogBuild[] {
  const { llamaCpp, mlx, ds4 } = manifest;
  return [
    ...(llamaCpp
      ? [
          {
            engine: 'llama-cpp' as const,
            source: llamaCpp,
            unusable: llamaCppBackendExclusion(llamaCpp, host.llamaBackend) || null,
          },
        ]
      : []),
    ...(mlx
      ? [{ engine: 'mlx' as const, source: mlx, unusable: mlxProblem(host, mlx.disabledReason) }]
      : []),
    ...(ds4 ? [{ engine: 'ds4' as const, source: ds4, unusable: ds4Problem(host) }] : []),
  ];
}

/**
 * The build a person gets who does not choose one: MLX on Apple silicon,
 * llama.cpp elsewhere, whichever of them the model has. ds4 comes last, and
 * only where its engine is on disk, because it has no portable fallback.
 */
export function defaultBuild(
  builds: readonly CatalogBuild[],
  host: BuildHost = thisBuildHost(),
): CatalogBuild | null {
  const usable = (engine: CatalogBackend) =>
    builds.find((build) => build.engine === engine && build.unusable === null);
  const llamaCpp = usable('llama-cpp');
  const mlx = usable('mlx');
  const preferred = resolveOnDeviceProvider(host.platform, host.arch) === 'mlx' ? mlx : llamaCpp;
  return preferred ?? llamaCpp ?? mlx ?? (host.hasDs4 ? usable('ds4') : undefined) ?? null;
}

/**
 * The same for each quantization of one model. The upstream page names a
 * model, except that some pages cover several sizes.
 */
export function modelGroup(manifest: ChatModelManifest): string {
  if (!manifest.upstream) return manifest.id;
  const { pathname } = new URL(manifest.upstream);
  return `${pathname.slice(1)}@${manifest.parameterSize ?? ''}`.toLowerCase().slice(0, 512);
}

const HUGGING_FACE = 'https://huggingface.co/';

/**
 * Where to read a model's license on Hugging Face: the license itself where
 * the catalog names it there, else the model's own page, else the page of its
 * weights. A model page names its license at the top.
 */
export function licensePage(manifest: ChatModelManifest): string | undefined {
  const repos = [manifest.llamaCpp, manifest.mlx, manifest.ds4].flatMap(
    (source) => source?.huggingfaceRepo ?? [],
  );
  return [manifest.licenseUrl, manifest.upstream, ...repos.map((repo) => HUGGING_FACE + repo)].find(
    (page) => page?.startsWith(HUGGING_FACE) && page.length <= 2048,
  );
}

/** What the catalog knows of a model, wherever its entry comes from. */
export function catalogFacts(
  manifest: ChatModelManifest,
): Pick<AppModel, 'group' | 'license' | 'license_url' | 'maker' | 'source'> {
  const license = manifest.licenseShortName ?? manifest.license;
  const licenseUrl = licensePage(manifest);
  const isImported = isImportedChatModel(manifest);
  // An imported model's maintainer is whoever published the files, or this computer.
  const maker = isImported ? undefined : (manifest.maker?.name ?? manifest.maintainer?.name);
  return {
    source: isImported ? 'file' : 'catalog',
    group: modelGroup(manifest),
    ...(license ? { license } : {}),
    ...(licenseUrl ? { license_url: licenseUrl } : {}),
    ...(maker ? { maker: maker.slice(0, 128) } : {}),
  };
}
