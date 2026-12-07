import type {
  MeesterStatusReport,
  NightShiftReviewResponse,
  Poppetje as PoppetjeStruct,
  Question,
} from '@bendyline/gezel';
import {
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useShowPoppetjes } from '../../components/useShowPoppetjes.js';
import * as Tabs from '../../primitives/Tabs.js';
import { HomeHeadline, HomeIntroDate } from './HomeIntroHeading.js';
import { IntroHandboekArticle } from './IntroHandboekArticle.js';
import { MeesterFigure } from './MeesterFigure.js';
import { MorningPanel } from './MorningPanel.js';
import { NightReviewPanel } from './NightReviewPanel.js';
import { type StartupHandover, StartupReadingOverlay } from './StartupReadingOverlay.js';
import { StatusReportPanel } from './StatusReportPanel.js';
import { TipOfDay } from './TipOfDay.js';
import { RAIL_DRAG_SLOP_PX, railDragHeight, railRollsUp } from './sheet-rail.js';
import { type HomeChip, type HomeNavView, greetingForHour } from './utils.js';

/** Which panel the greeting band's tab strip is showing. */
export type HomeGreetingTab = 'greeting' | 'night' | 'make' | 'tour' | 'recent';

/** Symmetric SVG chevron for the greeting's collapse / expand toggle.
 *  The Unicode arrowhead glyphs (⌃ ⌄) render asymmetrically and off-center
 *  across fonts — a stroked path lets us pin the apex and keep the
 *  visual weight even between the two directions. */
function Chevron({ direction }: { direction: 'up' | 'down' }) {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {direction === 'up' ? <path d="M6 15 L12 9 L18 15" /> : <path d="M6 9 L12 15 L18 9" />}
    </svg>
  );
}

function Chips({ chips }: { chips: HomeChip[] }) {
  return (
    <>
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
    </>
  );
}

/**
 * The intro keeps its destinations visible when collapsed. Selecting a tab
 * opens that panel; the parent owns the persisted collapse preference.
 * There is no stored user name, so the fallback headline is the
 * time-of-day greeting only.
 */
export function GreetingBand({
  chips,
  meesterName,
  meesterPoppetje,
  meesterIcon,
  meesterIconOverride,
  collapsed,
  onToggleCollapse,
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
  chips: HomeChip[];
  meesterName: string;
  meesterPoppetje: PoppetjeStruct | null;
  meesterIcon: string | null;
  meesterIconOverride: boolean;
  collapsed: boolean;
  onToggleCollapse: () => void;
  tab: HomeGreetingTab;
  startupReading?: { tab: HomeGreetingTab; node: HTMLElement; handover: StartupHandover };
  onLeaveStartupReading?: () => void;
  onTabChange: (tab: HomeGreetingTab) => void;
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
   * under the headline. Home, not the conversation, is where it waits: in
   * the thread it was appended under the first result and scrolled it away.
   */
  invite?: ReactNode;
  onNavigate?: (view: HomeNavView) => void;
}) {
  // Keep the current panel in place while its sheet rolls up. The timeout
  // also releases it when reduced motion suppresses transition events.
  const [contentMounted, setContentMounted] = useState(!collapsed);
  useEffect(() => {
    if (!collapsed) {
      setContentMounted(true);
      return;
    }
    const timeout = window.setTimeout(() => setContentMounted(false), 180);
    return () => window.clearTimeout(timeout);
  }, [collapsed]);
  const showPoppetjes = useShowPoppetjes();
  const now = new Date();
  const hour = now.getHours();
  const greeting = greetingForHour(hour);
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
  const panels: { value: HomeGreetingTab; label: string }[] = [
    { value: 'greeting', label: greeting },
  ];
  if (morning || nightReview || startupReading?.tab === 'night')
    panels.push({ value: 'night', label: 'Night shift' });
  if (recentWork) panels.push({ value: 'recent', label: 'Recent work' });
  if (makeSomething) panels.push({ value: 'make', label: 'Create' });
  panels.push({ value: 'tour', label: 'Help' });
  const activeTab = panels.some((panel) => panel.value === tab) ? tab : 'greeting';
  const startupCopy = startupReading?.tab === activeTab ? startupReading : undefined;
  const live = useRef<HTMLDivElement>(null);
  // Radix selects a tab on mousedown (and on Enter/Space keydown), so by the
  // click a newly chosen tab is already the open one. Record what the press
  // found, or switching tabs would open the new panel and roll it straight up.
  const pressed = useRef<{ value: HomeGreetingTab; open: boolean } | null>(null);
  const notePress = (value: HomeGreetingTab) => {
    pressed.current = { value, open: !collapsed && activeTab === value };
  };
  // The rail can be pulled up by hand. The sheet follows the pointer with its
  // transition off, set directly on the element so a drag does not re-render
  // the panel. Letting go clears the height: past the threshold the sheet
  // rolls the rest of the way up, short of it the same transition drops it
  // back. A drag swallows the click that follows it.
  const sheetRef = useRef<HTMLDivElement>(null);
  const railDrag = useRef<{
    pointerId: number;
    startY: number;
    height: number;
    moved: boolean;
  } | null>(null);
  const skipRailClick = useRef(false);
  const startRailDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    skipRailClick.current = false;
    const sheet = sheetRef.current;
    if (event.button !== 0 || collapsed || !sheet) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    railDrag.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      height: sheet.getBoundingClientRect().height,
      moved: false,
    };
  };
  const moveRailDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = railDrag.current;
    const sheet = sheetRef.current;
    if (!drag || drag.pointerId !== event.pointerId || !sheet) return;
    const lift = drag.startY - event.clientY;
    if (!drag.moved && Math.abs(lift) < RAIL_DRAG_SLOP_PX) return;
    drag.moved = true;
    sheet.dataset.dragging = '';
    sheet.style.height = `${railDragHeight(drag.height, lift)}px`;
  };
  const endRailDrag = (event: ReactPointerEvent<HTMLButtonElement>, letGo: boolean) => {
    const drag = railDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    railDrag.current = null;
    if (!drag.moved) return;
    skipRailClick.current = true;
    const sheet = sheetRef.current;
    if (sheet) {
      sheet.style.height = '';
      delete sheet.dataset.dragging;
    }
    const lift = drag.startY - event.clientY;
    if (letGo && railRollsUp(drag.height, lift)) {
      onToggleCollapse();
    }
  };

  return (
    <Tabs.Root
      value={activeTab}
      onValueChange={(value) => onTabChange(value as HomeGreetingTab)}
      className={`home-workshop-greeting${collapsed ? ' home-workshop-greeting-collapsed' : ''}`}
      data-testid="greeting-band"
    >
      <div className="home-workshop-greeting-top">
        <Tabs.List className="home-workshop-tabs" aria-label="Meester intro">
          {panels.map(({ value, label }) => (
            <Tabs.Trigger
              key={value}
              value={value}
              className="home-workshop-tab"
              aria-expanded={!collapsed && activeTab === value}
              onMouseDown={() => notePress(value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') notePress(value);
              }}
              onClick={() => {
                // Radix only reports a different tab. Choosing the selected
                // one toggles its panel: a collapsed panel reopens, an open
                // one rolls up.
                const press = pressed.current;
                pressed.current = null;
                const wasOpen =
                  press?.value === value ? press.open : !collapsed && activeTab === value;
                if (wasOpen) onToggleCollapse();
                else if (activeTab === value) onTabChange(value);
              }}
            >
              {label}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        {collapsed && chips.length > 0 && (
          <div className="home-workshop-collapsed-chips">
            <Chips chips={chips} />
          </div>
        )}
        <button
          type="button"
          className="home-workshop-collapse-btn"
          onClick={onToggleCollapse}
          title={collapsed ? 'Expand the greeting' : 'Collapse the greeting'}
          aria-label={collapsed ? 'Expand the greeting' : 'Collapse the greeting'}
          aria-expanded={!collapsed}
        >
          <Chevron direction={collapsed ? 'down' : 'up'} />
        </button>
      </div>

      <div
        ref={sheetRef}
        className="home-workshop-intro-sheet"
        aria-hidden={collapsed}
        inert={collapsed}
        onTransitionEnd={(event) => {
          if (
            collapsed &&
            event.target === event.currentTarget &&
            event.propertyName === 'height'
          ) {
            setContentMounted(false);
          }
        }}
      >
        {(!collapsed || contentMounted) && (
          <>
            {/* The live panel loads beneath the startup copy, which steps
                aside once there is something to show. */}
            <Tabs.Content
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
                ) : (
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
                        outOfDate={statusOutOfDate ?? false}
                        running={statusRunning ?? false}
                        {...(onRunStatusReport ? { onRefresh: onRunStatusReport } : {})}
                      />
                    ) : invite ? null : (
                      <TipOfDay onNavigate={onNavigate} />
                    )}
                    {invite}
                  </>
                )}
                {/* An empty row's margin would shorten the Handboek reader
                    below the startup copy it replaces. */}
                {chips.length > 0 && (
                  <div className="home-workshop-chips">
                    <Chips chips={chips} />
                  </div>
                )}
              </div>

              {/* The whole standing figure + shelf + label is a poppetje showcase;
            when poppetjes are off (e.g. boring mode) hide it entirely rather
            than fall back to a letter tile on a shelf. Create and the
            Handboek reader take the sheet's full width instead. */}
              {showPoppetjes &&
                activeTab !== 'recent' &&
                activeTab !== 'make' &&
                activeTab !== 'tour' && (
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
          </>
        )}
        {/* The shade's bottom rail: it stays at the sheet's foot, so it rides
            up with the sheet as it rolls. Click it, or pull it up. */}
        <button
          type="button"
          className="home-workshop-sheet-rail"
          onPointerDown={startRailDrag}
          onPointerMove={moveRailDrag}
          onPointerUp={(event) => endRailDrag(event, true)}
          onPointerCancel={(event) => endRailDrag(event, false)}
          onClick={() => {
            if (skipRailClick.current) {
              skipRailClick.current = false;
              return;
            }
            onToggleCollapse();
          }}
          title="Roll up"
          aria-label="Roll up the greeting"
        />
      </div>
    </Tabs.Root>
  );
}
