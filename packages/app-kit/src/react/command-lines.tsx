/** Adding a model of a command line that the person is signed in to. */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { AiCommandLine, CommandLineLibrary } from '../port/library.js';
import type { ModelLibraryLabels } from './library-labels.js';

export interface CommandLinesProps {
  readonly commandLines: CommandLineLibrary;
  readonly labels: ModelLibraryLabels;
}

/**
 * What can be added from Claude Code, Codex and the like. Opening this starts
 * those programs to see whether they are here, so it is shown only on request.
 */
export function CommandLines({ commandLines, labels }: CommandLinesProps) {
  const [found, setFound] = useState<readonly AiCommandLine[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [isBusy, setBusy] = useState(true);
  const isMounted = useRef(true);

  const look = useCallback(async () => {
    const result = await commandLines.look();
    if (!isMounted.current) return;
    setBusy(false);
    if (result.ok) setFound(result.value);
    else setProblem(result.error.message);
  }, [commandLines]);
  useEffect(() => {
    isMounted.current = true;
    void look();
    return () => {
      isMounted.current = false;
    };
  }, [look]);

  const start = (text: string) => {
    setBusy(true);
    setProblem(null);
    setNote(text);
  };
  const add = async (line: AiCommandLine, model: AiCommandLine['models'][number]) => {
    start(labels.asking(model.label));
    const result = await commandLines.add(line.id, model.id);
    if (!isMounted.current) return;
    setNote(result.ok ? labels.added(model.label) : '');
    if (!result.ok) setProblem(result.error.message);
    await look();
  };
  return (
    <div className="gk-add-model">
      <p className="gk-hint">{labels.commandLineIntro}</p>
      {problem && (
        <p className="gk-hint gk-hint--error" role="alert">
          {problem}
        </p>
      )}
      <output className="gk-hint">{note || (isBusy ? labels.lookingForCommandLines : '')}</output>
      {found && (
        <ul className="gk-model-list" aria-label={labels.commandLineTab}>
          {found.map((line) => (
            <CommandLineRow
              key={line.id}
              line={line}
              isBusy={isBusy}
              labels={labels}
              onAdd={(model) => void add(line, model)}
            />
          ))}
        </ul>
      )}
      {found && (
        <div className="gk-actions">
          <button
            type="button"
            className="gk-button"
            disabled={isBusy}
            onClick={() => {
              start(labels.lookingForCommandLines);
              void look().then(() => isMounted.current && setNote(''));
            }}
          >
            {labels.lookAgain}
          </button>
        </div>
      )}
    </div>
  );
}

function CommandLineRow({
  line,
  isBusy,
  labels,
  onAdd,
}: {
  line: AiCommandLine;
  isBusy: boolean;
  labels: ModelLibraryLabels;
  onAdd: (model: AiCommandLine['models'][number]) => void;
}) {
  const [pickedId, setPickedId] = useState<string | null>(null);
  const { label, company, models, problem } = line;
  const picked =
    models.find(({ id }) => id === pickedId) ?? models.find(({ isHere }) => !isHere) ?? models[0];
  return (
    <li className="gk-model">
      <div className="gk-model-text">
        <strong className="gk-model-name">{label}</strong>
        <p className="gk-hint">{problem ?? labels.commandLineSends(company)}</p>
        {picked && (
          <select
            className="gk-select"
            aria-label={labels.commandLineModel(label)}
            value={picked.id}
            disabled={isBusy}
            onChange={(event) => setPickedId(event.currentTarget.value)}
          >
            {models.map((model) => (
              <option key={model.id} value={model.id}>
                {[
                  model.label,
                  model.contextWindow && labels.contextWindow(model.contextWindow),
                  model.isHere && labels.inList,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </option>
            ))}
          </select>
        )}
      </div>
      {picked && (
        <div className="gk-model-actions">
          <button
            type="button"
            className="gk-button gk-button--primary"
            disabled={isBusy || picked.isHere}
            aria-label={labels.addNamed(picked.label, label)}
            onClick={() => onAdd(picked)}
          >
            {labels.add}
          </button>
        </div>
      )}
    </li>
  );
}
