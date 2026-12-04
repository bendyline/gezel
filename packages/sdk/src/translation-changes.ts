type TranslationWorkspace = {
  list(): Promise<string[]>;
  read(file: string): Promise<string | null>;
};

export interface TranslationChange {
  source: string;
  target: string;
  action: 'create' | 'update' | 'keep' | 'skip';
  reason?: string;
  write?: { expected: string | null; content: string };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const validPart = (s: string) =>
  Boolean(s) &&
  !s.includes('\0') &&
  !/[\\/:]/.test(s) &&
  s !== '.' &&
  s !== '..' &&
  !/[. ]$/.test(s);
const sourcePath = (s: string) => s.split('/').every(validPart) && !/^translations\//i.test(s);
const isContent = (s: string) => sourcePath(s) && /\.(?:md|markdown|mdx|txt|rst|adoc)$/i.test(s);

export function translationSourceInventory(paths: readonly string[], language: string) {
  if (!validPart(language) || language !== language.trim())
    throw new Error('Choose one language name or tag for the translations folder.');
  const listed = new Set(paths);
  return [...listed]
    .filter(isContent)
    .sort()
    .map((source) => {
      const target = `translations/${language}/${source}`;
      return { source, target, exists: listed.has(target) };
    });
}

function quoted(text: string, quote: unknown) {
  if (typeof quote !== 'string') return false;
  const normalize = (s: string) => s.replace(/\s+/gu, ' ').trim();
  const excerpt = normalize(quote);
  return excerpt ? normalize(text).includes(excerpt) : !text.trim();
}

function reviewedField(entry: Record<string, unknown>, field: string, alias: string): unknown {
  if (entry[field] !== undefined && entry[alias] !== undefined && entry[field] !== entry[alias])
    throw new Error(
      `The entry gives different values for ${field} and ${alias}. Keep one reviewed value in ${field}.`,
    );
  return entry[field] === undefined ? entry[alias] : entry[field];
}

function replacement(
  target: string,
  current: string | null,
  oldPassage: unknown,
  newPassage: unknown,
) {
  if (current === null)
    throw new Error(`Missing existing translation ${target}. Use create for a new file.`);
  if (
    typeof oldPassage !== 'string' ||
    !oldPassage.trim() ||
    typeof newPassage !== 'string' ||
    !newPassage.trim()
  ) {
    throw new Error(
      `For ${target}, put the exact old passage from the existing translation in "before" and only the replacement passage in "after". Include surrounding text when removing a phrase.`,
    );
  }
  const newline =
    current.includes('\r\n') && !current.replaceAll('\r\n', '').includes('\n') ? '\r\n' : '\n';
  const before = current.includes(oldPassage) ? oldPassage : oldPassage.replace(/\r?\n/g, newline);
  const after = newPassage.replace(/\r?\n/g, newline);
  if (before === after)
    throw new Error(`Use keep for a translation that needs no change: ${target}`);
  const start = current.indexOf(before);
  const applied = current.indexOf(after);
  if (start < 0) {
    if (applied >= 0 && applied === current.lastIndexOf(after)) return undefined;
    throw new Error(`Reread ${target}. The reviewed passage no longer matches the existing file.`);
  }
  if (start !== current.lastIndexOf(before))
    throw new Error(
      `The passage occurs more than once in ${target}. Include enough context to identify one occurrence.`,
    );
  // An expanded translation can contain the old passage. Retrying an already
  // applied expansion must not append the new words again.
  if (applied >= 0 && applied <= start && start + before.length <= applied + after.length)
    return undefined;
  return {
    expected: current,
    content: current.slice(0, start) + after + current.slice(start + before.length),
  };
}

/** Verify the whole proposed batch before exposing any writes to the publisher. */
export async function planTranslationChanges(
  workspace: TranslationWorkspace,
  language: string,
  batch: unknown,
  protectedTerms = '',
): Promise<TranslationChange[]> {
  if (!isRecord(batch) || !Array.isArray(batch.files))
    throw new Error('Save a JSON object containing the files array.');
  const inventory = translationSourceInventory(await workspace.list(), language);
  const targets = new Map(inventory.map((entry) => [entry.source, entry.target]));
  const paths = [...targets.keys()];
  let selected = paths;
  if (batch.scope !== undefined) {
    if (
      !Array.isArray(batch.scope) ||
      !batch.scope.length ||
      !batch.scope.every((s) => typeof s === 'string' && sourcePath(s.replace(/\/$/, '')))
    )
      throw new Error(
        'Use source paths or folders in scope when the owner selected part of the project.',
      );
    const roots: string[] = batch.scope.map((s) => s.replace(/\/$/, ''));
    selected = paths.filter((p) => roots.some((root) => p === root || p.startsWith(`${root}/`)));
    if (roots.some((root) => !selected.some((p) => p === root || p.startsWith(`${root}/`))))
      throw new Error('A selected source path has no matching content. Check the project listing.');
  }
  const remaining = new Set(selected);
  const changes: TranslationChange[] = [];
  const terms = protectedTerms
    .split(/\r?\n/)
    .map((term) => term.trim().normalize())
    .filter(Boolean);
  for (const file of batch.files) {
    if (!isRecord(file))
      throw new Error('Each files entry must be an object with source and action.');
    const source = reviewedField(file, 'source', 'sourcePath');
    if (typeof source !== 'string' || !source.trim())
      throw new Error(
        'Each files entry needs the source field containing its workspace-relative path.',
      );
    if (!remaining.delete(source))
      throw new Error(`Unknown, duplicate or out-of-scope translation source: ${source}`);
    const target = targets.get(source)!;
    const action = file.action;
    if (action === 'skip') {
      if (typeof file.reason !== 'string' || !file.reason.trim())
        throw new Error(`Give a reason for skipping ${source}`);
      changes.push({ source, target, action, reason: file.reason });
      continue;
    }
    const original = await workspace.read(source);
    if (original === null || !quoted(original, file.sourceQuote))
      throw new Error(`Read ${source} and copy a short exact passage into sourceQuote.`);
    const current = await workspace.read(target);
    const checkTerms = (published: string) => {
      const missing = terms.filter(
        (term) => original.normalize().includes(term) && !published.normalize().includes(term),
      );
      if (missing.length)
        throw new Error(`Keep these names exactly as written in ${target}: ${missing.join(', ')}.`);
    };
    if (action === 'keep') {
      if (current === null || !quoted(current, file.existingQuote))
        throw new Error(
          `Open the existing translation at ${target} and copy an exact passage into existingQuote.`,
        );
      checkTerms(current);
      changes.push({ source, target, action });
    } else if (action === 'create') {
      const text = reviewedField(file, 'text', 'translatedContent');
      if (typeof text !== 'string' || !text.trim())
        throw new Error(`Supply the full new translation in text for ${source}`);
      if (current !== null && current !== text)
        throw new Error(
          `A translation already exists at ${target}. Compare it with the original and choose keep or update.`,
        );
      checkTerms(text);
      changes.push({
        source,
        target,
        action,
        ...(current === null ? { write: { expected: null, content: text } } : {}),
      });
    } else if (action === 'update') {
      const write = replacement(
        target,
        current,
        reviewedField(file, 'before', 'beforeQuote'),
        reviewedField(file, 'after', 'afterQuote'),
      );
      checkTerms(write?.content ?? current!);
      changes.push({ source, target, action, ...(write ? { write } : {}) });
    } else throw new Error(`Use keep, create, update or skip for ${source}`);
  }
  if (remaining.size)
    throw new Error(
      `The batch is missing selected sources: ${[...remaining].slice(0, 10).join(', ')}`,
    );
  return changes;
}
