/**
 * Coverage for the `prompt.meester-build-prelude` behavior. Asserts
 * the gating (meester + build-shaped user message) and the regex
 * positive/negative cases that earlier lived in
 * `chat/build-request-detector.test.ts` — moved here so the test
 * lives next to the implementation.
 */

import type { ChatMessageToolCall, ProviderName } from '@bendyline/gezel';
import type { TurnCtx } from '@bendyline/gezel-inference/internal/model-profile/types';
import { describe, expect, it } from 'vitest';
import { lintPromptToolContract } from '../../chat/prompt-tool-contract.js';
import {
  PromptMeesterBuildPrelude,
  explicitlyRequestsSeparateProject,
  looksLikeNewBuildRequest,
} from './prompt-meester-build-prelude.js';

function turnCtx(overrides: Partial<TurnCtx>): TurnCtx {
  return {
    catalogId: 'gemma4-26b',
    tier: 'medium',
    family: 'gemma',
    modelId: 'gemma4-26b',
    providerName: 'mlx' satisfies ProviderName,
    sessionId: 'sess-1',
    isMeester: true,
    projectId: 'default',
    messageOrigin: 'direct-user',
    availableToolNames: ['start_project'],
    userText: '',
    drained: [] as ChatMessageToolCall[],
    assistantContent: '',
    continuationCount: 0,
    ...overrides,
  };
}

describe('PromptMeesterBuildPrelude', () => {
  it('fires for the wild-caught Cosima/Space Invaders user turn', () => {
    const out = PromptMeesterBuildPrelude.userPromptPrelude!(
      turnCtx({ userText: 'Can we create a new Space Invaders game?' }),
      undefined,
    );
    expect(out).not.toBeNull();
    expect(out).toContain('start_project');
    expect(out).not.toContain('start_job');
    expect(out).toContain('appropriate lead/team');
  });

  it('uses the same start_project macro for single-file no-build requests', () => {
    const out = PromptMeesterBuildPrelude.userPromptPrelude!(
      turnCtx({
        userText:
          'Create a browser-based tic-tac-toe game in a single HTML file. Keep everything in index.html. No build step.',
      }),
      undefined,
    );
    expect(out).not.toBeNull();
    expect(out).toContain('`start_project({');
    expect(out).not.toContain('start_job');
    expect(out).toContain('name `index.html`');
    expect(out).toContain('do not prefix `workspace/`');
  });

  // The UX review's first request went unrouted: the meester improvised a
  // crew in chat and the work started as a web page.
  it('treats a trip or an event as a kickoff, and names index.html only for the web', () => {
    for (const userText of [
      'Plan a family trip to Portugal next spring. Can you set up a crew?',
      'Help me organize our wedding',
    ]) {
      const out = PromptMeesterBuildPrelude.userPromptPrelude!(turnCtx({ userText }), undefined);
      expect(out).toContain('`start_project({');
      expect(out).toContain('Only for a browser game or site, name `index.html`');
      expect(out).toContain('for anything else name no file');
    }
    expect(looksLikeNewBuildRequest('Can you plan a meeting for Tuesday?')).toBe(false);
    // Planning verbs kick off occasions, never the build nouns.
    expect(looksLikeNewBuildRequest('Can you plan a team meeting on Tuesday?')).toBe(false);
    expect(looksLikeNewBuildRequest('Can you organize the files in my workspace?')).toBe(false);
    expect(looksLikeNewBuildRequest('Plan the project timeline for next week')).toBe(false);
    expect(looksLikeNewBuildRequest('Can you plan a team trip to Lisbon?')).toBe(true);
    expect(looksLikeNewBuildRequest("Let's arrange a holiday party")).toBe(true);
    expect(looksLikeNewBuildRequest('Set up a team workspace')).toBe(true);
  });

  it('does not read a build the person rules out as a build request', () => {
    expect(
      looksLikeNewBuildRequest(
        'Render a single image of a sunset as sunset.png. Use the image tool; no need to build a website around it.',
      ),
    ).toBe(false);
    expect(looksLikeNewBuildRequest("I don't want to build an app, just a list of ideas")).toBe(
      false,
    );
    // A negation reaches only its own clause.
    expect(looksLikeNewBuildRequest('No, build me a website for the bakery')).toBe(true);
    expect(looksLikeNewBuildRequest('Not a game. Build me a website instead')).toBe(true);
  });

  it('matches its effective tool surface', () => {
    const out = PromptMeesterBuildPrelude.userPromptPrelude!(
      turnCtx({ userText: 'Can you create a Frogger-style browser game?' }),
      undefined,
    );
    expect(out).not.toBeNull();
    expect(lintPromptToolContract({ prompt: out!, availableTools: ['start_project'] })).toEqual({
      errors: [],
      warnings: [],
    });
  });

  it('does not fire when the active gezel is not the Meester', () => {
    const out = PromptMeesterBuildPrelude.userPromptPrelude!(
      turnCtx({ userText: "Let's build a marketing site", isMeester: false }),
      undefined,
    );
    expect(out).toBeNull();
  });

  it('does not fire on a non-build user prompt', () => {
    const out = PromptMeesterBuildPrelude.userPromptPrelude!(
      turnCtx({ userText: 'What time is it in Amsterdam?' }),
      undefined,
    );
    expect(out).toBeNull();
  });

  it('does not fire for a structured question answer', () => {
    const out = PromptMeesterBuildPrelude.userPromptPrelude!(
      turnCtx({
        messageOrigin: 'question-answer',
        userText: '[Answer to: What should we make?]\nCreate a space war game.',
      }),
      undefined,
    );
    expect(out).toBeNull();
  });

  it('recognizes an Answer envelope even if a caller omits provenance', () => {
    const out = PromptMeesterBuildPrelude.userPromptPrelude!(
      turnCtx({ userText: '[Answer to: What should we make?]\nCreate a space war game.' }),
      undefined,
    );
    expect(out).toBeNull();
  });

  it.each(['cross-gezel', 'background-nudge', 'system'] as const)(
    'does not fire for %s messages',
    (messageOrigin) => {
      const out = PromptMeesterBuildPrelude.userPromptPrelude!(
        turnCtx({ messageOrigin, userText: 'Create a space war game.' }),
        undefined,
      );
      expect(out).toBeNull();
    },
  );

  it('keeps an ordinary build request inside the current project', () => {
    const out = PromptMeesterBuildPrelude.userPromptPrelude!(
      turnCtx({ projectId: 'cli', userText: 'Create a space war game.' }),
      undefined,
    );
    expect(out).toBeNull();
  });

  it('allows an explicit separate-project request from a scoped project', () => {
    const out = PromptMeesterBuildPrelude.userPromptPrelude!(
      turnCtx({
        projectId: 'cli',
        userText: 'Create a separate project for a space war game.',
      }),
      undefined,
    );
    expect(out).toContain('start_project');
  });

  // "team" is a build noun, so the audience read as the deliverable and a
  // craftbook-sized deck was sent off to a brand-new project.
  it.each([
    'Can you make me some slides for our team?',
    'Please put together a report for the marketing team',
    'Create a one-pager for my app',
  ])('leaves document deliverables to the current project: %s', (userText) => {
    expect(
      PromptMeesterBuildPrelude.userPromptPrelude!(turnCtx({ userText }), undefined),
    ).toBeNull();
  });

  it('still honors an explicit separate-project ask for a document', () => {
    const out = PromptMeesterBuildPrelude.userPromptPrelude!(
      turnCtx({ userText: 'Create a new project and make slides for our team there' }),
      undefined,
    );
    expect(out).toContain('start_project');
  });

  it('does not emit a start_project prelude when that tool is absent', () => {
    const out = PromptMeesterBuildPrelude.userPromptPrelude!(
      turnCtx({
        userText: 'Create a space war game.',
        availableToolNames: ['list_projects'],
      }),
      undefined,
    );
    expect(out).toBeNull();
  });
});

describe('explicitlyRequestsSeparateProject', () => {
  it('requires project/workspace language rather than a new deliverable', () => {
    expect(explicitlyRequestsSeparateProject('Create a new space war game.')).toBe(false);
    expect(explicitlyRequestsSeparateProject('Create a new project for a space war game.')).toBe(
      true,
    );
    expect(explicitlyRequestsSeparateProject('Build it in a separate workspace.')).toBe(true);
  });

  it.each([
    'Do ALL work inside THIS project — never create another project for this job (do not call start_project).',
    "Please don't start a new project for this.",
    'Please don’t start a new project for this.',
    'I do not want to open a new project for a one-page memo.',
    'No need for a separate workspace, just fix the title.',
    'Add it here rather than a new project.',
    'Without creating a new project, write the release notes.',
  ])('reads a ruled-out project as no request for one: %s', (text) => {
    expect(explicitlyRequestsSeparateProject(text)).toBe(false);
  });

  it.each([
    'No, put it in a new project.',
    "I don't care where, just make a new project.",
    "Don't touch this one; create a new project for the garden plan.",
    'Make it a new project instead of using this one.',
    'I want a new project for this.',
  ])('still hears a project the clause asks for: %s', (text) => {
    expect(explicitlyRequestsSeparateProject(text)).toBe(true);
  });

  it('keeps the prelude out of a scoped project when the person rules a new one out', () => {
    const out = PromptMeesterBuildPrelude.userPromptPrelude!(
      turnCtx({
        projectId: 'cli',
        userText: "Build a space war game here, please don't start a new project for it.",
      }),
      undefined,
    );
    expect(out).toBeNull();
  });
});

describe('looksLikeNewBuildRequest — positive matches', () => {
  it('matches the wild-caught "Can we create a new Space Invaders game?"', () => {
    expect(looksLikeNewBuildRequest('Can we create a new Space Invaders game?')).toBe(true);
  });

  it('matches "Let\'s build a marketing site"', () => {
    expect(looksLikeNewBuildRequest("Let's build a marketing site")).toBe(true);
  });

  it('matches "I want to make an app for tracking workouts"', () => {
    expect(looksLikeNewBuildRequest('I want to make an app for tracking workouts')).toBe(true);
  });

  it('matches "help me build a tool that…"', () => {
    expect(looksLikeNewBuildRequest('help me build a tool that monitors disk space')).toBe(true);
  });

  it('matches "spin up a new dashboard"', () => {
    expect(looksLikeNewBuildRequest('spin up a new dashboard')).toBe(true);
  });

  it('matches "I\'d like to start a project for the changelog"', () => {
    expect(looksLikeNewBuildRequest("I'd like to start a project for the changelog")).toBe(true);
  });

  it('matches "kick off a new service"', () => {
    expect(looksLikeNewBuildRequest('kick off a new service for stripe webhooks')).toBe(true);
  });

  it('matches a bare "create a website"', () => {
    expect(looksLikeNewBuildRequest('create a website')).toBe(true);
  });

  it('matches "scaffold a CLI"', () => {
    expect(looksLikeNewBuildRequest('scaffold a CLI for managing my notes')).toBe(true);
  });
});

describe('looksLikeNewBuildRequest — a wish with no build verb', () => {
  it('matches the thing to build named after a wish', () => {
    for (const text of [
      "I'd like a little browser game where you guess a country's capital from a map.",
      'I want a simple website for my bakery.',
      'I need an app that tracks my runs.',
      'Could I get a dashboard for our support queue?',
    ]) {
      expect(looksLikeNewBuildRequest(text), text).toBe(true);
    }
  });

  it('leaves work on an existing thing, recommendations and non-software wishes alone', () => {
    for (const text of [
      'I need the page to load faster.',
      "I'd like an app recommendation for budgeting.",
      'I want a status report for my team.',
      "I'd like a summary of yesterday's meeting.",
    ]) {
      expect(looksLikeNewBuildRequest(text), text).toBe(false);
    }
  });
});

describe('looksLikeNewBuildRequest — negative matches', () => {
  it('does NOT match "create a task"', () => {
    expect(looksLikeNewBuildRequest('create a task to update the README')).toBe(false);
  });

  it('does NOT match "create a gezel"', () => {
    expect(looksLikeNewBuildRequest("let's create a gezel for design reviews")).toBe(false);
  });

  it('does NOT match "save a memory"', () => {
    expect(looksLikeNewBuildRequest('please save a memory about my preferences')).toBe(false);
  });

  it('does NOT match "write me a note"', () => {
    expect(looksLikeNewBuildRequest('write me a note summarizing the meeting')).toBe(false);
  });

  it('does NOT match a question without a build verb', () => {
    expect(looksLikeNewBuildRequest('What do you know about Space Invaders?')).toBe(false);
  });

  it('does NOT match "set up a meeting"', () => {
    expect(looksLikeNewBuildRequest("Let's set up a meeting for tomorrow")).toBe(false);
  });

  it('does NOT match an empty / whitespace string', () => {
    expect(looksLikeNewBuildRequest('')).toBe(false);
    expect(looksLikeNewBuildRequest('   \n  ')).toBe(false);
  });
});
