import { availableProjectViews, resolveProjectView } from '@bendyline/gezel';
import { describe, expect, it } from 'vitest';
import {
  OFFERED_PROJECT_VIEWS,
  OTHER_PROJECT_VIEWS,
  PROJECT_VIEWS,
  projectViewTabLabel,
} from './registry.js';

describe('the project views this build offers', () => {
  it('offers a code project every view, the Overview first', () => {
    expect(availableProjectViews({}, OFFERED_PROJECT_VIEWS)).toEqual([
      'overview',
      'guide',
      'diagram',
      'reports',
      'gallery',
      'timeline',
      'village',
    ]);
    expect(resolveProjectView({}, OFFERED_PROJECT_VIEWS)).toBe('overview');
  });

  it('keeps the Overview out of the other views Settings shows or hides together', () => {
    expect(OTHER_PROJECT_VIEWS).not.toContain('overview');
    expect(OTHER_PROJECT_VIEWS.length).toBe(OFFERED_PROJECT_VIEWS.length - 1);
  });

  it('offers a writing project all but the Village and Guide, unless opted in', () => {
    expect(
      availableProjectViews({ projectTypeId: 'content-writing' }, OTHER_PROJECT_VIEWS),
    ).toEqual(['diagram', 'reports', 'gallery', 'timeline']);
    expect(
      availableProjectViews(
        { projectTypeId: 'content-writing', tabVisibility: { map: true } },
        OTHER_PROJECT_VIEWS,
      ),
    ).toEqual(['guide', 'diagram', 'reports', 'gallery', 'timeline', 'village']);
  });

  it('offers a picture folder its reports, gallery and timeline', () => {
    expect(
      availableProjectViews(
        { projectTypeId: 'media-production', properties: { 'gezel.folderKind': 'pictures' } },
        OTHER_PROJECT_VIEWS,
      ),
    ).toEqual(['reports', 'gallery', 'timeline']);
  });

  it('names the tab "Overview" for the Overview and "<name> view" for the rest', () => {
    const label = (id: string) => {
      const def = PROJECT_VIEWS.find((v) => v.id === id);
      return def ? projectViewTabLabel(def) : null;
    };
    expect(label('overview')).toBe('Overview');
    expect(label('village')).toBe('Village view');
  });

  it('gives every view a distinct label and a one-line hint for the menu', () => {
    const labels = PROJECT_VIEWS.map((v) => v.label);
    expect(new Set(labels).size).toBe(labels.length);
    for (const view of PROJECT_VIEWS) expect(view.hint.length).toBeGreaterThan(0);
  });
});
