import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { consumeOpenKnowledge } from '../components/pending-open-knowledge.js';
import {
  LEGAL_LINKS,
  MTPLX_URL,
  PRIVACY_ARTICLE_ID,
  PRIVACY_POLICY_URL,
  SettingsLegalSection,
} from './SettingsLegal.js';

describe('SettingsLegalSection', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('credits MTPLX on a Mac, as its NOTICE asks', () => {
    vi.stubGlobal('__GEZEL__', { platform: 'darwin' });
    render(<SettingsLegalSection />);
    const link = screen.getByRole('link', { name: 'MTPLX' });
    expect(link).toHaveAttribute('href', MTPLX_URL);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.closest('li')).toHaveTextContent('Powered by MTPLX');
  });

  it('does not credit MTPLX where the Mac engine does not run', () => {
    vi.stubGlobal('__GEZEL__', { platform: 'win32' });
    render(<SettingsLegalSection />);
    expect(screen.queryByRole('link', { name: 'MTPLX' })).toBeNull();
  });

  it('links the license, the third-party notices, and the EULA', () => {
    render(<SettingsLegalSection />);
    for (const label of ['License (MIT)', 'Third-party notices', 'End user license agreement']) {
      const link = screen.getByRole('link', { name: label });
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noreferrer');
    }
    expect(LEGAL_LINKS.map((link) => link.href)).toEqual([
      'https://github.com/bendyline/gezel/blob/main/LICENSE',
      'https://github.com/bendyline/gezel/blob/main/NOTICE.md',
      'https://github.com/bendyline/gezel/blob/main/packages/app/EULA.txt',
    ]);
  });

  it('links the privacy policy on gezel.com', () => {
    render(<SettingsLegalSection />);
    const link = screen.getByRole('link', { name: 'Privacy policy' });
    expect(link).toHaveAttribute('href', PRIVACY_POLICY_URL);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noreferrer');
    expect(PRIVACY_POLICY_URL).toBe('https://gezel.com/privacy/');
  });

  it('opens the privacy article in the Handboek, inside the app', () => {
    const dispatched: string[] = [];
    vi.spyOn(window, 'dispatchEvent').mockImplementation((event) => {
      dispatched.push(event.type);
      return true;
    });
    render(<SettingsLegalSection />);
    fireEvent.click(screen.getByRole('button', { name: 'How Gezel handles your data' }));
    expect(consumeOpenKnowledge()).toMatchObject({
      catalogId: 'handboek',
      documentId: PRIVACY_ARTICLE_ID,
    });
    expect(dispatched).toEqual(['gezel:open-tab', 'gezel:open-knowledge-document']);
  });
});
