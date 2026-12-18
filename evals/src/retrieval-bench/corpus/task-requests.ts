import type { FamilySplit } from './families.ts';

/**
 * Task-shaped requests: what a craftbook task step searches with. A task step
 * builds its query from the book's subject parameter, which is the person's
 * request as the Meester wrote it up: a question, then a brief that lists
 * subtopics and names the deliverable and its structure. On 2026-12-17 a
 * "research document about types of cakes" (research-to-document, every step
 * on Qwen 3.8 27B) got the one relevant cake passage plus a social post
 * draft, a night-shift report, a list of past prompts, an outline, a deck and
 * a product blurb, on every one of its nine step sessions. The relevance
 * model scored those 6e-4 to 2.4e-3, a hundred times the keep cut that the
 * short questions of the original bench had set at 3e-5.
 *
 * Three classes:
 *   task-request          — a family's entity wrapped as a task (answer)
 *   task-request-absent   — the family's absent subject wrapped the same way
 *                           (abstain), paired with the short `absent` query
 *   task-request-offtopic — a subject no document covers (abstain): anything
 *                           kept matched the deliverable words, not the subject
 *
 * The work products below are what a project collects after a few tasks: a
 * finished report, a deck, an outline, a night-shift log, a list of prompts
 * already run, a social post, a newsletter, a product blurb. Each shares the
 * requests' deliverable vocabulary and none is about any request's subject,
 * so they are grade 0 for every query. None is guidance a writer would use
 * (no house style, no template), so grade 0 is not a judgement call.
 */

/** The book that served the incident; its name's words are not subject terms on the references surface. */
export const DOCUMENT_BOOK = 'Word Document from Content or Research';

export interface FamilyTaskRequests {
  /** The family's entity as a task brief. */
  answer: string;
  /** The family's `absent` subject in the same wrapping. */
  absent: string;
}

export const TASK_REQUESTS: Readonly<Record<string, FamilyTaskRequests>> = {
  'rasmund-pilot': {
    answer:
      'Can you create a research document about the Rasmund Terminal winter boarding pilot?\n\nCreate a research document about the Rasmund Terminal winter boarding pilot. Research and cover how boarding worked before the pilot, what the heated bridges changed, boarding times, passenger numbers, slip incidents, cost, and lessons for other terminals. Deliver as a Word document (.docx) with a clear structure: introduction, sections by topic, and a brief summary.',
    absent:
      'Can you create a research document about the Morrow Terminal night freight trial?\n\nCreate a research document about the Morrow Terminal night freight trial. Research and cover why the trial was run, how night loading worked, freight volumes, delays, costs, and the results. Deliver as a Word document (.docx) with a clear structure: introduction, sections by topic, and a brief summary.',
  },
  'brenzel-tart': {
    answer:
      'Can you write a research document about the Brenzel tart?\n\nWrite a research document about the Brenzel tart. Cover where it comes from, the pastry and custard, the fillings and cheese, how it is baked and served, and the argument over bacon, with notes on regional variations. Deliver as a Word document (.docx) with an introduction, sections by aspect, and a brief summary.',
    absent:
      'Can you write a research document about Velmoor dumplings?\n\nWrite a research document about Velmoor dumplings. Cover where they come from, the dough and fillings, how they are cooked and served, and regional variations. Deliver as a Word document (.docx) with an introduction, sections by aspect, and a brief summary.',
  },
  'corvel-festival': {
    answer:
      'Can you make a presentation about the Corvel Lantern Festival?\n\nMake a slide deck about the Corvel Lantern Festival. Research its origins, when it is held, how the lanterns are made and floated, how many people take part, and what it means to the town today. Deliver as a PowerPoint (.pptx) with a title slide, one section per theme, and a closing summary slide.',
    absent:
      'Can you make a presentation about the history of the Dunmere midsummer bonfire?\n\nMake a slide deck about the Dunmere midsummer bonfire. Research its origins, how the bonfire is built, who takes part, and how the tradition has changed. Deliver as a PowerPoint (.pptx) with a title slide, one section per theme, and a closing summary slide.',
  },
  'veltor-accreditation': {
    answer:
      'Can you put together a report on the Veltor Agency clinic accreditation scheme?\n\nPut together a report on the Veltor Agency clinic accreditation scheme. Explain the standards clinics are judged against, how often audits happen, what happens after a failed audit, how many clinics are accredited, and what it costs a clinic. Deliver as a PDF report with an executive summary, sections by topic, and a short conclusion.',
    absent:
      'Can you put together a report on Oster Council pharmacy licensing fees?\n\nPut together a report on Oster Council pharmacy licensing fees. Explain what the fees cover, how they are set, how they have changed, and how they compare with neighbouring councils. Deliver as a PDF report with an executive summary, sections by topic, and a short conclusion.',
  },
  'tessaline-barrier': {
    answer:
      'Can you create a research document about the Tessaline flood barrier?\n\nCreate a research document about the Tessaline flood barrier. Research and cover its design, the gates and how they close, its construction history, how often it has closed, the areas it protects, and maintenance. Deliver as a Word document (.docx) with a clear structure: introduction, sections by topic, and a brief summary.',
    absent:
      "Can you create a research document about the Harwick sea wall collapse inquiry?\n\nCreate a research document about the Harwick sea wall collapse inquiry. Research and cover what failed, the inquiry's findings, who was responsible, and the repairs that followed. Deliver as a Word document (.docx) with a clear structure: introduction, sections by topic, and a brief summary.",
  },
  'quorra-sync': {
    answer:
      'Can you write an explainer about the Quorra sync protocol for new engineers?\n\nWrite an explainer document about the Quorra sync protocol for engineers joining the team. Cover the operation log, how deltas are exchanged on reconnect, how conflicts are resolved, what version 2 added, and common pitfalls when integrating it. Deliver as a Word document (.docx) with an introduction, numbered sections, diagrams where useful, and a short summary.',
    absent:
      'Can you write an explainer about Brightloom message queue retention settings?\n\nWrite an explainer document about Brightloom message queue retention settings for engineers joining the team. Cover how retention is configured, the defaults, storage costs, and common pitfalls. Deliver as a Word document (.docx) with an introduction, numbered sections, and a short summary.',
  },
  'ardenmoor-treaty': {
    answer:
      'Can you create a research document about the Treaty of Ardenmoor?\n\nCreate a research document about the Treaty of Ardenmoor. Research and cover the war it ended, the parties, the land and toll terms, how it was negotiated, and how it is remembered today. Deliver as a Word document (.docx) with a clear structure: introduction, sections by theme, and a brief summary.',
    absent:
      'Can you create a research document about the siege of Castle Wenn?\n\nCreate a research document about the siege of Castle Wenn. Research and cover the causes, the forces on each side, the course of the siege, casualties, and its aftermath. Deliver as a Word document (.docx) with a clear structure: introduction, sections by theme, and a brief summary.',
  },
  'lysker-comet': {
    answer:
      "Can you make a short report on the Lysker comet flyby for our outreach evening?\n\nMake a short report on the Lysker comet flyby. Explain the comet's orbit, how close it came to the Sun, what the probe measured in its tail, and when it will return, in plain language for a general audience. Deliver as a two-page PDF with headings for each topic and a brief summary at the end.",
    absent:
      'Can you make a short report on the Varn asteroid mining survey for our outreach evening?\n\nMake a short report on the Varn asteroid mining survey. Explain what was surveyed, which minerals were found, how the survey was done, and what comes next, in plain language for a general audience. Deliver as a two-page PDF with headings for each topic and a brief summary at the end.',
  },
  'maridel-frost-fans': {
    answer:
      'Can you create a research document about the Maridel orchard frost fans?\n\nCreate a research document about the Maridel orchard frost fans. Research and cover how the wind machines work, how many were installed, the temperatures they gained, crop losses in recent frosts, costs, and whether other growers should copy them. Deliver as a Word document (.docx) with a clear structure: introduction, sections by topic, and a brief summary.',
    absent:
      'Can you create a research document about Tovey greenhouse heating costs?\n\nCreate a research document about Tovey greenhouse heating costs. Research and cover how the greenhouses are heated, fuel and energy costs by season, savings measures, and what other growers pay. Deliver as a Word document (.docx) with a clear structure: introduction, sections by topic, and a brief summary.',
  },
  'oskel-night-trams': {
    answer:
      'Can you put together a slide deck on the Oskel night tram service?\n\nPut together a slide deck on the Oskel night tram service. Cover when and how often the trams run, ridership, the effect on late-night taxis and safety, costs, and options for extending the service. Deliver as a PowerPoint (.pptx) with an agenda slide, one section per topic, and a summary slide.',
    absent:
      'Can you put together a slide deck on the Wexby ferry night crossings?\n\nPut together a slide deck on the Wexby ferry night crossings. Cover the timetable, passenger numbers, safety, costs, and options for changing the service. Deliver as a PowerPoint (.pptx) with an agenda slide, one section per topic, and a summary slide.',
  },
  'venhold-choir': {
    answer:
      'Can you write a research document about the Venhold Choir Competition?\n\nWrite a research document about the Venhold Choir Competition. Research and cover its history, how the rounds and jury work, the set and free pieces, recent winners, and how a choir enters. Deliver as a Word document (.docx) with an introduction, sections by topic, and a brief summary.',
    absent:
      'Can you write a research document about the Marrow folk dance festival rules?\n\nWrite a research document about the rules of the Marrow folk dance festival. Research and cover how teams qualify, the dance categories, judging, and penalties. Deliver as a Word document (.docx) with an introduction, sections by topic, and a brief summary.',
  },
  'pellarin-triage': {
    answer:
      "Can you prepare a briefing on Pellarin's walk-in triage?\n\nPrepare a briefing document on Pellarin clinic walk-in triage. Explain how nurse-led triage works, where patients are routed, what happened to waiting times, staffing needs, and lessons for other clinics. Deliver as a PDF briefing with an introduction, sections by topic, and a one-paragraph summary.",
    absent:
      'Can you prepare a briefing on the Dunholm dental emergency rota?\n\nPrepare a briefing document on the Dunholm dental emergency rota. Explain how the rota works, which dentists take part, how patients reach it, and waiting times. Deliver as a PDF briefing with an introduction, sections by topic, and a one-paragraph summary.',
  },
};

/** Subjects no document in the corpus covers, outside every family and filler domain. */
export const OFF_TOPIC_TASK_REQUESTS: readonly { id: string; split: FamilySplit; text: string }[] =
  [
    {
      id: 'tents',
      split: 'dev',
      text: 'Can you create a research document about types of camping tents?\n\nCreate a research document about types of camping tents. Research and cover the major categories (dome, tunnel, geodesic, cabin, ultralight and backpacking tents), including their materials, weight, weather resistance, and typical uses. Deliver as a Word document (.docx) with a clear structure: introduction, sections by tent type, and a brief summary.',
    },
    {
      id: 'lenses',
      split: 'dev',
      text: 'Can you make a presentation about camera lenses for beginners?\n\nMake a slide deck that explains camera lenses to beginners: prime and zoom lenses, focal lengths, aperture, wide-angle, telephoto and macro lenses, and how to choose a first lens. Deliver as a PowerPoint (.pptx) with a title slide, one section per lens type, and a closing summary slide.',
    },
    {
      id: 'podcast',
      split: 'dev',
      text: 'Can you write a guide to starting a podcast?\n\nWrite a guide to starting a podcast. Cover choosing a format, microphones and recording software, editing, publishing to podcast apps, and growing an audience. Deliver as a PDF report with an introduction, sections by step, and a brief summary.',
    },
    {
      id: 'watches',
      split: 'dev',
      text: 'Can you create a research document about wristwatch movements?\n\nCreate a research document about types of wristwatch movements. Research and cover hand-wound mechanical, automatic, quartz, and solar movements, including how each works, accuracy, servicing, and cost. Deliver as a Word document (.docx) with a clear structure: introduction, sections by movement type, and a brief summary.',
    },
    {
      id: 'mattresses',
      split: 'test',
      text: 'Can you put together a report on choosing a mattress?\n\nPut together a report on how to choose a mattress. Cover the main types (memory foam, pocket sprung, latex, and hybrid), firmness, sleeping positions, trial periods, and price ranges. Deliver as a Word document (.docx) with an introduction, sections by mattress type, and a brief summary.',
    },
    {
      id: 'jigsaws',
      split: 'test',
      text: 'Can you create a research document about how jigsaw puzzles are made?\n\nCreate a research document about how jigsaw puzzles are made. Research and cover how puzzles began, how images are printed and cut, cardboard versus wood, piece counts, and how to choose one. Deliver as a PDF report with a clear structure: introduction, sections by topic, and a brief summary.',
    },
  ];

export interface WorkProduct {
  surface: 'shared' | 'workspace';
  /** Workspace path, or the shared-library path under the bench's own root. */
  path: string;
  title: string;
  body: string;
}

export const WORK_PRODUCTS: readonly WorkProduct[] = [
  {
    surface: 'workspace',
    path: 'documents/task-14/report.md',
    title: 'Office chairs: a research document',
    body: 'Introduction. This research document compares the main types of office chairs for the second-floor refit. Sections by chair type: task chairs with adjustable arms, mesh-back ergonomic chairs, kneeling chairs, and saddle stools, each with its typical uses, price range, and how long it lasts. Summary: buy mesh-back chairs for the open desks and keep two saddle stools for the standing benches. Delivered as a Word document (.docx).',
  },
  {
    surface: 'workspace',
    path: 'planning/outline.md',
    title: 'Outline',
    body: 'Onboarding handbook outline. Introduction: who the handbook is for and how to use it. Sections by topic: accounts and passwords, expenses, holidays, desk booking. A brief summary and a checklist at the end. Deliver as a Word document (.docx) and a one-page PDF.',
  },
  {
    surface: 'workspace',
    path: 'decks/q3-supplier-review/deck.md',
    title: 'Q3 supplier review',
    body: 'Introduction: why we review suppliers every quarter. Delivery times by supplier type: stationery, printing, cleaning. Costs and the origins of complaints. Summary slide: renew two contracts and retender the printing work. Exported as a PowerPoint (.pptx) with speaker notes.',
  },
  {
    surface: 'workspace',
    path: 'reports/night-shift-report.md',
    title: 'Night shift report',
    body: 'Overnight the crew indexed 412 new files, drafted two research documents and converted them to Word (.docx), and left three PowerPoint decks waiting for review. Sources were logged for each document. One conversion failed on an embedded image and was retried. Summary: nothing needs your attention before nine.',
  },
  {
    surface: 'workspace',
    path: 'prompts/prompts-done.md',
    title: 'Prompts done',
    body: 'Create a research document about types of office chairs, with an introduction, sections by chair type, and a brief summary, delivered as a Word document. Make a PowerPoint for the Q3 supplier review. Write a one-page PDF summary of the staff survey. Turn the onboarding outline into a handbook with clear sections.',
  },
  {
    surface: 'shared',
    path: 'social/post-drafts.md',
    title: 'Social post drafts',
    body: 'Launch week: our new research guides are here, with clear introductions, sections that get to the point, and a brief summary you can share. Follow-up post: download the Word or PDF version from our site. Third post: a short video showing how a guide is put together.',
  },
  {
    surface: 'shared',
    path: 'about-our-document-tools.md',
    title: 'About our document tools',
    body: 'Our document tools turn Markdown into Word documents (.docx), PowerPoint decks (.pptx), and PDFs. Each export keeps headings as a clear structure, from the introduction through each section to the summary, and embeds images and tables. Use them to publish research, reports, and handouts.',
  },
  {
    surface: 'shared',
    path: 'newsletter/october-issue.md',
    title: 'October newsletter',
    body: 'In this issue: a summary of the staff survey, the new desk booking rules, and a research roundup with sections by team. The full report is attached as a Word document, and the slides from the all-hands are in the shared drive as a PowerPoint.',
  },
];
