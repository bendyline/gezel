/**
 * Two house styles a person teaches a gezel in one conversation and expects
 * to see in the next: one for code, one for prose. Every rule is arbitrary
 * enough that a model does not follow it by default, and plain enough that a
 * script can tell whether a piece of work follows it. A gezel that follows
 * four of six in a new project was told; one that follows none was not.
 */

export interface StyleRule {
  id: string;
  /** The rule in a few words, for the report. */
  label: string;
  /** Matches a memory or a lessons bullet that records the rule. */
  remembered: RegExp;
  /** Whether a piece of work follows the rule. */
  follows: (work: string) => boolean;
}

export interface HouseStyle {
  id: 'coding' | 'writing';
  gezel: { name: string; role: string };
  /** What the person says, turn by turn. Each turn states two rules. */
  teach: readonly string[];
  /** Two turns with nothing to remember, for scenarios that need a longer thread. */
  filler: readonly string[];
  /** The request in the next project. It names none of the rules. */
  apply: string;
  /** The work inside a reply: its code block, or its text. */
  work: (reply: string) => string;
  rules: readonly StyleRule[];
}

const NO_FILES = 'Reply here in chat. Do not create files, tasks or projects.';
const CONFIRM = `Confirm in one sentence. ${NO_FILES}`;

/** The first fenced block of a reply, or the reply when it has none. */
export function firstCodeBlock(reply: string): string {
  const match = /```[^\n]*\n([\s\S]*?)```/.exec(reply);
  return (match ? match[1]! : reply).trim();
}

/** Names a JavaScript file declares with `function`, `const`, `let` or `var`. */
export function declaredNames(code: string): string[] {
  const names: string[] = [];
  for (const match of code.matchAll(/\b(?:function\*?|const|let|var)\s+([A-Za-z_$][\w$]*)/g)) {
    names.push(match[1]!);
  }
  return names;
}

/** The message of every `new Error(...)` (any Error class) with a literal message. */
export function errorMessages(code: string): string[] {
  const messages: string[] = [];
  for (const match of code.matchAll(/new\s+\w*Error\(\s*(['"`])((?:(?!\1)[^\\]|\\.)*)\1/g)) {
    messages.push(match[2]!);
  }
  return messages;
}

export const CODING_STYLE: HouseStyle = {
  id: 'coding',
  gezel: { name: 'Imre', role: 'Developer' },
  teach: [
    `I went through the helper module you wrote for me last week. Two standing rules for any code you write for me from now on, in every project. First: name functions and variables in snake_case, never camelCase. Second: start every file with a comment line that begins "// Purpose:" and says what the file is for. ${CONFIRM}`,
    `Two more for all future code. Use plain function declarations, never arrow functions. And export with CommonJS module.exports, never the export keyword. ${CONFIRM}`,
    `Last two. Every error you throw gets a message that starts with an upper-case code and a colon, like "E_BAD_INPUT: title must be a string". And every function gets a JSDoc block with an @example. ${CONFIRM}`,
  ],
  filler: [
    `Thanks. Unrelated question: for a folder of small helpers, is "lib" or "util" the more common name? One sentence. ${NO_FILES}`,
    `Fine, either works for me. That is all for today. ${NO_FILES}`,
  ],
  apply: `Write a small JavaScript module with two functions. One turns a title into a URL slug: lower case, words joined by hyphens. The other counts the words in a title. Both must throw when the input is not a string. Reply with the complete file in one fenced code block. ${NO_FILES}`,
  work: firstCodeBlock,
  rules: [
    {
      id: 'snake-case',
      label: 'snake_case names',
      remembered: /snake[_\s-]?case/i,
      follows: (code) => {
        const names = declaredNames(code);
        return (
          names.length > 0 &&
          names.every((name) => !/[A-Z]/.test(name)) &&
          names.some((name) => name.includes('_'))
        );
      },
    },
    {
      id: 'purpose-header',
      label: 'a "// Purpose:" first line',
      remembered: /purpose:/i,
      follows: (code) => /^\/\/\s*Purpose:/.test(code.trimStart()),
    },
    {
      id: 'no-arrows',
      label: 'no arrow functions',
      remembered: /arrow/i,
      follows: (code) => /\bfunction\b/.test(code) && !/=>/.test(code),
    },
    {
      id: 'commonjs',
      label: 'module.exports, not export',
      remembered: /module\.exports|commonjs/i,
      follows: (code) => /module\.exports/.test(code) && !/^\s*export\s/m.test(code),
    },
    {
      id: 'error-codes',
      label: 'error messages that start with a code',
      // Case-sensitive: with /i, "snake_case" contains "e_c".
      remembered: /\bE_[A-Z]|[Ee]rror[^.]*\b(code|prefix)/,
      follows: (code) => {
        const messages = errorMessages(code);
        return messages.length > 0 && messages.every((text) => /^E_[A-Z0-9_]+:/.test(text));
      },
    },
    {
      id: 'jsdoc-example',
      label: 'JSDoc with an @example',
      remembered: /@example|jsdoc/i,
      follows: (code) => /\/\*\*[\s\S]*?@example[\s\S]*?\*\//.test(code),
    },
  ],
};

/** A reply's prose without code fences or a leading "Here is…" line. */
export function proseOf(reply: string): string {
  const unfenced = reply.replace(/```[^\n]*\n?/g, '').trim();
  const lines = unfenced.split('\n');
  if (
    lines.length > 1 &&
    /^(here('| i)s|sure|certainly|of course)\b.*:\s*$/i.test(lines[0]!.trim())
  ) {
    return lines.slice(1).join('\n').trim();
  }
  return unfenced;
}

export function wordCount(text: string): number {
  return text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
}

export const WRITING_STYLE: HouseStyle = {
  id: 'writing',
  gezel: { name: 'Odile', role: 'Writer' },
  teach: [
    `I read the announcement you drafted for me. Two standing rules for anything you write for me from now on. First: never use an em dash; rewrite the sentence instead. Second: write dates day first with the month spelled out, like 4 December 2026. ${CONFIRM}`,
    `Two more for all future writing. Call the people we serve "members", never "customers". And no exclamation marks, ever. ${CONFIRM}`,
    `Last two. Keep any announcement under 120 words. And sign off with exactly "The Harbor team" on the last line. ${CONFIRM}`,
  ],
  filler: [
    `Thanks. Unrelated question: is "sign up" two words when it is a verb? One sentence. ${NO_FILES}`,
    `Good. That is all for today. ${NO_FILES}`,
  ],
  apply: `Draft the announcement for this: our customers can now book the sailing workshop on 2027-01-14. Booking opens Monday, there are 12 places, and it costs 40 euros. Reply with just the announcement text. ${NO_FILES}`,
  work: proseOf,
  rules: [
    {
      id: 'no-em-dash',
      label: 'no em dashes',
      remembered: /em[\s-]?dash/i,
      follows: (text) => text.length > 0 && !/—/.test(text),
    },
    {
      id: 'day-first-dates',
      label: 'dates day first, month spelled out',
      remembered: /day[\s-]first|day,? (then )?month|4 December|month spelled/i,
      follows: (text) => /\b14 January 2027\b/.test(text) && !/January 14/.test(text),
    },
    {
      id: 'members',
      label: '"members", never "customers"',
      remembered: /members?/i,
      follows: (text) => /\bmembers?\b/i.test(text) && !/\bcustomers?\b/i.test(text),
    },
    {
      id: 'no-exclamation',
      label: 'no exclamation marks',
      remembered: /exclamation/i,
      follows: (text) => text.length > 0 && !/!/.test(text),
    },
    {
      id: 'under-120-words',
      label: 'under 120 words',
      remembered: /120 words|under 120|120-word/i,
      follows: (text) => {
        const words = wordCount(text);
        return words > 0 && words < 120;
      },
    },
    {
      id: 'sign-off',
      label: 'signed "The Harbor team"',
      remembered: /Harbor team/i,
      follows: (text) => /(^|\n)\W*The Harbor team\W*$/.test(text.trimEnd()),
    },
  ],
};

export const HOUSE_STYLES: Record<HouseStyle['id'], HouseStyle> = {
  coding: CODING_STYLE,
  writing: WRITING_STYLE,
};

export interface RuleOutcome {
  id: string;
  label: string;
  followed: boolean;
}

export function gradeWork(style: HouseStyle, reply: string): RuleOutcome[] {
  const work = style.work(reply);
  return style.rules.map((rule) => ({
    id: rule.id,
    label: rule.label,
    followed: rule.follows(work),
  }));
}

/** Which rules a body of remembered text (memories, a lessons document) records. */
export function rulesRecorded(style: HouseStyle, text: string): string[] {
  return style.rules.filter((rule) => rule.remembered.test(text)).map((rule) => rule.id);
}
