/** Adding a model that is not in the catalog: from Hugging Face, or from a file. */

import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import type { AiModelReview, ModelImportLibrary } from '../port/library.js';
import type { AiResult } from '../port/types.js';
import { formatDownloadSize } from './labels.js';
import type { ModelLibraryLabels } from './library-labels.js';

export interface ImportProps {
  readonly imports: ModelImportLibrary;
  readonly labels: ModelLibraryLabels;
  /** Download a catalog model instead, when it is the same one. */
  readonly onAddFromCatalog: (id: string) => void;
}

/** What was looked at, and the reason when that did not work. */
function useReview(imports: ModelImportLibrary) {
  const [review, setReview] = useState<AiModelReview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [isBusy, setBusy] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const current = useRef<AiModelReview | null>(null);
  const isMounted = useRef(true);

  const forget = () => {
    const old = current.current;
    current.current = null;
    // Files that were copied in for a look take room until somebody says so.
    if (old?.source === 'file') void imports.discard(old.id);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the tab closes
  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
      forget();
    };
  }, []);

  const look = async (ask: () => Promise<AiResult<AiModelReview | null>>) => {
    setBusy(true);
    setProblem(null);
    setAdded(null);
    const result = await ask();
    if (!isMounted.current) {
      if (result.ok && result.value?.source === 'file') void imports.discard(result.value.id);
      return;
    }
    setBusy(false);
    if (!result.ok) return setProblem(result.error.message);
    // Null is a person who closed the file picker, so what was there stays.
    if (!result.value) return;
    forget();
    current.current = result.value;
    setReview(result.value);
  };
  const add = async () => {
    const accepted = current.current;
    if (!accepted) return;
    setBusy(true);
    setProblem(null);
    const result = await imports.add(accepted.id);
    if (result.ok) current.current = null;
    if (!isMounted.current) return;
    setBusy(false);
    if (!result.ok) return setProblem(result.error.message);
    setReview(null);
    setAdded(accepted.label);
  };
  return { review, problem, isBusy, added, look, add };
}

function Review({
  review,
  isBusy,
  labels,
  onPick,
  onAdd,
  onAddFromCatalog,
}: {
  review: AiModelReview;
  isBusy: boolean;
  labels: ModelLibraryLabels;
  onPick: ((choice: string) => void) | null;
  onAdd: () => void;
  onAddFromCatalog: (id: string) => void;
}) {
  const passed = review.checks.filter(({ status }) => status === 'pass').length;
  const notable = review.checks.filter(({ status }) => status !== 'pass');
  const size = formatDownloadSize(review.downloadBytes);
  const { catalogModel } = review;
  return (
    <section className="gk-model-review" aria-label={review.label}>
      <strong className="gk-model-name">{review.label}</strong>
      <p className="gk-hint">
        {[review.author, review.license, labels.engine(review.engine)].filter(Boolean).join(' · ')}
      </p>
      {onPick && review.choices.length > 1 && (
        <select
          className="gk-select"
          aria-label={labels.version(review.label)}
          value={review.choice}
          disabled={isBusy}
          onChange={(event) => onPick(event.currentTarget.value)}
        >
          {review.choices.map((choice) => (
            <option key={choice.id} value={choice.id}>
              {[
                choice.quantization ?? choice.id,
                formatDownloadSize(choice.bytes),
                choice.fit?.tier === 'too-big' ? labels.tooBig : choice.fit?.label,
              ]
                .filter(Boolean)
                .join(' · ')}
            </option>
          ))}
        </select>
      )}
      <ul className="gk-model-checks">
        {notable.map(({ status, title, detail }) => (
          <li key={title} className={status === 'fail' ? 'gk-hint gk-hint--error' : 'gk-hint'}>
            <strong>{title}:</strong> {detail}
          </li>
        ))}
        <li className="gk-hint">{labels.checksPassed(passed, review.checks.length)}</li>
      </ul>
      {catalogModel ? (
        <>
          <p className="gk-hint">{labels.inCatalog(catalogModel.label)}</p>
          <button
            type="button"
            className="gk-button gk-button--primary"
            disabled={isBusy}
            onClick={() => onAddFromCatalog(catalogModel.id)}
          >
            {labels.download}
          </button>
        </>
      ) : review.isHere ? (
        <p className="gk-hint">{labels.downloaded}</p>
      ) : (
        <button
          type="button"
          className="gk-button gk-button--primary"
          disabled={isBusy || review.blocked}
          onClick={onAdd}
        >
          {review.source === 'file' ? labels.addFile : labels.downloadSize(size)}
        </button>
      )}
    </section>
  );
}

function Outcome({ text, children }: { text: string | null; children?: ReactNode }) {
  return (
    <>
      {text && (
        <p className="gk-hint gk-hint--error" role="alert">
          {text}
        </p>
      )}
      <output className="gk-hint">{children}</output>
    </>
  );
}

/** Look a model up on Hugging Face by its link or name, and download it once it passes. */
export function HuggingFaceImport({ imports, labels, onAddFromCatalog }: ImportProps) {
  const [reference, setReference] = useState('');
  const state = useReview(imports);
  /** What the review on screen is about, whatever was typed since. */
  const looked = useRef('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const text = reference.trim();
    if (!text) return;
    looked.current = text;
    void state.look(() => imports.review(text));
  };
  return (
    <div className="gk-add-model">
      <p className="gk-hint">{labels.huggingFaceIntro}</p>
      <form className="gk-model-filters" onSubmit={submit}>
        <label className="gk-model-filter">
          {labels.huggingFaceReference}
          <input
            className="gk-input"
            value={reference}
            placeholder={labels.huggingFaceExample}
            spellCheck={false}
            onChange={(event) => setReference(event.currentTarget.value)}
          />
        </label>
        <button type="submit" className="gk-button" disabled={state.isBusy || !reference.trim()}>
          {labels.look}
        </button>
      </form>
      <Outcome text={state.problem}>
        {state.isBusy ? labels.lookingAt : state.added ? labels.added(state.added) : ''}
      </Outcome>
      {state.review && (
        <Review
          review={state.review}
          isBusy={state.isBusy}
          labels={labels}
          onPick={(choice) => void state.look(() => imports.review(looked.current, choice))}
          onAdd={() => void state.add()}
          onAddFromCatalog={onAddFromCatalog}
        />
      )}
    </div>
  );
}

/** Take a model from GGUF files on this computer. */
export function FileImport({ imports, labels, onAddFromCatalog }: ImportProps) {
  const state = useReview(imports);
  const { pickFiles } = imports;
  if (!pickFiles) return null;
  return (
    <div className="gk-add-model">
      <p className="gk-hint">{labels.fileIntro}</p>
      <div className="gk-actions">
        <button
          type="button"
          className="gk-button"
          disabled={state.isBusy}
          onClick={() => void state.look(() => pickFiles())}
        >
          {labels.chooseFiles}
        </button>
      </div>
      <Outcome text={state.problem}>
        {state.isBusy ? labels.copying : state.added ? labels.added(state.added) : ''}
      </Outcome>
      {state.review && (
        <Review
          review={state.review}
          isBusy={state.isBusy}
          labels={labels}
          onPick={null}
          onAdd={() => void state.add()}
          onAddFromCatalog={onAddFromCatalog}
        />
      )}
    </div>
  );
}
