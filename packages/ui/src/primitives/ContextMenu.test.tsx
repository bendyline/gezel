import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import * as AlertDialog from './AlertDialog.js';
import * as ContextMenu from './ContextMenu.js';
import * as Dialog from './Dialog.js';

function MenuThenDialog({ kind }: { kind: 'dialog' | 'alert' }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <ContextMenu.Root>
        <ContextMenu.Trigger>notes.md</ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content>
            <ContextMenu.Item onSelect={() => setOpen(true)}>Open dialog</ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
      {kind === 'dialog' ? (
        <Dialog.Root open={open} onOpenChange={setOpen}>
          <Dialog.Portal>
            <Dialog.Content>
              <Dialog.Title>Rename</Dialog.Title>
              <Dialog.Description>Choose a new name.</Dialog.Description>
              <Dialog.Close>Cancel</Dialog.Close>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      ) : (
        <AlertDialog.Root open={open} onOpenChange={setOpen}>
          <AlertDialog.Portal>
            <AlertDialog.Content>
              <AlertDialog.Title>Delete</AlertDialog.Title>
              <AlertDialog.Description>This can't be undone.</AlertDialog.Description>
              <AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
            </AlertDialog.Content>
          </AlertDialog.Portal>
        </AlertDialog.Root>
      )}
    </>
  );
}

const lockfile = readFileSync(join(import.meta.dirname, '../../../../pnpm-lock.yaml'), 'utf8');
const layerVersions = new Set(
  [...lockfile.matchAll(/'@radix-ui\/react-dismissable-layer@([\d.]+)/g)].map((match) => match[1]),
);

// Each copy of this package keeps its own record of whether the page is
// blocked. With two, a dialog opened from a menu saw the page as blocked and
// put that back when it closed, which froze the window to the mouse (shipped
// in 1.26345). Move every @radix-ui package in package.json together.
it('locks one copy of the layer that blocks the page', () => {
  expect([...layerVersions]).toHaveLength(1);
});

// Two copies also trade focus back and forth without end in jsdom, so these
// would hang instead of failing; the check above reports that case.
describe.skipIf(layerVersions.size !== 1)('a dialog opened from a context menu', () => {
  for (const kind of ['dialog', 'alert'] as const)
    it(`leaves the page clickable after the ${kind} closes`, async () => {
      const user = userEvent.setup();
      render(<MenuThenDialog kind={kind} />);

      fireEvent.contextMenu(screen.getByText('notes.md'));
      await user.click(await screen.findByRole('menuitem', { name: 'Open dialog' }));
      await user.click(await screen.findByRole('button', { name: 'Cancel' }));

      await waitFor(() => {
        expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
        expect(screen.queryByRole('menu')).toBeNull();
      });
      expect(document.body.style.pointerEvents).not.toBe('none');
    });
});
