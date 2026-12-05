import { type GezelSummary, displayName } from '@bendyline/gezel';
import { Fragment } from 'react';
import { GezelIcon } from './GezelIcon.js';
import { PersonLabel } from './PersonLabel.js';
import { useRoleBasedNameOnlyMode } from './useRoleBasedNameOnlyMode.js';

/**
 * "Chat or @mention ⟨face⟩ Ada to generate an image." — the line the image
 * and video settings show once a generator gezel exists. Each name opens
 * that gezel's chat.
 */
export function GeneratorGezelLine({
  gezels,
  what,
  onOpen,
}: {
  gezels: readonly GezelSummary[];
  /** What they make, with its article: "an image", "a video". */
  what: string;
  onOpen: (id: string) => void;
}) {
  const roleBasedNameOnlyMode = useRoleBasedNameOnlyMode();
  return (
    <p className="ff-img-hint-have muted small">
      Chat or @mention{' '}
      {gezels.map((g, i) => {
        const name = displayName(g, roleBasedNameOnlyMode);
        return (
          <Fragment key={g.id}>
            {i > 0 && (i === gezels.length - 1 ? ' or ' : ', ')}
            <button
              type="button"
              className="link-btn ff-img-hint-gezel"
              onClick={() => onOpen(g.id)}
              title={`Open ${name}`}
            >
              <PersonLabel
                name={name}
                face={
                  <GezelIcon
                    svg={g.icon ?? null}
                    poppetje={g.poppetje ?? null}
                    iconOverride={g.iconOverride}
                    name={name}
                    size={18}
                  />
                }
              />
            </button>
          </Fragment>
        );
      })}{' '}
      to generate {what}.
    </p>
  );
}
