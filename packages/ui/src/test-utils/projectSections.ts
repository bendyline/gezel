import { fireEvent, screen } from '@testing-library/react';

/**
 * Opens the project's folded section tabs. Ask, Work and Files show at rest;
 * Connections, Settings and the rest sit behind the More key.
 */
export function showMoreSections(): void {
  const button = document.querySelector(
    '.project-section-tabs button[aria-expanded="false"].gz-key',
  );
  if (button) fireEvent.click(button);
}

/**
 * Moves an open project to a section by its earlier tab name. Workspace and
 * Artifacts are now the two halves of the Files tab ("My source files" and
 * "Results"); every other name is a tab, unfolded first if it is folded.
 */
export async function chooseSection(name: string): Promise<void> {
  await screen.findByRole('tab', { name: 'Ask' });
  if (name === 'Artifacts' || name === 'Workspace') {
    fireEvent.click(screen.getByRole('tab', { name: 'Files' }));
    fireEvent.click(
      await screen.findByRole('button', {
        name: name === 'Artifacts' ? 'Results' : 'My source files',
      }),
    );
  } else {
    showMoreSections();
    fireEvent.click(screen.getByRole('tab', { name }));
  }
}
