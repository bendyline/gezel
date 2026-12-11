import {
  LOOKOUT_DAILY_CEILINGS,
  LOOKOUT_DAILY_CEILING_MAX,
  type LookoutDailyCeilingsConfig,
} from '@bendyline/gezel';
import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { SettingField, settingHintId } from '../SettingsSection.js';

const CONTROL_ID = 'settings-lookout-follow-ups';

/**
 * How much AI work every lookout together may start in a day. One number,
 * saved as it is typed. The other install-wide ceilings (firings, outside
 * messages) are sent back as they were, since the ceilings save as one set.
 */
export function LookoutCeilingSetting() {
  const [ceilings, setCeilings] = useState<LookoutDailyCeilingsConfig | null>(null);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    void api
      .getConfig()
      .then((config) => {
        if (cancelled) return;
        const set = config.lookouts?.dailyCeilings ?? {};
        setCeilings(set);
        setTyped(String(set.followUps ?? LOOKOUT_DAILY_CEILINGS.followUps));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const change = async (text: string) => {
    setTyped(text);
    const followUps = Number.parseInt(text, 10);
    if (!Number.isFinite(followUps) || followUps < 0 || followUps > LOOKOUT_DAILY_CEILING_MAX) {
      return;
    }
    setError('');
    const next = { ...ceilings, followUps };
    setCeilings(next);
    try {
      const config = await api.updateConfig({ lookouts: { dailyCeilings: next } });
      window.dispatchEvent(new CustomEvent('gezel:config-updated', { detail: config }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <>
      <SettingField
        label="AI work lookouts may start"
        controlId={CONTROL_ID}
        hint="Counts each time any lookout asks someone on the crew or starts a plan, across every project. Past it, no more AI work starts that day, and a pull request still waiting is picked up the next. Raise it on a computer set aside to review pull requests. Enter 0 to stop lookouts starting AI work."
      >
        <div className="gz-setting-inline">
          <span>At most</span>
          <input
            id={CONTROL_ID}
            type="number"
            min={0}
            max={LOOKOUT_DAILY_CEILING_MAX}
            disabled={ceilings === null}
            aria-describedby={settingHintId(CONTROL_ID)}
            value={typed}
            onChange={(e) => void change(e.target.value)}
          />
          <span>times a day</span>
        </div>
      </SettingField>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
