import { CraftbookEditor } from './CraftbookEditor.js';

interface CraftbookTabContentProps {
  craftbookId: string;
  source?: 'bundled' | 'local' | 'project';
}

/** Loader/wrapper around {@link CraftbookEditor} — the per-craftbook tab. */
export function CraftbookTabContent({ craftbookId, source }: CraftbookTabContentProps) {
  return (
    <div className="craftbook-tab">
      <CraftbookEditor
        key={craftbookId}
        craftbookId={craftbookId}
        {...(source ? { source } : {})}
      />
    </div>
  );
}
