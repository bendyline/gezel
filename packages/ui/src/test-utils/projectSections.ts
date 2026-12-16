import { fireEvent, screen } from '@testing-library/react';

/**
 * Moves an open project to a section by its earlier tab name. Workspace and
 * Artifacts are now the two top folders of the Files tab's one tree, so
 * either name opens Files; every other name is a tab. jsdom lays nothing
 * out, so no tab folds into the "…" menu here.
 */
export async function chooseSection(name: string): Promise<void> {
  await screen.findByRole('tab', { name: 'Chat' });
  fireEvent.click(
    screen.getByRole('tab', {
      name: name === 'Artifacts' || name === 'Workspace' ? 'Files' : name,
    }),
  );
}
