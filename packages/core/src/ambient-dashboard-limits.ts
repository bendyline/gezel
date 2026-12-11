/**
 * Custom dashboard-image limits. These mirror squisq-video's PNG export
 * validator. Keeping them here lets the Electron shell reject an impossible
 * display target before persisting it for a later background render. A leaf,
 * so the shell reads them through the lean `base` entry.
 */
export const AMBIENT_DASHBOARD_MIN_DIMENSION = 64;
export const AMBIENT_DASHBOARD_MAX_DIMENSION = 7_680;
export const AMBIENT_DASHBOARD_MAX_PIXELS = 33_177_600;
