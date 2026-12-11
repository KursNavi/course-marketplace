/**
 * Prüfung und Aufbereitung des Kurs-Anfrageformulars (Kursdetailseite).
 *
 * Pflicht sind nur Name und E-Mail. Nachricht, Teamevent-Häkchen und
 * Gruppengrösse sind freiwillig — jedes zusätzliche Pflichtfeld kostet
 * Abschlüsse. Die E-Mail-Prüfung entspricht der in api/send-lead.js, damit
 * das Formular nichts durchlässt, was der Server danach ablehnt.
 */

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
