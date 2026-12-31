/**
 * Google Analytics 4 / Google Ads — zentrale Event-Tracking-Funktionen.
 *
 * Der Google-Tag wird in index.html nur geladen, wenn Cookiebot eine passende
 * Einwilligung meldet. Statistik-Ereignisse benötigen Statistik-Consent;
 * Ads-Conversions benötigen Marketing-Consent.
 */
import { CAMPAIGN_PARAMS, CLICK_ID_PARAMS, pickTrackingParams } from './trackingParams.js';

function hasConsent(category) {
  if (typeof window === 'undefined') return false;
  return window.Cookiebot?.consent?.[category] === true;
}

/**
 * Private provider/admin routes are excluded from public UX analytics.
 * This keeps internal work in dashboards and the control room from inflating
 * the public funnel while leaving all public routes measurable.
 */
function isInternalAnalyticsRoute() {
  if (typeof window === 'undefined') return false;
  let pathname = window.location.pathname || '/';
  if (pathname.startsWith('/app/')) pathname = `/${pathname.slice('/app/'.length)}`;
  return pathname === '/dashboard'
    || pathname === '/create-course'
    || pathname === '/admin-blog'
    || pathname.startsWith('/control-room-2025');
}

function gtagSafe(category, ...args) {
  if (!hasConsent(category)) return;
  if (typeof window.gtag === 'function') {
    // Race-Schutz: Cookiebot kann consent.statistics/marketing schon melden,
    // bevor sein eigenes CookiebotOnConsentReady-Event in index.html die
    // gtag-"config"-Befehle ausgelöst hat. Ohne diesen Aufruf konnte ein
    // "event"-Befehl vor "config" im dataLayer landen — gtag.js verwirft ein
    // Event dann beim Abarbeiten der Warteschlange, weil noch kein Ziel
    // konfiguriert ist (sichtbar im dataLayer, aber nie als Netzwerk-Request).
    // Idempotent: tut nichts, wenn config bereits lief.
    window.__kursnaviEnsureGoogleTag?.();

    // GA4 otherwise attaches the browser's full location and referrer to events.
    // Keep the sanitized context on the event itself so this does not create
    // extra gtag calls and every SPA route uses its own current path.
    // Von der Query bleiben nur Kampagnen-Parameter (und Klick-IDs mit
    // Marketing-Consent) — ohne sie ordnet GA4 Besuche aus Anzeigen und
    // Newslettern als "Unassigned" bzw. "Direct" ein.
    const eventArgs = [...args];
    if (eventArgs[0] === 'event') {
      const params = eventArgs[2] && typeof eventArgs[2] === 'object' ? eventArgs[2] : {};
      eventArgs[2] = {
        ...params,
        page_location: analyticsLocation(),
        page_referrer: analyticsReferrer(),
      };
    }
    window.gtag(...eventArgs);
  }
}

/**
 * Datensparsame Contentsquare Page Events.
 *
 * Die Queue funktioniert auch dann, wenn das Contentsquare-Skript nach der
 * Einwilligung noch nicht fertig geladen ist. Ereignisnamen bleiben bewusst
 * konstant und enthalten weder Suchbegriffe noch Kurs- oder Nutzerkennungen.
 */
function contentsquareSafe(eventName) {
  if (!hasConsent('statistics') || isInternalAnalyticsRoute()) return;
  window._uxa = window._uxa || [];
  window._uxa.push(['trackPageEvent', eventName]);
}

// v2 deliberately drops the previously stored full landing URL and referrer.
// Gespeichert werden nur der Pfad der Einstiegsseite und der Hostname einer
// externen Herkunftsseite.
const ATTRIBUTION_STORAGE_KEY = 'kn_attribution_v2';
const CONVERSION_DEDUPE_PREFIX = 'kn_conversion_event_';

export function createAnalyticsEventId(prefix = 'evt') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

function conversionAlreadyTracked(eventName, eventId) {
  if (typeof window === 'undefined' || !eventId) return false;
  const key = `${CONVERSION_DEDUPE_PREFIX}${eventName}_${eventId}`;
  try {
    if (window.sessionStorage.getItem(key)) return true;
    window.sessionStorage.setItem(key, '1');
  } catch {
    // Tracking must never block the product flow when storage is unavailable.
  }
  return false;
}

function cleanAttributionValue(value, maxLength = 500) {
  if (typeof value !== 'string') return null;
  const cleaned = Array.from(value, (character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127 ? ' ' : character;
  }).join('').trim();
  return cleaned ? cleaned.slice(0, maxLength) : null;
}

function cleanCampaignValue(value, maxLength) {
  const cleaned = cleanAttributionValue(value, maxLength);
  if (!cleaned) return null;
  // Campaign labels are allowed only when they do not look like contact data.
  if (/[^\s@]+@[^\s@]+\.[^\s@]+/.test(cleaned)) return null;
  if (/^\+?[\d\s()./-]{8,}$/.test(cleaned) && cleaned.replace(/\D/g, '').length >= 8) return null;
  return cleaned;
}

function analyticsPath(path) {
  if (typeof window === 'undefined') return '/';
  try {
    return new URL(path || window.location.pathname, window.location.origin).pathname || '/';
  } catch {
    return window.location.pathname || '/';
  }
}

/**
 * Nur der Hostname einer externen Herkunftsseite (z. B. "www.google.com"),
 * nie Pfad oder Query — dort können Suchbegriffe oder Kennungen stehen.
 * Interne Navigation zählt nicht als Herkunft.
 */
function externalReferrerHost() {
  if (typeof document === 'undefined' || !document.referrer) return null;
  try {
    const referrer = new URL(document.referrer);
    if (referrer.host === window.location.host) return null;
    return cleanAttributionValue(referrer.hostname, 255);
  } catch {
    return null;
  }
}

/**
 * Einstiegssituation des Besuchs, einmalig beim Laden der App festgehalten.
 *
 * Bisher wurden Kampagnenparameter erst gelesen, wenn schon eine Einwilligung
 * vorlag. Beim Erstbesuch ist der Cookie-Banner aber meist noch offen, und die
 * App ersetzt die Adresse einer Kursseite sofort durch ihre kanonische Form —
 * danach waren utm_* und gclid aus der URL verschwunden und am Lead blieb
 * alles leer. Der Schnappschuss liegt deshalb nur im Arbeitsspeicher dieses
 * Tabs: Er wird weder gespeichert noch versendet, solange keine Einwilligung
 * vorliegt (siehe captureCurrentAttribution).
 */
function readLandingContext() {
  if (typeof window === 'undefined') return null;
  return {
    params: new URLSearchParams(window.location.search),
    landingPage: cleanAttributionValue(window.location.pathname, 500),
    referrer: externalReferrerHost(),
  };
}

let landingContext = readLandingContext();

// --- GA4-Seitenaufrufe -----------------------------------------------------
// Beim Erstbesuch ist der Cookie-Banner offen, wenn die App ihren ersten
// Seitenaufruf meldet. Früher ging dieser Aufruf verloren: GA4 sah nach der
// Einwilligung nur Folge-Events ohne page_view — die Einstiegsseite wurde zu
// "(not set)". Der zuletzt gemeldete Seitenaufruf wartet deshalb (nur im
// Arbeitsspeicher) auf die Einwilligung und wird dann genau einmal gesendet.
let pendingPageView = null;
let pageViewsSent = 0;

/** Nur für Tests: simuliert einen neuen Seitenaufruf. */
export function resetLandingContextForTests() {
  landingContext = readLandingContext();
  pendingPageView = null;
  pageViewsSent = 0;
}

/**
 * Kampagnen-Parameter für page_location. Ohne eigene Parameter in der
 * aktuellen Adresse gelten bis zum ersten gesendeten Seitenaufruf die der
 * Einstiegsadresse — so trägt der verspätete Einstiegs-page_view nach der
 * Einwilligung trotzdem utm_* und (mit Marketing-Consent) die Klick-ID.
 */
function analyticsTrackingQuery() {
  const allowed = hasConsent('marketing') ? [...CAMPAIGN_PARAMS, ...CLICK_ID_PARAMS] : CAMPAIGN_PARAMS;
  const sanitize = (params) => {
    const cleaned = new URLSearchParams();
    params.forEach((value, name) => {
      const safe = cleanCampaignValue(value, 200);
      if (safe) cleaned.set(name, safe);
    });
    return cleaned;
  };
  let tracking = sanitize(pickTrackingParams(window.location.search, allowed));
  if (!tracking.toString() && pageViewsSent === 0 && landingContext) {
    tracking = sanitize(pickTrackingParams(landingContext.params.toString(), allowed));
  }
  return tracking.toString();
}

function analyticsLocation() {
  const query = analyticsTrackingQuery();
  return `${window.location.origin}${analyticsPath(window.location.pathname)}${query ? `?${query}` : ''}`;
}

/**
 * Nur der Ursprung einer externen Herkunftsseite (z. B. https://www.google.com/)
 * und nur bis zum ersten gesendeten Seitenaufruf — danach ist jede weitere
 * Seite eine interne Navigation. Pfad und Query der Herkunft werden nie
 * weitergegeben.
 */
function analyticsReferrer() {
  if (pageViewsSent > 0 || !landingContext?.referrer) return '';
  return `https://${landingContext.referrer}/`;
}

function attributionFromParams(params, { landingPage, referrer, marketingConsent }) {
  return {
    source: cleanCampaignValue(params.get('utm_source'), 120),
    medium: cleanCampaignValue(params.get('utm_medium'), 120),
    campaign: cleanCampaignValue(params.get('utm_campaign'), 180),
    term: cleanCampaignValue(params.get('utm_term'), 180),
    content: cleanCampaignValue(params.get('utm_content'), 180),
    landingPage,
    referrer,
    device: window.matchMedia?.('(max-width: 767px)')?.matches ? 'mobile' : 'desktop',
    gclid: marketingConsent ? cleanCampaignValue(params.get('gclid'), 200) : null,
    gbraid: marketingConsent ? cleanCampaignValue(params.get('gbraid'), 200) : null,
    wbraid: marketingConsent ? cleanCampaignValue(params.get('wbraid'), 200) : null,
  };
}

function hasCampaignData(attribution) {
  return Object.entries(attribution).some(([key, value]) =>
    !['landingPage', 'referrer', 'device'].includes(key) && Boolean(value)
  );
}

function captureCurrentAttribution() {
  if (typeof window === 'undefined') return null;
  try {
    // Purge the old value, which could contain the entire query and referrer.
    window.sessionStorage.removeItem('kn_attribution_v1');
  } catch {
    // Tracking must not block the product flow when storage is unavailable.
  }
  const statisticsConsent = hasConsent('statistics');
  const marketingConsent = hasConsent('marketing');
  if (!statisticsConsent && !marketingConsent) return null;

  // Kampagnenparameter in der aktuellen Adresse haben Vorrang (neuer Klick
  // auf eine Anzeige im selben Tab). Sonst gilt die Einstiegsseite.
  const current = attributionFromParams(new URLSearchParams(window.location.search), {
    landingPage: cleanAttributionValue(window.location.pathname, 500),
    referrer: landingContext?.referrer || null,
    marketingConsent,
  });
  if (hasCampaignData(current)) {
    try {
      window.sessionStorage.setItem(ATTRIBUTION_STORAGE_KEY, JSON.stringify(current));
    } catch {
      // Fall back to the current page without persistence.
    }
    return current;
  }

  const landing = landingContext
    ? attributionFromParams(landingContext.params, {
      landingPage: landingContext.landingPage,
      referrer: landingContext.referrer,
      marketingConsent,
    })
    : current;

  try {
    const stored = JSON.parse(window.sessionStorage.getItem(ATTRIBUTION_STORAGE_KEY) || 'null');
    // Wurde zuerst nur Statistik-Consent erteilt und später Marketing-Consent,
    // fehlt dem gespeicherten Eintrag die Klick-ID. Dann einmal ergänzen.
    const hasClickId = (value) => Boolean(value?.gclid || value?.gbraid || value?.wbraid);
    const landingAddsClickId = hasClickId(landing) && !hasClickId(stored)
      && stored?.landingPage === landing.landingPage;
    if (stored && !landingAddsClickId) return stored;
  } catch {
    // Ignore unreadable storage and rebuild from the landing context.
  }

  try {
    window.sessionStorage.setItem(ATTRIBUTION_STORAGE_KEY, JSON.stringify(landing));
  } catch {
    // Fall back to the landing context without persistence.
  }
  return landing;
}

export function getLeadAttribution() {
  const consentGranted = hasConsent('statistics') || hasConsent('marketing');
  return {
    analyticsConsent: consentGranted,
    attribution: consentGranted ? captureCurrentAttribution() : null,
  };
}

// Conversion-Aktionen werden ausschliesslich aus der Google-Ads-Konfiguration
// übernommen. Die GA4-Measurement-ID darf hier nicht wiederverwendet werden.
// Ohne Label bleibt die Ads-Ausleitung bewusst deaktiviert.
// This is a public Google Ads destination (not a secret). Keep the
// production fallback here so tracking remains active even when a deployment
// was created before the corresponding Vercel environment variable existed.
// The environment variable still takes precedence if it is configured.
const GOOGLE_ADS_LEAD_CONVERSION = import.meta.env.MODE === 'production'
  ? String(import.meta.env.VITE_GOOGLE_ADS_LEAD_CONVERSION || 'AW-18411030300/3ZgACPLJiekcEJyOiMtE').trim()
  : '';

const GOOGLE_ADS_NEWSLETTER_CONVERSION = import.meta.env.MODE === 'production'
  ? String(import.meta.env.VITE_GOOGLE_ADS_NEWSLETTER_CONVERSION || '').trim()
  : '';

const GOOGLE_ADS_SIGNUP_CONVERSION = import.meta.env.MODE === 'production'
  ? String(import.meta.env.VITE_GOOGLE_ADS_SIGNUP_CONVERSION || '').trim()
  : '';

/** Optionales Google-Ads-Conversion-Event für erfolgreich gesendete Leads. */
export function trackAdsLeadConversion(courseId, eventId) {
  if (!GOOGLE_ADS_LEAD_CONVERSION) return;
  gtagSafe('marketing', 'event', 'conversion', {
    send_to: GOOGLE_ADS_LEAD_CONVERSION,
    currency: 'CHF',
    value: 0,
    ...(eventId ? { transaction_id: eventId } : {}),
    ...(courseId != null ? { item_id: String(courseId) } : {}),
  });
}

/** Optionales Google-Ads-Conversion-Event für Newsletter-Anmeldungen. */
export function trackAdsNewsletterConversion() {
  if (!GOOGLE_ADS_NEWSLETTER_CONVERSION) return;
  gtagSafe('marketing', 'event', 'conversion', {
    send_to: GOOGLE_ADS_NEWSLETTER_CONVERSION,
    currency: 'CHF',
    value: 0,
  });
}

/** Optionales Google-Ads-Conversion-Event für eine erfolgreiche Registrierung. */
export function trackAdsSignupConversion() {
  if (!GOOGLE_ADS_SIGNUP_CONVERSION) return;
  gtagSafe('marketing', 'event', 'conversion', {
    send_to: GOOGLE_ADS_SIGNUP_CONVERSION,
    currency: 'CHF',
    value: 0,
  });
}

/**
 * SPA-Pageview — wird beim Start und bei jedem echten Routenwechsel
 * (pushState, Zurück/Vor) aufgerufen. Ohne Statistik-Consent wartet der
 * Aufruf, bis flushPendingPageView() nach der Einwilligung läuft.
 */
export function trackPageView(path, title) {
  pendingPageView = { path, title };
  flushPendingPageView();
}

/**
 * Die Adresse der aktuellen Seite wurde ersetzt (replaceState, z. B. die
 * kanonische Kurs-URL oder ein Filterwechsel). Das ist KEIN neuer
 * Seitenaufruf. Wartet der Seitenaufruf noch auf die Einwilligung, zählt er
 * danach mit der neuen Adresse.
 */
export function updatePendingPageView(path, title) {
  if (!pendingPageView) return;
  pendingPageView = { path, title: title || pendingPageView.title };
}

/**
 * Sendet den wartenden Seitenaufruf, sobald Statistik-Consent vorliegt —
 * höchstens einmal. Wird nach jedem Routenwechsel und von den
 * Cookiebot-Events (Zustimmung, Consent bereit) aufgerufen.
 */
export function flushPendingPageView() {
  captureCurrentAttribution();
  if (!pendingPageView || !hasConsent('statistics')) return false;
  const { path, title } = pendingPageView;
  pendingPageView = null;
  gtagSafe('statistics', 'event', 'page_view', {
    page_path: analyticsPath(path),
    page_title: title,
  });
  pageViewsSent += 1;
  contentsquareSafe('Page Viewed');
  return true;
}

/**
 * Klick auf eine externe Anbieter-Website (nur bezahlte Pakete zeigen sie).
 * link_url ohne Query und Hash — dort hängen oft fremde Kampagnen-Parameter.
 */
export function trackOutboundClick({ providerSlug, linkUrl, placement } = {}) {
  let safeUrl = '';
  let linkDomain = '';
  try {
    const raw = String(linkUrl || '').trim();
    const parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (['http:', 'https:'].includes(parsed.protocol)) {
      safeUrl = `${parsed.origin}${parsed.pathname}`;
      linkDomain = parsed.hostname;
    }
  } catch {
    // Ungültige Adresse: Klick trotzdem ohne URL zählen.
  }
  gtagSafe('statistics', 'event', 'outbound_click', {
    provider_slug: cleanAttributionValue(providerSlug || '', 120) || '(unknown)',
    link_url: safeUrl,
    link_domain: linkDomain,
    outbound: true,
    ...(placement ? { placement } : {}),
  });
  contentsquareSafe('Provider Website Clicked');
}

/** Google-Ads-Landingpage angesehen (GA4, kein personenbeziehbarer Wert). */
export function trackCampaignView(slug) {
  if (!slug) return;
  gtagSafe('statistics', 'event', 'campaign_landing_view', { campaign_slug: slug });
  gtagSafe('statistics', 'event', 'landing_view', { landing_type: 'campaign', campaign_slug: slug });
  contentsquareSafe('Campaign Landing Viewed');
}

/** CTA auf einer Google-Ads-Landingpage angeklickt (GA4). */
export function trackCampaignCta(slug, destination = 'search') {
  if (!slug) return;
  gtagSafe('statistics', 'event', 'campaign_landing_cta', {
    campaign_slug: slug,
    destination,
  });
  contentsquareSafe('Campaign CTA Clicked');
}

/** Kursdetail angesehen (E-Commerce: view_item) */
export function trackCourseView(course) {
  gtagSafe('statistics', 'event', 'view_item', {
    currency: 'CHF',
    value: (course.base_price || 0) / 100,
    items: [{
      item_id: course.id,
      item_name: course.title,
      item_category: course.category_area || '',
      price: (course.base_price || 0) / 100,
    }],
  });
  gtagSafe('statistics', 'event', 'course_detail_view', {
    item_id: String(course.id),
    booking_type: course.booking_type || 'lead',
  });
  contentsquareSafe('Course Detail Viewed');
}

/** Suche ausgeführt */
export function trackSearch(query, resultCount) {
  gtagSafe('statistics', 'event', 'search', {
    has_search_term: Boolean(String(query || '').trim()),
    result_count: resultCount,
  });
  gtagSafe('statistics', 'event', 'search_view', {
    has_search_term: Boolean(String(query || '').trim()),
    result_count: resultCount,
  });
  contentsquareSafe('Search Results Viewed');
}

export function trackCourseCardCta(course, placement = 'search_card') {
  gtagSafe('statistics', 'event', 'course_card_cta_click', {
    item_id: String(course.id),
    booking_type: course.booking_type || 'lead',
    placement,
  });
  contentsquareSafe('Course Card CTA Clicked');
}

export function trackLeadFormStart(courseId, eventId) {
  gtagSafe('statistics', 'event', 'lead_form_start', {
    item_id: String(courseId),
    ...(eventId ? { event_id: eventId } : {}),
  });
  contentsquareSafe('Course Inquiry Form Started');
}

/**
 * Fehler im Anfrageformular (Validierung oder Serverantwort).
 * Nur feste Kennungen für Feld und Fehlerart — nie die Eingabe selbst.
 */
export function trackLeadFormError(courseId, { field, errorType, eventId } = {}) {
  gtagSafe('statistics', 'event', 'lead_form_error', {
    item_id: String(courseId),
    error_field: field || 'form',
    error_type: errorType || 'unknown',
    ...(eventId ? { event_id: eventId } : {}),
  });
  contentsquareSafe('Course Inquiry Form Error');
}

export function trackLeadSubmitted(courseId, eventId) {
  if (conversionAlreadyTracked('generate_lead_course_inquiry', eventId)) return;
  const params = {
    lead_type: 'course_inquiry',
    item_id: String(courseId),
    ...(eventId ? { event_id: eventId } : {}),
  };
  // Keep the operational event for existing reports; only generate_lead is a
  // GA4 key event, so this does not count a second conversion.
  gtagSafe('statistics', 'event', 'lead_submitted', params);
  gtagSafe('statistics', 'event', 'generate_lead', params);
  contentsquareSafe('Course Inquiry Submitted');
  trackAdsLeadConversion(courseId, eventId);
}

/**
 * Zentrale Teamevent-Anfrage auf /teamevents-kreativ (ohne konkreten Kurs).
 * Gleiche Lead-Conversion wie eine Kursanfrage, eigener lead_type.
 */
export function trackTeamEventConciergeSubmitted(eventId) {
  if (conversionAlreadyTracked('generate_lead_team_event_concierge', eventId)) return;
  const params = {
    lead_type: 'team_event_concierge',
    ...(eventId ? { event_id: eventId } : {}),
  };
  gtagSafe('statistics', 'event', 'lead_submitted', params);
  gtagSafe('statistics', 'event', 'generate_lead', params);
  contentsquareSafe('Team Event Concierge Submitted');
  trackAdsLeadConversion(null, eventId);
}

/**
 * Feriencamp-Finder auf /feriencamps (ohne konkreten Kurs).
 * Gleiche Lead-Conversion wie eine Kursanfrage, lead_type = camp_finder bzw.
 * camp_corporate_hr.
 */
export function trackCampFinderSubmitted(eventId, leadType = 'camp_finder') {
  if (conversionAlreadyTracked(`generate_lead_${leadType}`, eventId)) return;
  const params = {
    lead_type: leadType,
    ...(eventId ? { event_id: eventId } : {}),
  };
  gtagSafe('statistics', 'event', 'lead_submitted', params);
  gtagSafe('statistics', 'event', 'generate_lead', params);
  contentsquareSafe('Camp Finder Submitted');
  trackAdsLeadConversion(null, eventId);
}

/** Feriencamp-Radar aktiviert — eigenes Event, keine Lead-Conversion. */
export function trackCampRadarSubscribed() {
  gtagSafe('statistics', 'event', 'camp_radar_signup', {});
  contentsquareSafe('Camp Radar Signup');
}

export function trackLeadDelivered(courseId, eventId) {
  if (conversionAlreadyTracked('lead_delivered', eventId)) return;
  gtagSafe('statistics', 'event', 'lead_delivered', {
    item_id: String(courseId),
    ...(eventId ? { event_id: eventId } : {}),
  });
  contentsquareSafe('Course Inquiry Delivered');
}

export function trackBookingStart(course, eventId) {
  gtagSafe('statistics', 'event', 'booking_start', {
    item_id: String(course.id),
    booking_type: course.booking_type || 'platform',
    ...(eventId ? { event_id: eventId } : {}),
  });
}

/** Buchung abgeschlossen (E-Commerce: purchase) */
export function trackPurchase(course, bookingId, amountCents, eventId = bookingId) {
  if (conversionAlreadyTracked('booking_completed', eventId)) return;
  gtagSafe('statistics', 'event', 'booking_completed', {
    transaction_id: bookingId,
    event_id: eventId,
    currency: 'CHF',
    value: amountCents / 100,
    item_id: String(course.id),
  });
  gtagSafe('statistics', 'event', 'purchase', {
    transaction_id: bookingId,
    currency: 'CHF',
    value: amountCents / 100,
    items: [{
      item_id: course.id,
      item_name: course.title,
      item_category: course.category_area || '',
      price: amountCents / 100,
      quantity: 1,
    }],
  });
  contentsquareSafe('Course Booking Completed');
}

/** Registrierung */
export function trackSignup(method) {
  gtagSafe('statistics', 'event', 'sign_up', { method });
  contentsquareSafe('User Signup');
  trackAdsSignupConversion();
}

/** Login */
export function trackLogin(method) {
  gtagSafe('statistics', 'event', 'login', { method });
}

/** Blog-Artikel gelesen */
export function trackArticleView(article) {
  gtagSafe('statistics', 'event', 'view_item', {
    items: [{
      item_id: article.id || article.slug,
      item_name: article.title,
      item_category: 'blog',
    }],
  });
}

/**
 * Newsletter-Anmeldung.
 *
 * Eigenes Event statt generate_lead: generate_lead ist für echte Kursanfragen
 * reserviert (siehe trackLeadSubmitted) und wäre sonst in GA4 nicht mehr
 * eindeutig zwischen Anfrage und Newsletter unterscheidbar.
 */
export function trackNewsletterSignup(eventId = createAnalyticsEventId('newsletter')) {
  if (conversionAlreadyTracked('newsletter_signup', eventId)) return;
  gtagSafe('statistics', 'event', 'newsletter_signup', {
    event_id: eventId,
  });
  contentsquareSafe('Newsletter Signup');
  trackAdsNewsletterConversion();
}

/** Kontaktanfrage / Lead */
export function trackContactLead(courseId) {
  const eventId = createAnalyticsEventId('lead');
  trackLeadSubmitted(courseId, eventId);
}
