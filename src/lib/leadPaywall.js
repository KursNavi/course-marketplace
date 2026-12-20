/**
 * Lead-Paywall: Anfrage-Kontingente je Paket und Preise der 1-Klick-Freischaltung.
 *
 * Einzige Quelle für diese Zahlen. Server (api/send-lead.js,
 * api/lead-unlock.js) und Oberfläche (Paketkarten, Dashboard) lesen von hier.
 *
 * Gezählt werden nur reguläre, nicht fehlgeschlagene Anbieter-Anfragen, die
 * innerhalb des Kontingents zugestellt wurden. Gesperrte und nachträglich
 * freigeschaltete Anfragen zählen nicht — sie sind bereits bezahlt bzw. warten
 * auf Zahlung. Zentrale Teamevent-Anfragen von /teamevents-kreativ
 * (team_event_concierge) haben keinen Anbieter und laufen nie über die Paywall.
 */

export const LEAD_QUOTA_PERIOD_ROLLING_12_MONTHS = 'rolling_12_months';
export const LEAD_QUOTA_PERIOD_CALENDAR_MONTH = 'calendar_month';

/** limit: null = unbegrenzt. */
export const LEAD_QUOTAS = Object.freeze({
  basic: Object.freeze({ limit: 3, period: LEAD_QUOTA_PERIOD_ROLLING_12_MONTHS }),
  pro: Object.freeze({ limit: 3, period: LEAD_QUOTA_PERIOD_CALENDAR_MONTH }),
  premium: Object.freeze({ limit: 10, period: LEAD_QUOTA_PERIOD_CALENDAR_MONTH }),
  enterprise: Object.freeze({ limit: null, period: null }),
});

/** Preise der Freischaltung in Rappen (CHF × 100). */
export const LEAD_UNLOCK_PRICES_CENTS = Object.freeze({
  /** Firmen-Teamevent, Kurspreis ab CHF 100 pro Person oder «Preis auf Anfrage» */
  teamEvent: 4900,
  /** Firmen-Teamevent, Kurspreis unter CHF 100 pro Person oder ausdrücklich kostenlos */
  teamEventLow: 2500,
  /** Kurspreis ab CHF 500 oder «Preis auf Anfrage» */
  highValueCourse: 3500,
  /** Kurspreis CHF 250 – 499.99 oder ausdrücklich kostenlos (Schnupperlektion, Infoabend) */
  upperCourse: 1500,
  /** Kurspreis CHF 100 – 249.99 */
  midCourse: 1000,
  /** Kurspreis über CHF 0 und unter CHF 100 */
  lowCourse: 500,
});

/**
 * Staffel für Einzelanfragen mit transparentem Kurspreis: Der erste Eintrag,
 * dessen Obergrenze (exklusiv, CHF) über dem Kurspreis liegt, gilt. Darüber
 * gilt highValueCourse.
 */
export const LEAD_UNLOCK_PRICE_TIERS = Object.freeze([
  Object.freeze({ belowPriceChf: 100, cents: LEAD_UNLOCK_PRICES_CENTS.lowCourse }),
  Object.freeze({ belowPriceChf: 250, cents: LEAD_UNLOCK_PRICES_CENTS.midCourse }),
  Object.freeze({ belowPriceChf: 500, cents: LEAD_UNLOCK_PRICES_CENTS.upperCourse }),
]);

/** Unter diesem Kurspreis pro Person (CHF) gilt der günstigere Teamevent-Preis. */
export const TEAM_EVENT_LOW_PRICE_BELOW_CHF = 100;

/** Ab diesem Kurspreis (CHF) gilt der höchste Einzelanfrage-Preis. */
export const HIGH_VALUE_COURSE_MIN_PRICE_CHF = 500;

/** Günstigster Freischaltpreis — für "ab CHF 5"-Hinweise. */
export const LEAD_UNLOCK_MIN_PRICE_CENTS = Math.min(...Object.values(LEAD_UNLOCK_PRICES_CENTS));

/** Zeitzone für "aktueller Kalendermonat". */
export const LEAD_QUOTA_TIME_ZONE = 'Europe/Zurich';

const KNOWN_TIERS = Object.keys(LEAD_QUOTAS);

/**
 * Massgebliches Paket für das Kontingent. Wie Dashboard und Schreibschutz:
 * Abgelaufene Pakete (ausser Enterprise) zählen als Basic; unbekannte Werte
 * ebenfalls.
 */
export function effectiveLeadTier(packageTier, packageExpiresAt, now = new Date()) {
  const tier = String(packageTier || '').trim().toLowerCase();
  if (!KNOWN_TIERS.includes(tier)) return 'basic';
  if (tier === 'enterprise' || tier === 'basic') return tier;
  const expires = packageExpiresAt ? new Date(packageExpiresAt) : null;
  if (expires && !Number.isNaN(expires.getTime()) && expires < now) return 'basic';
  return tier;
}

export function leadQuotaForTier(tier) {
  return LEAD_QUOTAS[tier] || LEAD_QUOTAS.basic;
}

/** Abstand der Zeitzone zu UTC in Millisekunden zum Zeitpunkt `date`. */
function timeZoneOffsetMs(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date);
  const get = (type) => Number(parts.find((part) => part.type === type)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/**
 * Beginn des Zählfensters.
 *  - rolling_12_months: genau 12 Monate vor `now`
 *  - calendar_month:    1. des laufenden Monats, 00:00 Uhr Schweizer Zeit
 *  - sonst (unbegrenzt): null
 */
export function leadQuotaWindowStart(period, now = new Date()) {
  if (period === LEAD_QUOTA_PERIOD_ROLLING_12_MONTHS) {
    const start = new Date(now.getTime());
    start.setUTCMonth(start.getUTCMonth() - 12);
    return start;
  }
  if (period === LEAD_QUOTA_PERIOD_CALENDAR_MONTH) {
    const [year, month] = new Intl.DateTimeFormat('en-CA', {
      timeZone: LEAD_QUOTA_TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
    }).format(now).split('-').map(Number);
    const midnightAsUtc = Date.UTC(year, month - 1, 1);
    return new Date(midnightAsUtc - timeZoneOffsetMs(new Date(midnightAsUtc), LEAD_QUOTA_TIME_ZONE));
  }
  return null;
}

/** true, wenn bei `used` bereits zugestellten Anfragen die nächste gesperrt wird. */
export function isLeadQuotaExhausted(tier, used) {
  const { limit } = leadQuotaForTier(tier);
  if (limit === null || limit === undefined) return false;
  return Number(used) >= limit;
}

/**
 * Preis der Freischaltung in Rappen.
 *  - Firmen-Teamevent / Privatgruppe, Kurspreis unter CHF 100 pro Person
 *    (inkl. ausdrücklich kostenloser Kurse):              CHF 25
 *  - Firmen-Teamevent / Privatgruppe, Kurspreis ab CHF 100 pro Person
 *    oder "Preis auf Anfrage":                            CHF 49
 *  - Einzelanfrage, Kurspreis über CHF 0 und unter 100:  CHF 5
 *  - Einzelanfrage, Kurspreis CHF 100 – 249.99:           CHF 10
 *  - Einzelanfrage, Kurspreis CHF 250 – 499.99:           CHF 15
 *    (inkl. ausdrücklich kostenloser Kurse: Preis 0 mit `free_reason` —
 *    meist Schnupperlektionen oder Infoabende für teurere Kurse)
 *  - Einzelanfrage, Kurspreis ab CHF 500 / "auf Anfrage": CHF 35
 *
 * "Preis auf Anfrage" ist in `courses` als `price` NULL/leer oder als
 * `price = 0` ohne `free_reason` gespeichert (siehe getPriceLabel in
 * src/lib/formatPrice.js). Er gilt nicht als günstig, sonst wäre er ein
 * Schlupfloch um den höheren Preis.
 */
export function leadUnlockPriceCents({ leadIntent, coursePrice, freeReason } = {}) {
  const hasPrice = coursePrice !== null && coursePrice !== undefined && String(coursePrice).trim() !== '';
  const price = hasPrice ? Number(coursePrice) : Number.NaN;
  const explicitlyFree = price === 0 && String(freeReason ?? '').trim() !== '';
  if (leadIntent === 'team_event') {
    const lowPriced = explicitlyFree || (price > 0 && price < TEAM_EVENT_LOW_PRICE_BELOW_CHF);
    return lowPriced ? LEAD_UNLOCK_PRICES_CENTS.teamEventLow : LEAD_UNLOCK_PRICES_CENTS.teamEvent;
  }
  if (explicitlyFree) return LEAD_UNLOCK_PRICES_CENTS.upperCourse;
  if (price > 0) {
    const tier = LEAD_UNLOCK_PRICE_TIERS.find((entry) => price < entry.belowPriceChf);
    if (tier) return tier.cents;
  }
  return LEAD_UNLOCK_PRICES_CENTS.highValueCourse;
}

/** 1500 → "15", 3550 → "35.50" */
export function formatChfAmount(cents) {
  const value = Number(cents) / 100;
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

const chf = (cents) => `CHF ${formatChfAmount(cents)}`;

/** Kurzhinweis für Paketkarten: "ab CHF 5 pro Freischaltung". */
export const LEAD_UNLOCK_FROM_PRICE_TEXT = `ab ${chf(LEAD_UNLOCK_MIN_PRICE_CENTS)} pro Freischaltung`;

/**
 * Vollständige Preisstaffel als Satz (FAQ, Tooltips). Wird aus den Zahlen
 * oben erzeugt, damit Text und Abrechnung nie auseinanderlaufen.
 */
export const LEAD_UNLOCK_PRICE_SUMMARY = [
  `${chf(LEAD_UNLOCK_PRICES_CENTS.lowCourse)} bei Kursen unter CHF ${LEAD_UNLOCK_PRICE_TIERS[0].belowPriceChf}`,
  `${chf(LEAD_UNLOCK_PRICES_CENTS.midCourse)} bei CHF ${LEAD_UNLOCK_PRICE_TIERS[0].belowPriceChf}–${LEAD_UNLOCK_PRICE_TIERS[1].belowPriceChf - 1}`,
  `${chf(LEAD_UNLOCK_PRICES_CENTS.upperCourse)} bei CHF ${LEAD_UNLOCK_PRICE_TIERS[1].belowPriceChf}–${LEAD_UNLOCK_PRICE_TIERS[2].belowPriceChf - 1} sowie bei Gratis-/Schnupperkursen`,
  `${chf(LEAD_UNLOCK_PRICES_CENTS.highValueCourse)} ab CHF ${HIGH_VALUE_COURSE_MIN_PRICE_CHF} oder bei «Preis auf Anfrage»`,
  `${chf(LEAD_UNLOCK_PRICES_CENTS.teamEventLow)} bzw. ${chf(LEAD_UNLOCK_PRICES_CENTS.teamEvent)} bei Firmen-Teamevents (unter/ab CHF ${TEAM_EVENT_LOW_PRICE_BELOW_CHF} pro Person).`,
].join(', ');

/** Kurzer, kundenfreundlicher Satz zum Kontingent, z. B. für Mails. */
export function describeLeadQuota(tier) {
  const { limit, period } = leadQuotaForTier(tier);
  const label = { basic: 'Basic', pro: 'Pro', premium: 'Premium', enterprise: 'Enterprise' }[tier] || 'Basic';
  if (limit === null) return `unbegrenzte Anfragen im ${label}-Paket`;
  const noun = limit === 1 ? 'Anfrage' : 'Anfragen';
  if (period === LEAD_QUOTA_PERIOD_ROLLING_12_MONTHS) {
    return `${limit} Gratis-${noun} pro Jahr im ${label}-Paket`;
  }
  return `${limit} ${noun} pro Monat im ${label}-Paket`;
}

/** Pfad der Bestätigungs- bzw. Freischaltseite im Frontend. */
export const LEAD_UNLOCK_PAGE_PATH = '/anfrage-freischalten';

/**
 * Direktlink auf den Dashboard-Block «Deine Anfragen» (liegt im Bereich
 * «Abonnement & Anfragen», interne dashView 'subscription'). Wird in Mails
 * und auf der Bestätigungsseite verwendet; ohne Login führt der Weg über das
 * Login und öffnet danach denselben Bereich.
 */
export const LEAD_DASHBOARD_TAB_PARAM = 'anfragen';
export const LEAD_DASHBOARD_PATH = `/dashboard?tab=${LEAD_DASHBOARD_TAB_PARAM}`;
export const LEAD_DASHBOARD_VIEW = 'subscription';
export const LEAD_DASHBOARD_LOCATION_TEXT = 'im Dashboard unter «Abonnement & Anfragen» → «Deine Anfragen»';

/** Merkt sich, dass das Dashboard beim nächsten Öffnen «Deine Anfragen» zeigen soll. */
export function rememberLeadDashboardTab() {
  try {
    sessionStorage.setItem('dashOpenTab', LEAD_DASHBOARD_VIEW);
  } catch {
    // sessionStorage nicht verfügbar (Privatmodus o. ä.): Dashboard öffnet die Übersicht.
  }
}

export function hasPendingLeadDashboardTab() {
  try {
    return sessionStorage.getItem('dashOpenTab') === LEAD_DASHBOARD_VIEW;
  } catch {
    return false;
  }
}

/**
 * Pfad der Absage-Bestätigungsseite. Der Link in der Vorschau-Mail öffnet nur
 * diese Seite (GET, ändert nichts) — abgesagt wird erst per POST nach Klick
 * auf den Bestätigungs-Button. Mail-Scanner und Link-Prefetch lösen also
 * keine Absage aus.
 */
export const LEAD_DECLINE_PAGE_PATH = '/anfrage-absagen';

/**
 * Reaktionsseite mit geöffnetem Bereich "Kurze Rückfrage kostenlos
 * beantworten". Gleiche Seite wie LEAD_DECLINE_PAGE_PATH.
 */
export const LEAD_REPLY_PAGE_PATH = '/anfrage-beantworten';

/** Höchstlänge der kostenlosen Kurzantwort (Zeichen). */
export const LEAD_FREE_REPLY_MAX_LENGTH = 400;

/** Hinweis direkt über dem Textfeld der Kurzantwort (Wortlaut verbindlich). */
export const LEAD_FREE_REPLY_NOTICE = 'Hinweis: In dieser kostenlosen Kurzantwort sind keinerlei Kontaktdaten erlaubt (keine E-Mail-Adressen, Telefonnummern, Webseiten, Social-Media-Namen oder umschriebene Angaben wie «at» / «punkt»). Unsere automatische & KI-gestützte Prüfung erkennt Kontaktdaten in jeder Schreibweise und blockiert solche Antworten.';

/** Optionale Absagegründe (Wert → Beschriftung). Nur für Statistik/Admin. */
export const LEAD_DECLINE_REASONS = Object.freeze({
  date_mismatch: 'Termin passt nicht',
  not_a_fit: 'Passt nicht zum Angebot',
  fully_booked: 'Ausgebucht',
});

export function normalizeLeadDeclineReason(value) {
  const reason = String(value ?? '').trim();
  return Object.prototype.hasOwnProperty.call(LEAD_DECLINE_REASONS, reason) ? reason : null;
}
