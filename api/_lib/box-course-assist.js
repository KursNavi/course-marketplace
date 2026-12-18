/**
 * Kurs-in-a-Box: KI-Assistent im 5-Minuten-Wizard.
 *
 * Aus 3 Angaben (Thema, Zielgruppe, Dauer) schlägt die KI Titel, Untertitel,
 * Beschreibung, Ablauf, Lernziele, Themenbereich und einen fairen Schweizer
 * Preis (CHF 190–250) vor. Nutzt dieselbe Gemini-Anbindung wie die KI-Hilfe
 * im Kursformular (api/_lib/course-assist.js): LEAD_SCORING_PROVIDER /
 * _MODEL / _API_KEY, optional überschreibbar mit COURSE_ASSIST_*.
 *
 * Die KI schlägt nur vor. Alles landet im Formular und wird erst gespeichert,
 * wenn die Kursleitung selbst veröffentlicht.
 */

import {
  COURSE_ASSIST_TIMEOUT_MS,
  CourseAssistError,
  geminiCourseAssistAdapter,
  parseJsonText,
  readCourseAssistConfig,
} from './course-assist.js';

export const BOX_TOPIC_VALUES = Object.freeze([
  'ki_praxis', 'excel_office', 'digital_marketing', 'fotografie', 'sprachen',
  'kreativ_handwerk', 'gesundheit_bewegung', 'finanzen_recht', 'sonstiges',
]);

export const BOX_PRICE_MIN = 190;
export const BOX_PRICE_MAX = 250;

/** Server-Schalter: nur der exakte Wert "true" schaltet ein. */
export function isKursInABoxServerEnabled(env = process.env) {
  return String(env.ENABLE_KURS_IN_A_BOX ?? '').trim() === 'true';
}

const RESULT_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    subtitle: { type: 'string' },
    description: { type: 'string' },
    agenda: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          minutes: { type: 'integer' },
          title: { type: 'string' },
        },
        required: ['minutes', 'title'],
      },
    },
    learning_outcomes: { type: 'array', items: { type: 'string' } },
    topic_area: { type: 'string', enum: [...BOX_TOPIC_VALUES] },
    suggested_price_chf: { type: 'integer' },
  },
  required: ['title', 'subtitle', 'description', 'agenda', 'learning_outcomes', 'topic_area', 'suggested_price_chf'],
};

const SYSTEM_PROMPT = [
  'Du hilfst unabhängigen Kursleitenden in der Schweiz (z. B. ehemalige Dozierende, Freelancer, Pensionierte), einen kompakten Live-Praxiskurs auf KursNavi.ch zu planen.',
  'Schreibe auf Deutsch in Schweizer Rechtschreibung (immer "ss", nie das scharfe S / Eszett), freundlich, konkret, praxisnah und ohne Übertreibungen.',
  'Erfinde KEINE Fakten über die Person (keine Titel, Abschlüsse, Firmen, Jahre Erfahrung). Keine Kontaktdaten, keine Links.',
  'Verwende NIE geschützte Bezeichnungen wie "Diplom", "eidg.", "Fachausweis", "CAS", "DAS", "MAS", "ECTS" oder "Zertifikat". Teilnehmende erhalten höchstens eine "Teilnahmebestätigung".',
  'Felder:',
  '- title: prägnanter Kurstitel, höchstens 70 Zeichen, ohne Anführungszeichen und ohne Emojis.',
  '- subtitle: ein Satz, höchstens 140 Zeichen: Nutzen für die Zielgruppe.',
  '- description: 2–3 kurze Absätze (zusammen höchstens 900 Zeichen): worum es geht, für wen, was man konkret mitnimmt.',
  '- agenda: 3–6 Programmpunkte mit Minuten; die Summe der Minuten entspricht ungefähr der angegebenen Dauer. Inklusive kurzer Pause bei mehr als 2 Stunden.',
  '- learning_outcomes: 3–5 Lernziele, je ein kurzer Satz, beginnend mit einem Verb ("Du kannst …" ist nicht nötig).',
  '- topic_area: passender Themenbereich aus der vorgegebenen Liste.',
  `- suggested_price_chf: fairer Preis pro Person in CHF für diesen Live-Kurs in der Schweiz, ganze Zahl zwischen ${BOX_PRICE_MIN} und ${BOX_PRICE_MAX}. Längere oder spezialisiertere Kurse eher höher, kürzere eher tiefer.`,
].join('\n');

function clip(value, max) {
  const text = String(value ?? '').replace(/ß/g, 'ss').trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trim();
}

// Abkürzungen nur in Grossschreibung (sonst träfe es z. B. das Wort «das»).
const PROTECTED_ACRONYM_RE = /\b(CAS|DAS|MAS|ECTS)\b/g;
const PROTECTED_WORD_RE = /(^|[^\p{L}])(eidg\.|eidgenössisch\p{L}*|Diplom\p{L}*|Fachausweis\p{L}*|Zertifikat\p{L}*)/giu;

/**
 * Geschützte Bezeichnungen sicherheitshalber entfernen. Die KI ist per Prompt
 * angewiesen, sie nicht zu verwenden; dies ist nur das Sicherheitsnetz. Die
 * Kursleitung sieht und prüft alle Texte vor dem Veröffentlichen.
 */
export function stripProtectedTitles(text) {
  return String(text ?? '')
    .replace(PROTECTED_ACRONYM_RE, '')
    .replace(PROTECTED_WORD_RE, '$1')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,.!?])/g, '$1')
    .trim();
}

export function clampPrice(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 220;
  return Math.min(BOX_PRICE_MAX, Math.max(BOX_PRICE_MIN, Math.round(num / 10) * 10));
}

export function validateBoxAssistInput(body = {}) {
  const topic = String(body.topic ?? '').trim();
  const audience = String(body.audience ?? '').trim();
  const duration = Math.round(Number(body.duration_minutes));
  if (topic.length < 3) return { ok: false, error: 'Bitte beschreibe kurz das Thema deines Kurses.' };
  if (audience.length < 3) return { ok: false, error: 'Bitte gib an, für wen der Kurs ist.' };
  if (!Number.isFinite(duration) || duration < 30 || duration > 1440) {
    return { ok: false, error: 'Bitte wähle eine Dauer zwischen 30 Minuten und 24 Stunden.' };
  }
  if (topic.length > 600 || audience.length > 300) {
    return { ok: false, error: 'Der Text ist zu lang. Bitte fasse dich kürzer.' };
  }
  return { ok: true, input: { topic, audience, duration_minutes: duration } };
}

export function buildBoxAssistPrompt({ topic, audience, duration_minutes: duration }) {
  return {
    system: SYSTEM_PROMPT,
    user: [
      'Plane einen Live-Praxiskurs mit diesen Angaben der Kursleitung:',
      `Thema: ${topic}`,
      `Zielgruppe: ${audience}`,
      `Dauer: ${duration} Minuten`,
    ].join('\n'),
  };
}

export function parseBoxAssistResult(raw, { durationMinutes = 180 } = {}) {
  let value = raw;
  if (typeof raw === 'string') {
    value = parseJsonText(raw);
    if (value === undefined) return { ok: false, code: 'invalid_json' };
  }
  if (!value || typeof value !== 'object') return { ok: false, code: 'invalid_shape' };

  const title = clip(stripProtectedTitles(String(value.title ?? '').replace(/^["'«»„“]+|["'«»„“]+$/g, '')), 70);
  if (!title) return { ok: false, code: 'empty' };

  const agenda = (Array.isArray(value.agenda) ? value.agenda : [])
    .map((item) => ({
      minutes: Math.max(5, Math.min(durationMinutes, Math.round(Number(item?.minutes) || 0))),
      title: clip(stripProtectedTitles(String(item?.title ?? '').replace(/[\r\n]+/g, ' ')), 120),
    }))
    .filter((item) => item.title)
    .slice(0, 8);

  const outcomes = (Array.isArray(value.learning_outcomes) ? value.learning_outcomes : [])
    .map((item) => clip(stripProtectedTitles(String(item ?? '').replace(/[\r\n]+/g, ' ').replace(/^[-•*\s]+/, '')), 160))
    .filter(Boolean)
    .slice(0, 6);

  return {
    ok: true,
    suggestion: {
      title,
      subtitle: clip(stripProtectedTitles(value.subtitle), 140),
      description: clip(stripProtectedTitles(value.description), 1500),
      agenda,
      learning_outcomes: outcomes,
      topic_area: BOX_TOPIC_VALUES.includes(value.topic_area) ? value.topic_area : 'sonstiges',
      suggested_price_chf: clampPrice(value.suggested_price_chf),
    },
  };
}

function redact(text, apiKey) {
  let value = String(text || '').replace(/AIza[0-9A-Za-z_-]{20,}/g, '[key]');
  if (apiKey) value = value.split(apiKey).join('[key]');
  return value.replace(/\s+/g, ' ').trim().slice(0, 300);
}

/**
 * @returns {Promise<{status: 'ok', suggestion} | {status: 'not_configured'|'failed', code?: string, detail?: object}>}
 */
export async function runBoxCourseAssist(input, { env = process.env, adapter = null, timeoutMs = COURSE_ASSIST_TIMEOUT_MS } = {}) {
  const config = adapter ? { model: 'test', apiKey: 'test', provider: 'test' } : readCourseAssistConfig(env);
  if (!config) return { status: 'not_configured' };
  const call = adapter || geminiCourseAssistAdapter;
  const { system, user } = buildBoxAssistPrompt(input);
  const controller = new AbortController();
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('timeout'));
      }, timeoutMs);
    });
    const raw = await Promise.race([
      call({
        system,
        user,
        model: config.model,
        apiKey: config.apiKey,
        signal: controller.signal,
        schema: RESULT_SCHEMA,
        maxOutputTokens: 4096,
      }),
      timeout,
    ]);
    const parsed = parseBoxAssistResult(raw, { durationMinutes: input.duration_minutes });
    if (!parsed.ok) {
      return { status: 'failed', code: parsed.code, detail: { model: config.model, rawLength: String(raw ?? '').length } };
    }
    return { status: 'ok', suggestion: parsed.suggestion };
  } catch (err) {
    const code = err?.message === 'timeout' ? 'timeout' : (err?.code || 'request_failed');
    return {
      status: 'failed',
      code,
      detail: {
        model: config.model,
        httpStatus: err?.httpStatus ?? null,
        reason: err?.reason || (err instanceof CourseAssistError ? '' : redact(err?.message, config.apiKey)),
        finishReason: err?.finishReason || '',
      },
    };
  } finally {
    clearTimeout(timer);
  }
}
