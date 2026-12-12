import type { InterestAreaId } from '@bendyline/gezel';

export interface EverydayJob {
  title: string;
  areas: InterestAreaId[];
  question: string;
  example: string;
  request: string;
}

// These are editable one-step briefs. They require no catalog, project scripts,
// connectors or sample files. Evaluated board and plan starters stay separate.
export const jobs: EverydayJob[] = [
  {
    title: 'Make a checklist',
    areas: ['work', 'home'],
    question: 'What needs to get done?',
    example: 'Open the bakery by 8. Check the ovens, count the till and put out the signs.',
    request: 'Make a short checklist in the order things need to happen.',
  },
  {
    title: 'Draft a reply',
    areas: ['business', 'work'],
    question: 'Paste a review or message',
    example: 'The cake was lovely but pickup took 20 minutes longer than promised.',
    request:
      'Draft a warm, short reply to this message. Leave it here for review. Do not send or post it.',
  },
  {
    title: 'Prepare a quote',
    areas: ['business'],
    question: 'What is the work, price and timing?',
    example: 'Paint two rooms next Friday. Labor $400 and materials $90. Valid for 14 days.',
    request:
      'Draft an itemized quote for me to review. Use only these facts and flag missing details.',
  },
  {
    title: 'Make a class quiz',
    areas: ['learning'],
    question: 'Which topic, grade and number of questions?',
    example: 'Five questions on the water cycle for fourth grade.',
    request: 'Prepare a printable classroom quiz with a separate answer key.',
  },
  {
    title: 'Plan a lesson',
    areas: ['learning'],
    question: 'What will you teach, to whom, and for how long?',
    example: '20 minutes on equivalent fractions for grade four, using paper strips.',
    request: 'Draft a short lesson with an activity and a check for understanding.',
  },
  {
    title: 'Summarize a table',
    areas: ['data'],
    question: 'Paste the rows with column headings',
    example: 'Day,Orders\nFriday,8\nSaturday,12\nSunday,7',
    request: 'Summarize this table and show the figures behind each observation.',
  },
  {
    title: 'Write a short post',
    areas: ['content'],
    question: 'What should readers know?',
    example: 'The garden club meets Saturday at 10. Bring gloves and seeds to swap.',
    request: 'Draft a friendly announcement under 80 words for me to review.',
  },
  {
    title: 'Explain this code',
    areas: ['software'],
    question: 'Paste a small piece of code without secrets',
    example: 'const total = prices.reduce((sum, price) => sum + price, 0)',
    request: 'Explain this code in plain language and walk through an example.',
  },
  {
    title: 'Make a word game',
    areas: ['play'],
    question: 'Choose a theme and who will play',
    example: 'Ocean life, for two players on a train.',
    request: 'Design a quick word game with clear rules and a sample round.',
  },
];
export function jobsFor(areas: readonly InterestAreaId[], query = '', limit = 3) {
  const words = query.trim().toLowerCase().split(/\s+/);
  const score = (job: EverydayJob) => areas.findIndex((area) => job.areas.includes(area));
  const pool = jobs.filter((job) =>
    words.every((word) =>
      [job.title, job.question, job.request, job.example].join(' ').toLowerCase().includes(word),
    ),
  );
  return [
    ...pool.filter((job) => score(job) >= 0).sort((a, b) => score(a) - score(b)),
    ...pool.filter((job) => score(job) < 0),
  ].slice(0, limit);
}
