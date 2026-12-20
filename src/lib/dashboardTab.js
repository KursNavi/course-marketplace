/**
 * Gemerkter Dashboard-Bereich: Wer über einen Direktlink (z. B.
 * /dashboard?tab=anfragen) kommt, soll — auch über ein Login hinweg — genau
 * in diesem Bereich landen. Gespeichert in sessionStorage (nur dieser Tab).
 */
export const DASHBOARD_OPEN_TAB_KEY = 'dashOpenTab';

export function rememberDashboardOpenTab(view) {
  try {
    sessionStorage.setItem(DASHBOARD_OPEN_TAB_KEY, view);
  } catch {
    // sessionStorage nicht verfügbar (Privatmodus o. ä.): Dashboard öffnet die Übersicht.
  }
}

export function peekDashboardOpenTab() {
  try {
    return sessionStorage.getItem(DASHBOARD_OPEN_TAB_KEY);
  } catch {
    return null;
  }
}

/** Liest den gemerkten Bereich genau einmal (danach ist er gelöscht). */
export function takeDashboardOpenTab(fallback = 'overview') {
  try {
    const tab = sessionStorage.getItem(DASHBOARD_OPEN_TAB_KEY);
    if (tab) {
      sessionStorage.removeItem(DASHBOARD_OPEN_TAB_KEY);
      return tab;
    }
  } catch {
    // ignorieren
  }
  return fallback;
}
