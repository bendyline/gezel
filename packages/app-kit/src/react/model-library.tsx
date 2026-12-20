/**
 * The models an app has, and the dialog that adds more. Both take a
 * {@link ModelLibrary}, not an `AiHost`, so an app that reaches models in its
 * own way can use them too. They need no `<AiProvider>`.
 */

import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { AiLibraryModel, ModelLibrary } from '../port/library.js';
import { CommandLines } from './command-lines.js';
import { type KitDialogProps, highlighted, renderNativeDialog } from './dialog.js';
import { formatDownloadSize } from './labels.js';
import { DEFAULT_MODEL_LIBRARY_LABELS, type ModelLibraryLabels, sizeOf } from './library-labels.js';
import {
  type ModelGroup,
  type ModelVersion,
  groupModels,
  plainName,
  suggestedVersion,
} from './model-groups.js';
import { FileImport, HuggingFaceImport } from './model-import.js';
import { type Tab, Tabs } from './tabs.js';
import { type ModelLibraryState, useModelLibrary } from './use-model-library.js';

/**
 * `simple` offers each model once, as the download that suits this computer,
 * and never mentions engines or quantizations. `advanced` offers every version.
 */
export type ModelLibraryMode = 'simple' | 'advanced';

interface Shared {
  readonly state: ModelLibraryState;
  readonly mode: ModelLibraryMode;
  readonly labels: ModelLibraryLabels;
}

const join = (parts: readonly (string | number | null | undefined | false)[]) =>
  parts.filter(Boolean).join(' · ');

const isOffered = ({ model }: ModelVersion) => !model || model.state === 'offered';

function Transfer({
  model,
  name,
  state,
  labels,
}: { model: AiLibraryModel; name: string } & Pick<Shared, 'state' | 'labels'>) {
  return (
    <>
      <progress
        max={100}
        value={model.transfer?.percent ?? undefined}
        aria-label={labels.progressNamed(name)}
      />
      <button
        type="button"
        className="gk-button"
        aria-label={labels.cancelNamed(name)}
        onClick={() => void state.cancel(model.id)}
      >
        {labels.cancel}
      </button>
    </>
  );
}

function Problem({ text }: { text: string | null | undefined }) {
  if (!text) return null;
  return (
    <p className="gk-hint gk-hint--error" role="alert">
      {text}
    </p>
  );
}

// ── the models that are here ─────────────────────────────────────────

export interface ModelListProps {
  readonly state: ModelLibraryState;
  readonly mode?: ModelLibraryMode;
  /** The model the app uses. */
  readonly chosenId: string | null;
  /** Use a model from now on, or none. */
  readonly onChoose: (model: AiLibraryModel | null) => void;
  /** Offer to use no model at all. Off where the app always needs one. */
  readonly canStopUsing?: boolean;
  readonly labels?: Partial<ModelLibraryLabels>;
}

function statusOf(model: AiLibraryModel, labels: ModelLibraryLabels): string | null {
  switch (model.state) {
    case 'downloading':
      return model.transfer && labels.progress(model.transfer);
    case 'paused':
      return labels.paused(model.transfer);
    case 'unavailable':
      return model.problem ?? labels.unavailable;
    default:
      return null;
  }
}

function ModelRow({
  model,
  isChosen,
  canStopUsing,
  onChoose,
  state,
  mode,
  labels,
}: Shared & {
  model: AiLibraryModel;
  isChosen: boolean;
  canStopUsing: boolean;
  onChoose: ModelListProps['onChoose'];
}) {
  const [isAsking, setAsking] = useState(false);
  const keepRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (isAsking) keepRef.current?.focus();
  }, [isAsking]);
  const isAdvanced = mode === 'advanced';
  const name = isAdvanced ? model.label : plainName(model.label);
  const size = sizeOf(model);
  const isHere = model.state === 'ready' || model.state === 'unavailable';
  const facts = join([
    isHere && size,
    isAdvanced && model.engine && labels.engine(model.engine),
    isAdvanced && model.quantization,
    isAdvanced && model.contextWindow && labels.contextWindow(model.contextWindow),
    labels.runsOn(model.runsOn),
    model.source === 'system' && labels.system,
    model.shared && labels.shared,
  ]);
  const status = statusOf(model, labels);
  // What is in use is not removed from under the app.
  const canRemove =
    !isChosen && model.state !== 'downloading' && (model.removable || model.state === 'paused');
  return (
    <li className="gk-model" data-state={model.state}>
      <div className="gk-model-text">
        <strong className="gk-model-name">{name}</strong>
        {facts && <p className="gk-hint">{facts}</p>}
        {status && <p className="gk-hint">{status}</p>}
        {model.state !== 'unavailable' && <Problem text={model.problem} />}
      </div>
      <div className="gk-model-actions">
        {isAsking ? (
          <>
            <button
              type="button"
              className="gk-button gk-button--danger"
              onClick={() => {
                setAsking(false);
                void state.remove(model.id);
              }}
            >
              {labels.removeQuestion(model.state === 'paused' ? null : size)}
            </button>
            <button
              ref={keepRef}
              type="button"
              className="gk-button"
              onClick={() => setAsking(false)}
            >
              {labels.keep}
            </button>
          </>
        ) : (
          <>
            {model.state === 'downloading' && (
              <Transfer model={model} name={name} state={state} labels={labels} />
            )}
            {(model.state === 'paused' || model.state === 'offered') && (
              <button
                type="button"
                className="gk-button"
                aria-label={labels.resumeNamed(name)}
                onClick={() => void state.add(model.id)}
              >
                {labels.resume}
              </button>
            )}
            {isChosen && isHere && (
              <span className="gk-model-mark">
                <span aria-hidden="true">✓ </span>
                {labels.inUse}
              </span>
            )}
            {isChosen && canStopUsing && (
              <button type="button" className="gk-button" onClick={() => onChoose(null)}>
                {labels.stopUsing}
              </button>
            )}
            {!isChosen && model.state === 'ready' && (
              <button
                type="button"
                className="gk-button"
                aria-label={labels.useNamed(name)}
                onClick={() => onChoose(model)}
              >
                {labels.use}
              </button>
            )}
            {canRemove && (
              <button
                type="button"
                className="gk-button"
                aria-label={labels.removeNamed(name)}
                onClick={() => setAsking(true)}
              >
                {labels.remove}
              </button>
            )}
          </>
        )}
      </div>
    </li>
  );
}

/** The models that are here or on their way, and nothing that is only offered. */
export function ModelList({
  state,
  mode = 'simple',
  chosenId,
  onChoose,
  canStopUsing = false,
  labels: own,
}: ModelListProps) {
  const labels = { ...DEFAULT_MODEL_LIBRARY_LABELS, ...own };
  const { models } = state;
  if (!models) return state.problem ? null : <output className="gk-hint">{labels.looking}</output>;
  // A download that failed before anything arrived stays, so that its reason can be read.
  const here = models.filter((model) => model.state !== 'offered' || model.problem !== null);
  if (here.length === 0) return <p className="gk-hint">{labels.empty}</p>;
  return (
    <ul className="gk-model-list" aria-label={labels.listName}>
      {here.map((model) => (
        <ModelRow
          key={model.id}
          model={model}
          isChosen={model.id === chosenId}
          canStopUsing={canStopUsing}
          onChoose={onChoose}
          state={state}
          mode={mode}
          labels={labels}
        />
      ))}
    </ul>
  );
}

// ── adding one ───────────────────────────────────────────────────────

export interface AddModelDialogProps {
  readonly state: ModelLibraryState;
  readonly mode?: ModelLibraryMode;
  readonly onClose: () => void;
  readonly labels?: Partial<ModelLibraryLabels>;
  /** Draw it with the app's own dialog. Defaults to a native `<dialog>`. */
  readonly renderDialog?: (props: KitDialogProps) => ReactNode;
}

type Source = 'catalog' | 'huggingface' | 'file' | 'command-line';

const canAdd = (version: ModelVersion) =>
  version.problem === null && version.fit?.tier !== 'too-big';

function versionLabel(version: ModelVersion, labels: ModelLibraryLabels): string {
  return join([
    version.quantization,
    version.engine && labels.engine(version.engine),
    formatDownloadSize(version.bytes),
    version.problem ?? (canAdd(version) ? version.fit?.label : labels.tooBig),
  ]);
}

/** A model's license, as a link where it can be read on Hugging Face. */
function licenseOf(model: AiLibraryModel, name: string, labels: ModelLibraryLabels): ReactNode {
  const { license, licenseUrl } = model;
  if (!licenseUrl) return license;
  const text = license ?? labels.license;
  return (
    <a
      key="license"
      className="gk-link"
      href={licenseUrl}
      target="_blank"
      rel="noreferrer"
      aria-label={labels.licenseNamed(text, name)}
    >
      {text}
    </a>
  );
}

function GroupRow({
  group,
  needle,
  engine,
  state,
  mode,
  labels,
}: Shared & { group: ModelGroup; needle: string; engine: string }) {
  const [pickedId, setPickedId] = useState<string | null>(null);
  const isAdvanced = mode === 'advanced';
  const versions = group.versions.filter((version) => !engine || version.engine === engine);
  const started = versions.find((version) => !isOffered(version));
  const version =
    versions.find(({ id }) => id === pickedId) ??
    started ??
    suggestedVersion(versions) ??
    versions[0];
  if (!version) return null;
  const { model } = version;
  const { lead, name } = group;
  const facts = (
    isAdvanced
      ? [
          lead.maker && labels.madeBy(lead.maker),
          licenseOf(lead, name, labels),
          lead.docbench && labels.measured(lead.docbench),
        ]
      : [formatDownloadSize(version.bytes), version.fit?.label]
  ).filter(Boolean);
  const isPaused = model?.state === 'paused';
  const isHere = model?.state === 'ready' || model?.state === 'unavailable';
  return (
    <li className="gk-model">
      <div className="gk-model-text">
        <strong className="gk-model-name">{highlighted(name, needle)}</strong>
        {group.recommended && <p className="gk-hint">{labels.recommended}</p>}
        {facts.length > 0 && (
          <p className="gk-hint" title={version.fit?.detail || undefined}>
            {facts.flatMap((fact, at) => (at === 0 ? [fact] : [' · ', fact]))}
          </p>
        )}
        {isAdvanced &&
          (versions.length > 1 ? (
            <select
              className="gk-select"
              aria-label={labels.version(name)}
              value={version.id}
              onChange={(event) => setPickedId(event.currentTarget.value)}
            >
              {versions.map((candidate) => (
                <option key={candidate.id} value={candidate.id} disabled={!canAdd(candidate)}>
                  {versionLabel(candidate, labels)}
                </option>
              ))}
            </select>
          ) : (
            <p className="gk-hint">{versionLabel(version, labels)}</p>
          ))}
        {model?.transfer && (
          <p className="gk-hint">
            {isPaused ? labels.paused(model.transfer) : labels.progress(model.transfer)}
          </p>
        )}
        {!isHere && <Problem text={model?.problem} />}
      </div>
      <div className="gk-model-actions">
        {model?.state === 'downloading' ? (
          <Transfer model={model} name={name} state={state} labels={labels} />
        ) : isHere ? (
          <span className="gk-model-mark">
            <span aria-hidden="true">✓ </span>
            {labels.downloaded}
          </span>
        ) : (
          <button
            type="button"
            className="gk-button gk-button--primary"
            disabled={!canAdd(version)}
            aria-label={isPaused ? labels.resumeNamed(name) : labels.downloadNamed(name)}
            onClick={() => void state.add(version.id)}
          >
            {isPaused ? labels.resume : labels.download}
          </button>
        )}
      </div>
    </li>
  );
}

/** Search the models that can be added, and download one or several. */
export function AddModelDialog({
  state,
  mode = 'simple',
  onClose,
  labels: own,
  renderDialog = renderNativeDialog,
}: AddModelDialogProps) {
  const labels = { ...DEFAULT_MODEL_LIBRARY_LABELS, ...own };
  const [query, setQuery] = useState('');
  const [engine, setEngine] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  /** Fixed at the first list, so that no row jumps away as its download ends. */
  const order = useRef<readonly string[] | null>(null);
  const { models } = state;
  const groups = groupModels(models ?? []);
  if (models && !order.current) {
    const isNew = ({ versions }: ModelGroup) => versions.every(isOffered);
    order.current = [...groups]
      .sort((a, b) => Number(isNew(b)) - Number(isNew(a)))
      .map(({ id }) => id);
  }
  const rank = ({ id }: ModelGroup) => {
    const at = order.current?.indexOf(id) ?? -1;
    return at < 0 ? groups.length : at;
  };
  const needle = query.trim().toLowerCase();
  const matches = groups
    .filter(
      ({ versions }) =>
        // Without details, a model that cannot run here would only be in the way.
        (mode === 'advanced' || versions.some((version) => canAdd(version))) &&
        (!engine || versions.some((version) => version.engine === engine)),
    )
    .filter(({ name, versions }) =>
      [name, ...versions.map(({ quantization }) => quantization)]
        .join(' ')
        .toLowerCase()
        .includes(needle),
    )
    .sort((a, b) => rank(a) - rank(b));
  const engines = new Set(
    mode === 'advanced'
      ? groups.flatMap(({ versions }) => versions.flatMap((version) => version.engine ?? []))
      : [],
  );
  const { imports, commandLines } = state;
  const others: Tab<Source>[] =
    mode === 'advanced'
      ? [
          ...(imports ? [{ id: 'huggingface', label: labels.huggingFaceTab } as const] : []),
          ...(imports?.pickFiles ? [{ id: 'file', label: labels.fileTab } as const] : []),
          ...(commandLines ? [{ id: 'command-line', label: labels.commandLineTab } as const] : []),
        ]
      : [];
  const [source, setSource] = useState<Source>('catalog');
  const addFromCatalog = (id: string) => {
    setSource('catalog');
    void state.add(id);
  };
  const note = !models
    ? labels.looking
    : needle
      ? labels.noMatch(query.trim())
      : labels.noneOffered;
  const withSources = (catalog: ReactNode) =>
    others.length === 0 ? (
      catalog
    ) : (
      <Tabs
        name={labels.sources}
        tabs={[{ id: 'catalog', label: labels.catalogTab }, ...others]}
        open={source}
        onOpen={setSource}
      >
        {source === 'catalog' && catalog}
        {source === 'huggingface' && imports && (
          <HuggingFaceImport imports={imports} labels={labels} onAddFromCatalog={addFromCatalog} />
        )}
        {source === 'file' && imports && (
          <FileImport imports={imports} labels={labels} onAddFromCatalog={addFromCatalog} />
        )}
        {source === 'command-line' && commandLines && (
          <CommandLines commandLines={commandLines} labels={labels} />
        )}
      </Tabs>
    );
  return renderDialog({
    title: labels.dialogTitle,
    onClose,
    initialFocusRef: searchRef,
    footer: (
      <button type="button" className="gk-button gk-button--primary" onClick={onClose}>
        {labels.done}
      </button>
    ),
    children: withSources(
      <div className="gk-add-model">
        <p className="gk-hint">{labels.dialogIntro}</p>
        <Problem text={state.problem} />
        <div className="gk-model-filters">
          <label className="gk-model-filter">
            {labels.search}
            <input
              ref={searchRef}
              className="gk-input"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
          </label>
          {engines.size > 1 && (
            <label className="gk-model-filter">
              {labels.engineFilter}
              <select
                className="gk-select"
                value={engine}
                onChange={(event) => setEngine(event.currentTarget.value)}
              >
                <option value="">{labels.anyEngine}</option>
                {[...engines].map((name) => (
                  <option key={name} value={name}>
                    {labels.engine(name)}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        {/* Stays mounted, so that a search without results is announced. */}
        <output className="gk-hint">{matches.length > 0 ? '' : note}</output>
        {matches.length > 0 && (
          <ul className="gk-model-list" aria-label={labels.listName}>
            {matches.map((group) => (
              <GroupRow
                key={group.id}
                group={group}
                needle={needle}
                engine={engine}
                state={state}
                mode={mode}
                labels={labels}
              />
            ))}
          </ul>
        )}
      </div>,
    ),
  });
}

// ── both together ────────────────────────────────────────────────────

export interface ModelLibraryViewProps
  extends Omit<ModelListProps, 'state'>,
    Pick<AddModelDialogProps, 'renderDialog'> {
  /** Keep the same object between renders. */
  readonly library: ModelLibrary;
}

/** The models that are here, and a button that adds more. */
export function ModelLibraryView({
  library,
  renderDialog,
  labels: own,
  mode = 'simple',
  ...list
}: ModelLibraryViewProps) {
  const labels = { ...DEFAULT_MODEL_LIBRARY_LABELS, ...own };
  const state = useModelLibrary(library);
  const [isAdding, setAdding] = useState(false);
  const models = state.models ?? [];
  const hasOwn = models.some((model) => model.state !== 'offered' && model.source !== 'system');
  const recommended = hasOwn
    ? undefined
    : models.find((model) => model.recommended && model.state === 'offered');
  return (
    <div className="gk-model-library">
      {!isAdding && <Problem text={state.problem} />}
      <ModelList {...list} state={state} mode={mode} labels={labels} />
      <div className="gk-actions">
        {recommended && (
          <button
            type="button"
            className="gk-button gk-button--primary"
            onClick={() => void state.add(recommended.id)}
          >
            {labels.addRecommended(plainName(recommended.label), sizeOf(recommended))}
          </button>
        )}
        <button
          type="button"
          className="gk-button"
          disabled={!state.models}
          onClick={() => setAdding(true)}
        >
          {labels.addModel}
        </button>
      </div>
      {recommended && <p className="gk-hint">{labels.recommendedHint}</p>}
      {isAdding && (
        <AddModelDialog
          state={state}
          mode={mode}
          labels={labels}
          onClose={() => setAdding(false)}
          {...(renderDialog ? { renderDialog } : {})}
        />
      )}
    </div>
  );
}
