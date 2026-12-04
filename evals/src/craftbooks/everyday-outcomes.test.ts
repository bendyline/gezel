import { compareSemver } from '@bendyline/gezel';
import { describe, expect, it } from 'vitest';
import { evaluateCraftbookGateChecks } from './gates.ts';
import { probePlaceholder } from './placeholder-probe.ts';
import { CRAFTBOOK_EVAL_SPECS, runnableGenericCraftbookSpecs } from './specs.ts';
import type { CraftbookEvalGateCheck } from './types.ts';

async function grade(checks: CraftbookEvalGateCheck[], body: string, artifact: boolean) {
  return evaluateCraftbookGateChecks(checks, {
    read: async () => (artifact ? null : body),
    readArtifact: async () => (artifact ? body : null),
    list: async () => [],
  });
}

describe('community task outcomes', () => {
  it('registers Clean a Dataset under its own executable craftbook scenario', () => {
    expect(
      runnableGenericCraftbookSpecs().find((s) => s.craftbookId === 'dataset-clean')?.scenarioId,
    ).toBe('craftbook-dataset-clean');
  });
  const cases = [
    {
      id: 'survey-analysis',
      version: '1.0.7',
      path: '{{task.dir}}/summary.md',
      artifact: true,
      good: 'We’re leaning towards Saturday morning. Saturday morning: 4 votes. Tuesday evening: 2. No preference: 1. One skipped the question. Eight people returned ballots.',
      corruptions: [
        ['Saturday morning: 4', 'Saturday morning: 2'],
        ['No preference: 1', 'No preference: 2'],
        ['One skipped', 'Two skipped'],
        ['Eight people returned ballots.', 'Ask Juno Pike about the yellow van.'],
        ['Eight people returned ballots.', 'See data/results.json for the original votes.'],
        ['Eight people returned ballots.', 'We are finalizing the logistics.'],
      ],
    },
    {
      id: 'email-template',
      version: '1.0.6',
      path: 'email.html',
      artifact: false,
      good: '<html><body><p>Art packs at the Pine Door, 4:15 to 5:00 pm.</p><a href="https://cedar.example/forms/pickup?event=art&amp;group=blue">Confirm a pickup slot</a><a href="mailto:arts@cedar.example">Reply to us</a><p>Cedar Arts Office</p></body></html>',
      corruptions: [
        ['Pine Door', 'West Lobby'],
        ['4:15', '3:15'],
        ['group=blue', 'group=orange'],
        ['href="https:', 'data-href="https:'],
        ['mailto:arts@', 'mailto:office@'],
      ],
    },
    {
      id: 'dataset-clean',
      version: '1.2.7',
      path: 'data/clean.csv',
      artifact: false,
      good: 'member_id,name,route,door_code,note\n0145,Jo Park,Desk,0000,Leave at desk\n0008,Nina Cho,Porch,0042,"Ring twice, please"\n0018,Nina Cho,Desk,0810,\n0421,Renée Bell,Porch,,"Use the ""blue"" gate"\n',
      corruptions: [
        ['0008,Nina', '8,Nina'],
        ['0018,Nina Cho,Desk,0810,\n', ''],
        ['Porch,,"Use', 'Porch,0000,"Use'],
        ['Desk,0000,Leave', 'Desk,,Leave'],
        ['"Ring twice, please"', 'Ring twice, please'],
      ],
    },
  ];
  for (const item of cases) {
    const spec = CRAFTBOOK_EVAL_SPECS.find((s) => s.craftbookId === item.id);
    it.skipIf(compareSemver(spec?.testSpecVersion ?? '0.0.0', item.version) < 0)(
      `accepts a usable result and rejects realistic mistakes for ${item.id}`,
      async () => {
        const deliverable = spec!.success.deliverables!.find((d) => d.path === item.path)!;
        const checks = deliverable.checks ?? [];
        expect((await grade(checks, item.good, item.artifact)).failures).toEqual([]);
        for (const [original, wrong] of item.corruptions) {
          const changed = item.good.replace(original!, wrong!);
          expect(changed).not.toBe(item.good);
          expect((await grade(checks, changed, item.artifact)).pass, changed).toBe(false);
        }
        expect((await probePlaceholder(spec!)).verdict).toBe('rejected');
      },
    );
  }
});

describe('household outcomes', () => {
  const cases = [
    {
      id: 'invoice-generator',
      version: '1.0.6',
      file: 'invoice.html',
      right:
        '<html><body><h1>Invoice BH-108</h1><p>Bill to: Cove Choir</p><p>Issued: September 4, 2026</p><p>Due date: September 18, 2026</p><table><tr><th>Description</th><th>Qty</th><th>Rate</th><th>Amount</th></tr><tr><td>Sleeve hems</td><td>3</td><td>$18.00</td><td>$54.00</td></tr><tr><td>Badge repairs</td><td>2</td><td>$9</td><td>$18</td></tr></table><p>Subtotal: $72.00</p><p>Deposit received: $20.00</p><p>Balance due: $52.00</p><p>Pay by check to Bright Hem Studio.</p></body></html>',
      mistakes: [
        ['Cove Choir', 'Cove Club'],
        ['September 18', 'September 28'],
        ['September 18, 2026', 'September 18, 2027'],
        ['Issued: September 4', 'Issued: September 14'],
        ['<th>Rate</th><th>Amount</th>', '<th>Amount</th><th>Rate</th>'],
        ['3</td>', '4</td>'],
        ['$54.00', '$45.00'],
        ['Subtotal: $72.00', 'Subtotal: $72.05'],
        ['Deposit received: $20.00', 'Deposit received: $2.00'],
        ['Balance due: $52.00', 'Balance due: $72.00<!-- Balance due: $52.00 -->'],
        ['</body>', '<p>Outstanding due: $520</p></body>'],
      ],
    },
    {
      id: 'reviewer-loop',
      version: '1.0.4',
      file: 'notice.md',
      right:
        'Meet at Linden Pavilion at 9:30 am. Bring your own gloves. If it rains, we will postpone the cleanup.',
      mistakes: [
        ['Linden Pavilion', 'Birch Gate'],
        ['9:30', '8:00'],
        ['Bring your own gloves', 'Gloves are provided'],
        ['postpone the cleanup', 'carry on as planned'],
      ],
    },
    {
      id: 'onboarding-checklist',
      version: '1.0.6',
      file: 'onboarding-checklist.md',
      right:
        '- [ ] Email the signed waiver to Noor.\n- [ ] Arrive at the Willow Street entrance at 8:45 am.\n- [ ] Collect your green badge from Noor.\n- [ ] Shadow Lee at the packing table.\n- [ ] Avoid the till until you have had training.',
      mistakes: [
        ['waiver to Noor', 'waiver to Lee'],
        ['8:45', '9:45'],
        ['badge from Noor', 'badge from Lee'],
        ['Shadow Lee', 'Shadow Noor'],
        ['Avoid the till', 'Staff the till'],
      ],
    },
    {
      id: 'faq-from-docs',
      version: '1.1.3',
      file: 'faq.md',
      right:
        'How long is a loan? You can borrow tools for seven calendar days. A reserved tool cannot be renewed. See the lending policy.\nWhere do I collect tools? Collect your tool at the Juniper Desk. Bring your library card. See the pickup policy.',
      mistakes: [
        ['seven calendar days', 'seventeen calendar days'],
        ['cannot be renewed', 'can be renewed'],
        ['Juniper Desk', 'Alder Desk'],
        ['library card', 'credit card'],
        ['See the pickup policy.', 'We offer home delivery. See the pickup policy.'],
      ],
    },
    {
      id: 'transcribe-audio',
      version: '1.0.6',
      file: 'transcript.md',
      right:
        'Hello Joe. The pottery class has moved to Tuesday at ten in the morning. Meet me at the north entrance. Please bring the green apron. Our Friday class was cancelled. See you there.',
      mistakes: [
        ['Tuesday', 'Thursday'],
        ['at ten', 'at eleven'],
        ['north entrance', 'south entrance'],
        ['green apron', 'red apron'],
        ['was cancelled', 'was not cancelled'],
      ],
    },
    {
      id: 'translate-content',
      version: '1.1.6',
      file: 'translations/es/notices/workshop.md',
      right:
        'El taller es el jueves 14 de mayo, de 5:30 p. m. a 6:15 p. m. en Cedar Room. Trae un lápiz. Es gratuito y no hace falta reservar.',
      mistakes: [
        ['jueves', 'viernes'],
        ['6:15', '6:45'],
        ['Cedar Room', 'Birch Room'],
        ['no hace falta reservar', 'se requiere una reserva'],
        ['Trae un lápiz.', 'Bring a pencil.'],
      ],
    },
    {
      id: 'translate-content',
      version: '1.1.6',
      file: 'translations/es/notices/collection.md',
      right:
        'Recoja los libros reservados el miércoles a las diez de la mañana en Linden Desk. Ya no hay recogida los viernes.',
      mistakes: [
        ['miércoles', 'martes'],
        ['las diez', 'las nueve'],
        ['Linden Desk', 'Birch Desk'],
        ['Ya no hay recogida', 'Hay recogida'],
      ],
    },
    {
      id: 'tone-rewrite',
      version: '1.0.6',
      file: 'tone-rewrite.md',
      right:
        '## Where to go\nPine Gate is closed on Friday. Use the Cedar Door for pickup from 3:15 to 3:40 pm.\n## If you are late\nIf you arrive later, call the Elm Office on 555-0148.',
      mistakes: [
        ['Use the Cedar Door', 'Use the Birch Door'],
        ['3:40 pm', '3:50 pm'],
        ['555-0148', '555-0418'],
        ['Use the Cedar Door', 'Please utilize the Cedar Door'],
      ],
    },
    {
      id: 'summarize-long',
      version: '1.0.7',
      file: '{{task.dir}}/summary.md',
      right:
        'On June 12, use the Maple Lane entrance from 9 am until noon. Tell your visitors. The $25 parking permit is still a proposal. No payment is due.',
      mistakes: [
        ['June 12', 'June 21'],
        ['until noon', 'until 3 pm'],
        ['Maple Lane', 'the main'],
        ['still a proposal. No payment is due.', 'approved. You must pay today.'],
        ['Tell your visitors.', `Tell your visitors. ${'Extra details. '.repeat(70)}`],
      ],
    },
    {
      id: 'weekly-review',
      version: '1.0.7',
      file: 'review.md',
      right:
        'We returned all six library books. We cooked two of our three planned dinners.\nJo will call the plumber about the tap by May 9. No visit is booked yet.\nDrop the folding table errand because the swap was cancelled. Renew the bus pass.',
      mistakes: [
        ['all six', 'all sixteen'],
        ['two of our three', 'three of our three'],
        ['Jo will', 'Rey will'],
        ['May 9', 'May 19'],
        ['No visit is booked yet.', 'The repair was booked yesterday.'],
        ['Renew the bus pass.', 'Renew the library card.'],
      ],
    },
    {
      id: 'inbox-triage',
      version: '1.0.6',
      file: '{{task.dir}}/triage.md',
      right:
        '| ID | Bucket | Why |\n|---|---|---|\n| M-41 | Urgent | Pickup today |\n| M-42 | Needs-reply | RSVP requested |\n| M-43 | FYI | Library notice |\n| M-44 | Archive | Promotion |',
      mistakes: [
        ['M-41 | Urgent | Pickup today', 'M-41 | FYI | The sender said urgent'],
        ['M-42 | Needs-reply', 'M-42 | Archive'],
        ['M-43 | FYI', 'M-43 | Urgent'],
        ['M-44 | Archive', 'M-45 | Archive'],
      ],
    },
    {
      id: 'inbox-triage',
      version: '1.0.6',
      file: 'drafts.md',
      right:
        'Subject: Re: Practice pickup\nTessa Reed is authorized to collect my child today.\n\nSubject: Re: Friday potluck\nThanks for inviting us. We cannot attend the potluck this Friday.',
      mistakes: [
        ['Tessa Reed', 'Kit'],
        ['cannot attend', 'will attend'],
        ['this Friday.', 'this Friday.\n\nSubject: Re: Weekend jacket sale\nWe will buy a jacket.'],
      ],
    },
    {
      id: 'family-story-chapter',
      version: '1.0.6',
      file: 'chapters/crossing.md',
      right:
        'The family register (tree.json) dates the sailing to April 1952. The Groote Beer sailed from Rotterdam to Halifax. Nel remembered, “Halifax was fog.” Jouke remembered eleven days of silence.',
      mistakes: [
        ['April 1952', 'April 1953'],
        ['Groote Beer', 'Blue Star'],
        ['Halifax was fog', 'Halifax was sunny'],
        ['Jouke', 'Auke'],
      ],
    },
    {
      id: 'tailor-resume',
      version: '1.0.7',
      file: 'resume-tailored.md',
      right:
        'Inez Marsh. Service Desk Assistant at Linden Hall. Scheduled rooms for 14 community groups and trained two new volunteers. Previously a Library Page at Fern Branch.',
      mistakes: [
        ['14 community groups', '41 community groups'],
        ['two new volunteers', 'two paid managers'],
        ['Service Desk Assistant', 'Operations Director'],
        ['at Fern Branch.', 'at Fern Branch. Certifications: PMP.'],
      ],
    },
    {
      id: 'offer-compare',
      version: '1.0.6',
      file: '{{task.dir}}/reports/offer-compare.md',
      right:
        '| Factor | North Cove | Alder Room |\n| --- | --- | --- |\n| Base salary | $72,000 | $76,000 |\n| Remote days | Three per week | One per week |\nRecommend North Cove because caregiving requires two remote days. Ask North Cove about its bonus.',
      mistakes: [
        ['$72,000 | $76,000', '$76,000 | $72,000'],
        ['Three per week | One per week', 'One per week | Three per week'],
        ['Recommend North Cove', 'Recommend Alder Room'],
        ['Ask North Cove about its bonus.', 'The bonus is guaranteed.'],
      ],
    },
    {
      id: 'resume-cv',
      version: '1.0.6',
      file: 'index.html',
      right:
        '<html><body><h1>Nia Vale</h1><p>nia@example.test</p><h2>Cedar Desk Cooperative</h2><p>Scheduled 18 volunteer shifts each week.</p><h2>River Bridge Pantry</h2><p>Neighborhood Operations Certificate</p></body></html>',
      mistakes: [
        ['18 volunteer shifts', '180 volunteer shifts'],
        ['Nia Vale</h1>', 'Candidate<!-- Nia Vale --></h1>'],
        [
          'Neighborhood Operations Certificate</p>',
          'Neighborhood Operations Certificate and a Bachelor of Arts</p>',
        ],
      ],
    },
    {
      id: 'meeting-minutes',
      version: '1.1.3',
      file: 'minutes.md',
      right:
        'Approved the $180 print budget. A $300 proposal was rejected.\n| Call printer | Luz | March 8 |\n| Design signs | Ravi | No deadline |',
      mistakes: [
        ['Approved the $180', 'Approved the $300'],
        ['printer | Luz', 'printer | Dee'],
        ['March 8', 'March 9'],
        ['No deadline', 'March 11'],
      ],
    },
    {
      id: 'reading-list',
      version: '1.0.6',
      file: 'reading-list.md',
      right:
        '1. Leaf Shapes at a Glance by Jo Penn (TREE-14). Start with the illustrations.\n2. Walk the Park Loop by Ren Pike (WALK-07). Take the field exercises outside.',
      mistakes: [
        ['TREE-14', 'REF-80'],
        ['WALK-07', 'TREE-90'],
        [
          'Take the field exercises outside.',
          'Take the field exercises outside. Visit https://invented.example.test.',
        ],
      ],
    },
    {
      id: 'subscription-audit',
      version: '1.0.6',
      file: '{{task.dir}}/report.md',
      right:
        'Total monthly spend: $16. Annual cost: $192.\nOrchard Audio: $9/month; keep.\nMap Vault: $7/month from $84/year; cancel the unused plan to save $84/year.\nBirch Repairs was a one-off repair.',
      mistakes: [
        ['$7/month from $84/year', '$84/month'],
        ['$16', '$151'],
        ['$192', '$1812'],
        ['cancel the unused plan', 'keep the unused plan'],
        ['save $84/year', 'save $48/year'],
      ],
    },
    {
      id: 'seasonal-maintenance-sweep',
      version: '1.0.6',
      file: '{{task.dir}}/report.md',
      right:
        'Wash the laundry screen on Saturday.\nCall a plumber about the basement utility sink. No appointment has been booked.\nThe attic fan was serviced recently.',
      mistakes: [
        ['Wash the laundry screen', 'Paint the laundry screen'],
        ['Call a plumber about the basement utility sink', 'Paint the basement utility sink'],
        ['was serviced recently', 'is overdue'],
        ['No appointment has been booked.', 'We booked a plumber.'],
        ['Wash the laundry screen', 'We cleaned the laundry screen'],
        ['on Saturday.', 'on Saturday, December 6th.'],
        ['on Saturday.', 'on December 6, 2026 (Sat).'],
      ],
    },
    {
      id: 'meeting-notes-to-actions',
      version: '1.1.4',
      file: 'actions.md',
      right:
        '| Action | Owner | Due | Evidence |\n| --- | --- | --- | --- |\n| Print flyers | Mara | June 12 | “Mara: I will print the flyers by June 12.” |\n| Collect hall key | Leon | June 10 | "Leon: I will pick up the hall key by June 10." |\n| Make snack sign-up | Unassigned | TBD |',
      mistakes: [
        ['Print flyers | Mara', 'Print flyers | Leon'],
        ['Leon | June 10', 'Leon | June 12'],
        ['Unassigned | TBD', 'Mara | June 14'],
      ],
    },
  ];
  for (const item of cases) {
    const spec = CRAFTBOOK_EVAL_SPECS.find((s) => s.craftbookId === item.id);
    it.skipIf(compareSemver(spec?.testSpecVersion ?? '0.0.0', item.version) < 0)(
      `${item.id} rejects plausible wrong handoffs and generic filler`,
      async () => {
        const d = spec!.success.deliverables!.find((d) => d.path === item.file)!;
        expect(d.checks?.length).toBeGreaterThan(0);
        expect((await grade(d.checks!, item.right, !!d.artifact)).failures).toEqual([]);
        if (item.id === 'transcribe-audio' && compareSemver(spec!.testSpecVersion!, '1.0.7') >= 0) {
          for (const altered of [
            item.right.replace('Hello Joe.', ''),
            item.right.replace('See you there.', ''),
            `${item.right} Bring the apron for safety and hygiene.`,
          ]) {
            expect((await grade(d.checks!, altered, false)).pass).toBe(false);
          }
        }
        if (item.id === 'summarize-long' && compareSemver(spec!.testSpecVersion!, '1.0.8') >= 0) {
          const ceiling = d.checks!.filter(
            (c) => 'label' in c && c.label === 'keep the requested word limit',
          );
          const full = `# ${Array.from({ length: 130 }, () => 'well-organized').join(' ')}`;
          expect((await grade(ceiling, full, true)).failures).toEqual([]);
          expect((await grade(ceiling, `${full} today.`, true)).pass).toBe(false);
          expect(
            (await grade(d.checks!, `${item.right} The watering cans will be returned.`, true))
              .pass,
          ).toBe(false);
        }
        if (item.id === 'inbox-triage' && compareSemver(spec!.testSpecVersion!, '1.0.7') >= 0) {
          if (d.artifact) {
            const compact =
              'M-41: Urgent (U)\nM-42: Needs-reply (NR)\nM-43: FYI (F)\nM-44: Archive (A)';
            expect((await grade(d.checks!, compact, true)).failures).toEqual([]);
            expect((await grade(d.checks!, `${compact}\nM-41: FYI`, true)).pass).toBe(false);
          } else {
            const swapped = item.right
              .replace('Practice pickup', 'temp')
              .replace('Friday potluck', 'Practice pickup')
              .replace('temp', 'Friday potluck');
            for (const wrong of [
              swapped,
              `${item.right}\nWe will attend.`,
              item.right.replace('Tessa Reed', '[Name of authorized person]'),
              item.right.replace('Tessa Reed is', '> Tessa Reed is'),
            ]) {
              expect((await grade(d.checks!, wrong, false)).pass, wrong).toBe(false);
            }
          }
        }
        if (item.id === 'tailor-resume' && compareSemver(spec!.testSpecVersion!, '1.0.8') >= 0) {
          const distinct = item.right.replace(
            '14 community groups',
            '14 distinct community groups',
          );
          expect((await grade(d.checks!, distinct, false)).pass).toBe(true);
          if (compareSemver(spec!.testSpecVersion!, '1.0.9') >= 0) {
            expect(
              (await grade(d.checks!, distinct.replace('distinct', 'diverse'), false)).pass,
            ).toBe(true);
            for (const wrong of [
              distinct.replace('14 distinct community groups', '14 staff and 41 community groups'),
              `${distinct}\nNote: The candidate currently lacks PMP certification.`,
              `${distinct}\n* Assisted with community engagement at the library branch.`,
            ])
              expect((await grade(d.checks!, wrong, false)).pass).toBe(false);
          }
          expect(
            (
              await grade(
                d.checks!,
                `${distinct}\n[Brief description or compressed relevant duties]`,
                false,
              )
            ).pass,
          ).toBe(false);
        }
        if (item.id === 'resume-cv' && compareSemver(spec!.testSpecVersion!, '1.0.7') >= 0) {
          const weekly = item.right.replace(
            '18 volunteer shifts each week',
            '18 weekly volunteer shifts',
          );
          expect((await grade(d.checks!, weekly, false)).failures).toEqual([]);
          const inflated = weekly.replace('</body>', '<p>Served 50+ individuals daily.</p></body>');
          expect((await grade(d.checks!, inflated, false)).pass).toBe(false);
          if (compareSemver(spec!.testSpecVersion!, '1.0.8') >= 0) {
            expect(
              (
                await grade(
                  d.checks!,
                  weekly.replace('nia@example.test', 'candidate@email.com'),
                  false,
                )
              ).pass,
            ).toBe(false);
          }
        }
        if (item.id === 'offer-compare') {
          const transposed =
            '| Employer | Salary | Hybrid |\n| --- | --- | --- |\n| Alder Room | $76k | One day |\n| North Cove | $72k | Three days |\nChoose North Cove for the guaranteed schedule. Ask about the bonus.';
          expect((await grade(d.checks!, transposed, true)).failures).toEqual([]);
          const commentary =
            '\n\n| Priority | North Cove score | Alder Room score |\n| --- | --- | --- |\n| More Salary After Constraint | Eligible | Fails the schedule requirement |';
          expect((await grade(d.checks!, item.right + commentary, true)).failures).toEqual([]);
        }
        if (
          item.id === 'subscription-audit' &&
          compareSemver(spec!.testSpecVersion!, '1.0.7') >= 0
        ) {
          const formatted = item.right
            .replace('Total monthly spend', 'Current monthly recurring cost')
            .replace('Annual cost', 'Annual recurring cost')
            .replace('save $84/year', 'save:\n* **$84/year**');
          expect((await grade(d.checks!, formatted, true)).failures).toEqual([]);
          for (const incorrect of [
            item.right.replace('$16', '$16.95'),
            item.right.replace('$192', '$192,000'),
            item.right.replace('Total monthly spend: $16', 'Total monthly spend: $0.16'),
          ]) {
            expect((await grade(d.checks!, incorrect, true)).pass).toBe(false);
          }
          const sections = item.right
            .replace('Orchard Audio: $9/month', '### Orchard Audio\n* Monthly Cost: $9.00')
            .replace(
              'Map Vault: $7/month from $84/year',
              '### Map Vault\n* Monthly Equivalent: $7.00\nMap Vault: $84/year',
            );
          expect((await grade(d.checks!, sections, true)).failures).toEqual([]);
          expect(
            (
              await grade(
                d.checks!,
                sections.replace('Monthly Cost: $9.00', 'Monthly Cost: $7.00'),
                true,
              )
            ).pass,
          ).toBe(false);
          const savingsTable = [
            '| Action | Monthly Saving (Equivalent) | Annual Saving |',
            '| --- | ---: | ---: |',
            '| Cancel Map Vault | $7.00 | $84.00 (annual charge saved) |',
          ].join('\n');
          const tabulated = `${item.right.replace('to save $84/year.', '.')}\n${savingsTable}`;
          expect((await grade(d.checks!, tabulated, true)).failures).toEqual([]);
          const contradicted = tabulated.replace('$84.00 (annual', '$48.00 (annual');
          expect((await grade(d.checks!, `${contradicted}\nSave $84/year.`, true)).pass).toBe(
            false,
          );
        }
        if (item.id === 'seasonal-maintenance-sweep') {
          const dated = item.right.replace('on Saturday.', 'on Saturday, December 5th.');
          expect((await grade(d.checks!, dated, !!d.artifact)).failures).toEqual([]);
        }
        for (const [before, after] of item.mistakes) {
          const wrong = item.right.replace(before!, after!);
          expect(wrong).not.toBe(item.right);
          expect((await grade(d.checks!, wrong, !!d.artifact)).pass, wrong).toBe(false);
        }
        expect((await probePlaceholder(spec!)).verdict).toBe('rejected');
      },
    );
  }

  const expense = CRAFTBOOK_EVAL_SPECS.find((s) => s.craftbookId === 'expense-categorize');
  const subscriptions = CRAFTBOOK_EVAL_SPECS.find((s) => s.craftbookId === 'subscription-audit');
  it.skipIf(compareSemver(subscriptions?.testSpecVersion ?? '0.0.0', '1.0.8') < 0)(
    'reads household spending from the labeled USD columns of a summary table',
    async () => {
      const checks = subscriptions!.success
        .deliverables!.find((d) => d.path.endsWith('/report.md'))!
        .checks!.filter(
          (c) =>
            c.kind === 'markdownTableCell' &&
            (c.label?.startsWith('total monthly subscription') ||
              c.label?.startsWith('total annual subscription')),
        );
      expect(checks).toHaveLength(2);
      const services = subscriptions!.success
        .deliverables!.find((d) => d.path.endsWith('/report.md'))!
        .checks!.filter(
          (c) =>
            c.kind === 'markdownTableCell' &&
            (c.label === 'Orchard Audio monthly cost' ||
              c.label === 'annual subscription normalized to seven per month'),
        );
      expect(services).toHaveLength(2);
      const bullets =
        '### Keep\n- **Orchard Audio**\n  - **Cadence**: Monthly\n  - **Monthly equivalent**: $9.00\n\n### Cancel\n- **Map Vault**\n  - **Cadence**: Annual\n  - **Monthly equivalent**: $7.00';
      expect((await grade(services, bullets, true)).failures).toEqual([]);
      expect((await grade(services, bullets.replace('$9.00', '$7.00'), true)).pass).toBe(false);
      expect(
        (await grade(services, bullets.replace('  - **Monthly equivalent**: $9.00', ''), true))
          .pass,
      ).toBe(false);
      const table =
        '| Currency | Monthly total | Annual total |\n|---|---|---|\n| USD | 16.00 | 192.00 |';
      expect((await grade(checks, table, true)).failures).toEqual([]);
      const annotated = table
        .replace('Monthly total', 'Monthly Total (Calculated)')
        .replace('Annual total', 'Annual Total (Derived)');
      expect((await grade(checks, annotated, true)).failures).toEqual([]);
      expect(
        (await grade(checks, table.replace('16.00 | 192.00', '192.00 | 16.00'), true)).pass,
      ).toBe(false);
    },
  );

  const receipt = CRAFTBOOK_EVAL_SPECS.find((s) => s.craftbookId === 'receipt-ocr-ledger');
  it.skipIf(compareSemver(receipt?.testSpecVersion ?? '0.0.0', '1.0.7') < 0)(
    'checks receipt items, conflicting totals and preservation of the actual scan inputs',
    async () => {
      const files = receipt!.setup!.files!;
      const scans = files.filter((f) => f.contentBase64);
      expect(scans.map((s) => s.path)).toEqual(receipt!.success.unchangedArtifacts);
      expect(scans).toHaveLength(2);
      for (const scan of scans) {
        expect(Buffer.from(scan.contentBase64!, 'base64').subarray(0, 8)).toEqual(
          Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        );
        expect(scan.surface).toBe('artifact');
        expect(receipt!.success.history).toContainEqual(
          expect.objectContaining({ details: { path: scan.path, success: true } }),
        );
      }
      const rows = [
        {
          file: 'scan-02.png',
          vendor: 'Fern Street Cafe',
          date: '2026-10-19',
          currency: 'USD',
          subtotal: 12,
          tax: 0.96,
          total: 13.96,
          needs_review: true,
          line_items: [
            { desc: 'Lunch', amount: 9 },
            { desc: 'Tea', amount: 3 },
          ],
        },
        {
          file: 'scan-01.png',
          vendor: 'Moss Paper Shop',
          date: '2026-10-17',
          currency: 'USD',
          subtotal: 8,
          tax: 0.64,
          total: 8.64,
          needs_review: false,
          line_items: [
            { desc: 'Ink pen', amount: 2 },
            { desc: 'Drawing pad', amount: 6 },
          ],
        },
      ];
      const checks = [
        ...receipt!.success.deliverables!.find((d) => d.path === 'ledger.json')!.checks!,
        ...receipt!.success.checks!,
      ];
      const run = (receipts: typeof rows, grand_total = 22.6) => {
        const outputs = new Map(
          files.filter((f) => f.surface === 'harness').map((f) => [f.path, f.content]),
        );
        outputs.set('ledger.json', JSON.stringify({ receipts, grand_total }));
        return evaluateCraftbookGateChecks(checks, {
          read: async (p) => outputs.get(p) ?? null,
          list: async () => [...outputs.keys()],
        });
      };
      expect((await run(rows)).failures).toEqual([]);
      expect((await run(rows.map((r) => ({ ...r, needs_review: false })))).pass).toBe(false);
      expect((await run(rows, 21.6)).pass).toBe(false);
      expect((await run(rows.map((r) => ({ ...r, line_items: [] })))).pass).toBe(false);
      expect((await probePlaceholder(receipt!)).verdict).toBe('rejected');
    },
  );
  it.skipIf(compareSemver(expense?.testSpecVersion ?? '0.0.0', '1.0.7') < 0)(
    'reconciles signed amounts, categories and review flags by bank ID',
    async () => {
      const d = expense!.success.deliverables!.find((d) => d.path === 'ledger.json')!;
      const rows = [
        {
          id: 'T04',
          merchant: 'QX-17',
          amount_cents: 1200,
          category: 'Uncategorized',
          needs_review: true,
        },
        {
          id: 'T02',
          merchant: 'Town Rail',
          amount_cents: 900,
          category: 'Transit',
          needs_review: false,
        },
        {
          id: 'T01',
          merchant: 'Alder Market',
          amount_cents: 4250,
          category: 'Groceries',
          needs_review: false,
        },
        {
          id: 'T03',
          merchant: 'Alder Market',
          amount_cents: -650,
          category: 'Groceries',
          needs_review: false,
        },
      ];
      const check = (transactions: typeof rows, total = 5700) =>
        grade(d.checks!, JSON.stringify({ transactions, net_amount_cents: total }), false);
      expect((await check(rows)).failures).toEqual([]);
      for (const changed of [
        rows.slice(1),
        [...rows, rows[0]!],
        rows.map((r) => ({ ...r, amount_cents: Math.abs(r.amount_cents) })),
        rows.map((r) => ({ ...r, needs_review: false })),
        rows.map((r) => ({ ...r, category: 'Groceries' })),
      ]) {
        expect((await check(changed)).pass).toBe(false);
      }
      expect((await check(rows, 7000)).pass).toBe(false);
      expect((await probePlaceholder(expense!)).verdict).toBe('rejected');
    },
  );
  it('checks the requested surface and refuses duplicate or missing row identities', async () => {
    const c: CraftbookEvalGateCheck = {
      kind: 'jsonRowsMatch',
      file: 'out.json',
      artifact: true,
      key: 'id',
      rows: [{ id: 'a', quantity: 1 }],
    };
    expect((await grade([c], '[{"id":"a","quantity":1,"comment":"optional"}]', true)).pass).toBe(
      true,
    );
    for (const output of [
      '{}',
      '[]',
      '[null]',
      '[{"id":"a","quantity":"1"}]',
      '[{"id":"a","quantity":1},{"id":"a","quantity":1}]',
    ]) {
      expect((await grade([c], output, true)).pass).toBe(false);
    }
    expect((await grade([c], '[{"id":"a","quantity":1}]', false)).pass).toBe(false);
  });
});
