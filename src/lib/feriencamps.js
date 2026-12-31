/**
 * Feriencamps für Kinder: /feriencamps und /feriencamps/{kanton}.
 *
 * Eine Quelle für Seite (FeriencampsPage.jsx), Prerender
 * (scripts/prerender-static.mjs), Sitemap (api/sitemap.js) und Server
 * (Feriencamp-Finder in api/send-lead.js, Feriencamp-Radar in
 * api/camp-radar.js). Bewusst ohne React-Import, damit Node den Code direkt
 * laden kann.
 */

import { resolveSwissCanton } from './categoryLocation.js';
import { normalizeCategoryType } from './courseCategory.js';

export const FERIENCAMPS_PATH = '/feriencamps';

/**
 * Frühere /thema/-Seiten zum selben Thema («Feriencamp», «Ferienkurse &
 * Camps»). Sie leiten dauerhaft (301, vercel.json) auf /feriencamps weiter und
 * haben deshalb weder Prerender-Datei noch Sitemap-Eintrag — sonst
 * konkurrierten mehrere Seiten um dieselbe Suche.
 */
export const LEGACY_FERIENCAMPS_THEMA_KEYS = Object.freeze([
  'kinder-jugend/feriencamps',
  'kinder-jugend/ferienkurse-camps',
]);
export const LEGACY_FERIENCAMPS_THEMA_PATHS = Object.freeze(LEGACY_FERIENCAMPS_THEMA_KEYS.map((key) => `/thema/${key}`));

export function isLegacyFeriencampsThemaKey(key) {
  return LEGACY_FERIENCAMPS_THEMA_KEYS.includes(key);
}

/** /thema/kinder-jugend/feriencamps bzw. …/ferienkurse-camps (mit/ohne «/» am Ende, auch kinder_jugend). */
export function isLegacyFeriencampsThemaPath(pathname) {
  const normalized = String(pathname ?? '').replace(/\/+$/, '').replace('/thema/kinder_jugend/', '/thema/kinder-jugend/');
  return LEGACY_FERIENCAMPS_THEMA_PATHS.includes(normalized);
}

/** Saison, auf die sich Überschriften, Ferien-Pills und Texte beziehen. */
export const CAMP_SEASON_YEAR = 2027;

/** Ab so vielen veröffentlichten Camps wird eine Kantonsseite indexiert. */
export const MIN_INDEXABLE_CAMP_CANTON_COURSES = 2;

export const FERIENCAMPS_SEO = Object.freeze({
  title: `Feriencamps & Ferienkurse für Kinder in der Schweiz (${CAMP_SEASON_YEAR}) | KursNavi`,
  heading: `Feriencamps & Ferienkurse für Kinder in der Schweiz (${CAMP_SEASON_YEAR})`,
  subheadline: 'Geprüfte Tagescamps, Sport-, Kreativ-, Technik- & Sprachcamps in allen Kantonen – schnell nach Schulferien, Kanton und Alter finden.',
  description: `Feriencamps und Ferienkurse für Kinder ${CAMP_SEASON_YEAR}: Tagescamps, Sport-, Kreativ-, Technik- und Sprachcamps in allen Kantonen – nach Schulferien, Kanton und Alter filtern.`,
});

// --- Kantone ---------------------------------------------------------------
//
// Deutsche Namen und Slugs (/feriencamps/waadt statt …/vaud). `source` ist
// die Schreibweise von resolveSwissCanton(), über die course.canton in jeder
// Form (Name, Kürzel, Slug) zugeordnet wird.

export const CAMP_CANTONS = Object.freeze([
  { slug: 'aargau', label: 'Aargau', source: 'Aargau' },
  { slug: 'appenzell-ausserrhoden', label: 'Appenzell Ausserrhoden', source: 'Appenzell AR' },
  { slug: 'appenzell-innerrhoden', label: 'Appenzell Innerrhoden', source: 'Appenzell AI' },
  { slug: 'basel-landschaft', label: 'Basel-Landschaft', source: 'Basel-Landschaft' },
  { slug: 'basel-stadt', label: 'Basel-Stadt', source: 'Basel-Stadt' },
  { slug: 'bern', label: 'Bern', source: 'Bern' },
  { slug: 'freiburg', label: 'Freiburg', source: 'Fribourg' },
  { slug: 'genf', label: 'Genf', source: 'Genève' },
  { slug: 'glarus', label: 'Glarus', source: 'Glarus' },
  { slug: 'graubuenden', label: 'Graubünden', source: 'Graubünden' },
  { slug: 'jura', label: 'Jura', source: 'Jura' },
  { slug: 'luzern', label: 'Luzern', source: 'Luzern' },
  { slug: 'neuenburg', label: 'Neuenburg', source: 'Neuchâtel' },
  { slug: 'nidwalden', label: 'Nidwalden', source: 'Nidwalden' },
  { slug: 'obwalden', label: 'Obwalden', source: 'Obwalden' },
  { slug: 'schaffhausen', label: 'Schaffhausen', source: 'Schaffhausen' },
  { slug: 'schwyz', label: 'Schwyz', source: 'Schwyz' },
  { slug: 'solothurn', label: 'Solothurn', source: 'Solothurn' },
  { slug: 'st-gallen', label: 'St. Gallen', source: 'St. Gallen' },
  { slug: 'tessin', label: 'Tessin', source: 'Ticino' },
  { slug: 'thurgau', label: 'Thurgau', source: 'Thurgau' },
  { slug: 'uri', label: 'Uri', source: 'Uri' },
  { slug: 'waadt', label: 'Waadt', source: 'Vaud' },
  { slug: 'wallis', label: 'Wallis', source: 'Valais' },
  { slug: 'zug', label: 'Zug', source: 'Zug' },
  { slug: 'zuerich', label: 'Zürich', source: 'Zürich' },
].map((canton) => Object.freeze(canton)));

const CANTON_BY_SLUG = new Map(CAMP_CANTONS.map((canton) => [canton.slug, canton]));
const CANTON_BY_SOURCE = new Map(CAMP_CANTONS.map((canton) => [canton.source, canton]));

/** Kanton zu einem URL-Slug der Feriencamp-Seiten (nur die deutschen Slugs). */
export function getCampCantonBySlug(slug) {
  return CANTON_BY_SLUG.get(String(slug ?? '').trim().toLowerCase()) || null;
}

/** Kanton zu einem beliebigen Kantonswert (course.canton, Kürzel, deutscher Name). */
export function resolveCampCanton(value) {
  if (value === null || value === undefined || value === '') return null;
  const direct = getCampCantonBySlug(value);
  if (direct) return direct;
  const byLabel = CAMP_CANTONS.find((canton) => canton.label.toLowerCase() === String(value).trim().toLowerCase());
  if (byLabel) return byLabel;
  const swiss = resolveSwissCanton(value);
  return swiss ? CANTON_BY_SOURCE.get(swiss.label) || null : null;
}

export function getCampCantonPath(slug) {
  return slug ? `${FERIENCAMPS_PATH}/${slug}` : FERIENCAMPS_PATH;
}

export function buildCampCantonSeo(canton) {
  if (!canton) return FERIENCAMPS_SEO;
  return {
    title: `Feriencamps für Kinder im Kanton ${canton.label} (${CAMP_SEASON_YEAR}) | KursNavi`,
    heading: `Feriencamps für Kinder im Kanton ${canton.label} (${CAMP_SEASON_YEAR})`,
    subheadline: `Tagescamps, Sport-, Kreativ-, Technik- & Sprachcamps im Kanton ${canton.label} – nach Schulferien und Alter filtern oder passende Camps vorschlagen lassen.`,
    description: `Feriencamps und Ferienkurse für Kinder im Kanton ${canton.label} ${CAMP_SEASON_YEAR}: Tagescamps und Camps mit Übernachtung nach Schulferien und Alter finden.`,
  };
}

// --- Filter-Optionen --------------------------------------------------------

/**
 * Schulferien-Fenster. Die Kantone legen ihre Ferien unterschiedlich; die
 * Fenster sind deshalb bewusst grosszügig (Monat-Tag, jedes Jahr gleich).
 */
export const CAMP_HOLIDAYS = Object.freeze([
  { key: 'sport', label: 'Sportferien (Feb)', shortLabel: 'Sportferien', from: '01-25', to: '03-10' },
  { key: 'fruehling', label: 'Frühlingsferien (Apr)', shortLabel: 'Frühlingsferien', from: '03-25', to: '05-10' },
  { key: 'sommer', label: 'Sommerferien (Jul–Aug)', shortLabel: 'Sommerferien', from: '06-25', to: '08-25' },
  { key: 'herbst', label: 'Herbstferien (Okt)', shortLabel: 'Herbstferien', from: '09-20', to: '10-31' },
].map((holiday) => Object.freeze(holiday)));

export const CAMP_AGE_GROUPS = Object.freeze([
  { key: '5-7', label: '5–7 Jahre', min: 5, max: 7 },
  { key: '8-10', label: '8–10 Jahre', min: 8, max: 10 },
  { key: '11-13', label: '11–13 Jahre', min: 11, max: 13 },
  { key: '14+', label: '14+ Jahre', min: 14, max: 99 },
].map((group) => Object.freeze(group)));

export const CAMP_FORMATS = Object.freeze([
  { key: 'tagescamp', label: 'Tagescamp' },
  { key: 'uebernachtung', label: 'Mit Übernachtung' },
].map((format) => Object.freeze(format)));

export const CAMP_FLEXIBLE_DATE_LABEL = `Mehrere Termine / Saison ${CAMP_SEASON_YEAR}`;

// --- Welche Kurse sind Feriencamps? ----------------------------------------
//
// Kinder-/Jugendkurs (Kurstyp, Kategorie oder Kinder-Kursart) UND entweder
// Kinder-Kursart «Feriencamp / Ferienkurs» oder ein eindeutiges Camp-Wort im
// Titel bzw. in der Beschreibung. Laufende Wochenkurse und Kindergeburtstage
// ohne Ferienbezug gehören nicht auf die Seite.

const CAMP_KURSARTEN = new Set(['feriencamp', 'ferienkurs']);
const CAMP_WORDS = /camps?\b|ferienkurs|ferienwoche|ferienlager|ferienangebot|ferienprogramm|ferienpass|ferienplausch|sommerlager|skilager|tageslager|\blager\b|day ?camp|colonie|camp de jour|centro estivo/i;

/** Testkurse und Platzhalter («Test …», Anbieter «ICH») gehören nie auf die Seite. */
export function isCampTestCourse(course) {
  const title = String(course?.title ?? '').trim();
  const provider = String(course?.instructor_name ?? '').trim();
  return /^(?:test|ich)$|^test[\s:_-]|\btestkurs\b/i.test(title) || /^(?:test|ich)$/i.test(provider);
}

export function isKidsCourse(course) {
  if (!course) return false;
  if (course.kinder_kursart) return true;
  if (normalizeCategoryType(course.category_type) === 'kinder') return true;
  const categories = Array.isArray(course.all_categories) ? course.all_categories.filter(Boolean) : [];
  return categories.some((category) => normalizeCategoryType(category.category_type) === 'kinder');
}

export function isCampCourse(course) {
  if (!course || (course.status && course.status !== 'published')) return false;
  if (isCampTestCourse(course) || !isKidsCourse(course)) return false;
  if (CAMP_KURSARTEN.has(String(course.kinder_kursart ?? '').toLowerCase())) return true;
  return CAMP_WORDS.test(`${course.title ?? ''} ${course.description ?? ''}`);
}

// --- Alter -------------------------------------------------------------------

const AGE_RANGE = /(\d{1,2})\s*(?:bis|–|-|à|a)\s*(\d{1,2})\s*(?:jahr|j\.|ans|anni)/i;
const AGE_FROM = /\bab\s+(\d{1,2})\s*(?:jahr|j\.)|\bdès\s+(\d{1,2})\s*ans|\bdai\s+(\d{1,2})\s*anni/i;
const AGE_TAG = /^age_(\d{1,2})_(\d{1,2}|plus)$/;

/**
 * Altersspanne aus belastbaren Angaben: min_age, eine ausdrückliche Spanne
 * im Titel/Text («8 bis 12 Jahre») und target_age_groups.
 *
 * @returns {{min: number|null, max: number|null}} null = unbekannt
 */
export function getCampAgeRange(course) {
  const text = `${course?.title ?? ''} ${course?.description ?? ''}`;
  const rawMin = Number(course?.min_age);
  let min = course?.min_age !== null && course?.min_age !== undefined && course?.min_age !== ''
    && Number.isFinite(rawMin) && rawMin > 0 && rawMin < 20 ? rawMin : null;
  let max = null;

  const range = AGE_RANGE.exec(text);
  if (range) {
    const from = Number(range[1]);
    const to = Number(range[2]);
    if (from < to && to <= 20) {
      min = min ?? from;
      max = to;
    }
  }
  if (min === null) {
    const from = AGE_FROM.exec(text);
    if (from) {
      const value = Number(from.slice(1).find(Boolean));
      if (value > 0 && value < 20) min = value;
    }
  }
  if (min === null && max === null && Array.isArray(course?.target_age_groups)) {
    const spans = course.target_age_groups
      .map((tag) => AGE_TAG.exec(String(tag)))
      .filter(Boolean)
      .map((match) => [Number(match[1]), match[2] === 'plus' ? 99 : Number(match[2])])
      .filter(([from]) => from < 20);
    if (spans.length > 0) {
      min = Math.min(...spans.map(([from]) => from));
      max = Math.max(...spans.map(([, to]) => to));
    }
  }
  return { min, max };
}

export function getCampAgeLabel(course) {
  const { min, max } = getCampAgeRange(course);
  if (min !== null && max !== null && max < 99) return `${min}–${max} Jahre`;
  if (min !== null) return `ab ${min} Jahren`;
  if (max !== null && max < 99) return `bis ${max} Jahre`;
  return null;
}

/** Passt der Kurs zur Altersgruppe? Ohne Altersangabe: ja (unbekannt ≠ ungeeignet). */
export function matchesCampAgeGroup(course, ageKey) {
  const group = CAMP_AGE_GROUPS.find((option) => option.key === ageKey);
  if (!group) return true;
  const { min, max } = getCampAgeRange(course);
  if (min === null && max === null) return true;
  return (min ?? 0) <= group.max && (max ?? 99) >= group.min;
}

// --- Camp-Art ----------------------------------------------------------------

const DAY_ONLY = /ohne übernachtung|ohne uebernachtung|sans nuitée|sans hébergement|senza pernottamento/i;
const OVERNIGHT = /übernachtung|uebernachtung|übernachten|ferienlager|zeltlager|skilager|sommerlager|lagerwoche|vollpension|\binternat\b|overnight|hébergement|nuitée|pension complète|colonie|pernottamento/i;
const DAY_CAMP = /tagescamp|tageslager|tageskurs|tagesbetreuung|tagesferien|day ?camp|camp de jour|centro diurno/i;

/** 'tagescamp' | 'uebernachtung' | null (nicht erkennbar). */
export function getCampFormat(course) {
  const text = `${course?.title ?? ''} ${course?.description ?? ''}`;
  if (DAY_ONLY.test(text)) return 'tagescamp';
  if (OVERNIGHT.test(text)) return 'uebernachtung';
  if (DAY_CAMP.test(text)) return 'tagescamp';
  return null;
}

export function getCampFormatLabel(format) {
  return CAMP_FORMATS.find((option) => option.key === format)?.label || null;
}

// --- Termine -----------------------------------------------------------------

function toIsoDay(value) {
  if (!value) return null;
  const text = String(value);
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : null;
}

export function todayIsoDay(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

/** In welches Ferienfenster fällt ein Datum (YYYY-MM-DD)? */
export function getHolidayForDate(isoDay) {
  const monthDay = String(isoDay ?? '').slice(5, 10);
  if (!/^\d{2}-\d{2}$/.test(monthDay)) return null;
  return CAMP_HOLIDAYS.find((holiday) => monthDay >= holiday.from && monthDay <= holiday.to)?.key || null;
}

/**
 * Kommende Termine eines Camps (Kurs-Startdatum und nicht abgesagte Termine).
 * Ohne kommenden Termin gilt das Camp als «Mehrere Termine / Saison» — es wird
 * dann bei jeder Ferienauswahl angezeigt statt ausgeblendet.
 */
export function getCampSchedule(course, today = todayIsoDay()) {
  const days = new Set();
  const own = toIsoDay(course?.start_date);
  if (own) days.add(own);
  for (const event of Array.isArray(course?.course_events) ? course.course_events : []) {
    if (!event || event.cancelled_at) continue;
    const day = toIsoDay(event.start_date);
    if (day) days.add(day);
  }
  const upcoming = [...days].filter((day) => day >= today).sort();
  const holidays = new Set(upcoming.map(getHolidayForDate).filter(Boolean));
  return { upcoming, nextDate: upcoming[0] || null, flexible: upcoming.length === 0, holidays };
}

const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

export function formatCampDate(isoDay) {
  const day = toIsoDay(isoDay);
  if (!day) return '';
  const [year, month, date] = day.split('-').map(Number);
  return `${date}. ${MONTHS[month - 1]} ${year}`;
}

export function getCampDateLabel(course, today = todayIsoDay()) {
  const schedule = getCampSchedule(course, today);
  if (schedule.flexible) return CAMP_FLEXIBLE_DATE_LABEL;
  const more = schedule.upcoming.length > 1 ? ` (+${schedule.upcoming.length - 1} weitere)` : '';
  return `ab ${formatCampDate(schedule.nextDate)}${more}`;
}

// --- Auswahl und Reihenfolge -------------------------------------------------

const PAID_PROVIDER_TIERS = new Set(['pro', 'premium', 'enterprise']);

export function isCampPartner(course) {
  return PAID_PROVIDER_TIERS.has(String(course?.instructor_tier ?? '').toLowerCase());
}

/**
 * Veröffentlichte Feriencamps, gefiltert nach Kanton, Ferien, Alter und
 * Camp-Art. Reihenfolge: KursNavi-Partner zuerst, dann eindeutige Treffer
 * (fester Termin in den gewählten Ferien, erkannte Camp-Art) vor Camps mit
 * «Mehrere Termine» bzw. unbekannter Art, dann nächster Termin, dann neuere
 * Einträge. Stabil zwischen Prerender und hydratisierter Seite.
 *
 * Camps ohne erkennbare Camp-Art bleiben bei «Tagescamp» sichtbar (die
 * meisten Kinder-Ferienkurse sind Tagesangebote), bei «Mit Übernachtung»
 * nur bei ausdrücklicher Angabe.
 */
export function filterCampCourses(courses, {
  cantonSlug = '', holiday = '', age = '', format = '', today = todayIsoDay(),
} = {}) {
  const canton = cantonSlug ? getCampCantonBySlug(cantonSlug) : null;
  const unique = new Map();
  for (const course of Array.isArray(courses) ? courses : []) {
    if (!isCampCourse(course)) continue;
    if (cantonSlug && resolveCampCanton(course.canton)?.slug !== canton?.slug) continue;
    if (age && !matchesCampAgeGroup(course, age)) continue;
    const campFormat = getCampFormat(course);
    if (format === 'uebernachtung' && campFormat !== 'uebernachtung') continue;
    if (format === 'tagescamp' && campFormat === 'uebernachtung') continue;
    const schedule = getCampSchedule(course, today);
    if (holiday && !schedule.flexible && !schedule.holidays.has(holiday)) continue;
    const identity = course.id ?? course.title;
    if (unique.has(identity)) continue;
    const exact = (holiday ? !schedule.flexible : true) && (format ? campFormat === format : true);
    unique.set(identity, { course, exact, nextDate: schedule.nextDate });
  }
  return [...unique.values()].sort((left, right) =>
    Number(isCampPartner(right.course)) - Number(isCampPartner(left.course))
    || Number(Boolean(right.course.is_prio)) - Number(Boolean(left.course.is_prio))
    || Number(right.exact) - Number(left.exact)
    || (left.nextDate && right.nextDate ? left.nextDate.localeCompare(right.nextDate) : Number(Boolean(right.nextDate)) - Number(Boolean(left.nextDate)))
    || String(right.course.created_at || '').localeCompare(String(left.course.created_at || ''))
    || String(left.course.title || '').localeCompare(String(right.course.title || ''), 'de')
  ).map((entry) => entry.course);
}

/** Anzahl veröffentlichter Camps je Kanton-Slug. */
export function countCampsByCanton(courses) {
  const counts = new Map();
  for (const course of filterCampCourses(courses)) {
    const canton = resolveCampCanton(course.canton);
    if (canton) counts.set(canton.slug, (counts.get(canton.slug) || 0) + 1);
  }
  return counts;
}

/** Kantone mit genügend Camps für eine indexierbare Seite — in Listenreihenfolge. */
export function getIndexableCampCantons(courses, minimum = MIN_INDEXABLE_CAMP_CANTON_COURSES) {
  const counts = countCampsByCanton(courses);
  return CAMP_CANTONS.filter((canton) => (counts.get(canton.slug) || 0) >= minimum);
}

// --- FAQ ---------------------------------------------------------------------

export const FERIENCAMPS_FAQS = Object.freeze([
  {
    q: 'Was ist der Unterschied zwischen Tagescamp und Camp mit Übernachtung?',
    a: 'Beim Tagescamp wird dein Kind tagsüber betreut (meist ca. 8.30–17 Uhr, oft mit Mittagessen) und schläft zu Hause. Camps mit Übernachtung dauern meist eine Woche mit Unterkunft und Vollpension – ideal für Kinder, die schon gerne auswärts übernachten.',
  },
  {
    q: 'Was kostet ein Feriencamp in der Schweiz?',
    a: 'Tagescamps kosten je nach Angebot und Region meist zwischen CHF 250 und 600 pro Woche, Camps mit Übernachtung meist zwischen CHF 600 und 1200. Geschwisterrabatte und Gemeindebeiträge (z. B. über den Ferienpass) sind häufig.',
  },
  {
    q: 'Ab welchem Alter kann mein Kind ins Feriencamp?',
    a: 'Viele Tagescamps nehmen Kinder ab dem Kindergarten (ca. 5 Jahre) auf, Camps mit Übernachtung meist ab 7 oder 8 Jahren. Das genaue Mindestalter steht beim jeweiligen Angebot.',
  },
  {
    q: 'Wie ist mein Kind im Camp abgesichert?',
    a: 'Unfall- und Krankenversicherung laufen in der Schweiz in der Regel über die eigene Krankenkasse der Familie. Kläre beim Anbieter, wie die Betreuung organisiert ist (Betreuungsschlüssel, Ausbildung der Leitenden) und ob eine Annullationsversicherung sinnvoll ist.',
  },
  {
    q: 'Wann sollte ich mein Kind anmelden?',
    a: 'Beliebte Camps sind oft schon Monate vorher ausgebucht – besonders in den Sommerferien. Am besten meldest du dein Kind 2–3 Monate vor den Ferien an. Mit dem kostenlosen Feriencamp-Radar erinnern wir dich rechtzeitig.',
  },
].map((faq) => Object.freeze(faq)));

export function buildFeriencampsFaqJsonLd(faqs = FERIENCAMPS_FAQS) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map((faq) => ({
      '@type': 'Question',
      name: faq.q,
      acceptedAnswer: { '@type': 'Answer', text: faq.a },
    })),
  };
}

// --- Feriencamp-Finder (Anfrage) ---------------------------------------------

export const LEAD_INTENT_CAMP_FINDER = 'camp_finder';
export const LEAD_INTENT_CAMP_CORPORATE_HR = 'camp_corporate_hr';
export const CAMP_LEAD_INTENTS = Object.freeze([LEAD_INTENT_CAMP_FINDER, LEAD_INTENT_CAMP_CORPORATE_HR]);

/** «Wer fragt an?» — bestimmt lead_intent und die [HIGH-VALUE]-Markierung. */
export const CAMP_REQUESTER_TYPES = Object.freeze([
  { key: 'one_child', label: '1 Kind', intent: LEAD_INTENT_CAMP_FINDER, highValue: false },
  { key: 'siblings', label: 'Geschwister (2+ Kinder)', intent: LEAD_INTENT_CAMP_FINDER, highValue: true },
  { key: 'company_hr', label: 'Firma / HR (Ferienbetreuung)', intent: LEAD_INTENT_CAMP_CORPORATE_HR, highValue: true },
].map((option) => Object.freeze(option)));

export const CAMP_FINDER_HOLIDAYS = Object.freeze([
  ...CAMP_HOLIDAYS.map((holiday) => ({ key: holiday.key, label: holiday.shortLabel })),
  { key: 'mehrere', label: 'Mehrere Wochen' },
].map((option) => Object.freeze(option)));

export const CAMP_FINDER_FORMATS = Object.freeze([
  ...CAMP_FORMATS,
  { key: 'egal', label: 'Egal' },
].map((option) => Object.freeze(option)));

export const CAMP_INTERESTS = Object.freeze([
  { key: 'sport', label: 'Sport' },
  { key: 'kreativ', label: 'Kreativ' },
  { key: 'technik', label: 'Robotik/Technik' },
  { key: 'sprachen', label: 'Sprachen' },
  { key: 'natur', label: 'Natur/Tiere' },
].map((option) => Object.freeze(option)));

/** Auswahl «Kanton / Region» im Finder-Formular. */
export const CAMP_REGION_OPTIONS = Object.freeze([
  ...CAMP_CANTONS.map((canton) => canton.label),
  'Mehrere Kantone / flexibel',
]);

export const CAMP_FINDER_FIELD_LIMITS = Object.freeze({
  name: 160,
  childAges: 80,
  message: 1000,
});

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const CAMP_FORM_MESSAGES = Object.freeze({
  requester_missing: 'Bitte wähle, wer anfragt.',
  region_missing: 'Bitte wähle einen Kanton oder eine Region.',
  holiday_missing: 'Bitte wähle die gewünschte Ferienzeit.',
  child_ages_missing: 'Bitte gib das Alter des Kindes bzw. der Kinder an.',
  format_missing: 'Bitte wähle ein Format.',
  name_missing: 'Bitte gib deinen Namen an.',
  email_missing: 'Bitte gib deine E-Mail-Adresse an, damit wir dir Vorschläge schicken können.',
  email_invalid: 'Diese E-Mail-Adresse sieht unvollständig aus (Beispiel: name@beispiel.ch).',
  canton_missing: 'Bitte wähle deinen Kanton.',
  age_group_missing: 'Bitte wähle das Alter deines Kindes.',
});

export const getCampRequesterType = (key) => CAMP_REQUESTER_TYPES.find((option) => option.key === key) || null;
export const getCampFinderHoliday = (key) => CAMP_FINDER_HOLIDAYS.find((option) => option.key === key) || null;
export const getCampFinderFormat = (key) => CAMP_FINDER_FORMATS.find((option) => option.key === key) || null;

/** Nur bekannte Interessen, ohne Dubletten, in Listenreihenfolge. */
export function normalizeCampInterests(values) {
  const wanted = new Set(Array.isArray(values) ? values.map(String) : []);
  return CAMP_INTERESTS.filter((option) => wanted.has(option.key)).map((option) => option.key);
}

function validateEmail(email, errors) {
  const trimmed = String(email ?? '').trim();
  if (!trimmed) errors.email = { type: 'missing', message: CAMP_FORM_MESSAGES.email_missing };
  else if (!EMAIL_PATTERN.test(trimmed)) errors.email = { type: 'invalid', message: CAMP_FORM_MESSAGES.email_invalid };
}

/**
 * @returns {Record<string, {type: string, message: string}>} Fehler je Feld,
 *   in Formularreihenfolge; leer, wenn alles passt.
 */
export function validateCampFinderForm({ requesterType, region, holiday, childAges, format, name, email } = {}) {
  const errors = {};
  if (!getCampRequesterType(requesterType)) errors.requesterType = { type: 'missing', message: CAMP_FORM_MESSAGES.requester_missing };
  if (!CAMP_REGION_OPTIONS.includes(region)) errors.region = { type: 'missing', message: CAMP_FORM_MESSAGES.region_missing };
  if (!getCampFinderHoliday(holiday)) errors.holiday = { type: 'missing', message: CAMP_FORM_MESSAGES.holiday_missing };
  if (!String(childAges ?? '').trim()) errors.childAges = { type: 'missing', message: CAMP_FORM_MESSAGES.child_ages_missing };
  if (!getCampFinderFormat(format)) errors.format = { type: 'missing', message: CAMP_FORM_MESSAGES.format_missing };
  if (!String(name ?? '').trim()) errors.name = { type: 'missing', message: CAMP_FORM_MESSAGES.name_missing };
  validateEmail(email, errors);
  return errors;
}

// --- Feriencamp-Radar --------------------------------------------------------

export const CAMP_RADAR_TITLE = 'Kostenloser Feriencamp-Radar für deinen Kanton';
export const CAMP_RADAR_TEXT = 'Verpasse keine freien Plätze: Wir senden dir 6 Wochen vor den Sport-, Frühlings-, Sommer- und Herbstferien die besten freien Camps für deinen Kanton – jederzeit mit 1 Klick abbestellbar.';

export function validateCampRadarForm({ canton, ageGroup, email } = {}) {
  const errors = {};
  if (!getCampCantonBySlug(canton)) errors.canton = { type: 'missing', message: CAMP_FORM_MESSAGES.canton_missing };
  if (!CAMP_AGE_GROUPS.some((group) => group.key === ageGroup)) errors.ageGroup = { type: 'missing', message: CAMP_FORM_MESSAGES.age_group_missing };
  validateEmail(email, errors);
  return errors;
}

// --- Erstes HTML (Prerender) -------------------------------------------------

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Sichtbarer Inhalt für das erste HTML: H1, Einleitung, Camp-Links, FAQ und
 * Links auf die Kantonsseiten. React ersetzt den Inhalt beim Start.
 *
 * @param {object} params
 * @param {object|null} [params.canton]  Eintrag aus CAMP_CANTONS
 * @param {Array<{path: string, title: string, canton?: string, provider?: string}>} [params.courseLinks]
 * @param {Array<{slug: string, label: string}>} [params.cantonLinks]
 */
export function buildFeriencampsStaticHtml({ canton = null, courseLinks = [], cantonLinks = [] } = {}) {
  const seo = buildCampCantonSeo(canton);
  const items = courseLinks.slice(0, 30).map((link) => {
    const meta = [link.provider, link.canton].filter(Boolean).map(escapeHtml).join(' · ');
    return `<li><a class="text-primary font-semibold hover:underline" href="${escapeHtml(link.path)}">${escapeHtml(link.title)}</a>${meta ? ` <span class="text-gray-500 text-sm">${meta}</span>` : ''}</li>`;
  }).join('');
  const faq = FERIENCAMPS_FAQS.map((entry) => `<h3 class="font-bold text-dark mt-4">${escapeHtml(entry.q)}</h3><p class="text-gray-600">${escapeHtml(entry.a)}</p>`).join('');
  const cantons = cantonLinks
    .filter((link) => link.slug !== canton?.slug)
    .map((link) => `<li><a class="text-primary hover:underline" href="${escapeHtml(getCampCantonPath(link.slug))}">Feriencamps ${escapeHtml(link.label)}</a></li>`)
    .join('');

  return `<main class="min-h-screen bg-beige"><section class="bg-dark text-white"><div class="max-w-6xl mx-auto px-4 py-10 md:py-14">`
    + `<h1 class="text-3xl md:text-5xl font-heading font-bold leading-tight">${escapeHtml(seo.heading)}</h1>`
    + `<p class="mt-4 text-lg text-gray-200 max-w-3xl">${escapeHtml(seo.subheadline)}</p>`
    + `</div></section>`
    + (items ? `<section class="max-w-6xl mx-auto px-4 py-10"><h2 class="text-2xl font-heading font-bold text-dark mb-4">Feriencamps &amp; Ferienkurse</h2><ul class="space-y-2">${items}</ul></section>` : '')
    + `<section class="max-w-6xl mx-auto px-4 py-10"><h2 class="text-2xl font-heading font-bold text-dark mb-2">Häufige Fragen von Eltern</h2>${faq}</section>`
    + (cantons ? `<section class="max-w-6xl mx-auto px-4 pb-10"><h2 class="text-xl font-heading font-bold text-dark mb-3">Feriencamps nach Kanton</h2><ul class="flex flex-wrap gap-3">${cantons}</ul></section>` : '')
    + `</main>`;
}
