import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Die Google-Ads-Lead-Conversion ist nur im Produktions-Build aktiv. Das Modul
// liest MODE beim Laden, deshalb wird es pro Test frisch importiert.
async function loadProductionAnalytics() {
  vi.resetModules();
  vi.stubEnv('MODE', 'production');
  vi.stubEnv('VITE_GOOGLE_ADS_LEAD_CONVERSION', 'AW-18411030300/ugiWCKvsu-ocEJyOiMtE');
  return import('../src/lib/analytics.js');
}

const adsConversions = (calls) => calls
  .filter(([command, event, params]) => command === 'event' && event === 'conversion' && params?.send_to?.startsWith('AW-'));

describe('Google-Ads-Lead-Conversion: Teamevent-Concierge (/teamevents-kreativ)', () => {
  let calls;

  beforeEach(() => {
    calls = [];
    window.sessionStorage.clear();
    window.gtag = (...args) => calls.push(args);
    window._uxa = [];
    window.Cookiebot = { consent: { statistics: false, marketing: false } };
    delete window.__kursnaviEnsureGoogleTag;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('feuert mit Marketing-Einwilligung dieselbe Lead-Conversion wie die Kursanfrage', async () => {
    const { trackLeadSubmitted, trackTeamEventConciergeSubmitted } = await loadProductionAnalytics();
    window.Cookiebot.consent.marketing = true;

    trackLeadSubmitted('course-1', 'evt-course');
    trackTeamEventConciergeSubmitted('evt-concierge');

    const conversions = adsConversions(calls);
    expect(conversions).toHaveLength(2);
    const [course, concierge] = conversions.map(([, , params]) => params);
    expect(concierge.send_to).toBe('AW-18411030300/ugiWCKvsu-ocEJyOiMtE');
    expect(concierge.send_to).toBe(course.send_to);
    expect(concierge.transaction_id).toBe('evt-concierge');
    expect(concierge).not.toHaveProperty('item_id');
  });

  it('feuert ohne Marketing-Einwilligung keine Ads-Conversion', async () => {
    const { trackTeamEventConciergeSubmitted } = await loadProductionAnalytics();
    window.Cookiebot.consent.statistics = true;

    trackTeamEventConciergeSubmitted('evt-no-marketing');

    expect(adsConversions(calls)).toEqual([]);
    // Das GA4-Lead-Event darf mit Statistik-Einwilligung trotzdem laufen.
    expect(calls.some(([command, event]) => command === 'event' && event === 'generate_lead')).toBe(true);
  });

  it('zählt dieselbe Anfrage nur einmal', async () => {
    const { trackTeamEventConciergeSubmitted } = await loadProductionAnalytics();
    window.Cookiebot.consent.marketing = true;

    trackTeamEventConciergeSubmitted('evt-dup');
    trackTeamEventConciergeSubmitted('evt-dup');

    expect(adsConversions(calls)).toHaveLength(1);
  });
});
