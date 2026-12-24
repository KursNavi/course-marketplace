/**
 * Kurs-in-a-Box: Gebühren-Rechner, Schalter, Validierung, AGB Teil A/B,
 * Paketübersicht und KI-Assistent (Server-Logik).
 */
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import {
  BOX_FEES,
  BOX_LOCATION_MODES,
  buildBoxCourseRow,
  calculateBoxPricing,
  clampSuggestedPrice,
  defaultConfirmDeadline,
  findProtectedTerm,
  formatChf,
  getOfferPath,
  isKursInABoxEnabled,
  slugifyTitle,
  validateBoxCourse,
  validateTutorProfile,
} from '../src/lib/kursInABox';
import { buildAgbWithKursInABox } from '../src/lib/legalTextKursInABox';
import { LEGAL_CONTENT } from '../src/lib/legalText';
import BoxPriceCalculator from '../src/components/BoxPriceCalculator';
import PlanCardGrid from '../src/components/PlanCardGrid';
import {
  isKursInABoxServerEnabled,
  parseBoxAssistResult,
  runBoxCourseAssist,
  stripProtectedTitles,
  validateBoxAssistInput,
} from '../api/_lib/box-course-assist.js';

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe('Gebühren-Rechner', () => {
  it('rechnet das Beispiel CHF 200 exakt wie vorgegeben', () => {
    const p = calculateBoxPricing(200);
    expect(p.marketplace.buyerPays).toBe(214);
    expect(p.marketplace.tutorReceives).toBe(184);
    expect(p.ownLink.buyerPays).toBe(200);
    expect(p.ownLink.tutorReceives).toBe(192);
  });

  it('rundet den Marktplatz-Endpreis wie die Datenbank auf ganze Franken', () => {
    // ROUND(190 * 1.07) = ROUND(203.3) = 203; ROUND(250 * 1.07) = ROUND(267.5) = 268
    expect(calculateBoxPricing(190).marketplace.buyerPays).toBe(203);
    expect(calculateBoxPricing(250).marketplace.buyerPays).toBe(268);
  });

  it('verwendet die vereinbarten Sätze 7 % / 8 % / 4 %', () => {
    expect(BOX_FEES).toEqual({ buyerServiceFeePct: 7, tutorFeePct: 8, byosFeePct: 4 });
  });

  it('liefert bei leerem oder ungültigem Preis nichts', () => {
    expect(calculateBoxPricing('')).toBeNull();
    expect(calculateBoxPricing(null)).toBeNull();
    expect(calculateBoxPricing('abc')).toBeNull();
    expect(calculateBoxPricing(-5)).toBeNull();
  });

  it('formatiert Franken mit und ohne Rappen', () => {
    expect(formatChf(214)).toBe('CHF 214');
    expect(formatChf(192.5)).toBe('CHF 192.50');
  });

  it('zeigt im Live-Rechner beide Wege', () => {
    render(<BoxPriceCalculator price={200} />);
    expect(screen.getByTestId('calc-marketplace-buyer').textContent).toBe('CHF 214');
    expect(screen.getByTestId('calc-marketplace-tutor').textContent).toBe('CHF 184');
    expect(screen.getByTestId('calc-ownlink-buyer').textContent).toBe('CHF 200');
    expect(screen.getByTestId('calc-ownlink-tutor').textContent).toBe('CHF 192');
  });

  it('begrenzt den KI-Preisvorschlag auf den Richtwert für Dauer × Termine (Standard: Halbtag CHF 160–250)', () => {
    expect(clampSuggestedPrice(120)).toBe(160);
    expect(clampSuggestedPrice(999)).toBe(250);
    expect(clampSuggestedPrice(224)).toBe(220);
    expect(clampSuggestedPrice('x')).toBe(210);
    // 1 Std.: Kurz-Workshop CHF 60–130 (nicht mehr pauschal 190–250)
    expect(clampSuggestedPrice(220, { duration_minutes: 60, session_count: 1 })).toBe(130);
    // 8 Termine à 2 Std. = 16 Std.: CHF 720–1120
    expect(clampSuggestedPrice(220, { duration_minutes: 120, session_count: 8 })).toBe(720);
    expect(clampSuggestedPrice(900, { duration_minutes: 120, session_count: 8 })).toBe(900);
  });
});

describe('Schalter', () => {
  it('ist nur beim exakten Wert "true" an', () => {
    expect(isKursInABoxEnabled({})).toBe(false);
    expect(isKursInABoxEnabled({ VITE_ENABLE_KURS_IN_A_BOX: 'false' })).toBe(false);
    expect(isKursInABoxEnabled({ VITE_ENABLE_KURS_IN_A_BOX: '1' })).toBe(false);
    expect(isKursInABoxEnabled({ VITE_ENABLE_KURS_IN_A_BOX: 'true' })).toBe(true);
    expect(isKursInABoxServerEnabled({})).toBe(false);
    expect(isKursInABoxServerEnabled({ ENABLE_KURS_IN_A_BOX: 'true' })).toBe(true);
  });

  it('«Kurs anbieten» bleibt ohne Schalter auf /teacher-hub', () => {
    expect(getOfferPath(false)).toBe('/teacher-hub');
    expect(getOfferPath(true)).toBe('/kurs-anbieten');
  });
});

describe('Validierung', () => {
  const now = new Date('2027-01-01T10:00:00Z');
  const validCourse = {
    title: 'ChatGPT im Büroalltag',
    topic_area: 'ki_praxis',
    start_at: '2027-02-01T18:00',
    duration_minutes: 180,
    tutor_price_chf: 200,
    min_participants: 4,
    max_participants: 10,
    location_mode: 'online',
  };

  it('akzeptiert einen vollständigen Kurs', () => {
    expect(validateBoxCourse(validCourse, now)).toEqual({});
  });

  it('verlangt mindestens 8 Tage Vorlauf und Max ≥ Min', () => {
    const errors = validateBoxCourse({ ...validCourse, start_at: '2027-01-03T18:00', max_participants: 2 }, now);
    expect(errors.start_at).toBeTruthy();
    expect(errors.max_participants).toBeTruthy();
  });

  it('blockiert geschützte Titel, lässt aber normale Wörter wie «das» zu', () => {
    expect(findProtectedTerm('Das ist ein Kurs, das macht Spass')).toBeNull();
    expect(findProtectedTerm('Mit eidg. Diplom')).toBe('eidg.');
    expect(findProtectedTerm('Vorbereitung CAS')).toBe('CAS');
    expect(validateBoxCourse({ ...validCourse, title: 'Excel Zertifikat' }, now).protected_term).toMatch(/Zertifikat/);
  });

  it('setzt die Bestätigungsfrist 7 Tage vor Start', () => {
    const deadline = defaultConfirmDeadline(new Date('2027-02-15T18:00:00Z'));
    expect(deadline.toISOString()).toBe('2027-02-08T18:00:00.000Z');
  });

  it('baut die Datenbankzeile ohne Gebühren (setzt die Datenbank), ohne Untertitel und Ablauf', () => {
    const row = buildBoxCourseRow({ ...validCourse, subtitle: 'alt', agenda: [{ minutes: 30, title: 'alt' }], learning_outcomes: ['Prompts schreiben', ''] }, { tutorId: 't1', slug: 's-1' });
    expect(row.status).toBe('gathering');
    expect(row.subtitle).toBeNull();
    expect(row.agenda_json).toEqual([]);
    expect(row.learning_outcomes).toEqual(['Prompts schreiben']);
    expect(row).not.toHaveProperty('tutor_fee_pct');
    expect(row).not.toHaveProperty('display_price_chf');
    expect(row).not.toHaveProperty('byos_ref_code');
  });

  it('bietet nur «Online» und «Vor Ort (eigener Raum / draussen)» an', () => {
    expect(BOX_LOCATION_MODES.map((m) => m.label)).toEqual(['Online (Zoom, Teams …)', 'Vor Ort (eigener Raum / draussen)']);
    expect(validateBoxCourse({ ...validCourse, location_mode: 'need_room', location_text: 'Luzern' }, now).location_mode).toBeTruthy();
    expect(validateBoxCourse({ ...validCourse, location_mode: 'own_space', location_text: '' }, now).location_text).toBeTruthy();
    expect(validateBoxCourse({ ...validCourse, location_mode: 'own_space', location_text: 'Seepark Luzern' }, now)).toEqual({});
  });

  it('macht saubere Slugs mit Umlauten', () => {
    expect(slugifyTitle('Fotografie für Einsteiger: Grundlagen!')).toBe('fotografie-fuer-einsteiger-grundlagen');
  });

  it('LinkedIn und Lebenslauf sind freiwillig, die Eigenverantwortung nicht', () => {
    const base = { display_name: 'Anna Muster', bio: 'Ehemalige Dozentin mit viel Praxis.', address_line: 'Weg 1', postal_code: '6003', city: 'Luzern' };
    expect(validateTutorProfile(base).linkedin_url).toBeUndefined();
    expect(validateTutorProfile(base).legal_accepted).toBeTruthy();
    expect(validateTutorProfile({ ...base, legal_accepted: true })).toEqual({});
    expect(validateTutorProfile({ ...base, legal_accepted: true, linkedin_url: 'http://evil.example' }).linkedin_url).toBeTruthy();
  });
});

describe('AGB Teil A / Teil B', () => {
  const base = LEGAL_CONTENT.de.agb;
  const agb = buildAgbWithKursInABox(base);
  const allText = agb.sections.map((s) => `${s.heading}\n${s.text}`).join('\n');

  it('gliedert in Teil A und Teil B', () => {
    const parts = agb.sections.filter((s) => s.part).map((s) => s.part);
    expect(parts).toEqual(['A', 'B']);
  });

  it('streicht die Guthaben-Klausel und erstattet auf das ursprüngliche Zahlungsmittel', () => {
    expect(allText).not.toMatch(/Guthaben verfällt nicht/);
    expect(allText).not.toMatch(/Rücküberweisung des Guthabens ist nicht möglich/);
    expect(allText).toMatch(/auf das ursprüngliche Zahlungsmittel zurückerstattet/);
  });

  it('enthält die Kernregeln von Teil B', () => {
    expect(allText).toMatch(/direkte Stellvertreterin/);
    expect(allText).toMatch(/frühestens 30 Tage vor Kursbeginn/);
    expect(allText).toMatch(/2 Tage nach Kursbeginn/);
    expect(allText).toMatch(/7 % Servicegebühr/);
    expect(allText).toMatch(/Vermittlungsgebühr von 8 %/);
    expect(allText).toMatch(/0 % Servicegebühr/);
    expect(allText).toMatch(/Pauschale von 4 %/);
    expect(allText).toMatch(/«Teilnahmebestätigung»/);
    expect(allText).toMatch(/CAS/);
  });

  it('lässt die bisherigen AGB unverändert (ohne Schalter)', () => {
    expect(base.sections.some((s) => /Guthaben verfällt nicht/.test(s.text))).toBe(true);
    expect(base.sections.some((s) => s.part)).toBe(false);
  });
});

describe('Paketübersicht', () => {
  it('zeigt ohne Schalter die bisherigen Online-Buchungs-Gebühren', () => {
    render(<PlanCardGrid />);
    expect(screen.getByText('15% Gebühr bei Online-Buchung')).toBeTruthy();
  });

  it('blendet mit Schalter die alten Prozentsätze aus', () => {
    vi.stubEnv('VITE_ENABLE_KURS_IN_A_BOX', 'true');
    render(<PlanCardGrid />);
    expect(screen.queryByText(/Gebühr bei Online-Buchung/)).toBeNull();
    expect(screen.getByText('290 CHF')).toBeTruthy();
  });
});

describe('KI-Assistent (Server)', () => {
  it('prüft die 3 Angaben', () => {
    expect(validateBoxAssistInput({ topic: 'Excel', audience: '', duration_minutes: 120 }).ok).toBe(false);
    expect(validateBoxAssistInput({ topic: 'Excel', audience: 'KMU', duration_minutes: 10 }).ok).toBe(false);
    expect(validateBoxAssistInput({ topic: 'Excel', audience: 'KMU', duration_minutes: 120 })).toEqual({
      ok: true, input: { topic: 'Excel', audience: 'KMU', duration_minutes: 120, session_count: 1 },
    });
    expect(validateBoxAssistInput({ topic: 'Excel', audience: 'KMU', duration_minutes: 120, session_count: 8 }).input.session_count).toBe(8);
    expect(validateBoxAssistInput({ topic: 'Excel', audience: 'KMU', duration_minutes: 120, session_count: 21 }).ok).toBe(false);
  });

  it('bereinigt die Antwort: Preis begrenzt, geschützte Titel entfernt, «das» bleibt, kein Untertitel/Ablauf', () => {
    const result = parseBoxAssistResult(JSON.stringify({
      title: 'Excel-Zertifikat für KMU',
      subtitle: 'wird ignoriert',
      description: 'Das ist ein Kurs, der das Wichtigste zeigt. Kein CAS.',
      agenda: [{ minutes: 60, title: 'wird ignoriert' }],
      learning_outcomes: ['- Pivot-Tabellen erstellen'],
      topic_area: 'excel_office',
      suggested_price_chf: 400,
    }));
    expect(result.ok).toBe(true);
    expect(result.suggestion.title).not.toMatch(/Zertifikat/);
    expect(result.suggestion.description).toMatch(/^Das ist ein Kurs, der das Wichtigste/);
    expect(result.suggestion.description).not.toMatch(/CAS/);
    expect(result.suggestion).not.toHaveProperty('subtitle');
    expect(result.suggestion).not.toHaveProperty('agenda');
    expect(result.suggestion.learning_outcomes).toEqual(['Pivot-Tabellen erstellen']);
    expect(result.suggestion.suggested_price_chf).toBe(250);
  });

  it('fällt bei unbekanntem Thema auf «sonstiges» zurück', () => {
    const result = parseBoxAssistResult({ title: 'Töpfern', topic_area: 'xyz', suggested_price_chf: 200 });
    expect(result.suggestion.topic_area).toBe('sonstiges');
  });

  it('entfernt eidg. Titel', () => {
    expect(stripProtectedTitles('Vorbereitung eidg. Fachausweis')).toBe('Vorbereitung');
  });

  it('meldet not_configured ohne Schlüssel und nutzt sonst den Adapter', async () => {
    const input = { topic: 'Excel', audience: 'KMU', duration_minutes: 120 };
    expect(await runBoxCourseAssist(input, { env: {} })).toEqual({ status: 'not_configured' });
    const adapter = vi.fn(async () => JSON.stringify({ title: 'Excel schneller nutzen', agenda: [], learning_outcomes: [], topic_area: 'excel_office', suggested_price_chf: 210 }));
    const result = await runBoxCourseAssist(input, { adapter });
    expect(result.status).toBe('ok');
    expect(result.attempts).toBe(1);
    // 2 Std. = Kurz-Workshop: 210 wird auf CHF 130 begrenzt
    expect(result.suggestion.suggested_price_chf).toBe(130);
    expect(adapter.mock.calls[0][0].user).toMatch(/Dauer: 120 Minuten/);
    expect(adapter.mock.calls[0][0].user).toMatch(/Preis-Richtwert \(Kurz-Workshop\): CHF 60–130/);
    expect(adapter.mock.calls[0][0].system).not.toMatch(/agenda|subtitle/);
    expect(Object.keys(adapter.mock.calls[0][0].schema.properties)).toEqual(['title', 'description', 'learning_outcomes', 'topic_area', 'suggested_price_chf']);
  });

  const okJson = JSON.stringify({ title: 'Excel schneller nutzen', description: 'x', learning_outcomes: [], topic_area: 'excel_office', suggested_price_chf: 210 });
  const input = { topic: 'Excel', audience: 'KMU', duration_minutes: 120 };
  const overloaded = () => {
    const err = new Error('gemini_http_error');
    err.code = 'gemini_http_error';
    err.httpStatus = 503;
    err.reason = 'UNAVAILABLE This model is currently experiencing high demand.';
    return err;
  };

  it('versucht es bei Überlastung (503) genau einmal automatisch erneut', async () => {
    const adapter = vi.fn()
      .mockRejectedValueOnce(overloaded())
      .mockResolvedValueOnce(okJson);
    const onRetry = vi.fn();
    const result = await runBoxCourseAssist(input, { adapter, retryDelayMs: 0, onRetry });
    expect(result.status).toBe('ok');
    expect(result.attempts).toBe(2);
    expect(adapter).toHaveBeenCalledTimes(2);
    expect(onRetry.mock.calls[0][0].detail.httpStatus).toBe(503);
  });

  it('versucht es bei unlesbarer Antwort erneut, aber höchstens einmal', async () => {
    const adapter = vi.fn().mockResolvedValue('kein json');
    const result = await runBoxCourseAssist(input, { adapter, retryDelayMs: 0 });
    expect(result.status).toBe('failed');
    expect(result.code).toBe('invalid_json');
    expect(result.attempts).toBe(2);
    expect(adapter).toHaveBeenCalledTimes(2);
  });

  it('versucht es bei Zeitüberschreitung erneut', async () => {
    const adapter = vi.fn()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce(okJson);
    const result = await runBoxCourseAssist(input, { adapter, retryDelayMs: 0, timeoutMs: 20, totalBudgetMs: 1000 });
    expect(result.status).toBe('ok');
    expect(result.attempts).toBe(2);
  });

  it('wiederholt nicht bei dauerhaften Fehlern (z. B. falscher Schlüssel, 400)', async () => {
    const err = new Error('gemini_http_error');
    err.code = 'gemini_http_error';
    err.httpStatus = 400;
    const adapter = vi.fn().mockRejectedValue(err);
    const result = await runBoxCourseAssist(input, { adapter, retryDelayMs: 0 });
    expect(result.status).toBe('failed');
    expect(result.attempts).toBe(1);
    expect(adapter).toHaveBeenCalledTimes(1);
  });

  it('wiederholt nicht, wenn das Zeitbudget nicht mehr reicht', async () => {
    let t = 0;
    const adapter = vi.fn(async () => { t += 22_000; throw overloaded(); });
    const result = await runBoxCourseAssist(input, { adapter, retryDelayMs: 0, now: () => t });
    expect(result.status).toBe('failed');
    expect(result.attempts).toBe(1);
  });
});
