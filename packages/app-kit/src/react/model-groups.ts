import type { AiLibraryBuild, AiLibraryFit, AiLibraryModel } from '../port/library.js';

/** One download of a model: an engine and a quantization. */
export interface ModelVersion {
  readonly id: string;
  readonly engine: string | null;
  readonly quantization: string | null;
  readonly bytes: number | null;
  readonly fit: AiLibraryFit | null;
  /** Why it cannot be added. Null when it can. */
  readonly problem: string | null;
  /** Set once it is in the list itself, so here, on its way or offered. */
  readonly model: AiLibraryModel | null;
}

export interface ModelGroup {
  readonly id: string;
  readonly name: string;
  /** Those that cannot be added come last. */
  readonly versions: readonly ModelVersion[];
  readonly recommended: boolean;
  /** What to say about the model itself comes from here. */
  readonly lead: AiLibraryModel;
}

/** A quantization at the end of a name, alone in its parentheses or after other facts. */
const QUANTIZATION = /(?:,\s*|\s*\()(?:I?Q\d[\w/]*|FP\d+|\d-bit|NVFP4|MXFP4)\)$/i;

/** "Qwen 3.5 (4B, Q4)" without what only says how it was made smaller. */
export function plainName(label: string): string {
  return label.replace(QUANTIZATION, (end) => (end.startsWith(',') ? ')' : ''));
}

/** What the names of one model's downloads have in common. */
export function groupName(labels: readonly string[]): string {
  const [first = '', ...others] = labels;
  if (others.every((label) => label === first)) return plainName(first);
  let shared = first.length;
  for (const label of others) {
    let same = 0;
    while (same < shared && label[same] === first[same]) same += 1;
    shared = same;
  }
  const common = first.slice(0, shared);
  const end = Math.max(common.lastIndexOf(','), common.lastIndexOf('('));
  if (end <= 0) return first;
  const name = common.slice(0, end).trimEnd();
  return common[end] === ',' ? `${name})` : name;
}

function versionOf(
  build: AiLibraryBuild,
  models: ReadonlyMap<string, AiLibraryModel>,
): ModelVersion {
  return {
    id: build.id,
    engine: build.engine,
    quantization: build.quantization,
    bytes: build.downloadBytes,
    fit: build.fit,
    problem: build.usable ? null : (build.problem ?? ''),
    model: models.get(build.id) ?? null,
  };
}

const isTooBig = ({ fit }: { fit: AiLibraryFit | null }) => fit?.tier === 'too-big';

/** Catalog models with their downloads together, best match first as the list has them. */
export function groupModels(models: readonly AiLibraryModel[]): ModelGroup[] {
  const byId = new Map(models.map((model) => [model.id, model]));
  const groups = new Map<string, AiLibraryModel[]>();
  for (const model of models) {
    if (model.source !== 'catalog') continue;
    groups.set(model.group, [...(groups.get(model.group) ?? []), model]);
  }
  return [...groups].map(([id, members]) => {
    const versions = new Map<string, ModelVersion>();
    for (const member of members) {
      // The members first: each is on the engine that this computer runs best.
      const own = member.builds.find((build) => build.id === member.id);
      versions.set(member.id, {
        id: member.id,
        engine: member.engine,
        quantization: member.quantization,
        bytes: own?.downloadBytes ?? member.sizeBytes,
        fit: member.fit ?? own?.fit ?? null,
        problem: null,
        model: member,
      });
    }
    for (const build of members.flatMap((member) => member.builds))
      if (!versions.has(build.id)) versions.set(build.id, versionOf(build, byId));
    const rank = (version: ModelVersion) =>
      version.problem !== null ? 2 : isTooBig(version) ? 1 : 0;
    return {
      id,
      name: groupName([...new Set(members.map(({ label }) => label))]),
      versions: [...versions.values()].sort((a, b) => rank(a) - rank(b)),
      recommended: members.some((member) => member.recommended),
      lead: members.find((member) => member.recommended) ?? (members[0] as AiLibraryModel),
    };
  });
}

/** The version to suggest, or null when none runs here. */
export function suggestedVersion(versions: readonly ModelVersion[]): ModelVersion | null {
  const runs = versions.filter((version) => version.problem === null && !isTooBig(version));
  return runs.find((version) => version.model?.recommended) ?? runs[0] ?? null;
}
