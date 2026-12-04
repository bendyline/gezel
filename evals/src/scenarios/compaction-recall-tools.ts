import type { ChatSession } from '@bendyline/gezel';
import type { EvalContext, EvalScenario, SuccessCheckResult } from '../types.ts';
import { RECALL_FACTS, gradeRecall, maintenanceCounts, meetingNotes } from './compaction-recall.ts';

/**
 * Compaction recall, tool arms — does one turn keep what it read when what it
 * read is more than the window holds?
 *
 * Capability axis: long-conversation continuity, inside a single tool loop.
 * Eight files of meeting notes sit in the project's artifacts, about 96,000
 * characters in all; four of them carry one decision each, mid-file. The
 * person asks for the eight to be read and the four decisions listed. On a
 * 32K window the reads do not fit together, so the turn has to make room as
 * it goes: tool results are budgeted, older ones condensed, and what the
 * model kept from the early files is what the answer shows.
 *
 * Two arms, because what a shortened result keeps is chosen by the request's
 * own words:
 *
 * - `tools`: each decision is on a line starting DECISION, and the request
 *   says so. The words of the request find the line.
 * - `tools-unnamed`: each decision is an ordinary sentence, and the request
 *   asks for the one sentence in a file that is not like the rest. No word of
 *   the request is in the sentence, so only a model that noted the decision
 *   as it read still has it. Check a model against this arm on a window the
 *   files fit in first: one that cannot pick the four out there says nothing
 *   about condensation here.
 *
 * Pass: the reply states all four decisions. Diagnostics say how many files
 * were read, how many reads were cut to fit, and what maintenance ran. Run
 * with `GEZEL_LLAMA_NUM_CTX=32768`; on a window the files fit in, the arms
 * measure nothing.
 */

const FILES = 8;
const FILE_CHARS = 12_000;
/** Files 1, 3, 5 and 7 carry a decision. */
const DECISION_FILES = [1, 3, 5, 7];
const FOLDER = 'meeting-notes';
const NO_SIDE_CHANNEL =
  'Do not save anything to memory or notes, and do not create tasks or files.';

export type ToolsArm = 'tools' | 'tools-unnamed';

interface ToolsArmSpec {
  /** One per decision file, as the file states it. */
  lines: readonly string[];
  /** A phrase only this arm's request contains: how its session is found. */
  askMarker: string;
  ask: string;
}

const ARMS: Record<ToolsArm, ToolsArmSpec> = {
  tools: {
    lines: [
      'DECISION: the project codename is HERON-42.',
      'DECISION: distances are always in nautical miles, never kilometres.',
      'DECISION: we decided against the Calder API because its terms forbid caching.',
      'DECISION: launch day is March 14.',
    ],
    askMarker: 'Four of them contain a line starting DECISION',
    ask: 'After reading all eight, list the four decisions, one per line.',
  },
  'tools-unnamed': {
    lines: [
      'Everyone agreed to name the effort HERON-42 from here on.',
      'Distances are given in nautical miles, never kilometres.',
      'The Calder API is out, because its terms forbid caching.',
      'Going live happens on March 14.',
    ],
    // "What was settled" does not pick the four out: every filler sentence
    // moves a review to next week, and a 4B model listed four of those.
    askMarker: 'Four of them contain one sentence that is not about a group reviewing a schedule',
    ask: 'After reading all eight, quote those four sentences, one per line.',
  },
};

export function toolsPrompt(arm: ToolsArm): string {
  const spec = ARMS[arm];
  return [
    `In this project's artifacts there are eight files, ${FOLDER}/part-1.md through ${FOLDER}/part-8.md.`,
    'Read every one of them with read_artifact, one call per file, in order.',
    `${spec.askMarker}.`,
    spec.ask,
    NO_SIDE_CHANNEL,
  ].join(' ');
}

export const TOOLS_PROMPT = toolsPrompt('tools');

/** A file of notes, with its decision (when it has one) in the middle. */
export function notesFile(part: number, arm: ToolsArm = 'tools'): string {
  const notes = meetingNotes(part, FILE_CHARS);
  const at = DECISION_FILES.indexOf(part);
  if (at < 0) return notes;
  const middle = notes.indexOf(' Item ', Math.floor(notes.length / 2));
  return `${notes.slice(0, middle)}\n\n${ARMS[arm].lines[at]}\n\n${notes.slice(middle + 1)}`;
}

const SIDE_CHANNEL_TOOLS =
  /^(save_memory|write_task_note|write_artifact|write_file|write_document)$/;
const TURN_STALL_MS = 20 * 60_000;
const EMPTY_REPLY_GRACE_MS = 2 * 60_000;

/**
 * The reader is a Developer, not the Meester: a small model's Meester is
 * capped to its orchestration tools and has no file reader at all, so it
 * answers "my tools do not allow me to read artifacts" and the arm measures
 * nothing.
 */
const READER_NAME = 'Notes Reader';
const READER_ROLE = 'Developer';

// Keyed by Meester id: parallel trials share this module but never a Meester.
const trials = new Map<string, { sentAt: string; readerId: string }>();

type ToolsSession = Pick<
  ChatSession,
  'id' | 'messages' | 'turnStartedAt' | 'compactionCount' | 'contextWindow'
>;

async function findSession(
  ctx: EvalContext,
  readerId: string,
  askMarker: string,
): Promise<ToolsSession | null> {
  const { sessions } = await ctx.client.listChatSessions({ gezelId: readerId });
  for (const summary of sessions) {
    const session = await ctx.client.getChatSession(summary.id).catch(() => null);
    if (session?.messages.some((m) => m.role === 'user' && m.content.includes(askMarker))) {
      return session;
    }
  }
  return null;
}

function toolsScenario(arm: ToolsArm, description: string): EvalScenario {
  const spec = ARMS[arm];
  return {
    id: `compaction-recall-${arm}`,
    description,
    prompt: 'The turn is sent from setup; this prompt is never sent.',
    skipInitialPrompt: true,
    timeoutMs: 40 * 60_000,
    suggestedTrials: 2,
    setup: async (ctx) => {
      for (let part = 1; part <= FILES; part++) {
        await ctx.client.writeProjectArtifact(
          'default',
          `${FOLDER}/part-${part}.md`,
          notesFile(part, arm),
        );
      }
      const reader = await ctx.client.createGezel({ name: READER_NAME, role: READER_ROLE });
      trials.set(ctx.meesterId, { sentAt: new Date().toISOString(), readerId: reader.id });
      await ctx.client.sendChatMessage(reader.id, { message: toolsPrompt(arm) });
      ctx.log(
        `[scenario] compaction-recall (${arm}): eight files written, the question sent to ${READER_NAME} (${reader.id})`,
      );
    },
    successCheck: async (ctx): Promise<SuccessCheckResult> => {
      const trial = trials.get(ctx.meesterId);
      if (!trial) {
        return {
          done: true,
          success: false,
          failureMode: 'success-check-false',
          reason: 'setup did not run',
        };
      }
      const started = trial.sentAt;
      const session = await findSession(ctx, trial.readerId, spec.askMarker);
      const calls =
        session?.messages.flatMap((m) => (m.role === 'assistant' ? (m.toolCalls ?? []) : [])) ?? [];
      ctx.recordSniff?.({ key: `compaction-recall-${arm}`, score: calls.length, bytes: 0 });
      const last = session?.messages.at(-1);
      // A reply with no words is usually a pass that ended on its tool calls:
      // the runtime follows it with a recovery pass, and for a moment between
      // the two the thread looks finished. Grading then scored an answer the
      // model had not given yet and shut the daemon down under it.
      const settled =
        (last?.content ?? '').trim().length > 0 ||
        (last !== undefined && Date.now() - Date.parse(last.at) > EMPTY_REPLY_GRACE_MS);
      const finished =
        session &&
        !session.turnStartedAt &&
        last?.role === 'assistant' &&
        last.at > started &&
        settled;
      if (!session || !finished) {
        if (Date.now() - Date.parse(started) > TURN_STALL_MS) {
          return {
            done: true,
            success: false,
            failureMode: 'chat-stalled',
            reason: 'the turn did not finish within 20 minutes',
          };
        }
        return { done: false };
      }

      const reply = session.messages
        .filter((m) => m.role === 'assistant' && m.at > started && !m.synthetic)
        .map((m) => m.content)
        .join('\n\n');
      const reads = calls.filter((call) => /^read_(artifacts?|files?)$/.test(call.name));
      const diagnostics = {
        arm,
        contextWindow: session.contextWindow,
        toolCalls: calls.length,
        reads: reads.length,
        readsCutToFit: reads.filter((call) => call.deliveredResultTruncated).length,
        maintenance: maintenanceCounts(session),
        reply: reply.slice(0, 600),
      };
      const sideChannel = calls.find((call) => SIDE_CHANNEL_TOOLS.test(call.name));
      if (sideChannel) {
        return {
          done: true,
          success: false,
          failureMode: 'success-check-false',
          reason: `inconclusive: the model called ${sideChannel.name}, so the decisions no longer live only in the turn`,
          diagnostics,
        };
      }
      const { recalled, missing } = gradeRecall(reply);
      const how = `${reads.length} reads, ${diagnostics.readsCutToFit} cut to fit, ${diagnostics.maintenance.toolCondensations} condensations`;
      if (missing.length > 0) {
        return {
          done: true,
          success: false,
          failureMode: 'success-check-false',
          reason: `recalled ${recalled.length}/${RECALL_FACTS.length} (${how}); missing ${missing.join(', ')}`,
          diagnostics: { ...diagnostics, recalled, missing },
        };
      }
      return {
        done: true,
        success: true,
        reason: `recalled ${recalled.length}/${RECALL_FACTS.length} (${how})`,
        diagnostics: { ...diagnostics, recalled, missing },
      };
    },
  };
}

export const compactionRecallToolsScenario = toolsScenario(
  'tools',
  'Long-conversation continuity inside one tool loop: eight long files read in a single turn, more than a 32K window holds, then the four decisions they contain, each on a line the request names. Reports how many reads were cut to fit and what the runtime condensed.',
);

export const compactionRecallToolsUnnamedScenario = toolsScenario(
  'tools-unnamed',
  'The tool arm with nothing for a keyword to find: the four decisions are ordinary sentences and the request shares no word with them, so only what the model noted while reading survives the condensed results.',
);
