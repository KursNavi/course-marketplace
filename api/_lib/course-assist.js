/**
 * KI-Hilfe im Kursformular ("Schnellstart mit KI", "Mit KI ausformulieren").
 *
 * Nutzt das bestehende, günstige Lead-Scoring-Setup (Gemini, siehe
 * docs/review/lead-scoring-gemini-setup.md): LEAD_SCORING_PROVIDER / _MODEL /
 * _API_KEY, optional überschreibbar mit COURSE_ASSIST_PROVIDER / _MODEL /
 * _API_KEY. Ohne Konfiguration meldet die Route "not_configured" und das
 * Formular funktioniert ganz normal weiter (Suchbegriffe dann per Fallback).
 *
 * Die KI schlägt nur vor. Alle Werte landen im Formular und werden erst
 * gespeichert, wenn der Anbieter selbst speichert.
 */
import { geminiScoringAdapter } from './lead-scoring.js';

export const COURSE_ASSIST_TIMEOUT_MS = 20_000;
export const COURSE_ASSIST_INPUT_MAX = 4000;
export const COURSE_ASSIST_TITLE_MAX = 70;
export const COURSE_ASSIST_DESCRIPTION_MAX = 2000;

const SEGMENTS = ['privat', 'kinder', 'professionell'];

/** Gruppenschlüssel aus src/lib/kursartGroups.js (bestehende DB-Werte). */
export const COURSE_ASSIST_KURSARTEN = Object.freeze({
  privat: ['workshop_event', 'wochenkurs'],
  kinder: ['events_workshops', 'freizeitkurs', 'feriencamp'],
  professionell: ['workshop', 'fachkurs', 'zertifikatslehrgang'],
});

const ALL_KURSARTEN = [...new Set(Object.values(COURSE_ASSIST_KURSARTEN).flat())];

const RESULT_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    description: { type: 'string' },
    keywords: { type: 'array', items: { type: 'string' } },
    segment: { type: 'string', enum: SEGMENTS },
    category_terms: { type: 'array', items: { type: 'string' } },
    kursart: { type: 'string', enum: ALL_KURSARTEN },
    objectives: { type: 'array', items: { type: 'string' } },
  },
  required: ['title', 'description', 'keywords', 'segment', 'category_terms', 'kursart'],
  additionalProperties: false,
};

const ADAPTERS = { gemini: geminiScoringAdapter };

export function readCourseAssistConfig(env = process.env) {
  if (String(env.COURSE_ASSIST_ENABLED ?? '').trim() === '0') return null;
  const provider = String(env.COURSE_ASSIST_PROVIDER || env.LEAD_SCORING_PROVIDER || '').trim().toLowerCase();
  const model = String(env.COURSE_ASSIST_MODEL || env.LEAD_SCORING_MODEL || '').trim();
  const apiKey = String(env.COURSE_ASSIST_API_KEY || env.LEAD_SCORING_API_KEY || '').trim();
  if (!ADAPTERS[provider] || !model || !apiKey) return null;
  return { provider, model, apiKey };
}

const SYSTEM_PROMPT = [
  'Du hilfst Kursanbietern in der Schweiz, einen Kurs auf KursNavi.ch einzutragen.',
  'Schreibe auf Deutsch in Schweizer Rechtschreibung (immer "ss", nie das scharfe S / Eszett), freundlich, konkret und ohne Übertreibungen.',
  'Erfinde KEINE Fakten: keine Preise, Daten, Orte, Zertifikate, Dauer oder Namen, die nicht im Text stehen.',
  'Felder:',
  `- title: prägnanter Kurstitel, höchstens ${COURSE_ASSIST_TITLE_MAX} Zeichen, ohne Anführungszeichen und ohne Emojis.`,
  '- description: 2–4 kurze Absätze (zusammen höchstens 1200 Zeichen): was man macht, für wen der Kurs ist, was man mitnimmt. Keine Kontaktdaten, keine Links.',
  '- keywords: 5–8 kurze Suchbegriffe, nach denen Interessierte suchen würden (Thema, Synonyme, Zielgruppe). Keine Orte.',
  '- segment: "kinder" wenn sich der Kurs an Kinder oder Jugendliche richtet, "professionell" für berufliche Weiterbildung, sonst "privat".',
  '- category_terms: 1–3 einzelne Wörter für das Themengebiet, z. B. "Töpfern", "Klavier", "Excel".',
  '- kursart: privat → "workshop_event" (einmaliger Termin) oder "wochenkurs" (mehrere Termine/laufend);',
  '  kinder → "events_workshops" (Einzeltermin/Event/Geburtstag), "freizeitkurs" (laufend) oder "feriencamp" (Ferienangebot);',
  '  professionell → "workshop" (1 Tag), "fachkurs" (mehrtägig) oder "zertifikatslehrgang" (Zertifikat/Ausbildung).',
  '- objectives: 2–4 Lernziele, je ein kurzer Satz. Leeres Array, wenn der Text keine hergibt.',
].join('\n');

export function buildCourseAssistPrompt({ mode, text, title, description }) {
  const parts = [];
  if (mode === 'describe') {
    parts.push('Formuliere zu folgendem Kurs eine saubere Beschreibung und passende Suchbegriffe.');
    parts.push(`Kurstitel: ${title || '(leer)'}`);
    if (description) parts.push(`Stichworte / bisheriger Text des Anbieters:\n${description}`);
  } else {
    parts.push('Fülle aus dieser Kurzbeschreibung (oder diesem Website-Text) die Kursangaben vor.');
    parts.push(`Text des Anbieters:\n${text}`);
  }
  return { system: SYSTEM_PROMPT, user: parts.join('\n\n') };
}

function clip(value, max) {
  const text = String(value ?? '').replace(/ß/g, 'ss').trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trim();
}

function cleanList(list, { maxItems, maxLength }) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const result = [];
  for (const item of list) {
    const value = clip(String(item ?? '').replace(/[\r\n]+/g, ' ').replace(/^[-•*\s]+/, ''), maxLength);
    const key = value.toLowerCase();
    if (!value || seen.has(key)) continue;
    seen.add(key);
    result.push(value);
    if (result.length >= maxItems) break;
  }
  return result;
}

/**
 * Prüft und begrenzt die Modellantwort. Liefert nie Felder, die das Formular
 * nicht kennt, und nie eine Kursart, die nicht zum Segment passt.
 */
export function parseCourseAssistResult(raw) {
  let value = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return { ok: false, code: 'invalid_json' };
    }
  }
  if (!value || typeof value !== 'object') return { ok: false, code: 'invalid_shape' };

  const segment = SEGMENTS.includes(value.segment) ? value.segment : null;
  const kursart = segment && COURSE_ASSIST_KURSARTEN[segment].includes(value.kursart) ? value.kursart : null;
  const title = clip(String(value.title ?? '').replace(/^["'«»„“]+|["'«»„“]+$/g, ''), COURSE_ASSIST_TITLE_MAX);
  const description = clip(value.description, COURSE_ASSIST_DESCRIPTION_MAX);

  if (!title && !description) return { ok: false, code: 'empty' };

  return {
    ok: true,
    suggestion: {
      title,
      description,
      keywords: cleanList(value.keywords, { maxItems: 8, maxLength: 40 }),
      segment,
      categoryTerms: cleanList(value.category_terms, { maxItems: 3, maxLength: 40 }),
      kursart,
      objectives: cleanList(value.objectives, { maxItems: 5, maxLength: 160 }),
    },
  };
}

export function validateCourseAssistInput(body = {}) {
  const mode = body.mode === 'describe' ? 'describe' : 'prefill';
  const text = String(body.text ?? '').trim();
  const title = String(body.title ?? '').trim();
  const description = String(body.description ?? '').trim();
  if (mode === 'prefill' && text.length < 10) {
    return { ok: false, error: 'Bitte beschreibe deinen Kurs in mindestens einem kurzen Satz.' };
  }
  if (mode === 'describe' && title.length < 3) {
    return { ok: false, error: 'Bitte gib zuerst einen Kurstitel ein.' };
  }
  if (text.length > COURSE_ASSIST_INPUT_MAX || description.length > COURSE_ASSIST_INPUT_MAX || title.length > 200) {
    return { ok: false, error: `Der Text ist zu lang (max. ${COURSE_ASSIST_INPUT_MAX} Zeichen).` };
  }
  return { ok: true, input: { mode, text, title, description } };
}

/**
 * @returns {Promise<{status: 'ok', suggestion} | {status: 'not_configured'|'failed', code?: string}>}
 */
export async function runCourseAssist(input, { env = process.env, adapter = null, timeoutMs = COURSE_ASSIST_TIMEOUT_MS } = {}) {
  const config = adapter ? { model: 'test', apiKey: 'test' } : readCourseAssistConfig(env);
  if (!config) return { status: 'not_configured' };
  const call = adapter || ADAPTERS[config.provider];
  const { system, user } = buildCourseAssistPrompt(input);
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
        // Grosszügig: Gemini 2.5 zählt «Denk»-Tokens mit; zu knapp = abgeschnittenes JSON.
        maxOutputTokens: 4096,
      }),
      timeout,
    ]);
    const parsed = parseCourseAssistResult(raw);
    if (!parsed.ok) return { status: 'failed', code: parsed.code };
    return { status: 'ok', suggestion: parsed.suggestion };
  } catch (err) {
    return { status: 'failed', code: err?.message === 'timeout' ? 'timeout' : 'request_failed' };
  } finally {
    clearTimeout(timer);
  }
}

// Einfache Begrenzung pro Anbieter und Server-Instanz gegen versehentliches
// Dauerklicken. Kein Ersatz für ein Kontingent, die Kosten pro Aufruf sind klein.
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX_CALLS = 20;
const recentCalls = new Map();

export function isCourseAssistRateLimited(userId, now = Date.now()) {
  if (!userId) return true;
  const calls = (recentCalls.get(userId) || []).filter((ts) => now - ts < RATE_WINDOW_MS);
  if (calls.length >= RATE_MAX_CALLS) {
    recentCalls.set(userId, calls);
    return true;
  }
  calls.push(now);
  recentCalls.set(userId, calls);
  return false;
}

/** Nur für Tests. */
export function resetCourseAssistRateLimit() {
  recentCalls.clear();
}
