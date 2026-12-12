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
  teamEvent: 4900,
  highValueCourse: 3500,
  standard: 1500,
});

/** Ab diesem Kurspreis (CHF) gilt der höhere Einzelanfrage-Preis. */
export const HIGH_VALUE_COURSE_MIN_PRICE_CHF = 500;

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
 *  - Firmen-Teamevent / Privatgruppe: CHF 49
 *  - Einzelanfrage, transparenter Kurspreis unter CHF 500: CHF 15
 *    (inkl. ausdrücklich kostenloser Kurse: Preis 0 mit `free_reason`)
 *  - Einzelanfrage, Kurspreis ab CHF 500 oder "Preis auf Anfrage": CHF 35
 *
 * "Preis auf Anfrage" ist in `courses` als `price` NULL/leer oder als
 * `price = 0` ohne `free_reason` gespeichert (siehe getPriceLabel in
 * src/lib/formatPrice.js). Er gilt nicht als günstig, sonst wäre er ein
 * Schlupfloch um den höheren Preis.
 */
export function leadUnlockPriceCents({ leadIntent, coursePrice, freeReason } = {}) {
  if (leadIntent === 'team_event') return LEAD_UNLOCK_PRICES_CENTS.teamEvent;
  const hasPrice = coursePrice !== null && coursePrice !== undefined && String(coursePrice).trim() !== '';
  const price = hasPrice ? Number(coursePrice) : Number.NaN;
  const explicitlyFree = price === 0 && String(freeReason ?? '').trim() !== '';
  const transparentLowPrice = price > 0 && price < HIGH_VALUE_COURSE_MIN_PRICE_CHF;
  if (transparentLowPrice || explicitlyFree) return LEAD_UNLOCK_PRICES_CENTS.standard;
  return LEAD_UNLOCK_PRICES_CENTS.highValueCourse;
}

/** 1500 → "15", 3550 → "35.50" */
export function formatChfAmount(cents) {
  const value = Number(cents) / 100;
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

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
