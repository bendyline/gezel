import { useEffect, useId } from 'react';

/**
 * Keep the desktop window from being released while `active`. A window closed
 * to the tray is released after a while to give its memory back
 * (docs/footprint.md); a recording or an export under way must not end with
 * it. A no-op outside the desktop app.
 */
export function useWindowReleaseHold(active: boolean): void {
  const name = useId();
  useEffect(() => {
    const setHold = window.__GEZEL__?.setWindowReleaseHold;
    if (!active || !setHold) return;
    setHold(name, true);
    return () => setHold(name, false);
  }, [active, name]);
}
