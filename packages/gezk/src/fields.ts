/**
 * Typed document fields (format 0.9). A catalog declares its own fields in the
 * manifest, each document may give them values, and a query filters on them.
 * The format knows a field's type and never what it means.
 *
 * Everything that decides what a filter MEANS is here, portable and without a
 * database: `matchesFieldFilter` is the definition, and a reader's index must
 * agree with it. Three rules shape it:
 *
 *   1. Missing is not empty. A document that says nothing about a field
 *      differs from one that says "none" (`[]`).
 *   2. A clause never matches a document that says nothing about its field,
 *      negated or not. Only `exists: false` finds those.
 *   3. A partial date stands for its whole period, and a clause matches only
 *      what is certain: `2019` is neither inside nor outside April 2019.
 */
import { z } from 'zod';
import { hasControlCharacters } from './control-characters.js';
import { KNOWLEDGE_ID_PATTERN } from './schemas/ids.js';

export const KNOWLEDGE_FIELD_TYPES = ['keyword', 'date', 'number', 'boolean'] as const;
export type KnowledgeFieldType = (typeof KNOWLEDGE_FIELD_TYPES)[number];

/** Fields one catalog may declare. */
export const MAX_KNOWLEDGE_FIELDS = 64;
/** Values one document may give one field. */
export const MAX_KNOWLEDGE_FIELD_VALUES = 1000;
/** UTF-8 bytes of one keyword. */
export const MAX_KNOWLEDGE_KEYWORD_BYTES = 256;
/** Keyword values a declaration may name for people. */
export const MAX_KNOWLEDGE_FIELD_NAMED_VALUES = 10_000;
/** Clauses of one filter, and values one clause may list. */
export const MAX_KNOWLEDGE_FILTER_CLAUSES = 16;
export const MAX_KNOWLEDGE_CLAUSE_VALUES = 256;

/** Ids with this prefix belong to the specification, as in `meta`. */
export const RESERVED_KNOWLEDGE_FIELD_PREFIX = 'gezk.';

/**
 * One to four labels of the catalog-id grammar, joined by dots. The first says
 * whose meaning the field has (`manuals.type`), by convention only.
 */
export const KNOWLEDGE_FIELD_ID_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?){0,3}$/;
export const KnowledgeFieldIdSchema = z
  .string()
  .max(128)
  .regex(KNOWLEDGE_FIELD_ID_PATTERN, 'field ids are lowercase labels joined by dots');

const utf8 = new TextEncoder();

/** One keyword. Compared exactly, so it has one spelling: NFC, trimmed, no controls. */
export const KnowledgeKeywordSchema = z
  .string()
  .min(1)
  .max(MAX_KNOWLEDGE_KEYWORD_BYTES)
  .refine(
    (value) => utf8.encode(value).length <= MAX_KNOWLEDGE_KEYWORD_BYTES,
    `a keyword is at most ${MAX_KNOWLEDGE_KEYWORD_BYTES} bytes`,
  )
  .refine((value) => value === value.normalize('NFC'), 'a keyword must be NFC-normalized')
  .refine((value) => !hasControlCharacters(value), 'a keyword must not contain controls')
  .refine((value) => value === value.trim(), 'a keyword must not start or end with a space');

const DATE_PATTERN = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/;
const two = (value: number): string => String(value).padStart(2, '0');

function daysInMonth(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/**
 * The first and last day a date stands for (`2019-04` is all of April), or
 * null when it is not a date: `YYYY`, `YYYY-MM` or `YYYY-MM-DD`, years 0001 to
 * 9999. The days compare correctly as text.
 */
export function knowledgeDatePeriod(value: string): { first: string; last: string } | null {
  const match = DATE_PATTERN.exec(value);
  if (!match || match[1] === '0000') return null;
  const year = Number(match[1]);
  if (match[2] === undefined) return { first: `${value}-01-01`, last: `${value}-12-31` };
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  const days = daysInMonth(year, month);
  if (match[3] === undefined) return { first: `${value}-01`, last: `${value}-${two(days)}` };
  const day = Number(match[3]);
  return day >= 1 && day <= days ? { first: value, last: value } : null;
}

export const KnowledgeDateSchema = z
  .string()
  .regex(DATE_PATTERN)
  .refine((value) => knowledgeDatePeriod(value) !== null, 'not a date in the calendar');

// ── declarations ────────────────────────────────────────────────────────────

/**
 * The fields the specification gives a meaning of its own, all about what a
 * document's subject is. The compiler refuses other ids under `gezk.`; a reader
 * accepts them, because a later version may add some.
 */
export const GEZK_FIELDS = {
  /** What a place is: `museum`, `park`, or a producer's own word. `none`: no place at all. */
  kind: 'gezk.kind',
  /** How well known the subject is, 0 to 1, comparable between catalogs of one publisher. */
  prominence: 'gezk.prominence',
  /** Why it calls for care: `tragedy`. Absent means that nobody looked. */
  advisories: 'gezk.advisories',
} as const;

const GEZK_FIELD_SHAPES: Readonly<Record<string, { type: KnowledgeFieldType; many: boolean }>> = {
  [GEZK_FIELDS.kind]: { type: 'keyword', many: false },
  [GEZK_FIELDS.prominence]: { type: 'number', many: false },
  [GEZK_FIELDS.advisories]: { type: 'keyword', many: true },
};

export const KnowledgeFieldSchema = z
  .object({
    id: KnowledgeFieldIdSchema,
    type: z.enum(KNOWLEDGE_FIELD_TYPES),
    /** What a person sees, in the catalog's language. Say a number's unit here. */
    name: z.string().min(1).max(256),
    description: z.string().max(2000).optional(),
    /** A document may give several values. */
    many: z.boolean().optional(),
    /** Names for keyword values, as a person sees them. May be incomplete. */
    values: z
      .array(z.object({ id: KnowledgeKeywordSchema, name: z.string().min(1).max(256) }).strict())
      .max(MAX_KNOWLEDGE_FIELD_NAMED_VALUES)
      .optional(),
  })
  .strict();
export type KnowledgeField = z.infer<typeof KnowledgeFieldSchema>;

export const KnowledgeFieldsSchema = z
  .array(KnowledgeFieldSchema)
  .max(MAX_KNOWLEDGE_FIELDS)
  .superRefine((fields, ctx) => {
    const ids = new Set<string>();
    fields.forEach((field, index) => {
      const problem = (path: string, message: string) =>
        ctx.addIssue({ code: 'custom', path: [index, path], message });
      if (ids.has(field.id)) problem('id', `duplicate field id '${field.id}'`);
      ids.add(field.id);
      const shape = GEZK_FIELD_SHAPES[field.id];
      if (shape && (field.type !== shape.type || Boolean(field.many) !== shape.many)) {
        problem(
          'type',
          `'${field.id}' is ${shape.many ? 'a list of' : 'one'} ${shape.type} in the specification`,
        );
      }
      if (field.values && field.type !== 'keyword') {
        problem('values', `only keyword fields name their values, and '${field.id}' is not one`);
      }
      const named = new Set<string>();
      for (const value of field.values ?? []) {
        if (named.has(value.id)) problem('values', `'${field.id}' names '${value.id}' twice`);
        named.add(value.id);
      }
    });
  });

/** Ids under `gezk.` that this version of the specification does not know. */
export function unknownReservedFields(fields: readonly Pick<KnowledgeField, 'id'>[]): string[] {
  return fields
    .map((entry) => entry.id)
    .filter((id) => id.startsWith(RESERVED_KNOWLEDGE_FIELD_PREFIX) && !GEZK_FIELD_SHAPES[id]);
}

// ── a document's values ─────────────────────────────────────────────────────

export const KnowledgeFieldValueSchema = z.union([z.string(), z.number().finite(), z.boolean()]);
export type KnowledgeFieldValue = z.infer<typeof KnowledgeFieldValueSchema>;

/**
 * What one document says, by field id: a value, or a list for a field with
 * `many`. `[]` says "none" for either. A field left out says nothing.
 */
export const KnowledgeFieldValuesSchema = z.record(
  KnowledgeFieldIdSchema,
  z.union([
    KnowledgeFieldValueSchema,
    z.array(KnowledgeFieldValueSchema).max(MAX_KNOWLEDGE_FIELD_VALUES),
  ]),
);
export type KnowledgeFieldValues = z.infer<typeof KnowledgeFieldValuesSchema>;

function valueProblem(field: KnowledgeField, value: KnowledgeFieldValue): string | null {
  const shown = JSON.stringify(value);
  switch (field.type) {
    case 'boolean':
      return typeof value === 'boolean' ? null : `${shown} is not true or false`;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return `${shown} is not a number`;
      return field.id === GEZK_FIELDS.prominence && (value < 0 || value > 1)
        ? `${shown} is not between 0 and 1`
        : null;
    case 'date':
      return typeof value === 'string' && knowledgeDatePeriod(value)
        ? null
        : `${shown} is not a date (YYYY, YYYY-MM or YYYY-MM-DD)`;
    case 'keyword': {
      const parsed = KnowledgeKeywordSchema.safeParse(value);
      if (!parsed.success) return `${shown}: ${parsed.error.issues[0]?.message ?? 'not a keyword'}`;
      const reserved = field.id === GEZK_FIELDS.kind || field.id === GEZK_FIELDS.advisories;
      return reserved && !KNOWLEDGE_ID_PATTERN.test(parsed.data)
        ? `${shown} is not a lowercase id`
        : null;
    }
  }
}

export function compareFieldValues(a: KnowledgeFieldValue, b: KnowledgeFieldValue): number {
  return a === b ? 0 : a < b ? -1 : 1;
}

/**
 * One field's values as they are stored: checked against the declaration,
 * without repeats, in order. An empty list says "none". Throws on a value the
 * field cannot hold.
 */
export function fieldValueList(
  field: KnowledgeField,
  raw: KnowledgeFieldValue | readonly KnowledgeFieldValue[],
): KnowledgeFieldValue[] {
  const list = Array.isArray(raw) ? (raw as readonly KnowledgeFieldValue[]) : [raw];
  if (!field.many && list.length > 1) {
    throw new Error(`field '${field.id}' holds one value, and ${list.length} were given`);
  }
  if (list.length > MAX_KNOWLEDGE_FIELD_VALUES) {
    throw new Error(
      `field '${field.id}' has ${list.length} values; the limit is ${MAX_KNOWLEDGE_FIELD_VALUES}`,
    );
  }
  const values = new Set<KnowledgeFieldValue>();
  for (const value of list as KnowledgeFieldValue[]) {
    const problem = valueProblem(field, value);
    if (problem) throw new Error(`field '${field.id}': ${problem}`);
    values.add(value === 0 ? 0 : value);
  }
  return [...values].sort(compareFieldValues);
}

// ── filters ─────────────────────────────────────────────────────────────────

/** Any of these values. A date may be partial and then means its whole period. */
const inClause = {
  in: z
    .union([
      z.array(KnowledgeKeywordSchema).min(1).max(MAX_KNOWLEDGE_CLAUSE_VALUES),
      z.array(z.number().finite()).min(1).max(MAX_KNOWLEDGE_CLAUSE_VALUES),
      z.array(z.boolean()).min(1).max(2),
    ])
    .describe('Any of these values, all of one type'),
};
const bound = z.union([KnowledgeDateSchema, z.number().finite()]);
/** Both ends are included. Dates and numbers only. */
const rangeClause = { from: bound.optional(), to: bound.optional() };

function rangeProblem(range: { from?: string | number; to?: string | number }): string | null {
  const { from, to } = range;
  if (from === undefined && to === undefined) return 'a range needs from, to or both';
  if (from === undefined || to === undefined) return null;
  if (typeof from !== typeof to) return 'from and to must both be dates or both be numbers';
  const reversed =
    typeof from === 'number'
      ? from > (to as number)
      : (knowledgeDatePeriod(from)?.first ?? '') > (knowledgeDatePeriod(to as string)?.last ?? '');
  return reversed ? 'from must not come after to' : null;
}
const range = <T extends z.ZodRawShape>(shape: T) =>
  z
    .object(shape)
    .strict()
    .superRefine((value, ctx) => {
      const problem = rangeProblem(value as { from?: string | number; to?: string | number });
      if (problem) ctx.addIssue({ code: 'custom', message: problem });
    });

const field = KnowledgeFieldIdSchema;
export const KnowledgeFieldClauseSchema = z.union([
  z.object({ field, ...inClause }).strict(),
  z.object({ field, exists: z.boolean() }).strict(),
  z.object({ field, not: z.union([z.object(inClause).strict(), range(rangeClause)]) }).strict(),
  range({ field, ...rangeClause }),
]);
export type KnowledgeFieldClause = z.infer<typeof KnowledgeFieldClauseSchema>;

/** Clauses that must all hold. An empty list filters nothing. */
export const KnowledgeFieldFilterSchema = z
  .array(KnowledgeFieldClauseSchema)
  .max(MAX_KNOWLEDGE_FILTER_CLAUSES);
export type KnowledgeFieldFilter = z.infer<typeof KnowledgeFieldFilterSchema>;

/** What a clause asks of one value, or that there is anything to ask. */
export type KnowledgeFieldTest =
  | { kind: 'values'; values: readonly KnowledgeFieldValue[] }
  | { kind: 'range'; from?: string | number; to?: string | number };

/** A clause split into its test and whether it is negated; `exists` has no test. */
export function fieldClauseTest(
  clause: KnowledgeFieldClause,
): { negated: boolean; test: KnowledgeFieldTest } | null {
  if ('exists' in clause) return null;
  const negated = 'not' in clause;
  const body = negated ? clause.not : clause;
  if ('in' in body) return { negated, test: { kind: 'values', values: body.in } };
  return {
    negated,
    test: {
      kind: 'range',
      ...(body.from === undefined ? {} : { from: body.from }),
      ...(body.to === undefined ? {} : { to: body.to }),
    },
  };
}

/** Whether a field of this type can answer the clause at all. */
export function fieldClauseFits(
  declared: Pick<KnowledgeField, 'type'>,
  clause: KnowledgeFieldClause,
): boolean {
  const parts = fieldClauseTest(clause);
  if (!parts) return true;
  const { test } = parts;
  if (test.kind === 'range') {
    return declared.type === (typeof (test.from ?? test.to) === 'number' ? 'number' : 'date');
  }
  return test.values.every((value) =>
    typeof value === 'number'
      ? declared.type === 'number'
      : typeof value === 'boolean'
        ? declared.type === 'boolean'
        : declared.type === 'keyword' ||
          (declared.type === 'date' && knowledgeDatePeriod(value) !== null),
  );
}

/**
 * The fields a filter asks for that a catalog cannot answer: not declared, or
 * declared with another type. Such a catalog is left out of a search whatever
 * the clause asks, and the result names it, so "not searched" is never read as
 * "nothing found". Empty when the catalog can answer.
 */
export function unansweredFields(
  declared: readonly Pick<KnowledgeField, 'id' | 'type'>[],
  filter: KnowledgeFieldFilter,
): string[] {
  const missing = new Set<string>();
  for (const clause of filter) {
    const known = declared.find((entry) => entry.id === clause.field);
    if (!known || !fieldClauseFits(known, clause)) missing.add(clause.field);
  }
  return [...missing];
}

/** The days a date test covers; an open end is null. One per listed date. */
export function dateTestPeriods(
  test: KnowledgeFieldTest,
): Array<{ first: string | null; last: string | null }> {
  if (test.kind === 'range') {
    return [
      {
        first:
          test.from === undefined ? null : (knowledgeDatePeriod(String(test.from))?.first ?? null),
        last: test.to === undefined ? null : (knowledgeDatePeriod(String(test.to))?.last ?? null),
      },
    ];
  }
  return test.values.flatMap((value) => {
    const period = knowledgeDatePeriod(String(value));
    return period ? [period] : [];
  });
}

/** `yes`, `no`, or `maybe` for a partial date that only overlaps the days asked for. */
function valueMatches(
  type: KnowledgeFieldType,
  value: KnowledgeFieldValue,
  test: KnowledgeFieldTest,
): 'yes' | 'no' | 'maybe' {
  if (type === 'date') {
    const own = knowledgeDatePeriod(String(value));
    if (!own) return 'no';
    let overlaps = false;
    for (const { first, last } of dateTestPeriods(test)) {
      if ((first === null || own.first >= first) && (last === null || own.last <= last))
        return 'yes';
      overlaps ||= (first === null || own.last >= first) && (last === null || own.first <= last);
    }
    return overlaps ? 'maybe' : 'no';
  }
  if (test.kind === 'values') return test.values.includes(value) ? 'yes' : 'no';
  return (test.from === undefined || value >= test.from) &&
    (test.to === undefined || value <= test.to)
    ? 'yes'
    : 'no';
}

/**
 * Whether a document with these values passes the filter: the definition every
 * index has to agree with. A catalog that cannot answer a clause
 * (`unansweredFields`) matches nothing.
 */
export function matchesFieldFilter(
  declared: readonly KnowledgeField[],
  values: KnowledgeFieldValues | undefined,
  filter: KnowledgeFieldFilter,
): boolean {
  return filter.every((clause) => {
    const known = declared.find((entry) => entry.id === clause.field);
    if (!known || !fieldClauseFits(known, clause)) return false;
    const given = values && Object.hasOwn(values, clause.field) ? values[clause.field] : undefined;
    const parts = fieldClauseTest(clause);
    if (!parts) return 'exists' in clause && clause.exists === (given !== undefined);
    if (given === undefined) return false;
    const verdicts = (Array.isArray(given) ? given : [given]).map((value) =>
      valueMatches(known.type, value, parts.test),
    );
    return parts.negated ? verdicts.every((verdict) => verdict === 'no') : verdicts.includes('yes');
  });
}

// ── counting ────────────────────────────────────────────────────────────────

/** How many documents have one value. `name` is the catalog's, where it gives one. */
export const KnowledgeFieldCountSchema = z.object({
  value: KnowledgeFieldValueSchema,
  name: z.string().optional(),
  documents: z.number().int().nonnegative(),
});
export type KnowledgeFieldCount = z.infer<typeof KnowledgeFieldCountSchema>;
