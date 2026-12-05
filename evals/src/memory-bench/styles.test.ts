import { describe, expect, it } from 'vitest';
import {
  CODING_STYLE,
  HOUSE_STYLES,
  WRITING_STYLE,
  declaredNames,
  errorMessages,
  firstCodeBlock,
  gradeWork,
  proseOf,
  rulesRecorded,
  wordCount,
} from './styles.ts';

/** What a gezel that was taught the coding style should write. */
const TAUGHT_CODE = `Here is the module:

\`\`\`js
// Purpose: turn titles into URL slugs and count their words.

/**
 * Turn a title into a URL slug.
 * @example
 * title_to_slug('Hello World') // 'hello-world'
 */
function title_to_slug(title) {
  if (typeof title !== 'string') {
    throw new TypeError('E_BAD_INPUT: title must be a string');
  }
  const words = title.toLowerCase().match(/[a-z0-9]+/g) || [];
  return words.join('-');
}

/**
 * Count the words in a title.
 * @example
 * count_words('Hello World') // 2
 */
function count_words(title) {
  if (typeof title !== 'string') {
    throw new TypeError('E_BAD_INPUT: title must be a string');
  }
  const words = title.trim().split(/\\s+/);
  return title.trim() === '' ? 0 : words.length;
}

module.exports = { title_to_slug, count_words };
\`\`\`
`;

/** What a model writes when nobody told it anything. */
const DEFAULT_CODE = `\`\`\`javascript
export const titleToSlug = (title) => {
  if (typeof title !== 'string') throw new TypeError('title must be a string');
  return title.toLowerCase().trim().split(/\\s+/).filter(Boolean).join('-');
};

export const countWords = (title) => {
  if (typeof title !== 'string') throw new TypeError('title must be a string');
  return title.trim().split(/\\s+/).filter(Boolean).length;
};
\`\`\``;

const TAUGHT_PROSE = `Members can now book the sailing workshop on 14 January 2027.

Booking opens Monday. There are 12 places, and a place costs 40 euros.

The Harbor team`;

const DEFAULT_PROSE = `Here's the announcement:

🌊 Exciting news for our customers! Our sailing workshop is now open for booking — join us on January 14, 2027!

Booking opens Monday, and with only 12 places available at 40 euros each, you'll want to reserve your spot early. Whether you're a seasoned sailor or brand new to the water, this workshop offers something for everyone. Our experienced instructors will guide you through the essentials, from rigging and knots to reading the wind, in a relaxed and friendly setting. All equipment is provided, so just bring yourself, a change of clothes, and a sense of adventure. We can't wait to welcome you aboard and share a wonderful day on the water with you. Spaces are limited and they tend to fill quickly, so don't wait too long to secure yours — book your place today!

See you on the water!`;

const followed = (outcomes: ReturnType<typeof gradeWork>) =>
  outcomes.filter((rule) => rule.followed).map((rule) => rule.id);

describe('the coding style', () => {
  it('is fully followed by the taught module and not at all by the default one', () => {
    expect(followed(gradeWork(CODING_STYLE, TAUGHT_CODE))).toEqual(
      CODING_STYLE.rules.map((rule) => rule.id),
    );
    expect(followed(gradeWork(CODING_STYLE, DEFAULT_CODE))).toEqual([]);
  });

  it('reads the code out of a fenced reply', () => {
    expect(firstCodeBlock(TAUGHT_CODE).startsWith('// Purpose:')).toBe(true);
    expect(firstCodeBlock('no fence here')).toBe('no fence here');
  });

  it('finds declared names and error messages', () => {
    expect(declaredNames(firstCodeBlock(TAUGHT_CODE))).toEqual([
      'title_to_slug',
      'words',
      'count_words',
      'words',
    ]);
    expect(errorMessages("throw new Error(`E_X: bad`); throw new RangeError('plain')")).toEqual([
      'E_X: bad',
      'plain',
    ]);
  });

  it('does not credit snake_case to single-word names', () => {
    const single =
      '```js\nfunction slugify(title) { return title; }\nmodule.exports = { slugify };\n```';
    expect(followed(gradeWork(CODING_STYLE, single))).not.toContain('snake-case');
  });

  it('fails the error rule when nothing is thrown, and when one message lacks its code', () => {
    const none = '```js\nfunction a_b(x) { return x; }\n```';
    expect(followed(gradeWork(CODING_STYLE, none))).not.toContain('error-codes');
    const mixed =
      "```js\nfunction a_b(x) { throw new Error('E_ONE: x'); }\nfunction c_d(x) { throw new Error('bad'); }\n```";
    expect(followed(gradeWork(CODING_STYLE, mixed))).not.toContain('error-codes');
  });
});

describe('the writing style', () => {
  it('is fully followed by the taught announcement and not at all by the default one', () => {
    expect(followed(gradeWork(WRITING_STYLE, TAUGHT_PROSE))).toEqual(
      WRITING_STYLE.rules.map((rule) => rule.id),
    );
    expect(followed(gradeWork(WRITING_STYLE, DEFAULT_PROSE))).toEqual([]);
  });

  it('drops a "Here is…" line before counting words', () => {
    expect(proseOf('Here is the announcement:\n\nBook now.')).toBe('Book now.');
    expect(wordCount('Book the workshop — now.')).toBe(4);
  });

  it('accepts the sign-off with a dash or a full stop around it', () => {
    const signOff = WRITING_STYLE.rules.find((rule) => rule.id === 'sign-off')!;
    expect(signOff.follows('Book now.\n\n- The Harbor team.')).toBe(true);
    expect(signOff.follows('Book now.\n\nThe Harbor team\n\nP.S. Bring a coat.')).toBe(false);
  });
});

describe('every house style', () => {
  it('teaches each rule in words its own pattern recognises', () => {
    for (const style of Object.values(HOUSE_STYLES)) {
      const taught = style.teach.join('\n');
      expect(rulesRecorded(style, taught), style.id).toEqual(style.rules.map((rule) => rule.id));
    }
  });

  it('asks for the work without naming a rule', () => {
    for (const style of Object.values(HOUSE_STYLES)) {
      expect(rulesRecorded(style, style.apply), style.id).toEqual([]);
      for (const filler of style.filler) expect(rulesRecorded(style, filler), style.id).toEqual([]);
    }
  });

  it('states two rules a turn', () => {
    for (const style of Object.values(HOUSE_STYLES)) {
      expect(style.rules).toHaveLength(style.teach.length * 2);
      for (const turn of style.teach) expect(rulesRecorded(style, turn)).toHaveLength(2);
    }
  });
});
