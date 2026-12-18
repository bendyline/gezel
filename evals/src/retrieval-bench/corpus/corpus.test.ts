import { describe, expect, it } from 'vitest';
import { buildBenchCorpus } from './build.ts';
import { FAMILIES } from './families.ts';
import { TASK_REQUEST_CLASSES, buildBenchQueries, reachableCorpora } from './queries.ts';
import { OFF_TOPIC_TASK_REQUESTS, TASK_REQUESTS, WORK_PRODUCTS } from './task-requests.ts';

const corpus = buildBenchCorpus('proj-bench');
const queries = buildBenchQueries(corpus);
const docsByKey = new Map(corpus.docs.map((doc) => [doc.docKey, doc]));

describe('retrieval-bench corpus', () => {
  it('is deterministic', () => {
    expect(buildBenchCorpus('proj-bench')).toEqual(corpus);
  });

  it('keeps document keys unique and splits families 8 dev / 4 test', () => {
    expect(docsByKey.size).toBe(corpus.docs.length);
    expect(FAMILIES.filter((f) => f.split === 'dev')).toHaveLength(8);
    expect(FAMILIES.filter((f) => f.split === 'test')).toHaveLength(4);
  });

  // Every document is judged for every query only because filler can never be
  // about a family: a shared entity name would make an unlabeled filler row
  // secretly relevant.
  it('never gives filler a name that appears in family text', () => {
    // Filler text is fixed templates plus one generated name per document,
    // so the generated names are the only way filler can touch a family.
    const familyText = FAMILIES.flatMap((family) => [
      ...[
        family.golden,
        family.counterpart,
        family.background,
        family.nearMiss,
        family.narrow,
        family.lexicalDecoy,
        family.lookalike,
        family.boilerplate,
      ].flatMap((doc) => [doc.title, doc.body]),
      ...Object.values(family.queries),
    ])
      .join(' ')
      .toLowerCase();
    const fillerTitles = [
      ...corpus.knowledge.filter((doc) => doc.id.startsWith('filler-')).map((doc) => doc.title),
      ...corpus.shared
        .filter((doc) => doc.path.includes('/library/'))
        .map((doc) => doc.content.slice(2)),
      ...corpus.workspace
        .filter((doc) => doc.path.startsWith('notes/'))
        .map((doc) => doc.content.slice(2)),
    ];
    const taskText = [
      ...Object.values(TASK_REQUESTS).flatMap((tasks) => [tasks.answer, tasks.absent]),
      ...OFF_TOPIC_TASK_REQUESTS.map((request) => request.text),
      ...WORK_PRODUCTS.flatMap((product) => [product.title, product.body]),
    ]
      .join(' ')
      .toLowerCase();
    for (const title of fillerTitles) {
      const name = title.split(/[\s:]/)[0]!.toLowerCase();
      expect(new RegExp(`\\b${name}\\b`).test(familyText), `filler name "${name}"`).toBe(false);
      expect(new RegExp(`\\b${name}\\b`).test(taskText), `filler name "${name}"`).toBe(false);
    }
  });

  // Work products are grade 0 for every query only because none is about a
  // family's entity, a family's absent subject, or an off-topic subject.
  it('never names a family or absent subject in a work product or off-topic request', () => {
    const subjects = FAMILIES.flatMap((family) => [
      family.id.split('-')[0]!,
      family.queries.absent.split(/\s/)[0]!.toLowerCase(),
    ]);
    const unrelated = [
      ...WORK_PRODUCTS.flatMap((product) => [product.title, product.body]),
      ...OFF_TOPIC_TASK_REQUESTS.map((request) => request.text),
    ]
      .join(' ')
      .toLowerCase();
    for (const subject of subjects) {
      expect(new RegExp(`\\b${subject}\\b`).test(unrelated), subject).toBe(false);
    }
    const offTopicSubjects = ['tent', 'lens', 'podcast', 'watch', 'mattress', 'jigsaw'];
    const products = WORK_PRODUCTS.map((p) => `${p.title} ${p.body}`)
      .join(' ')
      .toLowerCase();
    for (const subject of offTopicSubjects) {
      expect(new RegExp(`\\b${subject}`).test(products), subject).toBe(false);
    }
  });
});

describe('retrieval-bench queries', () => {
  it('have unique ids and labels that point at real documents', () => {
    expect(new Set(queries.map((q) => q.id)).size).toBe(queries.length);
    for (const query of queries) {
      for (const key of [...Object.keys(query.labels), ...query.decoys]) {
        expect(docsByKey.has(key), `${query.id} → ${key}`).toBe(true);
      }
      for (const decoy of query.decoys) expect(query.labels[decoy]).toBeUndefined();
    }
  });

  it('give every answerable query a grade-2 document each of its surfaces can reach', () => {
    for (const query of queries.filter((q) => q.expect === 'answer')) {
      for (const surface of query.surfaces) {
        const reachable = reachableCorpora(surface);
        const best = Object.entries(query.labels).filter(
          ([key, grade]) => grade === 2 && reachable.has(docsByKey.get(key)!.corpus),
        );
        expect(best.length, `${query.id} on ${surface}`).toBeGreaterThan(0);
      }
    }
  });

  it('wrap every family twice as a long task brief that names its subject', () => {
    for (const family of FAMILIES) {
      const tasks = TASK_REQUESTS[family.id]!;
      expect(tasks.answer.length, family.id).toBeGreaterThan(250);
      expect(tasks.absent.length, family.id).toBeGreaterThan(250);
      expect(tasks.answer.toLowerCase()).toContain(family.id.split('-')[0]);
    }
    const taskQueries = queries.filter((q) => TASK_REQUEST_CLASSES.has(q.class));
    expect(taskQueries).toHaveLength(FAMILIES.length * 2 + OFF_TOPIC_TASK_REQUESTS.length);
    for (const query of taskQueries) {
      expect(query.decoys.filter((key) => docsByKey.get(key)?.role === 'workProduct')).toHaveLength(
        WORK_PRODUCTS.length,
      );
    }
  });

  it('expects abstention with no relevant document', () => {
    for (const query of queries.filter((q) => q.expect === 'abstain')) {
      expect(Object.keys(query.labels), query.id).toEqual([]);
    }
  });
});
