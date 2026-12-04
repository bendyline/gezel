import { describe, expect, it } from 'vitest';
import { planTranslationChanges, translationSourceInventory } from './translation-changes.js';

function workspace(files: Record<string, string | null>) {
  return {
    list: async () => Object.keys(files),
    read: async (file: string) => files[file] ?? null,
  };
}

const notices = {
  'notices/open.md': 'Open Tuesday at Hall A.',
  'notices/pickup.md': 'Pickup Wednesday.',
  'notices/returns.md': 'Use the blue slot.',
  'translations/es/notices/pickup.md': '# Aviso\r\nEl viernes.\r\nPie aprobado.\r\n',
  'translations/es/notices/returns.md': 'La ranura azul.\r\n',
};

const skip = (source: string) => ({ source, action: 'skip', reason: 'Not public.' });

describe('translationSourceInventory', () => {
  it('lists content sources once, sorted, with their target and whether it exists', () => {
    expect(
      translationSourceInventory(
        [
          'notices/pickup.md',
          'README.txt',
          'notices/pickup.md',
          'translations/es/notices/pickup.md',
          'Translations/fr/README.txt',
          'portrait.png',
          'docs/guide.MDX',
          'a/../escape.md',
          'trailing./note.md',
          'back\\slash.md',
          'drive:/note.md',
        ],
        'es',
      ),
    ).toEqual([
      { source: 'README.txt', target: 'translations/es/README.txt', exists: false },
      { source: 'docs/guide.MDX', target: 'translations/es/docs/guide.MDX', exists: false },
      {
        source: 'notices/pickup.md',
        target: 'translations/es/notices/pickup.md',
        exists: true,
      },
    ]);
  });

  it.each(['', 'es/mx', '..', '.', 'es.', 'es ', ' es', 'es\0'])(
    'refuses a language that is not one folder name: %j',
    (language) => {
      expect(() => translationSourceInventory(['a.md'], language)).toThrow(
        'Choose one language name or tag',
      );
    },
  );
});

describe('planTranslationChanges', () => {
  const plan = (files: unknown[], extra: Record<string, unknown> = {}, terms?: string) =>
    planTranslationChanges(workspace(notices), 'es', { files, ...extra }, terms);

  const keepReturns = {
    source: 'notices/returns.md',
    action: 'keep',
    sourceQuote: 'blue slot',
    existingQuote: 'ranura  azul',
  };
  const updatePickup = {
    source: 'notices/pickup.md',
    action: 'update',
    sourceQuote: 'Pickup Wednesday',
    before: '# Aviso\nEl viernes.',
    after: '# Aviso\nEl miércoles.',
  };
  const createOpen = {
    sourcePath: 'notices/open.md',
    action: 'create',
    sourceQuote: 'Open   Tuesday',
    translatedContent: 'Abrimos el martes en Hall A.',
  };

  it('plans a reviewed batch, keeping CRLF line endings on an update', async () => {
    await expect(plan([createOpen, updatePickup, keepReturns], {}, 'Hall A')).resolves.toEqual([
      {
        source: 'notices/open.md',
        target: 'translations/es/notices/open.md',
        action: 'create',
        write: { expected: null, content: 'Abrimos el martes en Hall A.' },
      },
      {
        source: 'notices/pickup.md',
        target: 'translations/es/notices/pickup.md',
        action: 'update',
        write: {
          expected: notices['translations/es/notices/pickup.md'],
          content: '# Aviso\r\nEl miércoles.\r\nPie aprobado.\r\n',
        },
      },
      {
        source: 'notices/returns.md',
        target: 'translations/es/notices/returns.md',
        action: 'keep',
      },
    ]);
  });

  it.each([null, [], 'files', {}, { files: 'notices/open.md' }].map((batch) => [batch]))(
    'refuses a batch without a files array: %j',
    async (batch) => {
      await expect(planTranslationChanges(workspace(notices), 'es', batch)).rejects.toThrow(
        'Save a JSON object containing the files array.',
      );
    },
  );

  describe('scope', () => {
    it('requires only the selected sources, by folder or by file', async () => {
      await expect(
        plan([skip('notices/open.md')], { scope: ['notices/open.md'] }),
      ).resolves.toEqual([
        {
          source: 'notices/open.md',
          target: 'translations/es/notices/open.md',
          action: 'skip',
          reason: 'Not public.',
        },
      ]);
      await expect(
        plan(['notices/open.md', 'notices/pickup.md', 'notices/returns.md'].map(skip), {
          scope: ['notices/'],
        }),
      ).resolves.toHaveLength(3);
    });

    it('refuses a source outside the selected scope', async () => {
      await expect(
        plan([skip('notices/open.md')], { scope: ['notices/pickup.md'] }),
      ).rejects.toThrow('Unknown, duplicate or out-of-scope translation source: notices/open.md');
    });

    it.each([[[]], ['notices'], [[3]], [['../notices']], [['translations/es']]])(
      'refuses a scope that is not a list of source paths: %j',
      async (scope) => {
        await expect(plan([], { scope })).rejects.toThrow('Use source paths or folders in scope');
      },
    );

    it('refuses a selected path that matches no content', async () => {
      await expect(plan([], { scope: ['notices/open.md', 'drafts'] })).rejects.toThrow(
        'A selected source path has no matching content',
      );
    });
  });

  describe('file entries', () => {
    it('refuses an entry that is not an object', async () => {
      await expect(plan(['notices/open.md'])).rejects.toThrow(
        'Each files entry must be an object with source and action.',
      );
    });

    it.each([{}, { source: '  ' }, { source: 7 }])(
      'refuses an entry without a source path: %j',
      async (entry) => {
        await expect(plan([{ ...entry, action: 'skip', reason: 'x' }])).rejects.toThrow(
          'Each files entry needs the source field',
        );
      },
    );

    it('accepts matching source and sourcePath but refuses two different ones', async () => {
      const all = (first: Record<string, unknown>) =>
        plan([first, skip('notices/pickup.md'), skip('notices/returns.md')]);
      await expect(
        all({ ...skip('notices/open.md'), sourcePath: 'notices/open.md' }),
      ).resolves.toHaveLength(3);
      await expect(
        all({ ...skip('notices/open.md'), sourcePath: 'notices/pickup.md' }),
      ).rejects.toThrow('different values for source and sourcePath');
    });

    it('refuses an unknown or repeated source', async () => {
      await expect(plan([skip('notices/closed.md')])).rejects.toThrow(
        'Unknown, duplicate or out-of-scope translation source: notices/closed.md',
      );
      await expect(plan([skip('notices/open.md'), skip('notices/open.md')])).rejects.toThrow(
        'Unknown, duplicate or out-of-scope translation source: notices/open.md',
      );
    });

    it('requires every selected source to be answered', async () => {
      await expect(plan([skip('notices/open.md')])).rejects.toThrow(
        'The batch is missing selected sources: notices/pickup.md, notices/returns.md',
      );
    });

    it('requires a reason for a skip', async () => {
      await expect(
        plan([{ source: 'notices/open.md', action: 'skip', reason: ' ' }]),
      ).rejects.toThrow('Give a reason for skipping notices/open.md');
    });

    it('refuses an action it does not know', async () => {
      await expect(
        plan([{ source: 'notices/open.md', action: 'delete', sourceQuote: 'Open' }]),
      ).rejects.toThrow('Use keep, create, update or skip for notices/open.md');
    });

    it.each([undefined, 'Closed Monday', 7])(
      'requires an exact source passage: %j',
      async (sourceQuote) => {
        await expect(plan([{ ...createOpen, sourceQuote }])).rejects.toThrow(
          'Read notices/open.md and copy a short exact passage into sourceQuote.',
        );
      },
    );

    it('treats an unreadable source as unread', async () => {
      const ws = { list: async () => ['notes.md'], read: async () => null };
      await expect(
        planTranslationChanges(ws, 'es', {
          files: [{ source: 'notes.md', action: 'create', sourceQuote: '', text: 'Notas.' }],
        }),
      ).rejects.toThrow('Read notes.md and copy a short exact passage into sourceQuote.');
    });

    it('accepts an empty quote only for an empty source', async () => {
      const ws = workspace({ 'blank.md': '  \n', 'full.md': 'Words.' });
      const entry = (source: string) => ({ source, action: 'create', sourceQuote: '', text: 'x' });
      await expect(
        planTranslationChanges(ws, 'es', { files: [entry('blank.md')], scope: ['blank.md'] }),
      ).resolves.toHaveLength(1);
      await expect(
        planTranslationChanges(ws, 'es', { files: [entry('full.md')], scope: ['full.md'] }),
      ).rejects.toThrow('Read full.md');
    });
  });

  describe('keep', () => {
    const rest = [skip('notices/open.md'), skip('notices/pickup.md')];

    it('requires an exact passage from the existing translation', async () => {
      await expect(
        plan([{ ...keepReturns, existingQuote: 'ranura roja' }, ...rest]),
      ).rejects.toThrow('Open the existing translation at translations/es/notices/returns.md');
    });

    it('refuses to keep a translation that does not exist', async () => {
      await expect(
        plan([
          { ...createOpen, action: 'keep', existingQuote: 'Abrimos' },
          skip('notices/pickup.md'),
          skip('notices/returns.md'),
        ]),
      ).rejects.toThrow('Open the existing translation at translations/es/notices/open.md');
    });

    it('holds protected names that the source uses', async () => {
      const ws = workspace({
        'note.md': 'Meet at Hall A.',
        'translations/es/note.md': 'Nos vemos en la sala A.',
      });
      const keep = {
        source: 'note.md',
        action: 'keep',
        sourceQuote: 'Meet',
        existingQuote: 'sala',
      };
      await expect(
        planTranslationChanges(ws, 'es', { files: [keep] }, 'Other Place\r\n\r\n  Hall A  \n'),
      ).rejects.toThrow('Keep these names exactly as written in translations/es/note.md: Hall A.');
      await expect(
        planTranslationChanges(ws, 'es', { files: [keep] }, 'Other Place'),
      ).resolves.toHaveLength(1);
    });
  });

  describe('create', () => {
    const rest = [skip('notices/pickup.md'), skip('notices/returns.md')];

    it.each([undefined, '   ', 12])('requires the full translation text: %j', async (text) => {
      const { translatedContent: _, ...entry } = createOpen;
      await expect(plan([{ ...entry, text }, ...rest])).rejects.toThrow(
        'Supply the full new translation in text for notices/open.md',
      );
    });

    it('refuses text and translatedContent that disagree', async () => {
      await expect(plan([{ ...createOpen, text: 'Otro texto.' }, ...rest])).rejects.toThrow(
        'different values for text and translatedContent',
      );
    });

    it('refuses to replace a translation that already says something else', async () => {
      const ws = workspace({ ...notices, 'translations/es/notices/open.md': 'Abierto.' });
      await expect(
        planTranslationChanges(ws, 'es', { files: [createOpen, ...rest] }),
      ).rejects.toThrow('A translation already exists at translations/es/notices/open.md');
    });

    it('writes nothing when the same translation was already published', async () => {
      const ws = workspace({
        ...notices,
        'translations/es/notices/open.md': createOpen.translatedContent,
      });
      const [change] = await planTranslationChanges(ws, 'es', { files: [createOpen, ...rest] });
      expect(change).toEqual({
        source: 'notices/open.md',
        target: 'translations/es/notices/open.md',
        action: 'create',
      });
    });

    it('holds protected names in a new translation', async () => {
      await expect(
        plan(
          [{ ...createOpen, translatedContent: 'Abrimos en la sala A.' }, ...rest],
          {},
          'Hall A',
        ),
      ).rejects.toThrow('Keep these names exactly as written in translations/es/notices/open.md');
    });
  });

  describe('update', () => {
    const rest = [skip('notices/open.md'), skip('notices/returns.md')];
    const update = (target: string, entry: Record<string, unknown>, terms?: string) =>
      planTranslationChanges(
        workspace({ ...notices, 'translations/es/notices/pickup.md': target }),
        'es',
        { files: [{ ...updatePickup, ...entry }, ...rest] },
        terms,
      ).then((changes) => changes[0]);

    it('refuses to update a translation that does not exist', async () => {
      await expect(
        plan([
          { ...createOpen, action: 'update', before: 'a', after: 'b' },
          skip('notices/pickup.md'),
          skip('notices/returns.md'),
        ]),
      ).rejects.toThrow(
        'Missing existing translation translations/es/notices/open.md. Use create for a new file.',
      );
    });

    it.each([
      { before: undefined },
      { before: '  ' },
      { after: undefined },
      { after: '' },
      { before: 3 },
    ])('requires both an old and a new passage: %j', async (entry) => {
      await expect(update('El viernes.', entry)).rejects.toThrow(
        'put the exact old passage from the existing translation in "before"',
      );
    });

    it('accepts the beforeQuote and afterQuote spellings', async () => {
      const { before: _b, after: _a, ...entry } = updatePickup;
      await expect(
        planTranslationChanges(workspace(notices), 'es', {
          files: [{ ...entry, beforeQuote: 'El viernes.', afterQuote: 'El jueves.' }, ...rest],
        }).then((changes) => changes[0]?.write?.content),
      ).resolves.toBe('# Aviso\r\nEl jueves.\r\nPie aprobado.\r\n');
    });

    it('asks for keep when the passage would not change', async () => {
      await expect(
        update('El viernes.', { before: 'El viernes.', after: 'El viernes.' }),
      ).rejects.toThrow(
        'Use keep for a translation that needs no change: translations/es/notices/pickup.md',
      );
    });

    it('keeps LF passages in a file with mixed line endings', async () => {
      const mixed = 'Uno.\r\nDos.\nTres.\n';
      await expect(
        update(mixed, { before: 'Dos.\nTres.', after: 'Dos.\nCuatro.' }),
      ).resolves.toEqual(
        expect.objectContaining({
          write: { expected: mixed, content: 'Uno.\r\nDos.\nCuatro.\n' },
        }),
      );
    });

    it('uses a CRLF passage as given when the file already contains it', async () => {
      await expect(
        update('A.\r\nB.\r\n', { before: 'A.\r\nB.', after: 'A.\nC.' }),
      ).resolves.toEqual(
        expect.objectContaining({ write: { expected: 'A.\r\nB.\r\n', content: 'A.\r\nC.\r\n' } }),
      );
    });

    it('asks for a reread when the passage no longer matches', async () => {
      await expect(
        update('El sábado.', { before: 'El viernes.', after: 'El lunes.' }),
      ).rejects.toThrow(
        'Reread translations/es/notices/pickup.md. The reviewed passage no longer matches',
      );
    });

    it('treats an update whose new passage is already in place as applied', async () => {
      await expect(
        update('El lunes.', { before: 'El viernes.', after: 'El lunes.' }),
      ).resolves.toEqual({
        source: 'notices/pickup.md',
        target: 'translations/es/notices/pickup.md',
        action: 'update',
      });
    });

    it('asks for a reread when the new passage appears more than once', async () => {
      await expect(
        update('El lunes. El lunes.', { before: 'El viernes.', after: 'El lunes.' }),
      ).rejects.toThrow('Reread translations/es/notices/pickup.md');
    });

    it('refuses a passage that occurs more than once', async () => {
      await expect(update('Sí. Sí.', { before: 'Sí.', after: 'No.' })).rejects.toThrow(
        'The passage occurs more than once in translations/es/notices/pickup.md',
      );
    });

    it('does not repeat an expansion that was already applied', async () => {
      await expect(
        update('Abrimos el viernes y el sábado.', {
          before: 'el viernes',
          after: 'el viernes y el sábado',
        }),
      ).resolves.not.toHaveProperty('write');
    });

    it('still replaces the passage when the new words already appear elsewhere', async () => {
      await expect(update('Sí. No.', { before: 'No.', after: 'Sí.' })).resolves.toEqual(
        expect.objectContaining({ write: { expected: 'Sí. No.', content: 'Sí. Sí.' } }),
      );
    });

    it('holds protected names in the updated translation', async () => {
      const ws = workspace({
        'note.md': 'Meet at Hall A.',
        'translations/es/note.md': 'Nos vemos en Hall A.',
      });
      const entry = {
        source: 'note.md',
        action: 'update',
        sourceQuote: 'Meet',
        before: 'en Hall A',
        after: 'en la sala A',
      };
      await expect(planTranslationChanges(ws, 'es', { files: [entry] }, 'Hall A')).rejects.toThrow(
        'Keep these names exactly as written in translations/es/note.md: Hall A.',
      );
    });
  });
});
