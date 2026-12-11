import { EditorShell } from '@bendyline/squisq-editor-react';
import '@bendyline/squisq-editor-react/styles';
import type {
  AccessoryOption,
  CodexPermissionMode,
  DressOption,
  GezelDetail as GezelDetailData,
  GezelIconHistoryResponse,
  GrowthCosmetic,
  HatOption,
  Poppetje as PoppetjeStruct,
  ProviderName,
  RetrievalMode,
} from '@bendyline/gezel';
import {
  ACCESSORY_OPTIONS,
  BANGS_OPTIONS,
  DRESS_OPTIONS,
  GEZEL_CHAT_FONTS,
  GROWTH_COSMETICS,
  HAIR_PART_OPTIONS,
  HAIR_SHAPES,
  HAT_OPTIONS,
  isFactualRole,
  normalizeCodexPermissionMode,
} from '@bendyline/gezel';
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { CharacterEditor } from '../components/CharacterEditor.js';
import { FixedFunctionAboutPanel } from '../components/FixedFunctionAboutPanel.js';
import { GezelActionsMenu } from '../components/GezelActionsMenu.js';
import { GezelChatTab } from '../components/GezelChatTab.js';
import { GezelIcon } from '../components/GezelIcon.js';
import { GezelTemplatePicker } from '../components/GezelTemplatePicker.js';
import { GezelTuningEditor } from '../components/GezelTuningEditor.js';
import { GrowthPanel } from '../components/GrowthPanel.js';
import { LevelBadge } from '../components/LevelBadge.js';
import { MemoriesTree } from '../components/MemoriesTree.js';
import { EffortPicker } from '../components/ModelPicker.js';
import { ProviderModelSelect } from '../components/ProviderModelSelect.js';
import { ToolsetsEditor } from '../components/ToolsetsEditor.js';
import { useGenerationEngineLabel } from '../components/generation-engine-label.js';
import { markdownEquivalent } from '../components/markdown-baseline.js';
import { TransformToolbarButton } from '../components/transform/TransformToolbarButton.js';
import { useRoleBasedNameOnlyMode } from '../components/useRoleBasedNameOnlyMode.js';
import { useSocialMode } from '../components/useSocialMode.js';
import {
  useRestoredViewPart,
  useViewLocation,
} from '../components/view-history/ViewHistoryContext.js';
import { useSerializedAutosave } from '../hooks/useSerializedAutosave.js';
import { type ItemSlot, Poppetje, PoppetjeItem } from '../poppetje/index.js';
import { Dialog, Select, Tabs } from '../primitives/index.js';
import { onRadioKeyDown } from '../primitives/radio-keyboard.js';
import { runtimeCapabilities } from '../runtime-capabilities.js';
import { useEffectiveTheme } from '../theme.js';
import './GezelDetail.css';
import { gezelEditorHost } from '../components/SquisqIntegration/editor-host.js';
import { GEZEL_WRITE_CANVAS } from '../components/SquisqIntegration/write-canvas.js';

type DetailTab = 'about' | 'appearance' | 'growth' | 'chat' | 'toolsets' | 'memories' | 'settings';

/** Each tab's name as its trigger shows it, for the history menu. */
const DETAIL_TAB_LABELS: Record<DetailTab, string> = {
  chat: 'Chat',
  about: 'About',
  appearance: 'Appearance',
  growth: 'Growth',
  toolsets: 'Toolsets',
  memories: 'Memories',
  settings: 'Settings',
};

function isDetailTab(value: unknown): value is DetailTab {
  return typeof value === 'string' && value in DETAIL_TAB_LABELS;
}

interface GezelDetailProps {
  gezelId: string;
  onDeleted?: (gezelId: string) => void;
  workingProjectIds?: ReadonlySet<string>;
  activeTurnsReady?: boolean;
}

function broadcastUpdate(detail: GezelDetailData) {
  window.dispatchEvent(new CustomEvent('gezel:gezel-updated', { detail }));
}

export function GezelDetail({
  gezelId,
  onDeleted,
  workingProjectIds,
  activeTurnsReady,
}: GezelDetailProps) {
  const editorTheme = useEffectiveTheme();
  const boringMode = useRoleBasedNameOnlyMode();
  const [selected, setSelected] = useState<GezelDetailData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string>('');
  const [generatingIcon, setGeneratingIcon] = useState(false);
  const [generatingAbout, setGeneratingAbout] = useState(false);
  const [applyingAbout, setApplyingAbout] = useState(false);
  const [aboutRev, setAboutRev] = useState(0);
  // Back to this gezel reopens the tab it was left on.
  const restoredPart = useRestoredViewPart('gezel');
  const [detailTab, setDetailTab] = useState<DetailTab>(() =>
    isDetailTab(restoredPart?.value) ? restoredPart.value : 'chat',
  );
  const [projectPickerSlot, setProjectPickerSlot] = useState<HTMLSpanElement | null>(null);
  const [showIterate, setShowIterate] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [renaming, setRenaming] = useState(false);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const renameButtonRef = useRef<HTMLButtonElement>(null);
  const renameActiveRef = useRef(false);
  const restoreRenameFocusRef = useRef(false);
  const isFixedFunction = selected?.fixedFunction !== undefined;
  // Growth is on display only in social mode; XP keeps accruing either way.
  const social = useSocialMode();
  const growthVisible = runtimeCapabilities().growth && social;
  // Fixed-function gezels skip the LLM, so the model / context / sources
  // controls don't apply to them.
  const settingsVisible = runtimeCapabilities().daemonSettings && !isFixedFunction;
  const activeDetailTab =
    (isFixedFunction && (detailTab === 'toolsets' || detailTab === 'memories')) ||
    (detailTab === 'growth' && !growthVisible) ||
    (detailTab === 'settings' && !settingsVisible)
      ? 'chat'
      : detailTab;
  const generationEngineLabel = useGenerationEngineLabel(selected?.fixedFunction);
  // The view stack: each tab is a place. Reported once the gezel has loaded,
  // since which tabs exist depends on it.
  useViewLocation('gezel', {
    part:
      selected?.id === gezelId
        ? {
            key: activeDetailTab,
            value: activeDetailTab,
            label: DETAIL_TAB_LABELS[activeDetailTab],
          }
        : null,
    title: selected?.id === gezelId ? selected.name : undefined,
    onRestore: (part) => {
      if (isDetailTab(part.value)) setDetailTab(part.value);
    },
  });

  const selectedRef = useRef<GezelDetailData | null>(null);
  const saveAbout = useCallback(
    (content: string) => api.updateGezelAbout(gezelId, { source: content }),
    [gezelId],
  );
  const aboutAutosave = useSerializedAutosave({
    resourceKey: `gezel:${gezelId}:about`,
    initialValue: '',
    save: saveAbout,
    isEquivalent: markdownEquivalent,
    onLatestSaved: (updated) => {
      const current = selectedRef.current;
      if (!current || current.id !== gezelId) return;
      const merged = { ...current, about: updated.about };
      selectedRef.current = merged;
      setSelected(merged);
      broadcastUpdate(merged);
    },
  });

  useEffect(() => {
    let cancelled = false;
    setSelected(null);
    setError(null);
    setStatus('');
    void (async () => {
      try {
        const detail = await api.getGezel(gezelId);
        if (cancelled) return;
        // about.md feeds a Squisq editor as stored; the lane's
        // `markdownEquivalent` keeps its re-serialization at mount from
        // reading as an edit (see markdown-baseline.ts).
        const effective = {
          ...detail,
          about: aboutAutosave.hydrate(detail.about),
        };
        selectedRef.current = effective;
        setSelected(effective);
      } catch (err) {
        if (!cancelled) setError((err as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [gezelId, aboutAutosave.hydrate]);

  useEffect(() => {
    if (detailTab !== activeDetailTab) setDetailTab(activeDetailTab);
  }, [activeDetailTab, detailTab]);

  const applyUpdate = useCallback((updated: GezelDetailData) => {
    selectedRef.current = updated;
    setSelected(updated);
    broadcastUpdate(updated);
  }, []);

  const handleChange = useCallback(
    (source: string) => {
      setStatus('');
      aboutAutosave.update(source);
    },
    [aboutAutosave.update],
  );

  const startRename = useCallback(() => {
    if (!selected) return;
    renameActiveRef.current = true;
    setRenameDraft(selected.name);
    setRenaming(true);
  }, [selected]);

  useEffect(() => {
    if (renaming) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    } else if (restoreRenameFocusRef.current) {
      restoreRenameFocusRef.current = false;
      renameButtonRef.current?.focus();
    }
  }, [renaming]);

  const finishRename = useCallback(() => {
    renameActiveRef.current = false;
    restoreRenameFocusRef.current = true;
    setRenaming(false);
  }, []);

  const commitRename = useCallback(async () => {
    if (!renameActiveRef.current) return;
    renameActiveRef.current = false;
    if (!selected || !renameDraft.trim() || renameDraft.trim() === selected.name) {
      finishRename();
      return;
    }
    try {
      await aboutAutosave.flush();
      const renamed = await api.renameGezel(selected.id, { name: renameDraft.trim() });
      selectedRef.current = renamed;
      aboutAutosave.adopt(renamed.about);
      setSelected(renamed);
      broadcastUpdate(renamed);
    } catch (err) {
      setStatus(`rename failed: ${(err as Error).message}`);
    }
    finishRename();
  }, [selected, renameDraft, aboutAutosave.flush, aboutAutosave.adopt, finishRename]);

  const handleRenameKey = useCallback(
    (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Enter') void commitRename();
        else finishRename();
      }
    },
    [commitRename, finishRename],
  );

  if (error) {
    return (
      <div className="placeholder">
        <p>Couldn't open this crew member: {error}</p>
      </div>
    );
  }
  if (!selected) {
    return null;
  }

  return (
    <section
      className={`gezel-detail${activeDetailTab === 'chat' ? ' gezel-detail-chat' : ''}`}
      data-testid="gezel-detail"
    >
      <header className="detail-header">
        <span className="level-badge-anchor">
          <GezelIcon
            svg={selected.icon ?? null}
            poppetje={selected.poppetje}
            iconOverride={selected.iconOverride}
            name={selected.name}
            size={80}
            pulsing={generatingIcon && !selected.icon && !selected.poppetje}
            onClick={
              runtimeCapabilities().imageGeneration
                ? () => setShowIterate(true)
                : () => setDetailTab('appearance')
            }
            title={
              selected.iconOverride && selected.icon
                ? 'Click to iterate on this icon'
                : 'Click to manage appearance'
            }
          />
          {social && selected.growth && (
            <LevelBadge level={selected.growth.level} pending={!!selected.growth.pending} overlay />
          )}
        </span>
        <div className="detail-header-text">
          {renaming ? (
            <input
              ref={renameInputRef}
              className="rename-input"
              aria-label="Crew member name"
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              onBlur={() => void commitRename()}
              onKeyDown={handleRenameKey}
            />
          ) : (
            <h3>
              <button
                ref={renameButtonRef}
                type="button"
                className="gezel-name-editable"
                onClick={startRename}
                title={`Rename ${selected.name}`}
              >
                {selected.name}
              </button>
            </h3>
          )}
          {selected.role && <span className="gezel-role">{selected.role}</span>}
          {selected.fixedFunction ? (
            // Fixed-function gezels skip the LLM, so the model /
            // effort / sandbox controls don't apply. (The chat-bubble
            // font is set from the Appearance tab, same as any other
            // gezel.)
            <div className="provider-override">
              <span
                className="gezel-role muted small ff-header-tag"
                title="Fixed-function crew member"
              >
                Fixed-function · forwards to <code>{selected.fixedFunction.tool}</code>
              </span>
              {generationEngineLabel && (
                <span
                  className="gezel-role muted small ff-header-tag"
                  title={`Generation model ${selected.name} uses`}
                >
                  {generationEngineLabel}
                </span>
              )}
            </div>
          ) : selected.model ? (
            <HeaderModelName
              provider={selected.provider}
              model={selected.model}
              {...(settingsVisible ? { onOpenSettings: () => setDetailTab('settings') } : {})}
            />
          ) : null}
        </div>
        <output className="status" aria-live="polite">
          {aboutAutosave.phase === 'error' ? (
            <>
              save failed: {aboutAutosave.error?.message ?? 'unknown error'}{' '}
              <button
                type="button"
                className="link-btn"
                onClick={() => void aboutAutosave.retry().catch(() => {})}
              >
                Retry
              </button>
            </>
          ) : status ? (
            status
          ) : aboutAutosave.phase === 'dirty' ? (
            'unsaved changes'
          ) : aboutAutosave.phase === 'saving' ? (
            'saving…'
          ) : aboutAutosave.phase === 'saved' ? (
            'saved'
          ) : null}
        </output>
        <GezelActionsMenu gezel={selected} onDeleted={onDeleted} boringMode={boringMode} />
      </header>
      {runtimeCapabilities().imageGeneration && (
        <IterateIconDialog
          open={showIterate}
          gezel={selected}
          isGenerating={generatingIcon}
          onClose={() => setShowIterate(false)}
          onUpdated={applyUpdate}
          setGenerating={setGeneratingIcon}
        />
      )}
      <div className="entity-tabs-row">
        <Tabs.Root value={activeDetailTab} onValueChange={(v) => setDetailTab(v as DetailTab)}>
          <Tabs.List>
            <Tabs.Trigger value="chat">Chat</Tabs.Trigger>
            <Tabs.Trigger value="about">About</Tabs.Trigger>
            <Tabs.Trigger value="appearance">Appearance</Tabs.Trigger>
            {growthVisible && (
              <Tabs.Trigger value="growth">
                Growth
                {selected.growth?.pending && (
                  <span
                    className="growth-tab-dot"
                    title="A level-up is waiting for your choice"
                    aria-label="Level-up pending"
                  />
                )}
              </Tabs.Trigger>
            )}
            {runtimeCapabilities().catalog && !isFixedFunction && (
              <Tabs.Trigger value="toolsets">Toolsets</Tabs.Trigger>
            )}
            {runtimeCapabilities().memories && !isFixedFunction && (
              <Tabs.Trigger value="memories">Memories</Tabs.Trigger>
            )}
            {settingsVisible && <Tabs.Trigger value="settings">Settings</Tabs.Trigger>}
            {/* The chat's project picker closes the row: between Chat and About
                it read as one more, broken, tab. */}
            {activeDetailTab === 'chat' && (
              <span ref={setProjectPickerSlot} className="gezel-chat-project-slot" />
            )}
          </Tabs.List>
        </Tabs.Root>
      </div>
      {activeDetailTab === 'appearance' && (
        <AppearancePanel gezel={selected} onUpdated={applyUpdate} />
      )}
      {activeDetailTab === 'growth' && (
        <GrowthPanel
          gezel={selected}
          onUpdated={() => {
            // Accepting a trait/tuning/cosmetic changed the gezel record
            // server-side — pull the fresh detail so the header badge,
            // tuning editor, and poppetje reflect it. (The hook already
            // broadcast `gezel:gezel-updated` for the other surfaces.)
            void (async () => {
              try {
                const detail = await api.getGezel(selected.id);
                selectedRef.current = detail;
                setSelected(detail);
              } catch {
                /* keep showing the current record */
              }
            })();
          }}
        />
      )}
      {!isFixedFunction && activeDetailTab === 'toolsets' && (
        <ToolsetsEditor scope={{ kind: 'gezel', gezelId: selected.id }} subject={selected.name} />
      )}
      {activeDetailTab === 'about' && selected.fixedFunction && (
        <FixedFunctionAboutPanel gezel={selected} onUpdated={applyUpdate} />
      )}
      {activeDetailTab === 'about' && !selected.fixedFunction && (
        <div className="editor-wrap">
          {generatingAbout && (
            <div className="about-generating-banner">
              Drafting <code>about.md</code> from the role…
            </div>
          )}
          <EditorShell
            {...GEZEL_WRITE_CANVAS}
            {...gezelEditorHost()}
            ariaLabel={`About ${selected.name}`}
            key={`${selected.id}:${aboutRev}`}
            initialMarkdown={selected.about}
            onChange={handleChange}
            height="calc(100vh - 220px)"
            colorScheme={editorTheme}
            showPlayTab={false}
            fullWidth
            readOnly={generatingAbout || applyingAbout}
            toolbarSlotAfterActions={
              <>
                {runtimeCapabilities().tasks && <TransformToolbarButton context="about" />}
                {runtimeCapabilities().catalog && (
                  <GezelTemplatePicker
                    {...(selected.role ? { gezelRole: selected.role } : {})}
                    {...(selected.templateId ? { gezelTemplateId: selected.templateId } : {})}
                    onApply={async (_templateId, about) => {
                      setApplyingAbout(true);
                      try {
                        const updated = await aboutAutosave.saveNow(about);
                        if (!updated) return;
                        setAboutRev((r) => r + 1);
                        setStatus('applied template');
                      } catch (err) {
                        setStatus(`template apply failed: ${(err as Error).message}`);
                      } finally {
                        setApplyingAbout(false);
                      }
                    }}
                  />
                )}
                {runtimeCapabilities().imageGeneration && (
                  <button
                    type="button"
                    className="link-btn gezel-about-draft"
                    aria-label={generatingAbout ? 'Drafting' : 'Draft from role'}
                    disabled={generatingAbout || !selected.role}
                    title={
                      selected.role
                        ? 'Re-draft about.md from the role'
                        : 'Set a role first to enable about generation'
                    }
                    onClick={async () => {
                      if (!selected.role) return;
                      setGeneratingAbout(true);
                      try {
                        // Generation is a different endpoint, so drain the
                        // about.md lane first. With the editor read-only while
                        // this runs, no older autosave can land after the
                        // generated replacement.
                        await aboutAutosave.flush();
                        const updated = await api.generateGezelAbout(selected.id, {
                          role: selected.role,
                        });
                        aboutAutosave.adopt(updated.about);
                        selectedRef.current = updated;
                        setAboutRev((r) => r + 1);
                        applyUpdate(updated);
                      } catch (err) {
                        setStatus(`about generation failed: ${(err as Error).message}`);
                      } finally {
                        setGeneratingAbout(false);
                      }
                    }}
                  >
                    {generatingAbout ? (
                      'Drafting…'
                    ) : (
                      <>
                        Draft<span className="gezel-about-draft-tail"> from role</span>
                      </>
                    )}
                  </button>
                )}
              </>
            }
          />
        </div>
      )}
      {activeDetailTab === 'chat' && (
        <GezelChatTab
          gezel={selected}
          engineLabel={generationEngineLabel}
          workingProjectIds={workingProjectIds}
          activeTurnsReady={activeTurnsReady}
          projectPickerSlot={projectPickerSlot}
        />
      )}
      {!isFixedFunction && activeDetailTab === 'memories' && (
        <MemoriesTree gezelId={selected.id} gezelName={selected.name} />
      )}
      {settingsVisible && activeDetailTab === 'settings' && (
        <GezelSettingsPanel gezel={selected} onUpdated={applyUpdate} />
      )}
    </section>
  );
}

function AppearancePanel({
  gezel,
  onUpdated,
}: {
  gezel: GezelDetailData;
  onUpdated: (detail: GezelDetailData) => void;
}) {
  const [rerolling, setRerolling] = useState(false);
  const [savingOverride, setSavingOverride] = useState(false);
  const social = useSocialMode();
  const [savingFont, setSavingFont] = useState(false);
  const [showAccessories, setShowAccessories] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const poppetje = gezel.poppetje;

  const handleReroll = async () => {
    setError(null);
    setRerolling(true);
    try {
      const res = await api.rerollGezelPoppetje(gezel.id, {});
      // Refresh the full detail so other surfaces (sidebar, chat) update too.
      const updated = await api.getGezel(gezel.id);
      onUpdated({ ...updated, poppetje: res.poppetje });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setRerolling(false);
    }
  };

  const handleToggleOverride = async (next: boolean) => {
    setError(null);
    setSavingOverride(true);
    try {
      const updated = await api.updateGezelSettings(gezel.id, {
        iconOverride: next ? true : null,
      });
      onUpdated(updated);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSavingOverride(false);
    }
  };

  const handleFontChange = async (value: string) => {
    setError(null);
    setSavingFont(true);
    try {
      const updated = await api.updateGezelSettings(gezel.id, {
        font: value ? value : null,
      });
      onUpdated(updated);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSavingFont(false);
    }
  };

  return (
    <>
      <section className="gezel-appearance" aria-label="Appearance">
        <div className="gezel-appearance-hero" aria-label={`${gezel.name} portrait`}>
          {poppetje ? (
            <Poppetje poppetje={poppetje} variant="full" size={160} grainStyle="wavy" />
          ) : (
            <span className="muted small">Generating…</span>
          )}
        </div>
        <div className="gezel-appearance-actions">
          <strong>{gezel.name}'s appearance</strong>
          <div className="gezel-appearance-buttons">
            <button type="button" onClick={handleReroll} disabled={rerolling || !poppetje}>
              {rerolling ? 'Rerolling…' : 'Reroll appearance'}
            </button>
            <button
              type="button"
              className="link-btn"
              onClick={() => setShowAccessories(true)}
              disabled={!poppetje}
              title="Choose hair, bangs, part, and worn items"
            >
              Accessories & hair…
            </button>
          </div>
          <span className="muted small">
            Reroll redraws everything (body, face, hair). Accessories & hair lets you style this
            figure.
          </span>
          {gezel.icon && (
            <label className="gezel-appearance-toggle">
              <input
                type="checkbox"
                checked={!!gezel.iconOverride}
                disabled={savingOverride}
                onChange={(e) => void handleToggleOverride(e.target.checked)}
              />
              Show abstract icon instead of the poppetje
            </label>
          )}
          {error && <p className="error small">{error}</p>}
        </div>
        <AccessoriesDialog
          open={showAccessories}
          gezel={gezel}
          onClose={() => setShowAccessories(false)}
          onUpdated={onUpdated}
        />
      </section>
      <section className="gezel-font-section" aria-label="Chat font">
        <strong>Chat font</strong>
        <GezelFontPicker
          value={gezel.font}
          onChange={(v) => void handleFontChange(v)}
          disabled={savingFont}
        />
        <span className="muted small">
          The typeface used for {gezel.name}'s chat bubbles. Inherits the app default unless
          overridden.
        </span>
      </section>
      {social && <CharacterEditor gezel={gezel} onUpdated={onUpdated} />}
    </>
  );
}

const HAIR_LABELS = {
  halo: 'Curly',
  short: 'Short',
  bob: 'Bob',
  medium: 'Medium',
  long: 'Long',
  'extra-long': 'Extra long',
  bun: 'Bun',
  braids: 'Braids',
  shaved: 'Shaved',
  bald: 'Bald',
};
const BANGS_LABELS = {
  none: 'None',
  straight: 'Straight',
  'side-swept': 'Side-swept',
  curtain: 'Curtain',
  short: 'Short',
};
const PART_LABELS = { none: 'None', center: 'Center', left: 'Left', right: 'Right' };

/** Native radios retain keyboard navigation while sharing the existing art tiles. */
function HairTiles<K extends 'hairShape' | 'bangs' | 'hairPart'>({
  label,
  slot,
  poppetje,
  options,
  labels,
  disabled,
  onChange,
}: {
  label: string;
  slot: K;
  poppetje: PoppetjeStruct;
  options: readonly PoppetjeStruct[K][];
  labels: Record<string, string>;
  disabled: boolean;
  onChange: (value: PoppetjeStruct[K]) => void;
}) {
  return (
    <div className="accessory-section">
      <h4 className="accessory-section-title">{label}</h4>
      <div className="accessory-tiles" role="radiogroup" aria-label={label}>
        {options.map((option) => {
          const value = option ?? 'none';
          const selected = (poppetje[slot] ?? 'none') === value;
          const preview = { ...poppetje, hat: null, accessory: null, [slot]: option };
          return (
            <label
              key={value}
              className={`accessory-tile hair-choice${selected ? ' selected' : ''}`}
              data-disabled={disabled}
            >
              <input
                type="radio"
                name={`${poppetje.key}-${slot}`}
                value={value}
                checked={selected}
                disabled={disabled}
                onChange={() => onChange(option)}
              />
              <span className="accessory-tile-art" aria-hidden="true">
                <Poppetje poppetje={preview} variant="icon" size={52} grainStyle="none" />
              </span>
              <span className="accessory-tile-label">{labels[value]}</span>
            </label>
          );
        })}
      </div>
    </div>
  );
}

const HAT_LABELS: Record<HatOption, string> = {
  cap: 'Cap',
  beanie: 'Beanie',
  kerchief: 'Kerchief',
  straw: 'Straw hat',
  newsboy: 'Newsboy cap',
  hood: 'Hoodie',
};
const DRESS_LABELS: Record<DressOption, string> = {
  scarf: 'Scarf',
  apron: 'Apron',
  collar: 'Collar',
  turtleneck: 'Turtleneck',
};
// Earring sides are named from the viewer's perspective — they match what
// the preview shows, not the wearer's left/right.
const ACCESSORY_LABELS: Record<AccessoryOption, string> = {
  glasses: 'Glasses',
  sunglasses: 'Sunglasses',
  cateye: 'Cat-eye glasses',
  readers: 'Reading glasses',
  monocle: 'Monocle',
  eyepatch: 'Eye patch',
  earrings: 'Earrings',
  'earring-left': 'Left earring',
  'earring-right': 'Right earring',
  flower: 'Flower',
  hairclip: 'Hair clip',
  headband: 'Headband',
  bowtie: 'Bow tie',
  necklace: 'Necklace',
  brooch: 'Brooch',
  facemask: 'Face mask',
  goggles: 'Goggles',
  'safety-glasses': 'Safety glasses',
  'pince-nez': 'Pince-nez',
  headphones: 'Headphones',
  'hearing-aid': 'Hearing aid',
  'nose-ring': 'Nose ring',
  'hoop-earrings': 'Hoop earrings',
  'drop-earrings': 'Drop earrings',
  'pearl-earrings': 'Pearl earrings',
  bandage: 'Bandage',
  feather: 'Feather',
  pencil: 'Pencil',
  ribbon: 'Ribbon',
  necktie: 'Necktie',
  cravat: 'Cravat',
  'bolo-tie': 'Bolo tie',
  lanyard: 'Lanyard',
  medal: 'Medal',
  'pocket-square': 'Pocket square',
  'tool-pendant': 'Tool pendant',
};

/** One selectable item tile — its art (or a "none" glyph) plus a label. */
function AccessoryTile({
  slot,
  option,
  label,
  selected,
  disabled,
  lockText,
  onSelect,
}: {
  /** Omitted for the "None" tile, which clears the slot. */
  slot?: ItemSlot;
  option?: string;
  label: string;
  selected: boolean;
  disabled?: boolean;
  /** "unlocks at level N" — renders a lock badge and disables the tile. */
  lockText?: string;
  onSelect: () => void;
}) {
  const lockLevel = lockText?.match(/\d+/)?.[0];
  return (
    <button
      type="button"
      // biome-ignore lint/a11y/useSemanticElements: WAI-ARIA radiogroup of tile buttons; a native <input type="radio"> can't host the art + label layout.
      role="radio"
      aria-checked={selected}
      className={`accessory-tile${selected ? ' selected' : ''}${lockText ? ' locked' : ''}`}
      disabled={disabled}
      onClick={onSelect}
      title={lockText ? `${label} — ${lockText}` : label}
    >
      <span className="accessory-tile-art">
        {slot && option ? (
          <PoppetjeItem slot={slot} option={option} size={52} />
        ) : (
          <svg width={28} height={28} viewBox="0 0 24 24" aria-hidden="true">
            <circle cx={12} cy={12} r={9} fill="none" stroke="currentColor" strokeWidth={1.6} />
            <line x1={6} y1={18} x2={18} y2={6} stroke="currentColor" strokeWidth={1.6} />
          </svg>
        )}
      </span>
      <span className="accessory-tile-label">{label}</span>
      {lockLevel && (
        <span className="accessory-tile-lock" aria-hidden="true">
          Lv {lockLevel}
        </span>
      )}
    </button>
  );
}

/**
 * A scrollable grid of item tiles for one wearable slot. Replaces the old
 * dropdown: every option is shown as its isolated art so the whole catalog
 * is browsable at a glance. A leading "None" tile clears the slot; growth-
 * locked options render dimmed with a level badge and can't be picked.
 */
function SlotTiles<T extends string>({
  slot,
  label,
  value,
  options,
  labels,
  locked,
  onChange,
  disabled,
}: {
  slot: ItemSlot;
  label: string;
  value: T | null;
  options: readonly T[];
  labels: Record<T, string>;
  /** Option → "unlocks at level N" text. Locked options render disabled. */
  locked?: Partial<Record<T, string>>;
  onChange: (value: T | null) => void;
  disabled?: boolean;
}) {
  return (
    <div className="accessory-section">
      <h4 className="accessory-section-title">{label}</h4>
      <div className="accessory-tiles" role="radiogroup" aria-label={label}>
        <AccessoryTile
          label="None"
          selected={value === null}
          disabled={disabled}
          onSelect={() => onChange(null)}
        />
        {options.map((opt) => {
          const lockText = locked?.[opt];
          return (
            <AccessoryTile
              key={opt}
              slot={slot}
              option={opt}
              label={labels[opt]}
              selected={value === opt}
              disabled={disabled || !!lockText}
              lockText={lockText}
              onSelect={() => onChange(opt)}
            />
          );
        })}
      </div>
    </div>
  );
}

/**
 * Growth-gated wearables for one slot: locked while the gezel's level is
 * below the catalog entry's, EXCEPT a currently-worn item (grandfathered
 * — gating only blocks newly selecting). Levels are the only key needed:
 * cosmetic level-up payouts always propose entries at/below the new
 * level, so an explicit unlock never outruns this check.
 */
function lockedForSlot<T extends string>(
  slot: GrowthCosmetic['slot'],
  level: number,
  worn: T | null,
): Partial<Record<T, string>> {
  const out: Partial<Record<T, string>> = {};
  for (const cosmetic of GROWTH_COSMETICS) {
    if (cosmetic.slot !== slot) continue;
    if (cosmetic.level <= level) continue;
    if (worn === (cosmetic.option as T)) continue;
    out[cosmetic.option as T] = `unlocks at level ${cosmetic.level}`;
  }
  return out;
}

/** Hair styling and worn items persist through the same poppetje route;
 * body, skin, hair color, and facial features remain untouched. */
function AccessoriesDialog({
  open,
  gezel,
  onClose,
  onUpdated,
}: {
  open: boolean;
  gezel: GezelDetailData;
  onClose: () => void;
  onUpdated: (detail: GezelDetailData) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const poppetje = gezel.poppetje;
  const growthLevel = gezel.growth?.level ?? 1;

  const applyPatch = async (patch: Partial<PoppetjeStruct>) => {
    if (!poppetje) return;
    setError(null);
    setSaving(true);
    try {
      const next: PoppetjeStruct = { ...poppetje, ...patch };
      const res = await api.setGezelPoppetje(gezel.id, { poppetje: next });
      onUpdated({ ...gezel, poppetje: res.poppetje });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content className="accessories-dialog">
          <Dialog.Title asChild>
            <h3>{gezel.name}'s accessories & hair</h3>
          </Dialog.Title>
          <Dialog.Description className="muted small">
            Choose a hairstyle and worn items. Changes save automatically.
          </Dialog.Description>
          <div className="accessories-body">
            <div className="accessories-preview" aria-label={`${gezel.name} preview`}>
              {poppetje ? (
                <Poppetje poppetje={poppetje} variant="full" size={150} grainStyle="wavy" />
              ) : (
                <span className="muted small">Generating…</span>
              )}
            </div>
            <div className="accessories-controls">
              {poppetje && (
                <>
                  <HairTiles
                    label="Hair style"
                    slot="hairShape"
                    poppetje={poppetje}
                    options={HAIR_SHAPES}
                    labels={HAIR_LABELS}
                    disabled={saving}
                    onChange={(hairShape) => void applyPatch({ hairShape })}
                  />
                  <HairTiles
                    label="Bangs"
                    slot="bangs"
                    poppetje={poppetje}
                    options={[null, ...BANGS_OPTIONS]}
                    labels={BANGS_LABELS}
                    disabled={
                      saving || poppetje.hairShape === 'bald' || poppetje.hairShape === 'shaved'
                    }
                    onChange={(bangs) => void applyPatch({ bangs })}
                  />
                  <HairTiles
                    label="Hair part"
                    slot="hairPart"
                    poppetje={poppetje}
                    options={HAIR_PART_OPTIONS}
                    labels={PART_LABELS}
                    disabled={
                      saving || poppetje.hairShape === 'bald' || poppetje.hairShape === 'shaved'
                    }
                    onChange={(hairPart) => void applyPatch({ hairPart })}
                  />
                  <p className="muted small">
                    Left and right match the preview. Hats cover the hairstyle.
                  </p>
                </>
              )}
              <SlotTiles<HatOption>
                slot="hat"
                label="Hat"
                value={poppetje?.hat ?? null}
                options={HAT_OPTIONS}
                labels={HAT_LABELS}
                locked={lockedForSlot('hat', growthLevel, poppetje?.hat ?? null)}
                onChange={(v) => void applyPatch({ hat: v })}
                disabled={saving || !poppetje}
              />
              <SlotTiles<DressOption>
                slot="dress"
                label="Garment"
                value={poppetje?.dress ?? null}
                options={DRESS_OPTIONS}
                labels={DRESS_LABELS}
                locked={lockedForSlot('dress', growthLevel, poppetje?.dress ?? null)}
                onChange={(v) => void applyPatch({ dress: v })}
                disabled={saving || !poppetje}
              />
              <SlotTiles<AccessoryOption>
                slot="accessory"
                label="Accessory"
                value={poppetje?.accessory ?? null}
                options={ACCESSORY_OPTIONS}
                labels={ACCESSORY_LABELS}
                locked={lockedForSlot('accessory', growthLevel, poppetje?.accessory ?? null)}
                onChange={(v) => void applyPatch({ accessory: v })}
                disabled={saving || !poppetje}
              />
            </div>
          </div>
          {error && <p className="gz-dialog-error">{error}</p>}
          <Dialog.Actions>
            <button type="button" className="primary" onClick={onClose}>
              Done
            </button>
          </Dialog.Actions>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function IterateIconDialog({
  open,
  gezel,
  isGenerating,
  onClose,
  onUpdated,
  setGenerating,
}: {
  open: boolean;
  gezel: GezelDetailData;
  isGenerating: boolean;
  onClose: () => void;
  onUpdated: (detail: GezelDetailData) => void;
  setGenerating: (on: boolean) => void;
}) {
  const [instruction, setInstruction] = useState('');
  const [history, setHistory] = useState<GezelIconHistoryResponse['history']>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const loadHistory = useCallback(async () => {
    try {
      const res = await api.listGezelIconHistory(gezel.id);
      setHistory(res.history);
    } catch (err) {
      setLocalError((err as Error).message);
    }
  }, [gezel.id]);

  useEffect(() => {
    if (historyOpen) void loadHistory();
  }, [historyOpen, loadHistory]);

  const handleRegenerate = async () => {
    setLocalError(null);
    setGenerating(true);
    try {
      const updated = await api.generateGezelIcon(
        gezel.id,
        instruction.trim() ? { instruction: instruction.trim() } : {},
      );
      onUpdated(updated);
      setInstruction('');
      if (historyOpen) await loadHistory();
    } catch (err) {
      setLocalError((err as Error).message);
    } finally {
      setGenerating(false);
    }
  };

  const handleRevert = async (timestamp: string) => {
    setLocalError(null);
    try {
      const updated = await api.revertGezelIcon(gezel.id, { timestamp });
      onUpdated(updated);
      await loadHistory();
    } catch (err) {
      setLocalError((err as Error).message);
    }
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content className="iterate-dialog">
          <Dialog.Title asChild>
            <h3>Iterate on {gezel.name}'s icon</h3>
          </Dialog.Title>
          <div className="iterate-preview">
            <GezelIcon
              svg={gezel.icon ?? null}
              poppetje={gezel.poppetje}
              iconOverride={gezel.iconOverride}
              name={gezel.name}
              size={120}
              pulsing={isGenerating}
            />
          </div>
          <label>
            What should change?
            <textarea
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              placeholder="e.g. make the colors warmer, try a cat shape, more geometric"
              rows={3}
            />
          </label>
          {localError && <p className="error">{localError}</p>}
          <Dialog.Actions>
            <button type="button" className="link-btn" onClick={() => setHistoryOpen((v) => !v)}>
              {historyOpen ? 'Hide history' : 'Show history'}
            </button>
            <span style={{ flex: 1 }} />
            <button type="button" onClick={onClose}>
              Close
            </button>
            <button
              type="button"
              className="primary"
              onClick={handleRegenerate}
              disabled={isGenerating}
            >
              {isGenerating ? 'Generating…' : 'Regenerate'}
            </button>
          </Dialog.Actions>
          {historyOpen && (
            <div className="icon-history-row">
              {history.length === 0 && <p className="muted">No previous variants yet.</p>}
              {history.map((entry) => (
                <button
                  key={entry.timestamp}
                  type="button"
                  className="icon-history-item"
                  onClick={() => void handleRevert(entry.timestamp)}
                  title={`Revert to ${entry.timestamp}`}
                >
                  {/* History entries show the historical icon as-is. */}
                  <GezelIcon svg={entry.svg} iconOverride name={gezel.name} size={56} />
                </button>
              ))}
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * The header's model line, shown only when the gezel overrides the
 * default model. On-device ids resolve to their catalog name through the
 * engine's own installed-model listing; the generic model route can reach
 * out to a provider (and auto-start Ollama), which is too much to spend on
 * a label. Cloud ids are already the names people use for those models.
 */
function HeaderModelName({
  provider,
  model,
  onOpenSettings,
}: {
  provider: ProviderName | undefined;
  model: string;
  onOpenSettings?: () => void;
}) {
  const onDevice = provider === 'mlx' || provider === 'llama-cpp' || provider === 'ds4';
  const [resolved, setResolved] = useState<{ key: string; name: string } | null>(null);
  const key = `${provider ?? ''}:${model}`;

  useEffect(() => {
    if (!onDevice) return;
    let cancelled = false;
    void (async () => {
      let name = model;
      try {
        const res =
          provider === 'mlx'
            ? await api.listMlxModels()
            : provider === 'ds4'
              ? await api.listDs4Models()
              : await api.listLlamaCppModels();
        name = (res.models ?? []).find((m) => m.id === model)?.name ?? model;
      } catch {
        /* the id is still a usable label */
      }
      if (!cancelled) setResolved({ key, name });
    })();
    return () => {
      cancelled = true;
    };
  }, [onDevice, provider, model, key]);

  const name = !onDevice ? model : resolved?.key === key ? resolved.name : null;
  if (!name) return null;
  return (
    <div className="gezel-header-model">
      <span className="muted small">Model:</span>
      {onOpenSettings ? (
        <button
          type="button"
          className="gezel-header-model-name"
          onClick={onOpenSettings}
          title="Change this crew member's model in Settings"
        >
          {name}
        </button>
      ) : (
        <span className="gezel-header-model-name">{name}</span>
      )}
    </div>
  );
}

/**
 * One labelled row of keys in the gezel Settings tab. Keys stay focusable
 * while a save is in flight (aria-disabled, not disabled) so arrow-key
 * navigation keeps its place.
 */
function SettingKeys<T extends string>({
  label,
  description,
  options,
  value,
  onChange,
  busy,
}: {
  label: string;
  description: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
  busy: boolean;
}) {
  return (
    <div className="gezel-settings-row">
      <span className="gezel-settings-label">{label}</span>
      <div className="gz-tray" role="radiogroup" aria-label={label} onKeyDown={onRadioKeyDown}>
        {options.map((option) => {
          const active = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              // biome-ignore lint/a11y/useSemanticElements: WAI-ARIA radiogroup of key buttons; a native radio cannot carry the keys-in-trays treatment.
              role="radio"
              aria-checked={active}
              aria-disabled={busy || undefined}
              tabIndex={active ? 0 : -1}
              className={`gz-key${active ? ' gz-key-active' : ''}`}
              onClick={() => {
                if (!busy && !active) onChange(option.value);
              }}
            >
              {option.label}
            </button>
          );
        })}
      </div>
      <span className="muted small">{description}</span>
    </div>
  );
}

function GezelSettingsPanel({
  gezel,
  onUpdated,
}: {
  gezel: GezelDetailData;
  onUpdated: (detail: GezelDetailData) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [globalProvider, setGlobalProvider] = useState<ProviderName>('copilot');

  useEffect(() => {
    api
      .getConfig()
      .then((cfg) => setGlobalProvider(cfg.provider))
      .catch(() => {});
  }, []);

  const persist = useCallback(
    async (patch: Parameters<typeof api.updateGezelSettings>[1]) => {
      setSaving(true);
      setError(null);
      try {
        onUpdated(await api.updateGezelSettings(gezel.id, patch));
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setSaving(false);
      }
    },
    [gezel.id, onUpdated],
  );

  const setProviderAndModel = (
    nextProvider: ProviderName | null,
    nextModel: string | undefined,
  ) => {
    // One PUT, both fields. The previous chip-row UI updated
    // provider and model via separate calls — that briefly left
    // the gezel in an inconsistent state ("OpenAI provider, Ollama
    // model") between the two writes, surfaced as a "model not in
    // the new provider's list, falling back to default" warning
    // in the bridge log. Atomic update kills that race.
    //
    // Reasoning-effort is provider-keyed too, so clear it whenever
    // the provider changes — the same effort name on a different
    // provider doesn't necessarily map (Copilot's `low/med/high`
    // vs OpenAI's `minimal/low/medium/high`).
    const providerChanged = (gezel.provider ?? null) !== (nextProvider ?? null);
    void persist({
      provider: nextProvider ?? null,
      model: nextModel ?? null,
      ...(providerChanged || !nextModel ? { reasoningEffort: null } : {}),
    });
  };

  const effectiveProvider = gezel.provider ?? globalProvider;
  const factualCurrent: 'role' | 'on' | 'off' =
    gezel.factualWriting === undefined ? 'role' : gezel.factualWriting ? 'on' : 'off';
  const factualByRole = isFactualRole(gezel.role) || isFactualRole(gezel.roleBasedName);
  const sandboxCurrent: 'default' | 'on' | 'off' =
    gezel.sandboxCopilot === undefined ? 'default' : gezel.sandboxCopilot ? 'on' : 'off';
  const codexCurrent: CodexPermissionMode | 'inherit' = gezel.codexPermissionMode
    ? normalizeCodexPermissionMode(gezel.codexPermissionMode)
    : 'inherit';
  const retrievalCurrent: RetrievalMode | 'inherit' = gezel.retrieval?.mode ?? 'inherit';

  return (
    <section className="gezel-settings" aria-label="Settings">
      <div className="gezel-settings-row">
        <span className="gezel-settings-label">Model</span>
        <div className="gezel-settings-model">
          <ProviderModelSelect
            provider={gezel.provider ?? null}
            model={gezel.model}
            onChange={setProviderAndModel}
            globalProvider={globalProvider}
            disabled={saving}
          />
          <EffortPicker
            provider={effectiveProvider}
            model={gezel.model}
            value={gezel.reasoningEffort}
            onChange={(value) => void persist({ reasoningEffort: value ?? null })}
          />
        </div>
        <span className="muted small">
          The model {gezel.name} thinks with. Inherit uses the app's default model.
        </span>
      </div>
      <SettingKeys
        label="Context"
        description="How much relevant indexed project knowledge is added to each substantive turn. Search remains available in Off mode."
        options={[
          { value: 'inherit', label: 'Inherit' },
          { value: 'off', label: 'Off' },
          { value: 'lean', label: 'Lean' },
          { value: 'balanced', label: 'Balanced' },
          { value: 'deep', label: 'Deep' },
        ]}
        value={retrievalCurrent}
        onChange={(value) =>
          void persist({
            retrieval: value === 'inherit' ? null : { ...gezel.retrieval, mode: value },
          })
        }
        busy={saving}
      />
      <SettingKeys
        label="Sources"
        description="Cite a source for every name, date and number, look up what is missing, and never fill gaps from memory. Writers, researchers and reviewers do this by role, and so does anyone writing into an open document."
        options={[
          { value: 'role', label: `By role (${factualByRole ? 'cites' : 'free'})` },
          { value: 'on', label: 'Always cite' },
          { value: 'off', label: 'Off' },
        ]}
        value={factualCurrent}
        onChange={(value) =>
          void persist({ factualWriting: value === 'role' ? null : value === 'on' })
        }
        busy={saving}
      />
      {effectiveProvider === 'copilot' && (
        <SettingKeys
          label="Sandbox"
          description="Deny the Copilot CLI's built-in tools (bash, web_fetch, file edit, grep) and force this crew member through our MCP tools. Off takes effect only where Run commands as you is on in Security & compliance (Unrestricted)."
          options={[
            { value: 'default', label: 'Inherit' },
            { value: 'on', label: 'On' },
            { value: 'off', label: 'Off' },
          ]}
          value={sandboxCurrent}
          onChange={(value) =>
            void persist({ sandboxCopilot: value === 'default' ? null : value === 'on' })
          }
          busy={saving}
        />
      )}
      {effectiveProvider === 'codex-cli' && (
        <SettingKeys
          label="Access"
          description="Override this crew member's Codex execution posture. A project-level choice still takes precedence. Full, and Codex's own shell, take effect only where Run commands as you is on in Security & compliance (Unrestricted)."
          options={[
            { value: 'inherit', label: 'Inherit' },
            { value: 'plan', label: 'Plan' },
            { value: 'edit', label: 'Edit' },
            { value: 'reviewed', label: 'Reviewed' },
            { value: 'full', label: 'Full' },
          ]}
          value={codexCurrent}
          onChange={(value) =>
            void persist({ codexPermissionMode: value === 'inherit' ? null : value })
          }
          busy={saving}
        />
      )}
      {gezel.model && (
        <AdvancedTuningDisclosure
          gezel={gezel}
          effectiveProvider={effectiveProvider}
          onUpdated={onUpdated}
        />
      )}
      {error && <p className="error small">{error}</p>}
    </section>
  );
}

/**
 * `<details>` wrapper around `GezelTuningEditor`. Defaults closed so
 * the Settings tab stays compact; opening it loads the catalog tuning
 * defaults for the resolved model id, then renders the Squisq form.
 */
function AdvancedTuningDisclosure({
  gezel,
  effectiveProvider,
  onUpdated,
}: {
  gezel: GezelDetailData;
  effectiveProvider: ProviderName;
  onUpdated: (detail: GezelDetailData) => void;
}) {
  // The "inherited" stack the gezel layers on top of: catalog defaults
  // merged with the install-wide modelTuning override for the same
  // model id. Loaded lazily when the disclosure opens.
  const [inherited, setInherited] = useState<
    import('@bendyline/gezel').ChatModelTuning | undefined
  >(undefined);

  const fetchInherited = useCallback(async () => {
    if (inherited !== undefined || !gezel.model) return;
    try {
      const [detail, config] = await Promise.all([
        api.getCatalogItem('chat-model', gezel.model).catch(() => null),
        api.getConfig().catch(() => null),
      ]);
      const catalogTuning =
        detail && detail.manifest.kind === 'chat-model' ? detail.manifest.tuning : undefined;
      const installTuning = config?.modelTuning?.[gezel.model];
      const merged = mergeTuning(catalogTuning, installTuning);
      if (merged) setInherited(merged);
    } catch {
      /* best-effort */
    }
  }, [inherited, gezel.model]);

  return (
    <details
      className="gezel-tuning-disclosure"
      style={{ alignSelf: 'stretch' }}
      onToggle={(e) => {
        if ((e.target as HTMLDetailsElement).open) void fetchInherited();
      }}
    >
      <summary className="muted small" style={{ cursor: 'pointer' }}>
        Advanced tuning
      </summary>
      <div style={{ marginTop: '0.5rem' }}>
        <GezelTuningEditor
          gezel={gezel}
          {...(inherited ? { inherited } : {})}
          effectiveProvider={effectiveProvider}
          onUpdated={onUpdated}
        />
      </div>
    </details>
  );
}

/**
 * Deep-merge two sparse tunings (install on top of catalog). Returns
 * undefined when both are empty.
 */
function mergeTuning(
  base: import('@bendyline/gezel').ChatModelTuning | undefined,
  top: import('@bendyline/gezel').ChatModelTuning | undefined,
): import('@bendyline/gezel').ChatModelTuning | undefined {
  if (!base && !top) return undefined;
  if (!base) return top;
  if (!top) return base;
  return mergeObj(base, top) as import('@bendyline/gezel').ChatModelTuning;
}

function mergeObj(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...a };
  for (const [key, value] of Object.entries(b)) {
    if (value === undefined) continue;
    const existing = out[key];
    if (
      existing &&
      typeof existing === 'object' &&
      !Array.isArray(existing) &&
      value &&
      typeof value === 'object' &&
      !Array.isArray(value)
    ) {
      out[key] = mergeObj(existing as Record<string, unknown>, value as Record<string, unknown>);
    } else {
      out[key] = value;
    }
  }
  return out;
}

function GezelFontPicker({
  value,
  onChange,
  disabled,
}: {
  value: string | undefined;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  // Sentinel value for the "inherit default" option — Radix's Select
  // refuses empty-string values, so we map "" ↔ "__default" at the
  // boundary and store the empty string upstream as before.
  const DEFAULT_VALUE = '__default';
  const selected = value && value.length > 0 ? value : DEFAULT_VALUE;
  const selectedLabel =
    selected === DEFAULT_VALUE
      ? 'Inherit default'
      : (GEZEL_CHAT_FONTS.find((f) => f.id === selected)?.label ?? 'Inherit default');
  const preview = GEZEL_CHAT_FONTS.find((f) => f.id === selected)?.family;
  return (
    <Select.Root
      value={selected}
      onValueChange={(v) => onChange(v === DEFAULT_VALUE ? '' : v)}
      disabled={disabled}
    >
      <Select.Trigger
        className="gezel-font-picker"
        title="Font used for this crew member's chat bubbles"
        style={preview ? { fontFamily: preview } : undefined}
        aria-label="Chat bubble font"
      >
        <Select.Value>{selectedLabel}</Select.Value>
      </Select.Trigger>
      <Select.Content>
        <Select.Item value={DEFAULT_VALUE}>Inherit default</Select.Item>
        {GEZEL_CHAT_FONTS.map((f) => (
          <Select.Item key={f.id} value={f.id} style={{ fontFamily: f.family }}>
            {f.label}
          </Select.Item>
        ))}
      </Select.Content>
    </Select.Root>
  );
}
