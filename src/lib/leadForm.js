/**
 * Prüfung und Aufbereitung des Kurs-Anfrageformulars (Kursdetailseite).
 *
 * Pflicht sind nur Name und E-Mail. Nachricht, Teamevent-Häkchen und
 * Gruppengrösse sind freiwillig — jedes zusätzliche Pflichtfeld kostet
 * Abschlüsse. Die E-Mail-Prüfung entspricht der in api/send-lead.js, damit
 * das Formular nichts durchlässt, was der Server danach ablehnt.
 */

import { normalizeCategoryType } from './courseCategory.js';

export const LEAD_INTENT_TEAM_EVENT = 'team_event';
export const LEAD_INTENT_SINGLE = 'single_inquiry';

/**
 * Einheitliche Antwortzeit-Angabe für Formular und Bestätigung. Bewusst eine
 * Spanne: Die Antwort kommt vom Anbieter, nicht von KursNavi.
 */
export const LEAD_RESPONSE_TIME_TEXT = 'in der Regel innert 24–48 Stunden';

export const GROUP_SIZE_MIN = 1;
export const GROUP_SIZE_MAX = 1000;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const LEAD_FORM_MESSAGES = Object.freeze({
  name_missing: 'Bitte gib deinen Namen an.',
  email_missing: 'Bitte gib deine E-Mail-Adresse an, damit der Anbieter dir antworten kann.',
  email_invalid: 'Diese E-Mail-Adresse sieht unvollständig aus (Beispiel: name@beispiel.ch).',
  group_size_invalid: `Bitte gib eine ganze Zahl zwischen ${GROUP_SIZE_MIN} und ${GROUP_SIZE_MAX} an oder lass das Feld leer.`,
});

/** Leer → null, sonst ganze Zahl im erlaubten Bereich oder NaN (= ungültig). */
export function parseGroupSize(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  if (!/^\d+$/.test(raw)) return Number.NaN;
  const size = Number(raw);
  return size >= GROUP_SIZE_MIN && size <= GROUP_SIZE_MAX ? size : Number.NaN;
}

/**
 * @returns {Record<string, {type: string, message: string}>} Fehler je Feld;
 *   leeres Objekt, wenn alles passt. Reihenfolge = Reihenfolge im Formular.
 */
export function validateLeadForm({ name, email, teamEvent = false, groupSize = '' } = {}) {
  const errors = {};
  if (!String(name ?? '').trim()) {
    errors.name = { type: 'missing', message: LEAD_FORM_MESSAGES.name_missing };
  }
  const trimmedEmail = String(email ?? '').trim();
  if (!trimmedEmail) {
    errors.email = { type: 'missing', message: LEAD_FORM_MESSAGES.email_missing };
  } else if (!EMAIL_PATTERN.test(trimmedEmail)) {
    errors.email = { type: 'invalid', message: LEAD_FORM_MESSAGES.email_invalid };
  }
  if (teamEvent && Number.isNaN(parseGroupSize(groupSize))) {
    errors.groupSize = { type: 'invalid', message: LEAD_FORM_MESSAGES.group_size_invalid };
  }
  return errors;
}

// --- Wann wird das Teamevent-Häkchen angeboten? ---------------------------
//
// Nur dort, wo Firmen- oder Privatgruppen realistisch sind. Bereiche als
// Level-2-Slug der Taxonomie (Bindestrich oder Unterstrich egal) bzw. ID.

/** Teamentwicklung: immer (ausser Kinderkurs oder langer Lehrgang). */
const TEAM_AREA_SLUGS = new Set(['teamentwicklung_zusammenarbeit']);
const TEAM_AREA_IDS = new Set(['34']);

/** Privat & Hobby: nur einmalige Workshops / Events. */
const HOBBY_AREA_SLUGS = new Set([
  'kunst', 'kunst_kreativ', 'kunst_kreativitaet', 'kreativitaet',
  'kochen_backen', 'kochen_genuss',
  'nachhaltigkeit_alltag',
]);
const HOBBY_AREA_IDS = new Set(['12']);
const HOBBY_KURSART = 'workshop_event';

/** Berufliche Formate, die für ein Teamevent zu lang sind. 'fachkurs' fehlt
 * bewusst: Er ist im Kursformular die Vorauswahl und daher kein
 * verlässliches Signal für einen langen Kurs. */
const LONG_BERUF_SAEULEN = new Set(['zertifikatslehrgang', 'ausbildung']);

/** Titel-Signale für Lehrgänge und Ausbildungen. Abkürzungen nur in
 * Grossschreibung, damit der Artikel "das" nicht als DAS zählt. */
const LONG_TITLE_WORDS = /(ausbildung|lehrgang|lehrgänge|diplom|fachausweis|zertifikat|studienjahr|studiengang|mehrwöchig)/i;
const LONG_TITLE_ABBREVIATIONS = /\b(CAS|DAS|MAS|MBA|EMBA)\b/;

/** Ein Termin über mehr als eine Woche gilt als mehrwöchiger Kurs. */
const MAX_EVENT_SPAN_MS = 7 * 24 * 60 * 60 * 1000;

function normalizeAreaSlug(value) {
  if (value === undefined || value === null || value === '') return null;
  return String(value).trim().toLowerCase().replace(/-/g, '_');
}

function courseCategories(course) {
  const own = {
    category_type: course.category_type,
    category_area: course.category_area,
    area_id: null,
  };
  const assigned = Array.isArray(course.all_categories) ? course.all_categories.filter(Boolean) : [];
  return [own, ...assigned].map((category) => ({
    type: normalizeCategoryType(category.category_type) || null,
    area: normalizeAreaSlug(category.category_area),
    areaId: category.area_id === undefined || category.area_id === null ? null : String(category.area_id),
  }));
}

function hasMultiWeekEvent(course) {
  const events = Array.isArray(course.course_events) ? course.course_events : [];
  return events.some((event) => {
    const start = Date.parse(event?.start_date);
    const end = Date.parse(event?.end_date);
    return Number.isFinite(start) && Number.isFinite(end) && end - start > MAX_EVENT_SPAN_MS;
  });
}

function isLongProgram(course) {
  const saeulen = Array.isArray(course.beruf_saeulen) ? course.beruf_saeulen : [];
  if (saeulen.some((saeule) => LONG_BERUF_SAEULEN.has(saeule))) return true;
  const title = String(course.title || '');
  if (LONG_TITLE_WORDS.test(title) || LONG_TITLE_ABBREVIATIONS.test(title)) return true;
  return hasMultiWeekEvent(course);
}

/**
 * Soll das Formular das Häkchen "Anfrage für Firmen-Teamevent /
 * Privatgruppe" anbieten? Nein bei Kinder- & Jugendkursen und langen
 * Lehrgängen; ja bei Teamentwicklung sowie bei einmaligen Workshops in
 * Kunst & Kreativität, Kochen & Backen und Nachhaltigkeit/DIY. Sonst nein.
 */
export function isTeamEventEligible(course) {
  if (!course) return false;
  const categories = courseCategories(course);

  if (course.kinder_kursart || categories.some((category) => category.type === 'kinder')) return false;
  if (isLongProgram(course)) return false;

  const inTeamArea = categories.some((category) =>
    TEAM_AREA_SLUGS.has(category.area) || TEAM_AREA_IDS.has(category.areaId)
  );
  if (inTeamArea) return true;

  const inHobbyArea = categories.some((category) =>
    (HOBBY_AREA_SLUGS.has(category.area) || HOBBY_AREA_IDS.has(category.areaId))
    && (!category.type || category.type === 'privat')
  );
  return inHobbyArea && course.privat_kursart === HOBBY_KURSART;
}

/** Felder für den Request an /api/send-lead. */
export function buildLeadIntentFields({ teamEvent = false, groupSize = '' } = {}) {
  if (!teamEvent) return { intent: LEAD_INTENT_SINGLE };
  const size = parseGroupSize(groupSize);
  return {
    intent: LEAD_INTENT_TEAM_EVENT,
    ...(Number.isInteger(size) ? { groupSize: size } : {}),
  };
}

/** Ordnet eine Serverantwort einer festen Fehlerart für das Tracking zu. */
export function leadServerErrorType(status) {
  if (!status) return 'network';
  if (status === 429) return 'rate_limited';
  if (status === 400) return 'rejected';
  if (status === 404) return 'course_not_found';
  if (status >= 500) return 'server_error';
  return 'unexpected';
}
