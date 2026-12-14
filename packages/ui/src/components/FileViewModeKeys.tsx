import type { JSX } from 'react';
import { onRadioKeyDown } from '../primitives/radio-keyboard.js';
import type { FileViewMode } from './file-view-modes.js';

/* Same glyph contract as TaskStatusKeys: one 16 viewBox, one stroke weight,
   so every key reads at the same density. */
const ICON_PROPS = {
  width: 14,
  height: 14,
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.6,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
  focusable: false,
} as const;

const TreeAlphaIcon = () => (
  <svg {...ICON_PROPS} aria-hidden="true">
    <path d="M1.8 4.6h3.6l1.4 1.5h7.4v6.9H1.8Z" />
    <path d="M6.3 11.2 7.9 7.4l1.6 3.8" strokeWidth="1.3" />
    <path d="M6.9 10h2" strokeWidth="1.3" />
  </svg>
);

const TreeModifiedIcon = () => (
  <svg {...ICON_PROPS} aria-hidden="true">
    <path d="M1.8 4.6h3.6l1.4 1.5h7.4v6.9H1.8Z" />
    <circle cx="8" cy="9.5" r="2.2" strokeWidth="1.3" />
    <path d="M8 8.5v1l0.9 0.6" strokeWidth="1.3" />
  </svg>
);

const FlatModifiedIcon = () => (
  <svg {...ICON_PROPS} aria-hidden="true">
    <path d="M2.4 3.6h11.2" />
    <path d="M2.4 7.4h5" />
    <path d="M2.4 11.2h5" />
    <circle cx="11.4" cy="10.4" r="3" strokeWidth="1.3" />
    <path d="M11.4 9v1.4l1.1 0.7" strokeWidth="1.3" />
  </svg>
);

const FlatIssuesIcon = () => (
  <svg {...ICON_PROPS} aria-hidden="true">
    <path d="M2.4 3.9h7" />
    <path d="M2.4 7.7h7" />
    <path d="M2.4 11.5h7" />
    <path d="M12.6 3.4v5.2" />
    <path d="M12.6 11.6v0.01" strokeWidth="2.4" />
  </svg>
);

const FlatCriticalityIcon = () => (
  <svg {...ICON_PROPS} aria-hidden="true">
    <path d="M2.8 11.8a5.2 5.2 0 0 1 10.4 0" />
    <path d="M8 11.8 10.7 8" />
    <path d="M8 11.8v0.01" strokeWidth="2.4" />
  </svg>
);

const HiddenFilesIcon = () => (
  <svg {...ICON_PROPS} aria-hidden="true">
    <path d="M1.4 8S3.8 3.8 8 3.8 14.6 8 14.6 8 12.2 12.2 8 12.2 1.4 8 1.4 8Z" />
    <circle cx="8" cy="8" r="1.9" strokeWidth="1.3" />
  </svg>
);

const HiddenFilesOffIcon = () => (
  <svg {...ICON_PROPS} aria-hidden="true">
    <path d="M1.4 8S3.8 3.8 8 3.8 14.6 8 14.6 8 12.2 12.2 8 12.2 1.4 8 1.4 8Z" />
    <circle cx="8" cy="8" r="1.9" strokeWidth="1.3" />
    <path d="M2.6 13.4 13.4 2.6" />
  </svg>
);

const RevealIcon = () => (
  <svg {...ICON_PROPS} aria-hidden="true">
    <path d="M8.6 2.9H3.1v10h10V7.4" />
    <path d="M9.4 6.6 13.4 2.6" />
    <path d="M10.3 2.6h3.1v3.1" />
  </svg>
);

const MODE_KEYS: Record<FileViewMode, { label: string; hint: string; icon: () => JSX.Element }> = {
  'tree-alpha': {
    label: 'Folders, A to Z',
    hint: 'Folder view — folders and files sorted by name.',
    icon: TreeAlphaIcon,
  },
  'tree-modified': {
    label: 'Folders, newest first',
    hint: 'Folder view — folders by name, files with the newest changes on top.',
    icon: TreeModifiedIcon,
  },
  'flat-modified': {
    label: 'All files by last modified',
    hint: 'Every file across all folders, newest changes on top.',
    icon: FlatModifiedIcon,
  },
  'flat-issues': {
    label: 'Files by issues',
    hint: 'Files with open review issues, most issues on top.',
    icon: FlatIssuesIcon,
  },
  'flat-criticality': {
    label: 'Files by criticality',
    hint: 'Files with open review issues, weighted so major issues rank first.',
    icon: FlatCriticalityIcon,
  },
};

/**
 * The file panel's view-mode switch: icon-only keys, one shared component
 * for the Workspace and Artifacts tabs so the two panels can never drift
 * apart — the tabs differ only in which `modes` they pass. It brings no tray
 * of its own: the pane seats it on its key strip beside the keys below
 * (docs/ux.md → "A pane's toolbar is one key strip").
 */
export function FileViewModeKeys({
  value,
  modes,
  onChange,
}: {
  value: FileViewMode;
  modes: readonly FileViewMode[];
  onChange: (mode: FileViewMode) => void;
}) {
  return (
    <div
      className="gz-key-group"
      role="radiogroup"
      onKeyDown={onRadioKeyDown}
      aria-label="File list view"
    >
      {modes.map((mode) => {
        const meta = MODE_KEYS[mode];
        const Icon = meta.icon;
        const selected = mode === value;
        return (
          <button
            key={mode}
            type="button"
            // biome-ignore lint/a11y/useSemanticElements: WAI-ARIA radiogroup of key buttons; a native <input type="radio"> can't carry the keys-in-trays treatment.
            role="radio"
            aria-checked={selected}
            tabIndex={selected || (!modes.includes(value) && mode === modes[0]) ? 0 : -1}
            className={`gz-key gz-key--icon${selected ? ' gz-key-active' : ''}`}
            title={meta.hint}
            aria-label={meta.label}
            onClick={() => {
              if (!selected) onChange(mode);
            }}
          >
            <Icon />
          </button>
        );
      })}
    </div>
  );
}

/**
 * "Show hidden files" — a latching key beside the view-mode switch, past the
 * strip's divider because it is a toggle, not a member of the mode
 * radiogroup. In every file panel it also reveals Office lock files; in the
 * Workspace it reveals dotfiles and vendor folders, and in Artifacts it
 * additionally reveals the reserved `shadow/` cache and connector bookkeeping
 * files (`_meta.json`, `_flags.json`).
 */
export function FileHiddenKey({
  kind,
  value,
  onChange,
}: {
  kind: 'workspace' | 'artifacts' | 'documents' | 'files';
  value: boolean;
  onChange: (next: boolean) => void;
}) {
  const Icon = value ? HiddenFilesIcon : HiddenFilesOffIcon;
  const hint = value
    ? 'Hide hidden files again.'
    : kind === 'workspace'
      ? 'Show hidden files — Office lock files, dot-files, and folders like node_modules.'
      : kind === 'artifacts'
        ? 'Show hidden files — Office lock files, dot-files, connector bookkeeping, and the generated shadow folder.'
        : kind === 'files'
          ? 'Show hidden files — Office lock files, dot-files, folders like node_modules, connector bookkeeping, and the generated shadow folder.'
          : 'Show hidden files — Office lock files, dot-files, and companion folders.';
  return (
    <button
      type="button"
      aria-pressed={value}
      className={`gz-key gz-key--icon${value ? ' gz-key-active' : ''}`}
      title={hint}
      aria-label="Show hidden files"
      onClick={() => onChange(!value)}
    >
      <Icon />
    </button>
  );
}

/**
 * "Open in File Explorer / Finder" — an action key. It is a verb, not a
 * mode, so it never latches and sits at the far end of the strip, away from
 * the choices (docs/ux.md → "A tray may also hold actions"). `label` comes
 * from `openInFileManagerLabel`, which names the platform's own file manager.
 */
export function FileRevealKey({ label, onReveal }: { label: string; onReveal: () => void }) {
  return (
    <button
      type="button"
      className="gz-key gz-key--icon"
      title={label}
      aria-label={label}
      onClick={onReveal}
    >
      <RevealIcon />
    </button>
  );
}
