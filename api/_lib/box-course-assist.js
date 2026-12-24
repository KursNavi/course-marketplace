/**
 * Kurs-in-a-Box: KI-Assistent im 5-Minuten-Wizard.
 *
 * Aus 3 Angaben (Thema, Zielgruppe, Dauer) schlägt die KI Titel, Untertitel,
 * Beschreibung, Ablauf, Lernziele, Themenbereich und einen fairen Schweizer
 * Preis vor — innerhalb des Richtwerts für die Gesamtdauer (boxPriceGuide:
 * Kurz-Workshop CHF 60–130 bis Kursreihe nach Stunden). Nutzt dieselbe Gemini-Anbindung wie die KI-Hilfe
 * im Kursformular (api/_lib/course-assist.js): LEAD_SCORING_PROVIDER /
 * _MODEL / _API_KEY, optional überschreibbar mit COURSE_ASSIST_*.
 *
 * Die KI schlägt nur vor. Alles landet im Formular und wird erst gespeichert,
 * wenn die Kursleitung selbst veröffentlicht.
 */

import {
  CourseAssistError,
  geminiCourseAssistAdapter,
  parseJsonText,
  readCourseAssistConfig,
} from './course-assist.js';
import { BOX_MAX_SESSIONS, boxPriceGuide, clampBoxPriceToGuide } from '../../src/lib/boxCoursePublic.js';

export const BOX_TOPIC_VALUES = Object.freeze([
  'ki_praxis', 'excel_office', 'digital_marketing', 'fotografie', 'sprachen',
  'kreativ_handwerk', 'gesundheit_bewegung', 'finanzen_recht', 'sonstiges',
]);

/** Server-Schalter: nur der exakte Wert "true" schaltet ein. */
export function isKursInABoxServerEnabled(env = process.env) {
  return String(env.ENABLE_KURS_IN_A_BOX ?? '').trim() === 'true';
}

const RESULT_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    description: { type: 'string' },
    learning_outcomes: { type: 'array', items: { type: 'string' } },
    topic_area: { type: 'string', enum: [...BOX_TOPIC_VALUES] },
    suggested_price_chf: { type: 'integer' },
  },
  required: ['title', 'description', 'learning_outcomes', 'topic_area', 'suggested_price_chf'],
};

const SYSTEM_PROMPT = [
  'Du hilfst unabhängigen Kursleitenden in der Schweiz (z. B. ehemalige Dozierende, Freelancer, Pensionierte), einen kompakten Live-Praxiskurs auf KursNavi.ch zu planen.',
  'Schreibe auf Deutsch in Schweizer Rechtschreibung (immer "ss", nie das scharfe S / Eszett), freundlich, konkret, praxisnah und ohne Übertreibungen.',
  'Erfinde KEINE Fakten über die Person (keine Titel, Abschlüsse, Firmen, Jahre Erfahrung). Keine Kontaktdaten, keine Links.',
  'Verwende NIE geschützte Bezeichnungen wie "Diplom", "eidg.", "Fachausweis", "CAS", "DAS", "MAS", "ECTS" oder "Zertifikat". Teilnehmende erhalten höchstens eine "Teilnahmebestätigung".',
  'Felder:',
  '- title: prägnanter Kurstitel, höchstens 70 Zeichen, ohne Anführungszeichen und ohne Emojis.',
  '- description: 2–3 kurze Absätze (zusammen höchstens 900 Zeichen): worum es geht, für wen, was man konkret mitnimmt.',
  '- learning_outcomes: 3–5 Lernziele, je ein kurzer Satz, beginnend mit einem Verb ("Du kannst …" ist nicht nötig).',
  '- topic_area: passender Themenbereich aus der vorgegebenen Liste.',
  '- suggested_price_chf: fairer Preis pro Person in CHF für den ganzen Kurs (alle Termine zusammen) in der Schweiz, ganze Zahl innerhalb des in der Anfrage genannten Richtwerts. Spezialisiertere Kurse eher höher, Einsteigerkurse eher tiefer.',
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

/** Preis in den Richtwert für Dauer × Anzahl Termine legen (Standard: 3 Std., 1 Termin). */
export function clampPrice(value, { duration_minutes: duration = 180, session_count: sessions = 1 } = {}) {
  return clampBoxPriceToGuide(value, boxPriceGuide({ duration_minutes: duration, session_count: sessions }));
}

export function validateBoxAssistInput(body = {}) {
  const topic = String(body.topic ?? '').trim();
  const audience = String(body.audience ?? '').trim();
  const duration = Math.round(Number(body.duration_minutes));
  const sessions = body.session_count === undefined || body.session_count === null || body.session_count === ''
    ? 1
    : Math.round(Number(body.session_count));
  if (topic.length < 3) return { ok: false, error: 'Bitte beschreibe kurz das Thema deines Kurses.' };
  if (audience.length < 3) return { ok: false, error: 'Bitte gib an, für wen der Kurs ist.' };
  if (!Number.isFinite(duration) || duration < 30 || duration > 1440) {
    return { ok: false, error: 'Bitte wähle eine Dauer zwischen 30 Minuten und 24 Stunden.' };
  }
  if (!Number.isFinite(sessions) || sessions < 1 || sessions > BOX_MAX_SESSIONS) {
    return { ok: false, error: `Bitte wähle zwischen 1 und ${BOX_MAX_SESSIONS} Termine.` };
  }
  if (topic.length > 600 || audience.length > 300) {
    return { ok: false, error: 'Der Text ist zu lang. Bitte fasse dich kürzer.' };
  }
  return { ok: true, input: { topic, audience, duration_minutes: duration, session_count: sessions } };
}

export function buildBoxAssistPrompt({ topic, audience, duration_minutes: duration, session_count: sessions = 1 }) {
  const guide = boxPriceGuide({ duration_minutes: duration, session_count: sessions });
  const hours = Math.round(guide.hours * 10) / 10;
  return {
    system: SYSTEM_PROMPT,
    user: [
      'Plane einen Live-Praxiskurs mit diesen Angaben der Kursleitung:',
      `Thema: ${topic}`,
      `Zielgruppe: ${audience}`,
      sessions > 1
        ? `Dauer: ${sessions} Termine à ${duration} Minuten (insgesamt ${hours} Stunden)`
        : `Dauer: ${duration} Minuten`,
      `Preis-Richtwert (${guide.label}): CHF ${guide.min}–${guide.max} pro Person für den ganzen Kurs`,
    ].join('\n'),
  };
}

export function parseBoxAssistResult(raw, input = {}) {
  let value = raw;
  if (typeof raw === 'string') {
    value = parseJsonText(raw);
    if (value === undefined) return { ok: false, code: 'invalid_json' };
  }
  if (!value || typeof value !== 'object') return { ok: false, code: 'invalid_shape' };

  const title = clip(stripProtectedTitles(String(value.title ?? '').replace(/^["'«»„“]+|["'«»„“]+$/g, '')), 70);
  if (!title) return { ok: false, code: 'empty' };

  const outcomes = (Array.isArray(value.learning_outcomes) ? value.learning_outcomes : [])
    .map((item) => clip(stripProtectedTitles(String(item ?? '').replace(/[\r\n]+/g, ' ').replace(/^[-•*\s]+/, '')), 160))
    .filter(Boolean)
    .slice(0, 6);

  return {
    ok: true,
    suggestion: {
      title,
      description: clip(stripProtectedTitles(value.description), 1500),
      learning_outcomes: outcomes,
      topic_area: BOX_TOPIC_VALUES.includes(value.topic_area) ? value.topic_area : 'sonstiges',
      suggested_price_chf: clampPrice(value.suggested_price_chf, input),
    },
  };
}

function redact(text, apiKey) {
  let value = String(text || '').replace(/AIza[0-9A-Za-z_-]{20,}/g, '[key]');
  if (apiKey) value = value.split(apiKey).join('[key]');
  return value.replace(/\s+/g, ' ').trim().slice(0, 300);
}

/** Gesamtbudget pro Anfrage (api/provider.js hat maxDuration 30 s). */
export const BOX_ASSIST_TOTAL_BUDGET_MS = 26_000;
/** Zeitlimit pro Versuch. */
export const BOX_ASSIST_ATTEMPT_TIMEOUT_MS = 15_000;
/** Ein zweiter Versuch lohnt sich nur, wenn noch so viel Zeit übrig ist. */
const MIN_RETRY_BUDGET_MS = 6_000;
const RETRY_DELAY_MS = 800;

// Vorübergehende Fehler: Überlastung/Ausfall bei Google (z. B. am 20.12.2026
// 10:14 UTC: 503 «model is currently experiencing high demand»), Zeitüberschreitung,
// abgeschnittene oder unlesbare Antwort.
const RETRYABLE_HTTP = new Set([408, 429, 500, 502, 503, 504]);
const RETRYABLE_CODES = new Set(['timeout', 'network_error', 'gemini_empty', 'gemini_truncated', 'gemini_invalid_payload', 'invalid_json', 'invalid_shape', 'empty']);

export function isRetryableAssistFailure(result) {
  if (!result || result.status !== 'failed') return false;
  if (result.code === 'gemini_http_error') return RETRYABLE_HTTP.has(Number(result.detail?.httpStatus));
  return RETRYABLE_CODES.has(result.code);
}

async function attemptBoxCourseAssist(input, { call, config, timeoutMs }) {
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
        maxOutputTokens: 2048,
      }),
      timeout,
    ]);
    const parsed = parseBoxAssistResult(raw, input);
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

/**
 * Fragt die KI an; bei einem vorübergehenden Fehler genau EIN automatischer
 * zweiter Versuch (nach kurzer Pause), solange das Zeitbudget reicht.
 * @returns {Promise<{status: 'ok', suggestion, attempts} | {status: 'not_configured'} | {status: 'failed', code, detail, attempts}>}
 */
export async function runBoxCourseAssist(input, {
  env = process.env,
  adapter = null,
  timeoutMs = BOX_ASSIST_ATTEMPT_TIMEOUT_MS,
  totalBudgetMs = BOX_ASSIST_TOTAL_BUDGET_MS,
  retryDelayMs = RETRY_DELAY_MS,
  now = () => Date.now(),
  onRetry = null,
} = {}) {
  const config = adapter ? { model: 'test', apiKey: 'test', provider: 'test' } : readCourseAssistConfig(env);
  if (!config) return { status: 'not_configured' };
  const call = adapter || geminiCourseAssistAdapter;
  const startedAt = now();

  const first = await attemptBoxCourseAssist(input, { call, config, timeoutMs: Math.min(timeoutMs, totalBudgetMs) });
  if (first.status === 'ok') return { ...first, attempts: 1 };
  if (!isRetryableAssistFailure(first)) return { ...first, attempts: 1 };

  const remaining = totalBudgetMs - (now() - startedAt) - retryDelayMs;
  if (remaining < Math.min(MIN_RETRY_BUDGET_MS, timeoutMs)) return { ...first, attempts: 1 };

  onRetry?.(first);
  if (retryDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
  const second = await attemptBoxCourseAssist(input, { call, config, timeoutMs: Math.min(timeoutMs, remaining) });
  return { ...second, attempts: 2, ...(second.status === 'ok' ? {} : { firstFailure: first.code }) };
}
