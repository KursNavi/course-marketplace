/**
 * Kurs-in-a-Box: gemeinsame Logik für Schalter, Gebühren und Kursentwurf.
 *
 * Schalter: VITE_ENABLE_KURS_IN_A_BOX (Browser) / ENABLE_KURS_IN_A_BOX (Server).
 * Nur der exakte Wert "true" schaltet ein. In Production ist er nicht gesetzt,
 * damit bleibt auf kursnavi.ch alles unsichtbar und unverändert.
 */

import { writeStored } from './safeStorage';
import { formatChf } from './boxCoursePublic.js';

/** Browser-Schalter. */
export function isKursInABoxEnabled(env = import.meta.env) {
  return String(env?.VITE_ENABLE_KURS_IN_A_BOX ?? '').trim() === 'true';
}

/** Ziel des Menüpunkts «Kurs anbieten». */
export function getOfferPath(enabled = isKursInABoxEnabled()) {
  return enabled ? '/kurs-anbieten' : '/teacher-hub';
}

export const KURS_IN_A_BOX_PATHS = Object.freeze({
  offer: '/kurs-anbieten',
  merkblatt: '/merkblatt-kursleiter',
  wizard: '/kurs-erstellen',
});

/** Merker: nach dem Login zurück in den Wizard (siehe AuthView). */
export const POST_LOGIN_KURS_IN_A_BOX_KEY = 'postLoginKursInABox';

/** «Ersten Kurs erstellen»: eingeloggt direkt zum Wizard, sonst erst zum Login. */
export function startKursInABox(user) {
  window.scrollTo(0, 0);
  if (!user) {
    writeStored(POST_LOGIN_KURS_IN_A_BOX_KEY, '1');
    window.history.pushState({ view: 'login' }, '', '/login');
    return;
  }
  window.history.pushState({ view: 'box-wizard' }, '', KURS_IN_A_BOX_PATHS.wizard);
}

// ---------------------------------------------------------------------------
// Gebühren (müssen mit den Spalten-Defaults in box_courses übereinstimmen)
// ---------------------------------------------------------------------------

export const BOX_FEES = Object.freeze({
  /** Servicegebühr für Teilnehmende bei Buchung über den Marktplatz. */
  buyerServiceFeePct: 7,
  /** Vermittlungsgebühr für Kursleitende bei Buchung über den Marktplatz. */
  tutorFeePct: 8,
  /** Zahlungs- & Tool-Pauschale für Kursleitende bei Buchung über den eigenen Link. */
  byosFeePct: 4,
});

export const BOX_DEFAULTS = Object.freeze({
  minParticipants: 4,
  maxParticipants: 10,
  confirmDaysBeforeStart: 7,
  durationMinutes: 180,
  priceSuggestionMin: 190,
  priceSuggestionMax: 250,
});

function roundToCents(value) {
  return Math.round(value * 100) / 100;
}

/**
 * Beide Wege für einen Kurspreis (CHF), z. B. 200:
 *  - Marktplatz: Teilnehmende zahlen 214 (gerundet auf ganze Franken), Kursleitung erhält 184.
 *  - Eigener Link: Teilnehmende zahlen 200, Kursleitung erhält 192.
 */
export function calculateBoxPricing(tutorPriceChf, fees = BOX_FEES) {
  if (tutorPriceChf === null || tutorPriceChf === undefined || String(tutorPriceChf).trim() === '') return null;
  const price = Number(tutorPriceChf);
  if (!Number.isFinite(price) || price < 0) return null;
  return {
    tutorPrice: roundToCents(price),
    marketplace: {
      // Wie display_price_chf in der Datenbank: ROUND(preis * 1.07)
      buyerPays: Math.round(price * (1 + fees.buyerServiceFeePct / 100)),
      tutorReceives: roundToCents(price * (1 - fees.tutorFeePct / 100)),
      buyerFeePct: fees.buyerServiceFeePct,
      tutorFeePct: fees.tutorFeePct,
    },
    ownLink: {
      buyerPays: roundToCents(price),
      tutorReceives: roundToCents(price * (1 - fees.byosFeePct / 100)),
      buyerFeePct: 0,
      tutorFeePct: fees.byosFeePct,
    },
  };
}

// formatChf liegt in boxCoursePublic.js (auch vom Server nutzbar).
export { formatChf };

/** KI-Preisvorschlag auf den fairen Bereich CHF 190–250 begrenzen, in 10er-Schritten. */
export function clampSuggestedPrice(value) {
  const num = Number(value);
  const { priceSuggestionMin: min, priceSuggestionMax: max } = BOX_DEFAULTS;
  if (!Number.isFinite(num)) return 220;
  const rounded = Math.round(num / 10) * 10;
  return Math.min(max, Math.max(min, rounded));
}

// ---------------------------------------------------------------------------
// Themen und Durchführungsort (müssen mit den CHECKs in box_courses übereinstimmen)
// ---------------------------------------------------------------------------

export const BOX_TOPIC_AREAS = Object.freeze([
  { value: 'ki_praxis', label: 'KI in der Praxis' },
  { value: 'excel_office', label: 'Excel & Office' },
  { value: 'digital_marketing', label: 'Digital Marketing & Social Media' },
  { value: 'fotografie', label: 'Fotografie & Video' },
  { value: 'sprachen', label: 'Sprachen & Kommunikation' },
  { value: 'kreativ_handwerk', label: 'Kreativ & Handwerk' },
  { value: 'gesundheit_bewegung', label: 'Gesundheit & Bewegung' },
  { value: 'finanzen_recht', label: 'Finanzen & Recht im Alltag' },
  { value: 'sonstiges', label: 'Sonstiges' },
]);

export const BOX_TOPIC_VALUES = Object.freeze(BOX_TOPIC_AREAS.map((t) => t.value));

// «need_room» (Raumvermittlung) bleibt in der Datenbank erlaubt, wird aber
// erst angeboten, wenn es die Raumvermittlung gibt.
export const BOX_LOCATION_MODES = Object.freeze([
  { value: 'online', label: 'Online (Zoom, Teams …)' },
  { value: 'own_space', label: 'Vor Ort (eigener Raum / draussen)' },
]);

export const BOX_LOCATION_VALUES = Object.freeze(BOX_LOCATION_MODES.map((m) => m.value));

export const BOX_STATUS_LABELS = Object.freeze({
  draft: 'Entwurf',
  gathering: 'Sammelt Teilnehmende',
  confirmed: 'Findet statt',
  cancelled: 'Abgesagt',
  completed: 'Durchgeführt',
});

export const SWISS_CANTON_CODES = Object.freeze([
  'AG', 'AI', 'AR', 'BE', 'BL', 'BS', 'FR', 'GE', 'GL', 'GR', 'JU', 'LU', 'NE',
  'NW', 'OW', 'SG', 'SH', 'SO', 'SZ', 'TG', 'TI', 'UR', 'VD', 'VS', 'ZG', 'ZH',
]);

// ---------------------------------------------------------------------------
// Termine
// ---------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;

/** Bestätigungsfrist: 7 Tage vor Kursbeginn. */
export function defaultConfirmDeadline(startAt) {
  const start = startAt instanceof Date ? startAt : new Date(startAt);
  if (Number.isNaN(start.getTime())) return null;
  return new Date(start.getTime() - BOX_DEFAULTS.confirmDaysBeforeStart * DAY_MS);
}

/** Frühestes Startdatum, damit die Bestätigungsfrist noch in der Zukunft liegt. */
export function earliestStartDate(now = new Date()) {
  return new Date(now.getTime() + (BOX_DEFAULTS.confirmDaysBeforeStart + 1) * DAY_MS);
}

// ---------------------------------------------------------------------------
// Kursentwurf
// ---------------------------------------------------------------------------

const UMLAUTS = { ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'ae', Ö: 'oe', Ü: 'ue', é: 'e', è: 'e', ê: 'e', à: 'a', â: 'a', ç: 'c', ô: 'o', î: 'i' };

export function slugifyTitle(title) {
  const base = String(title ?? '')
    .replace(/ß/g, 'ss')
    .replace(/[äöüÄÖÜéèêàâçôî]/g, (ch) => UMLAUTS[ch] || ch)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
  return base || 'kurs';
}

/** Eindeutiger Slug: Titel + kurzer Zufallsteil. */
export function buildBoxCourseSlug(title, random = Math.random) {
  const suffix = Array.from({ length: 5 }, () => '0123456789abcdefghijklmnopqrstuvwxyz'[Math.floor(random() * 36)]).join('');
  return `${slugifyTitle(title)}-${suffix}`;
}

export function normalizeOutcomes(items) {
  if (!Array.isArray(items)) return [];
  return items
    .map((item) => String(item ?? '').replace(/\s+/g, ' ').trim().slice(0, 200))
    .filter(Boolean)
    .slice(0, 8);
}

const LINKEDIN_RE = /^https:\/\/([a-z0-9-]+\.)?linkedin\.com\//i;

/** Schritt 1: Kurzprofil prüfen. Liefert ein Objekt mit Fehlermeldungen je Feld. */
export function validateTutorProfile(profile = {}, { hasCv = false } = {}) {
  const errors = {};
  const name = String(profile.display_name ?? '').trim();
  if (name.length < 2) errors.display_name = 'Bitte gib deinen Namen ein.';
  if (String(profile.bio ?? '').trim().length < 20) errors.bio = 'Bitte schreibe 1–3 Sätze über dich (mind. 20 Zeichen).';
  if (!String(profile.address_line ?? '').trim()) errors.address_line = 'Bitte gib deine Adresse für die Quittung an.';
  if (!/^[0-9]{4}$/.test(String(profile.postal_code ?? '').trim())) errors.postal_code = 'Bitte gib eine 4-stellige PLZ ein.';
  if (!String(profile.city ?? '').trim()) errors.city = 'Bitte gib deinen Ort ein.';
  const linkedin = String(profile.linkedin_url ?? '').trim();
  if (linkedin && !LINKEDIN_RE.test(linkedin)) errors.linkedin_url = 'Bitte einen LinkedIn-Link mit https://…linkedin.com/… angeben.';
  if (!linkedin && !hasCv) errors.linkedin_url = 'Bitte LinkedIn-Link angeben oder einen Lebenslauf (PDF) hochladen.';
  if (!profile.legal_accepted) errors.legal_accepted = 'Bitte bestätige die Eigenverantwortung.';
  return errors;
}

// Geschützte Bildungstitel: Kurs-in-a-Box-Kurse führen nur zu einer «Teilnahmebestätigung».
const PROTECTED_ACRONYM_RE = /\b(CAS|DAS|MAS|ECTS)\b/;
const PROTECTED_WORD_RE = /(^|[^\p{L}])(eidg\.|eidgenössisch|Diplom|Fachausweis|Zertifikat)/iu;

/** Liefert den ersten gefundenen geschützten Begriff oder null. */
export function findProtectedTerm(text) {
  const value = String(text ?? '');
  const acronym = value.match(PROTECTED_ACRONYM_RE);
  if (acronym) return acronym[1];
  const word = value.match(PROTECTED_WORD_RE);
  return word ? word[2] : null;
}

/** Schritt 3: Kurs vor dem Veröffentlichen prüfen. */
export function validateBoxCourse(course = {}, now = new Date()) {
  const errors = {};
  const title = String(course.title ?? '').trim();
  if (title.length < 3) errors.title = 'Bitte gib einen Kurstitel ein.';
  if (title.length > 120) errors.title = 'Der Titel ist zu lang (max. 120 Zeichen).';
  const protectedTerm = findProtectedTerm([course.title, course.description, ...(course.learning_outcomes || [])].join(' '));
  if (protectedTerm) {
    errors.protected_term = `Bitte entferne «${protectedTerm}»: Geschützte Bezeichnungen (z. B. Diplom, eidg., CAS, Zertifikat) sind nicht erlaubt. Teilnehmende erhalten eine Teilnahmebestätigung.`;
  }
  if (!BOX_TOPIC_VALUES.includes(course.topic_area)) errors.topic_area = 'Bitte wähle ein Thema.';
  const start = new Date(course.start_at);
  if (!course.start_at || Number.isNaN(start.getTime())) {
    errors.start_at = 'Bitte wähle Datum und Uhrzeit.';
  } else if (start.getTime() < earliestStartDate(now).getTime() - 60 * 60 * 1000) {
    errors.start_at = 'Der Kurs muss mindestens 8 Tage in der Zukunft liegen (Bestätigung 7 Tage vorher).';
  }
  const duration = Number(course.duration_minutes);
  if (!Number.isFinite(duration) || duration < 30 || duration > 1440) errors.duration_minutes = 'Dauer zwischen 30 Minuten und 24 Stunden.';
  const price = Number(course.tutor_price_chf);
  if (!Number.isFinite(price) || price < 0 || price > 10000) errors.tutor_price_chf = 'Bitte gib einen Preis zwischen CHF 0 und 10\'000 ein.';
  const min = Number(course.min_participants);
  const max = Number(course.max_participants);
  if (!Number.isInteger(min) || min < 1) errors.min_participants = 'Mindestens 1 Person.';
  if (!Number.isInteger(max) || max < min || max > 500) errors.max_participants = 'Maximum muss grösser oder gleich dem Minimum sein (höchstens 500).';
  if (!BOX_LOCATION_VALUES.includes(course.location_mode)) errors.location_mode = 'Bitte wähle, wo der Kurs stattfindet.';
  const link = String(course.meeting_link_hidden ?? '').trim();
  if (link && !/^https:\/\//i.test(link)) errors.meeting_link_hidden = 'Der Link muss mit https:// beginnen.';
  if (course.location_mode !== 'online' && !String(course.location_text ?? '').trim()) {
    errors.location_text = 'Bitte gib den Kursort an (Adresse oder Treffpunkt).';
  }
  return errors;
}

/** Datensatz für box_courses aus dem Formular (ohne Gebühren — die setzt die Datenbank). */
export function buildBoxCourseRow(course, { tutorId, status = 'gathering', slug }) {
  const start = new Date(course.start_at);
  const deadline = defaultConfirmDeadline(start);
  const isOnline = course.location_mode === 'online';
  return {
    tutor_id: tutorId,
    slug,
    title: String(course.title).trim(),
    // Untertitel und Ablauf werden im Wizard (noch) nicht erfasst.
    subtitle: null,
    description: String(course.description ?? '').trim() || null,
    agenda_json: [],
    learning_outcomes: normalizeOutcomes(course.learning_outcomes),
    topic_area: course.topic_area,
    location_mode: course.location_mode,
    meeting_link_hidden: isOnline ? (String(course.meeting_link_hidden ?? '').trim() || null) : null,
    location_text: isOnline ? null : (String(course.location_text ?? '').trim() || null),
    canton: isOnline ? null : (SWISS_CANTON_CODES.includes(course.canton) ? course.canton : null),
    start_at: start.toISOString(),
    duration_minutes: Math.round(Number(course.duration_minutes)),
    confirm_deadline: deadline ? deadline.toISOString() : null,
    min_participants: Math.round(Number(course.min_participants)),
    max_participants: Math.round(Number(course.max_participants)),
    tutor_price_chf: roundToCents(Number(course.tutor_price_chf)),
    status,
  };
}

/**
 * Öffentliche Spalten von box_courses. Bewusst NICHT dabei:
 *  - meeting_link_hidden (nie öffentlich)
 *  - byos_ref_code (seit 20261223130000 nicht mehr lesbar; die eigenen Codes
 *    liefert fetchMyBoxRefCodes / RPC get_my_box_course_ref_codes)
 */
export const BOX_COURSE_PUBLIC_COLUMNS = 'id, slug, title, status, start_at, display_price_chf, tutor_price_chf, min_participants, max_participants, description, learning_outcomes, duration_minutes, location_mode, location_text';

// ---------------------------------------------------------------------------
// Teilnehmerliste im Dashboard (Sprint 3A)
// ---------------------------------------------------------------------------

export const BOX_BOOKING_STATUS_LABELS = Object.freeze({
  reserved: 'Reserviert',
  payment_sent: 'Zahlungslink gesendet',
  paid: 'Bezahlt',
  waitlist: 'Warteliste',
  refunded: 'Rückerstattet',
  expired: 'Link abgelaufen',
  cancelled: 'Storniert',
});

export const BOX_SOURCE_LABELS = Object.freeze({
  marketplace: 'Marktplatz',
  byos: 'Eigener Link',
});

/**
 * Spalten, die Kursleitende von box_bookings lesen dürfen (Spaltenrechte aus
 * 20261223150000). Bewusst ohne Token-Hash, Stripe-IDs, Bestätigungs-Hash.
 */
export const BOX_BOOKING_TUTOR_COLUMNS = 'id, course_id, buyer_name, buyer_email, buyer_phone, company_name, status, source_ref, applied_total_chf, tutor_payout_chf, payment_link_expires_at, paid_at, refunded_at, created_at';

const BOX_SEAT_STATUSES = new Set(['reserved', 'payment_sent', 'paid']);

/** Kennzahlen für den Kopf der Teilnehmerliste. */
export function summarizeBoxParticipants(bookings) {
  const list = Array.isArray(bookings) ? bookings : [];
  const sumCents = (rows) => rows.reduce((acc, b) => acc + Math.round(Number(b.tutor_payout_chf || 0) * 100), 0) / 100;
  const paid = list.filter((b) => b.status === 'paid');
  const seats = list.filter((b) => BOX_SEAT_STATUSES.has(b.status));
  return {
    seats: seats.length,
    paid: paid.length,
    waitlist: list.filter((b) => b.status === 'waitlist').length,
    payoutPaidChf: sumCents(paid),
    payoutExpectedChf: sumCents(seats),
  };
}
