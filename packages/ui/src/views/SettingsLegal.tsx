import { SettingsSection } from '../components/SettingsSection.js';
import { openHandboekArticleActions, runNavActions } from '../components/nav-actions.js';
import { supportsArea } from '../runtime-capabilities.js';

/** Handboek article that explains what stays on the machine and what leaves it. */
export const PRIVACY_ARTICLE_ID = 'privacy-local-first';

/** The privacy policy, published on gezel.com rather than in the repository. */
export const PRIVACY_POLICY_URL = 'https://gezel.com/privacy/';

const REPO_BLOB = 'https://github.com/bendyline/gezel/blob/main';

/**
 * The legal texts. They live in the repository (the EULA is the one the
 * installers show), and the daemon serves none of them, so they open on
 * GitHub. Installed apps also carry the third-party texts in their
 * `resources/licenses/` folder.
 */
export const LEGAL_LINKS: ReadonlyArray<{ label: string; href: string }> = [
  { label: 'License (MIT)', href: `${REPO_BLOB}/LICENSE` },
  { label: 'Third-party notices', href: `${REPO_BLOB}/NOTICE.md` },
  { label: 'End user license agreement', href: `${REPO_BLOB}/packages/app/EULA.txt` },
];

/**
 * The Mac engine (oMLX) drafts with MTPLX's kernels, and MTPLX's NOTICE asks
 * products built on it to show "Powered by MTPLX" with this link where people
 * can see it. The kernels ship only in the Mac engine, so only a Mac shows it.
 */
export const MTPLX_URL = 'https://github.com/youssofal/mtplx';

/** Settings → About → Legal and privacy. */
export function SettingsLegalSection() {
  const onMac = window.__GEZEL__?.platform === 'darwin';
  return (
    <SettingsSection
      id="settings-legal"
      className="settings-legal"
      title="Legal and privacy"
      hint="Gezel is free, open-source software. It also includes parts made by other people, each under its own license."
    >
      <ul className="settings-legal-links">
        {/* The phone carries no Handboek, so it shows only the texts. */}
        {supportsArea('handboek') && (
          <li>
            <button
              type="button"
              className="gz-link-button"
              onClick={() => runNavActions(openHandboekArticleActions(PRIVACY_ARTICLE_ID))}
            >
              How Gezel handles your data
            </button>{' '}
            <span className="muted small">in Help</span>
          </li>
        )}
        <li>
          <a href={PRIVACY_POLICY_URL} target="_blank" rel="noreferrer">
            Privacy policy
          </a>
        </li>
        {LEGAL_LINKS.map((link) => (
          <li key={link.href}>
            <a href={link.href} target="_blank" rel="noreferrer">
              {link.label}
            </a>
          </li>
        ))}
        {onMac && (
          <li>
            Powered by{' '}
            <a href={MTPLX_URL} target="_blank" rel="noreferrer">
              MTPLX
            </a>
          </li>
        )}
      </ul>
      <p className="gz-setting-hint">The license, notices, and agreement open on GitHub.</p>
    </SettingsSection>
  );
}
