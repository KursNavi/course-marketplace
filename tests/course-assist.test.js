import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  readCourseAssistConfig,
  parseCourseAssistResult,
  validateCourseAssistInput,
  runCourseAssist,
  buildCourseAssistPrompt,
  isCourseAssistRateLimited,
  resetCourseAssistRateLimit,
} from '../api/_lib/course-assist.js';
import {
  generateFallbackKeywords,
  searchCategoryEntries,
  trimKeywordList,
} from '../src/lib/courseFormAssist.js';

describe('KI-Hilfe im Kursformular (api/_lib/course-assist.js)', () => {
  beforeEach(() => resetCourseAssistRateLimit());

  it('nutzt das bestehende Gemini-Setup und ist ohne Schlüssel aus', () => {
    expect(readCourseAssistConfig({})).toBeNull();
    expect(readCourseAssistConfig({ LEAD_SCORING_PROVIDER: 'gemini', LEAD_SCORING_MODEL: 'gemini-2.5-flash', LEAD_SCORING_API_KEY: 'k' }))
      .toEqual({ provider: 'gemini', model: 'gemini-2.5-flash', apiKey: 'k' });
    expect(readCourseAssistConfig({ LEAD_SCORING_PROVIDER: 'gemini', LEAD_SCORING_MODEL: 'm', LEAD_SCORING_API_KEY: 'k', COURSE_ASSIST_MODEL: 'flash-lite' }).model)
      .toBe('flash-lite');
    expect(readCourseAssistConfig({ LEAD_SCORING_PROVIDER: 'gemini', LEAD_SCORING_MODEL: 'm', LEAD_SCORING_API_KEY: 'k', COURSE_ASSIST_ENABLED: '0' }))
      .toBeNull();
  });

  it('meldet not_configured, statt etwas zu erfinden', async () => {
    expect(await runCourseAssist({ mode: 'prefill', text: 'Töpferkurs für Anfänger' }, { env: {} }))
      .toEqual({ status: 'not_configured' });
  });

  it('begrenzt Titel auf 70 Zeichen, ersetzt ß und verwirft fremde Kursarten', () => {
    const parsed = parseCourseAssistResult(JSON.stringify({
      title: '«Töpfern für Anfänger – drehe deine erste Schale an der Scheibe in grosser Runde mit viel Spass»',
      description: 'Ein Kurs mit Spaß.',
      keywords: ['Töpfern', 'töpfern', 'Keramik', ''],
      segment: 'privat',
      category_terms: ['Töpfern'],
      kursart: 'zertifikatslehrgang',
      objectives: ['- Schale drehen'],
    }));
    expect(parsed.ok).toBe(true);
    expect(parsed.suggestion.title.length).toBeLessThanOrEqual(70);
    expect(parsed.suggestion.title.startsWith('Töpfern')).toBe(true);
    expect(parsed.suggestion.description).toBe('Ein Kurs mit Spass.');
    expect(parsed.suggestion.keywords).toEqual(['Töpfern', 'Keramik']);
    expect(parsed.suggestion.kursart).toBeNull();
    expect(parsed.suggestion.objectives).toEqual(['Schale drehen']);
  });

  it('ungültiges JSON ist ein Fehlschlag', () => {
    expect(parseCourseAssistResult('kein json')).toEqual({ ok: false, code: 'invalid_json' });
    expect(parseCourseAssistResult({ title: '', description: '' })).toEqual({ ok: false, code: 'empty' });
  });

  it('prüft die Eingaben', () => {
    expect(validateCourseAssistInput({ mode: 'prefill', text: 'kurz' }).ok).toBe(false);
    expect(validateCourseAssistInput({ mode: 'describe', title: '' }).ok).toBe(false);
    expect(validateCourseAssistInput({ mode: 'prefill', text: 'x'.repeat(4001) }).ok).toBe(false);
    expect(validateCourseAssistInput({ mode: 'describe', title: 'Töpferkurs' })).toMatchObject({ ok: true, input: { mode: 'describe' } });
  });

  it('läuft mit einem Test-Adapter durch und gibt den Prompt mit Schweizer Schreibweise mit', async () => {
    let seen;
    const adapter = async ({ system, user, schema }) => {
      seen = { system, user, schema };
      return { title: 'Töpfern für Einsteiger', description: 'Drehe deine erste Schale.', keywords: ['Töpfern'], segment: 'privat', category_terms: ['Töpfern'], kursart: 'wochenkurs', objectives: [] };
    };
    const result = await runCourseAssist({ mode: 'prefill', text: 'Töpferkurs an vier Abenden' }, { adapter });
    expect(result.status).toBe('ok');
    expect(result.suggestion).toMatchObject({ segment: 'privat', kursart: 'wochenkurs', categoryTerms: ['Töpfern'] });
    expect(seen.system).toMatch(/immer "ss", nie das scharfe S/);
    expect(seen.user).toMatch(/Töpferkurs an vier Abenden/);
    expect(seen.schema.properties.kursart.enum).toContain('workshop_event');
  });

  it('Zeitüberschreitung wird als Fehlschlag gemeldet', async () => {
    const adapter = () => new Promise(() => {});
    const result = await runCourseAssist({ mode: 'prefill', text: 'Töpferkurs an vier Abenden' }, { adapter, timeoutMs: 20 });
    expect(result).toMatchObject({ status: 'failed', code: 'timeout' });
  });

  it('liest JSON auch aus ```json-Blöcken oder mit Text drumherum', () => {
    const body = { title: 'Töpfern', description: 'Drehe eine Schale.', keywords: [], segment: 'privat', category_terms: [], kursart: 'wochenkurs' };
    expect(parseCourseAssistResult('```json\n' + JSON.stringify(body) + '\n```').ok).toBe(true);
    expect(parseCourseAssistResult('Hier ist das Ergebnis: ' + JSON.stringify(body)).ok).toBe(true);
  });

  describe('Gemini-Aufruf (generateContent)', () => {
    const originalFetch = globalThis.fetch;
    const okBody = { title: 'Töpfern für Einsteiger', description: 'Drehe deine erste Schale.', keywords: ['Töpfern'], segment: 'privat', category_terms: ['Töpfern'], kursart: 'wochenkurs', objectives: [] };
    const env = { LEAD_SCORING_PROVIDER: 'gemini', LEAD_SCORING_MODEL: 'gemini-2.5-flash', LEAD_SCORING_API_KEY: 'AIzaSECRETKEY1234567890abcdef' };
    let calls;

    function mockFetch(status, payload) {
      calls = [];
      globalThis.fetch = async (url, init) => {
        calls.push({ url, init, body: JSON.parse(init.body) });
        return { ok: status >= 200 && status < 300, status, json: async () => payload };
      };
    }

    afterEach(() => { globalThis.fetch = originalFetch; });

    it('nutzt generateContent mit JSON-Schema und ausgeschaltetem Denken', async () => {
      mockFetch(200, { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '```json\n' + JSON.stringify(okBody) + '\n```' }] } }] });
      const result = await runCourseAssist({ mode: 'prefill', text: 'Töpferkurs an vier Abenden' }, { env });
      expect(result.status).toBe('ok');
      expect(calls[0].url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
      expect(calls[0].init.headers['x-goog-api-key']).toBe(env.LEAD_SCORING_API_KEY);
      const config = calls[0].body.generationConfig;
      expect(config.responseMimeType).toBe('application/json');
      expect(config.thinkingConfig).toEqual({ thinkingBudget: 0 });
      expect(config.responseSchema.type).toBe('OBJECT');
      expect(config.responseSchema.properties.kursart.enum).toContain('workshop_event');
      expect(config.responseSchema).not.toHaveProperty('additionalProperties');
    });

    it('überspringt «Denk»-Teile in der Antwort', async () => {
      mockFetch(200, { candidates: [{ finishReason: 'STOP', content: { parts: [{ thought: true, text: 'Ich überlege …' }, { text: JSON.stringify(okBody) }] } }] });
      expect((await runCourseAssist({ mode: 'prefill', text: 'Töpferkurs an vier Abenden' }, { env })).status).toBe('ok');
    });

    it('meldet HTTP-Status und Google-Grund, aber nie den Schlüssel', async () => {
      mockFetch(400, { error: { status: 'INVALID_ARGUMENT', message: `API key not valid: ${env.LEAD_SCORING_API_KEY}` } });
      const result = await runCourseAssist({ mode: 'prefill', text: 'Töpferkurs an vier Abenden' }, { env });
      expect(result).toMatchObject({ status: 'failed', code: 'gemini_http_error', detail: { httpStatus: 400, model: 'gemini-2.5-flash' } });
      expect(result.detail.reason).toMatch(/INVALID_ARGUMENT API key not valid/);
      expect(JSON.stringify(result)).not.toContain('SECRETKEY');
    });

    it('erkennt abgeschnittene Antworten', async () => {
      mockFetch(200, { candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{"title": "Töp' }] } }] });
      const result = await runCourseAssist({ mode: 'prefill', text: 'Töpferkurs an vier Abenden' }, { env });
      expect(result).toMatchObject({ status: 'failed', code: 'gemini_truncated', detail: { finishReason: 'MAX_TOKENS' } });
    });

    it('andere Modelle bekommen keine Denk-Einstellung', async () => {
      mockFetch(200, { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(okBody) }] } }] });
      await runCourseAssist({ mode: 'prefill', text: 'Töpferkurs an vier Abenden' }, { env: { ...env, LEAD_SCORING_MODEL: 'gemini-2.5-pro' } });
      expect(calls[0].body.generationConfig).not.toHaveProperty('thinkingConfig');
    });

    it('Gemini 3.x (z. B. gemini-3.5-flash-lite, per COURSE_ASSIST_MODEL) denkt nur wenig', async () => {
      mockFetch(200, { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(okBody) }] } }] });
      const result = await runCourseAssist({ mode: 'prefill', text: 'Töpferkurs an vier Abenden' }, { env: { ...env, COURSE_ASSIST_MODEL: 'gemini-3.5-flash-lite' } });
      expect(result.status).toBe('ok');
      expect(calls[0].url).toContain('/models/gemini-3.5-flash-lite:generateContent');
      expect(calls[0].body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'low' });
    });

    it('kennt ein Modell die Denk-Einstellung nicht, wird einmal ohne sie wiederholt', async () => {
      calls = [];
      globalThis.fetch = async (url, init) => {
        calls.push({ url, body: JSON.parse(init.body) });
        if (calls.length === 1) {
          return { ok: false, status: 400, json: async () => ({ error: { status: 'INVALID_ARGUMENT', message: 'Thinking level is not supported for this model.' } }) };
        }
        return { ok: true, status: 200, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(okBody) }] } }] }) };
      };
      const result = await runCourseAssist({ mode: 'prefill', text: 'Töpferkurs an vier Abenden' }, { env: { ...env, LEAD_SCORING_MODEL: 'gemini-3.5-flash-lite' } });
      expect(result.status).toBe('ok');
      expect(calls).toHaveLength(2);
      expect(calls[1].body.generationConfig).not.toHaveProperty('thinkingConfig');
    });

    it('meldet ein abgeschaltetes Modell mit 404 und Google-Hinweis', async () => {
      mockFetch(404, { error: { status: 'NOT_FOUND', message: 'This model models/gemini-2.5-flash is no longer available to new users.' } });
      const result = await runCourseAssist({ mode: 'prefill', text: 'Töpferkurs an vier Abenden' }, { env });
      expect(result).toMatchObject({ status: 'failed', code: 'gemini_http_error', detail: { httpStatus: 404 } });
      expect(result.detail.reason).toMatch(/no longer available/);
      expect(calls).toHaveLength(1);
    });
  });

  it('describe-Modus nennt Titel und Stichworte', () => {
    const { user } = buildCourseAssistPrompt({ mode: 'describe', title: 'Excel für Profis', description: 'Pivot, SVERWEIS' });
    expect(user).toMatch(/Kurstitel: Excel für Profis/);
    expect(user).toMatch(/Pivot, SVERWEIS/);
  });

  it('begrenzt Aufrufe pro Anbieter', () => {
    for (let i = 0; i < 20; i += 1) expect(isCourseAssistRateLimited('u1', 1000 + i)).toBe(false);
    expect(isCourseAssistRateLimited('u1', 2000)).toBe(true);
    expect(isCourseAssistRateLimited('u2', 2000)).toBe(false);
    expect(isCourseAssistRateLimited('u1', 1000 + 11 * 60 * 1000)).toBe(false);
  });
});

describe('Suchbegriffe ohne KI (Fallback)', () => {
  it('nimmt Kategorie, Titelwörter und Substantive aus der Beschreibung, 5–8 Begriffe', () => {
    const keywords = generateFallbackKeywords({
      title: 'Töpferkurs für Einsteiger in Winterthur',
      description: 'Du lernst an der Töpferscheibe Schalen und Tassen zu drehen. Glasur inklusive.',
      categoryLabels: ['Töpfern', '', 'Kunst & Kreativität'],
    });
    const terms = keywords.split(', ');
    expect(terms.slice(0, 3)).toEqual(['Töpfern', 'Kunst', 'Kreativität']);
    expect(terms).toContain('Töpferkurs');
    expect(terms).toContain('Einsteiger');
    expect(terms).not.toContain('für');
    expect(terms.length).toBeGreaterThanOrEqual(5);
    expect(terms.length).toBeLessThanOrEqual(8);
    expect(keywords.length).toBeLessThanOrEqual(250);
  });

  it('leere Eingaben ergeben einen leeren Text statt eines Fehlers', () => {
    expect(generateFallbackKeywords({})).toBe('');
  });

  it('kürzt Listen ohne die Zeichengrenze zu sprengen', () => {
    expect(trimKeywordList(['aaaa', 'bbbb', 'cccc'], 10)).toBe('aaaa, bbbb');
  });
});

describe('Kategorie-Schnellsuche', () => {
  const entries = [
    { type: 'privat', typeLabel: 'Privat & Hobby', area: 'musik', areaLabel: 'Musik', specialty: 'Klavier/Tasten', focus: '' },
    { type: 'privat', typeLabel: 'Privat & Hobby', area: 'kunst', areaLabel: 'Kunst & Kreativität', specialty: 'Töpfern & Keramik', focus: '' },
    { type: 'privat', typeLabel: 'Privat & Hobby', area: 'kunst', areaLabel: 'Kunst & Kreativität', specialty: 'Töpfern & Keramik', focus: 'Drehscheibe' },
    { type: 'professionell', typeLabel: 'Beruf & Karriere', area: 'office', areaLabel: 'Office & IT', specialty: 'Microsoft Office', focus: 'Excel' },
  ];

  it('findet Spezialgebiete unabhängig von Umlauten und Grossschreibung', () => {
    expect(searchCategoryEntries(entries, 'toepfern')[0].specialty).toBe('Töpfern & Keramik');
    expect(searchCategoryEntries(entries, 'KLAVIER')[0].specialty).toBe('Klavier/Tasten');
  });

  it('findet auch über den Fokus (Excel)', () => {
    const [hit] = searchCategoryEntries(entries, 'Excel');
    expect(hit).toMatchObject({ specialty: 'Microsoft Office', focus: 'Excel' });
  });

  it('Spezialgebiet ohne Fokus kommt vor der Fokus-Zeile', () => {
    const hits = searchCategoryEntries(entries, 'Töpfern');
    expect(hits[0].focus).toBe('');
    expect(hits[1].focus).toBe('Drehscheibe');
  });

  it('ignoriert zu kurze Eingaben', () => {
    expect(searchCategoryEntries(entries, 'k')).toEqual([]);
  });
});
