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

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

/**
 * Fehler mit Diagnose für das Server-Log (nie mit API-Key oder Nutzertext).
 */
export class CourseAssistError extends Error {
  constructor(code, { httpStatus = null, reason = '', finishReason = '' } = {}) {
    super(code);
    this.name = 'CourseAssistError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.reason = reason;
    this.finishReason = finishReason;
  }
}

/** JSON-Schema → Gemini-`responseSchema` (OpenAPI-Teilmenge, ohne additionalProperties). */
export function toGeminiSchema(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  if (schema.type) out.type = String(schema.type).toUpperCase();
  if (schema.enum) out.enum = [...schema.enum];
  if (schema.items) out.items = toGeminiSchema(schema.items);
  if (schema.properties) {
    out.properties = Object.fromEntries(
      Object.entries(schema.properties).map(([key, value]) => [key, toGeminiSchema(value)]),
    );
    out.propertyOrdering = Object.keys(schema.properties);
  }
  if (schema.required) out.required = [...schema.required];
  return out;
}

/**
 * Möglichst wenig «Denken»: schneller und kein abgeschnittenes JSON.
 *  - Gemini 2.5 Flash / Flash-Lite: thinkingBudget 0 (aus)
 *  - Gemini 3.x: thinkingLevel "low" (wird von allen 3er-Modellen akzeptiert)
 *  - andere Modelle: Standard des Modells
 */
export function getThinkingConfig(model) {
  const id = String(model || '').toLowerCase();
  if (/gemini-2\.5-flash/.test(id)) return { thinkingBudget: 0 };
  if (/gemini-[3-9]/.test(id)) return { thinkingLevel: 'low' };
  return null;
}

function redact(text, apiKey) {
  let value = String(text || '').replace(/AIza[0-9A-Za-z_-]{20,}/g, '[key]');
  if (apiKey) value = value.split(apiKey).join('[key]');
  return value.replace(/\s+/g, ' ').trim().slice(0, 300);
}

/**
 * Ruft Gemini über die stabile generateContent-Schnittstelle auf und gibt den
 * reinen Antworttext zurück. Bei Fehlern wirft er einen CourseAssistError mit
 * HTTP-Status und Google-Fehlermeldung (ohne Schlüssel).
 */
export async function geminiCourseAssistAdapter({ system, user, model, apiKey, signal, schema, maxOutputTokens = 4096 }) {
  const modelId = String(model).replace(/^models\//, '');
  const generationConfig = {
    responseMimeType: 'application/json',
    maxOutputTokens,
    temperature: 0.4,
  };
  if (schema) generationConfig.responseSchema = toGeminiSchema(schema);
  const thinkingConfig = getThinkingConfig(modelId);
  if (thinkingConfig) generationConfig.thinkingConfig = thinkingConfig;

  const send = async (config) => {
    let res;
    try {
      res = await fetch(`${GEMINI_API_BASE}/${encodeURIComponent(modelId)}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: user }] }],
          generationConfig: config,
        }),
        signal,
      });
    } catch (err) {
      if (err?.name === 'AbortError') throw new CourseAssistError('timeout');
      throw new CourseAssistError('network_error', { reason: redact(err?.message, apiKey) });
    }
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { response: res, payload: body };
  };

  let { response, payload } = await send(generationConfig);

  // Kennt ein Modell die Denk-Einstellung nicht, einmal ohne sie wiederholen.
  if (response.status === 400 && generationConfig.thinkingConfig
    && /think/i.test(String(payload?.error?.message || ''))) {
    const { thinkingConfig: _ignored, ...withoutThinking } = generationConfig;
    ({ response, payload } = await send(withoutThinking));
  }

  if (!response.ok) {
    // Google-Fehlermeldungen enthalten keine Eingabetexte, nur z. B.
    // "API key not valid" oder "models/xyz is not found".
    const reason = payload?.error
      ? `${payload.error.status || ''} ${payload.error.message || ''}`
      : '';
    throw new CourseAssistError('gemini_http_error', { httpStatus: response.status, reason: redact(reason, apiKey) });
  }
  if (!payload) throw new CourseAssistError('gemini_invalid_payload', { httpStatus: response.status });

  const candidate = Array.isArray(payload.candidates) ? payload.candidates[0] : null;
  const finishReason = candidate?.finishReason || '';
  const text = (candidate?.content?.parts || [])
    .filter((part) => !part?.thought && typeof part?.text === 'string')
    .map((part) => part.text)
    .join('')
    .trim();

  if (!text) {
    const blocked = payload.promptFeedback?.blockReason || '';
    throw new CourseAssistError('gemini_empty', { httpStatus: response.status, finishReason, reason: blocked });
  }
  if (finishReason === 'MAX_TOKENS') {
    throw new CourseAssistError('gemini_truncated', { httpStatus: response.status, finishReason });
  }
  return text;
}

const ADAPTERS = { gemini: geminiCourseAssistAdapter };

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

/** JSON aus Modelltext lesen, auch wenn er in ```json-Blöcken oder mit Text drumherum kommt. */
export function parseJsonText(text) {
  const raw = String(text ?? '').trim();
  const candidates = [raw];
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) candidates.push(fenced[1].trim());
  const first = raw.indexOf('{');
  const last = raw.lastIndexOf('}');
  if (first !== -1 && last > first) candidates.push(raw.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // nächster Versuch
    }
  }
  return undefined;
}

/**
 * Prüft und begrenzt die Modellantwort. Liefert nie Felder, die das Formular
 * nicht kennt, und nie eine Kursart, die nicht zum Segment passt.
 */
export function parseCourseAssistResult(raw) {
  let value = raw;
  if (typeof raw === 'string') {
    value = parseJsonText(raw);
    if (value === undefined) return { ok: false, code: 'invalid_json' };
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
        // Grosszügig, falls ein Modell trotzdem «Denk»-Tokens mitzählt.
        maxOutputTokens: 4096,
      }),
      timeout,
    ]);
    const parsed = parseCourseAssistResult(raw);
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
