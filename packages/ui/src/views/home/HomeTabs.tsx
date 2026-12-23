import type {
  MeesterStatusReport,
  NightShiftReviewResponse,
  Poppetje as PoppetjeStruct,
  Question,
} from '@bendyline/gezel';
import { type ReactNode, type Ref, useRef } from 'react';
import { useShowPoppetjes } from '../../components/useShowPoppetjes.js';
import * as Tabs from '../../primitives/Tabs.js';
import { useEffectiveTheme } from '../../theme.js';
import { HomeHeadline, HomeIntroDate } from './HomeIntroHeading.js';
import { IntroHandboekArticle } from './IntroHandboekArticle.js';
import { MeesterFigure } from './MeesterFigure.js';
import { MorningPanel } from './MorningPanel.js';
import { NightReviewPanel } from './NightReviewPanel.js';
import { type StartupHandover, StartupReadingOverlay } from './StartupReadingOverlay.js';
import { StatusReportPanel } from './StatusReportPanel.js';
import { TipOfDay } from './TipOfDay.js';
import { type HomeChip, type HomeNavView, givenMeesterName, greetingForHour } from './utils.js';

/** Home's tabs, in the order they stand. Home opens on `greeting`. */
export type HomeTab = 'greeting' | 'chat' | 'night' | 'recent' | 'make' | 'tour';

function Chips({ chips }: { chips: HomeChip[] }) {
  return (
    <div className="home-workshop-chips">
      {chips.map((c) =>
        c.onClick ? (
          <button
            key={c.label}
            type="button"
            className="home-workshop-chip home-workshop-chip-action"
            onClick={c.onClick}
            title={c.actionLabel}
            aria-label={c.actionLabel ? `${c.label}: ${c.actionLabel}` : c.label}
          >
            <span className="home-workshop-chip-dot" style={{ background: c.dot }} />
            {c.label}
          </button>
        ) : (
          <span key={c.label} className="home-workshop-chip">
            <span className="home-workshop-chip-dot" style={{ background: c.dot }} />
            {c.label}
          </span>
        ),
      )}
    </div>
  );
}

/**
 * Home: a row of connected tabs over one full-height surface. The greeting,
 * which the start screen can already draw, is the first tab; the conversation
 * with the meester, the night's review, recent work, Create and Help stand
 * beside it as its equals.
 *
 * The conversation stays mounted and laid out behind the other tabs, so a
 * draft, a streaming reply and the reading position survive a look at one.
 * There is no stored user name, so the greeting's fallback headline is the
 * time-of-day greeting only.
 */
export function HomeTabs({
  chat,
  chatRef,
  showTabs = true,
  lead,
  chips,
  meesterName,
  meesterPoppetje,
  meesterIcon,
  meesterIconOverride,
  tab,
  startupReading,
  onLeaveStartupReading,
  onTabChange,
  statusReport,
  statusOutOfDate,
  statusRunning,
  onRunStatusReport,
  nightReview,
  morning,
  makeSomething,
  recentWork,
  invite,
  onNavigate,
}: {
  /** The conversation: the Chat tab's surface. */
  chat: ReactNode;
  chatRef?: Ref<HTMLDivElement>;
  /** Off while the meester welcomes someone new: the welcome is all of Home. */
  showTabs?: boolean;
  /** What stands in the tab row's place while there are no tabs. */
  lead?: ReactNode;
  chips: HomeChip[];
  meesterName: string;
  meesterPoppetje: PoppetjeStruct | null;
  meesterIcon: string | null;
  meesterIconOverride: boolean;
  tab: HomeTab;
  startupReading?: { tab: HomeTab; node: HTMLElement; handover: StartupHandover };
  onLeaveStartupReading?: () => void;
  onTabChange: (tab: HomeTab) => void;
  statusReport?: MeesterStatusReport | null;
  /**
   * Something the report describes as waiting on the person has been settled
   * since it was written. Its headline gives way to the greeting, and the
   * panel says it is out of date until the next report.
   */
  statusOutOfDate?: boolean;
  statusRunning?: boolean;
  onRunStatusReport?: () => void;
  /** Last night's review, when fresh and non-empty (parent applies decay). */
  nightReview?: NightShiftReviewResponse | null;
  /** The unanswered morning card leads the Night shift tab until dismissed. */
  morning?: {
    question: Question;
    review: NightShiftReviewResponse | null;
    onAnswered?: (q: Question) => void;
  } | null;
  makeSomething?: ReactNode;
  recentWork?: ReactNode;
  /**
   * A question for the greeting itself (which folders to look after), asked
   * under the headline. The greeting, not the conversation, is where it
   * waits: in the thread it was appended under the first result and scrolled
   * it away.
   */
  invite?: ReactNode;
  onNavigate?: (view: HomeNavView) => void;
}) {
  const showPoppetjes = useShowPoppetjes();
  const mode = useEffectiveTheme();
  const now = new Date();
  const greeting = greetingForHour(now.getHours());
  const report = statusReport ?? null;
  const handleCta = () => {
    const target = report?.cta?.target;
    if (!target) return;
    if (target.kind === 'view') {
      onNavigate?.(target.view);
    } else if (target.kind === 'project') {
      window.dispatchEvent(
        new CustomEvent('gezel:open-tab', {
          detail: { kind: 'project', id: target.projectId, activate: true },
        }),
      );
    } else {
      window.dispatchEvent(
        new CustomEvent('gezel:open-tab', {
          detail: { kind: 'task', ref: target.taskRef, activate: true },
        }),
      );
    }
  };
  const chatWith = givenMeesterName(meesterName);
  const tabs: { value: HomeTab; label: ReactNode }[] = [
    { value: 'greeting', label: greeting },
    {
      value: 'chat',
      // The name is the first thing to go when the row is short of room.
      label: (
        <>Chat {chatWith && <span className="home-workshop-tab-with">with {chatWith}</span>}</>
      ),
    },
  ];
  if (morning || nightReview || startupReading?.tab === 'night')
    tabs.push({ value: 'night', label: 'Night shift' });
  if (recentWork) tabs.push({ value: 'recent', label: 'Recent work' });
  if (makeSomething) tabs.push({ value: 'make', label: 'Create' });
  tabs.push({ value: 'tour', label: 'Help' });
  const activeTab = !showTabs ? 'chat' : tabs.some((t) => t.value === tab) ? tab : 'greeting';
  const startupCopy = startupReading?.tab === activeTab ? startupReading : undefined;
  const live = useRef<HTMLDivElement>(null);

  return (
    <Tabs.Root
      value={activeTab}
      onValueChange={(value) => onTabChange(value as HomeTab)}
      className="home-workshop-stage"
      data-testid="home-tabs"
    >
      {showTabs ? (
        <div className="home-workshop-tabbar">
          <Tabs.List className="home-workshop-tabs" aria-label="Home">
            {tabs.map(({ value, label }) => (
              <Tabs.Trigger
                key={value}
                value={value}
                className="home-workshop-tab"
                data-home-tab={value}
              >
                <span className="home-workshop-tab-label">{label}</span>
              </Tabs.Trigger>
            ))}
          </Tabs.List>
          {chips.length > 0 && <Chips chips={chips} />}
        </div>
      ) : (
        lead
      )}

      <Tabs.Content
        ref={chatRef}
        value="chat"
        forceMount
        // Everything in it takes focus itself; the panel is no stop of its own.
        tabIndex={-1}
        inert={activeTab !== 'chat'}
        className="home-workshop-body"
        // With no tab to be named by, the welcome's conversation names itself.
        {...(showTabs
          ? {}
          : { role: 'region', 'aria-label': 'Meester chat', 'aria-labelledby': undefined })}
      >
        <div className="home-workshop-main">{chat}</div>
      </Tabs.Content>

      {activeTab !== 'chat' && (
        <div className="home-workshop-panel">
          {/* The live panel loads beneath the startup copy, which steps
              aside once there is something to show. */}
          <Tabs.Content
            // Its own element per tab, or one opens where another was scrolled.
            key={activeTab}
            ref={live}
            value={activeTab}
            inert={!!startupCopy}
            className={`home-workshop-greeting-cols${activeTab === 'tour' ? ' home-workshop-greeting-cols-fill' : ''}`}
          >
            <div className="home-workshop-greeting-left">
              {activeTab === 'night' && morning ? (
                <MorningPanel
                  question={morning.question}
                  review={morning.review}
                  {...(morning.onAnswered ? { onAnswered: morning.onAnswered } : {})}
                />
              ) : activeTab === 'night' && nightReview ? (
                <NightReviewPanel review={nightReview} />
              ) : activeTab === 'recent' ? (
                recentWork
              ) : activeTab === 'make' ? (
                makeSomething
              ) : activeTab === 'tour' ? (
                <div className="home-workshop-tour-inline">
                  <IntroHandboekArticle />
                </div>
              ) : activeTab === 'greeting' ? (
                <>
                  <HomeIntroDate now={now} />
                  <HomeHeadline
                    statusReport={statusOutOfDate ? null : report}
                    greeting={greeting}
                    onCtaClick={handleCta}
                  />
                  {report ? (
                    <StatusReportPanel
                      report={report}
                      mode={mode}
                      outOfDate={statusOutOfDate ?? false}
                      running={statusRunning ?? false}
                      {...(onRunStatusReport ? { onRefresh: onRunStatusReport } : {})}
                    />
                  ) : invite ? null : (
                    <TipOfDay onNavigate={onNavigate} />
                  )}
                  {invite}
                </>
              ) : null}
            </div>

            {/* The whole standing figure + shelf + label is a poppetje showcase;
                when poppetjes are off (e.g. boring mode) hide it entirely rather
                than fall back to a letter tile on a shelf. Recent work, Create
                and the Help reader take the panel's full width instead. */}
            {showPoppetjes && (activeTab === 'greeting' || activeTab === 'night') && (
              <div className="home-workshop-greeting-right">
                <MeesterFigure
                  meesterName={meesterName}
                  meesterPoppetje={meesterPoppetje}
                  meesterIcon={meesterIcon}
                  meesterIconOverride={meesterIconOverride}
                />
              </div>
            )}
          </Tabs.Content>
          {startupCopy && onLeaveStartupReading && (
            <StartupReadingOverlay
              node={startupCopy.node}
              handover={startupCopy.handover}
              live={live}
              onDone={onLeaveStartupReading}
            />
          )}
        </div>
      )}
    </Tabs.Root>
  );
}
