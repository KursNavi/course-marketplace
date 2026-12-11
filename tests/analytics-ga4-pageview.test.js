import { beforeEach, describe, expect, it } from 'vitest';
import {
  flushPendingPageView,
  resetLandingContextForTests,
  trackOutboundClick,
  trackPageView,
  trackSearch,
  updatePendingPageView,
} from '../src/lib/analytics.js';

// GA4-Seitenaufrufe nach Cookie-Einwilligung: gegen "(not set)"-Landingpages
// und "Unassigned"-Sitzungen.
describe('GA4 page_view mit Consent Mode und Kampagnen-Parametern', () => {
  let calls;
  const pageViews = () => calls.filter(([command, event]) => command === 'event' && event === 'page_view');

  beforeEach(() => {
    calls = [];
    window.sessionStorage.clear();
    window.history.replaceState({}, '', '/');
    Object.defineProperty(document, 'referrer', { value: '', configurable: true });
    window.gtag = (...args) => calls.push(args);
    window._uxa = [];
    window.Cookiebot = { consent: { statistics: false, marketing: false } };
    delete window.__kursnaviEnsureGoogleTag;
  });

  function land(url, referrer = '') {
    window.history.replaceState({}, '', url);
    Object.defineProperty(document, 'referrer', { value: referrer, configurable: true });
    resetLandingContextForTests();
  }

  it('sendet den Einstiegs-page_view nach der Einwilligung genau einmal, mit utm_* und gclid', () => {
    land('/courses/kunst/bern/77-schmuckkurs?utm_source=google&utm_medium=cpc&utm_campaign=schmuck&gclid=g-1&q=privat');
    trackPageView('/courses/kunst/bern/77-schmuckkurs', 'Schmuckkurs');
    expect(calls).toEqual([]);
    expect(window.sessionStorage.length).toBe(0);

    window.Cookiebot.consent = { statistics: true, marketing: true };
    expect(flushPendingPageView()).toBe(true);
    // Zweites Consent-Event (z. B. CookiebotOnAccept nach OnConsentReady): keine Doppelzählung.
    expect(flushPendingPageView()).toBe(false);

    expect(pageViews()).toHaveLength(1);
    expect(pageViews()[0][2]).toMatchObject({
      page_path: '/courses/kunst/bern/77-schmuckkurs',
      page_title: 'Schmuckkurs',
      page_location: `${window.location.origin}/courses/kunst/bern/77-schmuckkurs?utm_source=google&utm_medium=cpc&utm_campaign=schmuck&gclid=g-1`,
    });
    expect(JSON.stringify(calls)).not.toContain('privat');
  });

  it('nimmt die Klick-ID nur mit Marketing-Consent in page_location auf', () => {
    land('/?utm_source=google&utm_medium=cpc&gclid=g-2&gbraid=gb-2');
    window.Cookiebot.consent = { statistics: true, marketing: false };
    trackPageView('/', 'Start');

    const location = pageViews()[0][2].page_location;
    expect(location).toBe(`${window.location.origin}/?utm_source=google&utm_medium=cpc`);
    expect(location).not.toContain('gclid');
    expect(location).not.toContain('gbraid');
  });

  it('übernimmt die Kampagne der Einstiegsseite, wenn erst auf einer Folgeseite zugestimmt wird', () => {
    land('/search?utm_source=newsletter&utm_medium=email&utm_campaign=dezember');
    trackPageView('/search', 'Suche');
    window.history.pushState({}, '', '/courses/sport/zuerich/12-yoga');
    trackPageView('/courses/sport/zuerich/12-yoga', 'Yoga');

    window.Cookiebot.consent = { statistics: true, marketing: false };
    flushPendingPageView();

    // Nur die aktuelle Seite zählt, aber mit der Herkunft des Besuchs.
    expect(pageViews()).toHaveLength(1);
    expect(pageViews()[0][2]).toMatchObject({
      page_path: '/courses/sport/zuerich/12-yoga',
      page_location: `${window.location.origin}/courses/sport/zuerich/12-yoga?utm_source=newsletter&utm_medium=email&utm_campaign=dezember`,
    });

    // Folgende SPA-Seitenaufrufe tragen keine fremde Kampagne mehr.
    window.history.pushState({}, '', '/search?q=pilates');
    trackPageView('/search?q=pilates', 'Suche');
    expect(pageViews()).toHaveLength(2);
    expect(pageViews()[1][2]).toMatchObject({
      page_path: '/search',
      page_location: `${window.location.origin}/search`,
      page_referrer: '',
    });
  });

  it('meldet nur den Ursprung einer externen Herkunft, und nur für den Einstieg', () => {
    land('/courses/kunst/bern/77-schmuckkurs', 'https://www.google.com/search?q=schmuckkurs+bern');
    window.Cookiebot.consent = { statistics: true, marketing: false };
    trackPageView('/courses/kunst/bern/77-schmuckkurs', 'Kurs');
    window.history.pushState({}, '', '/search');
    trackPageView('/search', 'Suche');

    expect(pageViews()[0][2].page_referrer).toBe('https://www.google.com/');
    expect(pageViews()[1][2].page_referrer).toBe('');
    expect(JSON.stringify(calls)).not.toContain('schmuckkurs+bern');
  });

  it('zählt eine ersetzte Adresse (kanonische URL) nicht als zweiten Seitenaufruf', () => {
    land('/course/77?utm_source=google');
    trackPageView('/course/77', 'Kurs');
    window.history.replaceState({}, '', '/courses/kunst/bern/77-schmuckkurs?utm_source=google');
    updatePendingPageView('/courses/kunst/bern/77-schmuckkurs?utm_source=google', 'Schmuckkurs');

    window.Cookiebot.consent = { statistics: true, marketing: false };
    flushPendingPageView();
    updatePendingPageView('/search', 'Suche');
    flushPendingPageView();

    expect(pageViews()).toHaveLength(1);
    expect(pageViews()[0][2]).toMatchObject({
      page_path: '/courses/kunst/bern/77-schmuckkurs',
      page_title: 'Schmuckkurs',
      page_location: `${window.location.origin}/courses/kunst/bern/77-schmuckkurs?utm_source=google`,
    });
  });

  it('gibt Folge-Events vor dem ersten page_view dieselbe Herkunft mit', () => {
    land('/search?utm_source=google&utm_medium=cpc');
    window.history.replaceState({}, '', '/search?q=yoga');
    window.Cookiebot.consent = { statistics: true, marketing: false };
    trackSearch('yoga', 3);

    const searchEvent = calls.find(([, event]) => event === 'search');
    expect(searchEvent[2].page_location).toBe(`${window.location.origin}/search?utm_source=google&utm_medium=cpc`);
  });

  it('verwirft Kampagnenwerte, die wie Kontaktdaten aussehen', () => {
    land('/?utm_source=google&utm_term=sara%40example.com');
    window.Cookiebot.consent = { statistics: true, marketing: false };
    trackPageView('/', 'Start');
    expect(pageViews()[0][2].page_location).toBe(`${window.location.origin}/?utm_source=google`);
  });

  it('sendet ohne Einwilligung nie einen page_view und speichert nichts', () => {
    land('/?utm_source=google&gclid=g-3');
    trackPageView('/', 'Start');
    flushPendingPageView();
    window.Cookiebot.consent = { statistics: false, marketing: true };
    flushPendingPageView();

    expect(pageViews()).toEqual([]);
    expect(window._uxa).toEqual([]);
  });
});

describe('outbound_click auf Anbieter-Websites', () => {
  let calls;
  beforeEach(() => {
    calls = [];
    window.history.replaceState({}, '', '/anbieter/yoga-studio');
    resetLandingContextForTests();
    window.gtag = (...args) => calls.push(args);
    window._uxa = [];
    window.Cookiebot = { consent: { statistics: false, marketing: false } };
  });

  it('wird ohne Statistik-Consent nicht gesendet', () => {
    trackOutboundClick({ providerSlug: 'yoga-studio', linkUrl: 'https://yoga.example.ch/' });
    expect(calls).toEqual([]);
  });

  it('meldet provider_slug und link_url ohne Query', () => {
    window.Cookiebot.consent.statistics = true;
    trackOutboundClick({
      providerSlug: 'yoga-studio',
      linkUrl: 'https://yoga.example.ch/kurse?utm_source=partner&id=1',
      placement: 'provider_profile_header',
    });

    expect(calls).toContainEqual(['event', 'outbound_click', expect.objectContaining({
      provider_slug: 'yoga-studio',
      link_url: 'https://yoga.example.ch/kurse',
      link_domain: 'yoga.example.ch',
      outbound: true,
      placement: 'provider_profile_header',
    })]);
  });

  it('ergänzt https:// bei Website-Angaben ohne Protokoll', () => {
    window.Cookiebot.consent.statistics = true;
    trackOutboundClick({ providerSlug: 'atelier', linkUrl: 'www.atelier.ch' });
    expect(calls[0][2]).toMatchObject({ link_url: 'https://www.atelier.ch/', link_domain: 'www.atelier.ch' });
  });
});
