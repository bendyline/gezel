import {
  type KeyboardEvent,
  type MouseEvent,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { DropdownChevron, DropdownMenu, Tabs, Tooltip } from '../primitives/index.js';
import { SectionIcon, type SectionIconName } from './SectionIcon.js';
import '../styles/fitted-tabs.css';

export interface FittedTabMenuItem {
  value: string;
  label: string;
  hint?: string;
  icon?: SectionIconName;
}

/**
 * A tab that names its current choice and opens a menu of the others (the
 * project Views tab). Clicking the tab when it isn't current only selects
 * it; clicking it, or pressing Enter, Space or Down on it, once it is current
 * opens the menu.
 */
export interface FittedTabMenu {
  /** Accessible name of the menu ("Choose a view"). */
  label: string;
  value: string;
  items: readonly FittedTabMenuItem[];
  onSelect: (value: string) => void;
  /** Warm whatever an item opens before it is chosen. */
  onPreview?: (value: string) => void;
}

export interface FittedTab {
  value: string;
  label: string;
  icon: SectionIconName;
  disabled?: boolean;
  testId?: string;
  menu?: FittedTabMenu;
}

/**
 * How much of each tab the row can afford: every label, only the current
 * tab's label beside its icon, or icons alone.
 */
export type TabFit = 'labels' | 'active-label' | 'icons';

type Face = 'label' | 'icon' | 'both';

const FACES: readonly Face[] = ['label', 'icon', 'both'];

/** Sub-pixel slack so a row that fits exactly is not collapsed by rounding. */
const FIT_EPSILON_PX = 0.5;

export function chooseTabFit(input: {
  available: number;
  gap: number;
  labelWidths: readonly number[];
  iconWidths: readonly number[];
  activeIndex: number;
  activeBothWidth: number;
}): TabFit {
  const { available, gap, labelWidths, iconWidths, activeIndex, activeBothWidth } = input;
  // Nothing measured (a hidden pane, jsdom): keep the labels rather than
  // collapsing a row nobody has laid out.
  if (available <= 0 || labelWidths.length === 0) return 'labels';
  const gaps = gap * (labelWidths.length - 1);
  const limit = available + FIT_EPSILON_PX;
  if (sum(labelWidths) + gaps <= limit) return 'labels';
  if (
    activeIndex >= 0 &&
    sum(iconWidths) - (iconWidths[activeIndex] ?? 0) + activeBothWidth + gaps <= limit
  ) {
    return 'active-label';
  }
  return 'icons';
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function faceFor(fit: TabFit, active: boolean): Face {
  if (fit === 'labels') return 'label';
  if (fit === 'active-label' && active) return 'both';
  return 'icon';
}

/**
 * A tab row that never needs a scrollbar to show where you can go: labels
 * while they fit, then icons with the current tab still named, then icons
 * alone. Must render inside a `Tabs.Root`.
 *
 * The fit is read from a hidden probe row that lays out every tab in all
 * three faces with the live triggers' own classes, so padding, type scale and
 * touch sizing come from the same CSS rules rather than a guess. Owner CSS
 * must style a face through the trigger's `data-face`, never through the
 * list's `data-fit`: the probes carry `data-face` too, and a rule keyed on
 * the current fit would make the measurement depend on its own answer.
 *
 * The label always stays in the trigger — visually hidden when iconified — so
 * a tab's accessible name never changes with the window width.
 */
export function FittedTabsList({
  items,
  keepLabels = false,
  value,
  ariaLabel,
  className,
  triggerClassName,
  onPreload,
}: {
  items: readonly FittedTab[];
  keepLabels?: boolean;
  value: string;
  ariaLabel: string;
  className?: string;
  triggerClassName?: string;
  onPreload?: (value: string) => void;
}) {
  const probeRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<TabFit>('labels');
  const activeIndex = items.findIndex((item) => item.value === value);
  const countRef = useRef({ count: items.length, activeIndex });
  countRef.current = { count: items.length, activeIndex };

  const measure = useCallback(() => {
    const probe = probeRef.current;
    const list = probe?.parentElement;
    if (!probe || !list) return;
    const { count, activeIndex: active } = countRef.current;
    const style = getComputedStyle(list);
    const available =
      list.clientWidth -
      (Number.parseFloat(style.paddingLeft) || 0) -
      (Number.parseFloat(style.paddingRight) || 0);
    const widthOf = (index: number, face: Face) =>
      probe
        .querySelector<HTMLElement>(`[data-probe-index="${index}"][data-face="${face}"]`)
        ?.getBoundingClientRect().width ?? 0;
    const indices = Array.from({ length: count }, (_, index) => index);
    const next = chooseTabFit({
      available,
      gap: Number.parseFloat(style.columnGap) || 0,
      labelWidths: indices.map((index) => widthOf(index, 'label')),
      iconWidths: indices.map((index) => widthOf(index, 'icon')),
      activeIndex: active,
      activeBothWidth: active >= 0 ? widthOf(active, 'both') : 0,
    });
    setFit((current) => (current === next ? current : next));
  }, []);

  useLayoutEffect(() => {
    const probe = probeRef.current;
    const list = probe?.parentElement;
    if (!probe || !list || typeof ResizeObserver === 'undefined') return;
    // Deferred a frame: collapsing the labels removes the overflow scrollbar,
    // which resizes the observed list inside its own notification.
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(list);
    // The probe row resizes when web fonts land or a label changes, neither
    // of which moves the list's own box.
    if (probe.firstElementChild) observer.observe(probe.firstElementChild);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [measure]);

  const signatureKey = items
    .map((item) => `${item.value}\u0000${item.label}\u0000${item.icon}\u0000${item.menu ? 1 : 0}`)
    .join('\u0001');
  // biome-ignore lint/correctness/useExhaustiveDependencies: the probe row is re-rendered from these, so they are what can change the answer.
  useLayoutEffect(() => {
    measure();
  }, [measure, signatureKey, activeIndex]);

  const triggerClass = `fitted-tab${triggerClassName ? ` ${triggerClassName}` : ''}`;
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  // Read on click: whether the tab was already current when the press began,
  // before Radix's own mousedown handler selected it.
  const wasCurrentOnPress = useRef(false);
  const triggerRefs = useRef(new Map<string, HTMLButtonElement>());

  return (
    <Tooltip.Provider delayDuration={200}>
      <Tabs.List
        aria-label={ariaLabel}
        className={`fitted-tabs${className ? ` ${className}` : ''}`}
        data-fit={fit}
      >
        {items.map((item) => {
          const current = item.value === value;
          const face = faceFor(keepLabels ? 'labels' : fit, current);
          const menu = item.menu;
          const open = menu !== undefined && openMenu === item.value;
          const trigger = (
            <Tabs.Trigger
              key={item.value}
              ref={(node: HTMLButtonElement | null) => {
                if (node) triggerRefs.current.set(item.value, node);
                else triggerRefs.current.delete(item.value);
              }}
              value={item.value}
              disabled={item.disabled}
              className={menu ? `${triggerClass} fitted-tab--menu` : triggerClass}
              data-face={face}
              data-testid={item.testId}
              aria-haspopup={menu ? 'menu' : undefined}
              aria-expanded={menu ? open : undefined}
              onPointerEnter={onPreload ? () => onPreload(item.value) : undefined}
              onFocus={onPreload ? () => onPreload(item.value) : undefined}
              onPointerDown={onPreload ? () => onPreload(item.value) : undefined}
              onMouseDown={
                menu
                  ? () => {
                      wasCurrentOnPress.current = current;
                    }
                  : undefined
              }
              onClick={
                menu
                  ? (event: MouseEvent<HTMLButtonElement>) => {
                      // `detail` is 0 for a keyboard-made click; the keydown
                      // below already decided that one.
                      if (event.detail > 0 && wasCurrentOnPress.current) setOpenMenu(item.value);
                      wasCurrentOnPress.current = false;
                    }
                  : undefined
              }
              onKeyDown={
                menu
                  ? (event: KeyboardEvent<HTMLButtonElement>) => {
                      if (!current) return;
                      if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
                        event.preventDefault();
                        setOpenMenu(item.value);
                      }
                    }
                  : undefined
              }
            >
              <TabFace item={item} face={face} />
              {menu && <DropdownMenu.AnchorTrigger className="fitted-tab-menu-anchor" />}
            </Tabs.Trigger>
          );
          if (!menu) return trigger;
          return (
            <DropdownMenu.Root
              key={item.value}
              open={open}
              onOpenChange={(next) => setOpenMenu(next ? item.value : null)}
            >
              {trigger}
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  className="app-nav-menu fitted-tab-menu"
                  align="start"
                  sideOffset={4}
                  // Radix labels the menu by its trigger, which here is the
                  // empty anchor; the menu's own name says what it chooses.
                  aria-labelledby={undefined}
                  aria-label={menu.label}
                  onCloseAutoFocus={(event) => {
                    event.preventDefault();
                    triggerRefs.current.get(item.value)?.focus();
                  }}
                >
                  <DropdownMenu.RadioGroup value={menu.value} onValueChange={menu.onSelect}>
                    {menu.items.map((option) => (
                      <DropdownMenu.RadioItem
                        key={option.value}
                        value={option.value}
                        className="app-nav-menu-item fitted-tab-menu-item"
                        onPointerEnter={
                          menu.onPreview ? () => menu.onPreview?.(option.value) : undefined
                        }
                        onFocus={menu.onPreview ? () => menu.onPreview?.(option.value) : undefined}
                      >
                        <span className="fitted-tab-menu-check" aria-hidden="true">
                          <DropdownMenu.ItemIndicator>
                            <svg
                              width="12"
                              height="12"
                              viewBox="0 0 12 12"
                              fill="none"
                              aria-hidden="true"
                            >
                              <path
                                d="m2.25 6.25 2.25 2.25 5.25-5.25"
                                stroke="currentColor"
                                strokeWidth="1.6"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              />
                            </svg>
                          </DropdownMenu.ItemIndicator>
                        </span>
                        {option.icon && (
                          <span className="fitted-tab-menu-icon" aria-hidden="true">
                            <SectionIcon name={option.icon} size={16} />
                          </span>
                        )}
                        <span className="fitted-tab-menu-text">
                          <span className="fitted-tab-menu-label">{option.label}</span>
                          {option.hint && (
                            <span className="fitted-tab-menu-hint">{option.hint}</span>
                          )}
                        </span>
                      </DropdownMenu.RadioItem>
                    ))}
                  </DropdownMenu.RadioGroup>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          );
        })}
        <div ref={probeRef} className="fitted-tabs-probe" aria-hidden="true">
          <div className="fitted-tabs-probe-row">
            {items.flatMap((item, index) =>
              FACES.map((face) => (
                <span
                  key={`${item.value}:${face}`}
                  className={`gz-tabs-trigger ${triggerClass}`}
                  data-face={face}
                  data-probe-index={index}
                >
                  <span className="fitted-tab-face">
                    {face !== 'label' && (
                      <span className="fitted-tab-icon">
                        <SectionIcon name={item.icon} />
                      </span>
                    )}
                    {/* Generated text, so the probe adds no second copy of the
                        label for text queries or find-in-page to land on. */}
                    {face !== 'icon' && (
                      <span className="fitted-tab-label" data-text={item.label} />
                    )}
                    {face !== 'icon' && item.menu && (
                      <DropdownChevron className="fitted-tab-chevron" />
                    )}
                  </span>
                </span>
              )),
            )}
          </div>
        </div>
      </Tabs.List>
    </Tooltip.Provider>
  );
}

/**
 * The tooltip hangs off the face, not the trigger: Radix's tooltip trigger
 * stamps its own `data-state` over the tab's `active`/`inactive`, which the
 * underline and scroll-into-view both read. Keyboard users get the name from
 * the visually hidden label instead.
 */
function TabFace({ item, face }: { item: FittedTab; face: Face }) {
  const [open, setOpen] = useState(false);
  const showHint = face === 'icon' && open;
  return (
    <Tooltip.Root open={showHint} onOpenChange={setOpen}>
      <Tooltip.Trigger asChild>
        <span className="fitted-tab-face">
          {face !== 'label' && (
            <span className="fitted-tab-icon">
              <SectionIcon name={item.icon} />
            </span>
          )}
          <span className={face === 'icon' ? 'fitted-tab-label sr-only' : 'fitted-tab-label'}>
            {item.label}
          </span>
          {/* Decorative: the tab itself opens the menu, and says so through
              aria-haspopup. Drawn in the same faces the probe measures. */}
          {face !== 'icon' && item.menu && <DropdownChevron className="fitted-tab-chevron" />}
        </span>
      </Tooltip.Trigger>
      {showHint && <Tooltip.Content side="bottom">{item.label}</Tooltip.Content>}
    </Tooltip.Root>
  );
}
