/**
 * Kurs-in-a-Box: 7 Verbesserungen aus dem Praxis-Test nach dem Live-Gang.
 *  - Kursreihen (Anzahl Termine + Rhythmus) überall gleich angezeigt
 *  - dynamische Preis-Richtwerte nach Gesamtstunden
 *  - Bearbeiten: nach der ersten Reservation nur Inhalt/Bild/Meeting-Link
 *  - Löschen nur ohne Buchungen (Browser-Regel = Datenbank-Regel)
 *  - Profil aus dem bestehenden Konto vorausfüllen
 *  - Migration rein ergänzend, Verzeichnis-Tabellen unberührt, kein «ß»
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  boxCourseEndEstimate,
  boxPriceGuide,
  buildBoxCourseJsonLd,
  buildBoxWhatsAppMessage,
  buildEmployerEmailTemplate,
  formatBoxSchedule,
  formatBoxSessions,
  toBoxCourseCard,
  toPublicBoxCourse,
} from '../src/lib/boxCoursePublic.js';
import {
  BOX_COURSE_PUBLIC_COLUMNS,
  buildBoxCourseRow,
  buildBoxCourseUpdate,
  canDeleteBoxCourse,
  canEditBoxCourse,
  profilePrefillFromAccount,
  validateBoxCourse,
} from '../src/lib/kursInABox.js';
import { buildBoxAssistPrompt, parseBoxAssistResult } from '../api/_lib/box-course-assist.js';
import { buildBoxHeadMeta } from '../api/_lib/box-course-public.js';
import { buildReservationEmail } from '../api/_lib/box-booking-emails.js';

const START = '2027-01-14T17:00:00.000Z'; // Donnerstag, 18:00 Uhr in Zürich
const SINGLE = { start_at: START, duration_minutes: 180, session_count: 1 };
const SERIES = { start_at: START, duration_minutes: 120, session_count: 8, schedule_note: 'Jeden Donnerstag, 18:00–20:00 Uhr' };
const COURSE = {
  id: 'c1', slug: 'excel-abc12', title: 'Excel im Büro', description: 'Pivot und Diagramme.', learning_outcomes: ['Pivot-Tabellen erstellen'],
  topic_area: 'excel_office', location_mode: 'online', min_participants: 4, max_participants: 10,
  tutor_price_chf: 200, buyer_service_fee_pct: 7, display_price_chf: 214, status: 'gathering',
};

describe('Kursreihen: Anzeige', () => {
  it('1 Termin wie bisher, mehrere Termine mit Start, Anzahl, Dauer und Rhythmus', () => {
    expect(formatBoxSchedule(SINGLE)).toBe('14. Januar 2027, 18:00–21:00 Uhr · 3 Std.');
    expect(formatBoxSchedule(SERIES)).toBe('Start: 14. Januar 2027 · 8 Termine à 2 Std. (Jeden Donnerstag, 18:00–20:00 Uhr)');
    expect(formatBoxSessions(SINGLE)).toBe('');
    // Rhythmus wird bei 1 Termin ignoriert, fehlende Anzahl = 1
    expect(formatBoxSchedule({ ...SINGLE, schedule_note: 'egal' })).not.toContain('egal');
    expect(formatBoxSchedule({ start_at: START, duration_minutes: 180 })).toBe(formatBoxSchedule(SINGLE));
  });

  it('Kursseite, Karte und Kopfdaten (Vorschau beim Teilen) kennen die Reihe', () => {
    const data = toPublicBoxCourse({ ...COURSE, ...SERIES }, null);
    expect(data.course).toMatchObject({ session_count: 8, schedule_note: 'Jeden Donnerstag, 18:00–20:00 Uhr' });
    const card = toBoxCourseCard({ ...COURSE, ...SERIES }, null);
    expect(card).toMatchObject({ session_count: 8 });
    const meta = buildBoxHeadMeta(data, { baseUrl: 'https://kursnavi.ch' });
    expect(meta.ogDescription).toContain('Start: Do., 14. Jan. 2027 · 8 Termine à 2 Std.');
    expect(buildBoxHeadMeta(toPublicBoxCourse({ ...COURSE, ...SINGLE }, null), { baseUrl: 'https://kursnavi.ch' }).ogDescription)
      .toContain('Do., 14. Jan. 2027, 18:00–21:00 Uhr');
  });

  it('Mails und Werbe-Texte nennen alle Termine', () => {
    const mail = buildReservationEmail({ booking: { buyer_name: 'Lea Muster', active_count: 1 }, course: { ...COURSE, ...SERIES }, courseUrl: 'https://kursnavi.ch/k/x' });
    expect(mail.html).toContain('Start: 14. Januar 2027 · 8 Termine à 2 Std. (Jeden Donnerstag, 18:00–20:00 Uhr)');
    expect(buildBoxWhatsAppMessage({ ...COURSE, ...SERIES }, 'https://kursnavi.ch/k/x')).toMatch(/Ab Do\., 14\. Jan\. 2027 gebe ich eine Live-Kursreihe/);
    const employer = buildEmployerEmailTemplate({ ...COURSE, ...SERIES }, { priceLabel: 'CHF 214', url: 'u' });
    expect(employer).toContain('Termine: Start: 14. Januar 2027 · 8 Termine');
    expect(employer).not.toContain('Dauer: ');
  });

  it('JSON-LD: Kursreihe ohne falsches Enddatum, Einzeltermin mit Enddatum', () => {
    const series = buildBoxCourseJsonLd(toPublicBoxCourse({ ...COURSE, ...SERIES }, null));
    expect(series.endDate).toBeUndefined();
    const single = buildBoxCourseJsonLd(toPublicBoxCourse({ ...COURSE, ...SINGLE }, null));
    expect(single.endDate).toBe('2027-01-14T20:00:00.000Z');
  });

  it('geschätztes Ende: ein Termin pro Woche', () => {
    expect(boxCourseEndEstimate(SINGLE).toISOString()).toBe('2027-01-14T20:00:00.000Z');
    expect(boxCourseEndEstimate(SERIES).toISOString()).toBe('2027-03-04T19:00:00.000Z');
  });
});

describe('Preis-Richtwerte nach Gesamtstunden', () => {
  const guide = (minutes, sessions = 1) => {
    const g = boxPriceGuide({ duration_minutes: minutes, session_count: sessions });
    return [g.label, g.min, g.max];
  };

  it('Kurz-, Halbtags-, Ganztages-Workshop und Kursreihe', () => {
    expect(guide(60)).toEqual(['Kurz-Workshop', 60, 130]);
    expect(guide(120)).toEqual(['Kurz-Workshop', 60, 130]);
    expect(guide(150)).toEqual(['Halbtags-Workshop', 160, 250]);
    expect(guide(240)).toEqual(['Halbtags-Workshop', 160, 250]);
    expect(guide(270)).toEqual(['Ganztages-Workshop', 290, 450]);
    expect(guide(480)).toEqual(['Ganztages-Workshop', 290, 450]);
    expect(guide(120, 4)).toEqual(['Ganztages-Workshop', 290, 450]);
    // 8 × 2 Std. = 16 Std.: 16 × 45 = 720, 16 × 70 = 1120
    expect(guide(120, 8)).toEqual(['Kursreihe / Mehrtägig', 720, 1120]);
    // 6 × 1.5 Std. = 9 Std.: 405 → 410, 630
    expect(guide(90, 6)).toEqual(['Kursreihe / Mehrtägig', 410, 630]);
  });

  it('KI-Vorschlag: Prompt nennt Reihe und Richtwert, Preis wird darin begrenzt', () => {
    const input = { topic: 'Italienisch', audience: 'Einsteiger', duration_minutes: 120, session_count: 8 };
    const { user } = buildBoxAssistPrompt(input);
    expect(user).toContain('Dauer: 8 Termine à 120 Minuten (insgesamt 16 Stunden)');
    expect(user).toContain('Preis-Richtwert (Kursreihe / Mehrtägig): CHF 720–1120');
    const raw = { title: 'Italienisch für Einsteiger', description: 'x', learning_outcomes: [], topic_area: 'sprachen' };
    expect(parseBoxAssistResult({ ...raw, suggested_price_chf: 220 }, input).suggestion.suggested_price_chf).toBe(720);
    expect(parseBoxAssistResult({ ...raw, suggested_price_chf: 880 }, input).suggestion.suggested_price_chf).toBe(880);
    expect(parseBoxAssistResult({ ...raw, suggested_price_chf: 220 }, { duration_minutes: 60, session_count: 1 }).suggestion.suggested_price_chf).toBe(130);
  });
});

describe('Kursformular: Termine, Bild, Bearbeiten', () => {
  const now = new Date('2026-12-27T10:00:00Z');
  const valid = {
    title: 'Italienisch für Einsteiger', description: '', learning_outcomes: [], topic_area: 'sprachen', location_mode: 'online',
    start_at: '2027-01-14T18:00', duration_minutes: 120, tutor_price_chf: 800, min_participants: 4, max_participants: 10,
    session_count: 8, schedule_note: 'Jeden Donnerstag, 18:00–20:00 Uhr', image_url: 'https://x.supabase.co/storage/v1/object/public/course-images/a.jpg',
  };

  it('Rhythmus ist ab 2 Terminen Pflicht, höchstens 20 Termine', () => {
    expect(validateBoxCourse(valid, now)).toEqual({});
    expect(validateBoxCourse({ ...valid, schedule_note: '' }, now).schedule_note).toBeTruthy();
    expect(validateBoxCourse({ ...valid, session_count: 21 }, now).session_count).toBeTruthy();
    expect(validateBoxCourse({ ...valid, session_count: 1, schedule_note: '' }, now)).toEqual({});
  });

  it('speichert Anzahl Termine, Rhythmus und Kursbild (ohne Bild: Standardbild)', () => {
    const row = buildBoxCourseRow(valid, { tutorId: 't1', slug: 's' });
    expect(row).toMatchObject({ session_count: 8, schedule_note: 'Jeden Donnerstag, 18:00–20:00 Uhr', image_url: valid.image_url });
    const single = buildBoxCourseRow({ ...valid, session_count: 1, image_url: '' }, { tutorId: 't1', slug: 's' });
    expect(single).toMatchObject({ session_count: 1, schedule_note: null, image_url: null });
    expect(BOX_COURSE_PUBLIC_COLUMNS).toMatch(/session_count, schedule_note/);
  });

  it('Bearbeiten ohne Buchungen: alles; mit Buchungen nur Inhalt, Bild und Meeting-Link', () => {
    const course = { ...valid, meeting_link_hidden: 'https://zoom.us/j/1' };
    const free = buildBoxCourseUpdate(course);
    expect(free).toMatchObject({ tutor_price_chf: 800, session_count: 8, duration_minutes: 120 });
    expect(free).not.toHaveProperty('slug');
    expect(free).not.toHaveProperty('status');
    expect(free).not.toHaveProperty('tutor_id');
    const locked = buildBoxCourseUpdate(course, { locked: true });
    expect(Object.keys(locked).sort()).toEqual(['description', 'image_url', 'learning_outcomes', 'meeting_link_hidden', 'title', 'topic_area']);
    expect(buildBoxCourseUpdate({ ...course, location_mode: 'own_space', location_text: 'Bern' }, { locked: true })).not.toHaveProperty('meeting_link_hidden');
    // Gesperrte Felder werden nicht erneut geprüft (Start darf dann näher liegen)
    expect(validateBoxCourse({ ...valid, start_at: '2026-12-29T18:00' }, now, { lockedSchedule: true })).toEqual({});
    expect(validateBoxCourse({ ...valid, start_at: '2026-12-29T18:00' }, now).start_at).toBeTruthy();
  });

  it('Bearbeiten/Löschen nur, wo es passt', () => {
    expect(['draft', 'gathering', 'confirmed'].every((status) => canEditBoxCourse({ status }))).toBe(true);
    expect(canEditBoxCourse({ status: 'cancelled' })).toBe(false);
    expect(canEditBoxCourse({ status: 'completed' })).toBe(false);

    expect(canDeleteBoxCourse({ status: 'draft' }, [])).toBe(true);
    expect(canDeleteBoxCourse({ status: 'gathering' }, [])).toBe(true);
    expect(canDeleteBoxCourse({ status: 'gathering' }, [{ status: 'reserved' }])).toBe(false);
    expect(canDeleteBoxCourse({ status: 'gathering' }, [{ status: 'waitlist' }])).toBe(false);
    expect(canDeleteBoxCourse({ status: 'cancelled' }, [{ status: 'cancelled' }, { status: 'expired' }])).toBe(true);
    expect(canDeleteBoxCourse({ status: 'cancelled' }, [{ status: 'refunded', paid_at: '2027-01-01' }])).toBe(false);
    expect(canDeleteBoxCourse({ status: 'cancelled' }, [{ status: 'cancelled', paid_at: '2027-01-01' }])).toBe(false);
    expect(canDeleteBoxCourse({ status: 'confirmed' }, [])).toBe(false);
    expect(canDeleteBoxCourse({ status: 'completed' }, [])).toBe(false);
    // Buchungsstand unbekannt (Abfrage fehlgeschlagen): lieber kein Löschen
    expect(canDeleteBoxCourse({ status: 'gathering' }, undefined)).toBe(false);
  });
});

describe('Profil aus dem bestehenden Konto', () => {
  it('übernimmt Name, Bio, Strasse, PLZ/Ort, LinkedIn und Foto', () => {
    expect(profilePrefillFromAccount({
      full_name: 'Anna Muster', bio_text: '<p>Ehemalige Dozentin</p>', street: 'Kramgasse 1', city: '3011 Bern',
      social_linkedin: 'https://www.linkedin.com/in/anna', logo_url: 'https://x.supabase.co/storage/v1/object/public/course-images/anna.jpg',
    })).toEqual({
      display_name: 'Anna Muster', bio: 'Ehemalige Dozentin', address_line: 'Kramgasse 1', postal_code: '3011', city: 'Bern',
      linkedin_url: 'https://www.linkedin.com/in/anna', photo_url: 'https://x.supabase.co/storage/v1/object/public/course-images/anna.jpg',
    });
  });

  it('ignoriert ungültige Links und Ort ohne PLZ bleibt Ort', () => {
    const prefill = profilePrefillFromAccount({ full_name: 'B', city: 'Luzern', social_linkedin: 'http://evil.example', logo_url: 'http://x' });
    expect(prefill).toMatchObject({ city: 'Luzern', postal_code: '', linkedin_url: '', photo_url: '' });
    expect(profilePrefillFromAccount(null)).toEqual({});
  });
});

describe('Migration 20261227120000 (Kursreihen + Löschen)', () => {
  const SQL = fs.readFileSync(path.resolve(process.cwd(), 'supabase/migrations/20261227120000_kurs_in_a_box_sessions_delete.sql'), 'utf8');
  const CODE = SQL.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');
  const DOWN = fs.readFileSync(path.resolve(process.cwd(), 'supabase/rollback/20261227120000_kurs_in_a_box_sessions_delete_down.sql'), 'utf8');

  it('fasst nur Kurs-in-a-Box-Tabellen an', () => {
    for (const table of ['courses', 'profiles', 'leads', 'bookings', 'course_events']) {
      expect(CODE).not.toMatch(new RegExp(`(ALTER|DROP|UPDATE|DELETE FROM|TRUNCATE)\\s+(TABLE\\s+)?(public\\.)?${table}\\b`, 'i'));
      expect(CODE).not.toMatch(new RegExp(`\\bON\\s+public\\.${table}\\b`));
    }
    expect(CODE).not.toMatch(/\bDROP\s+(TABLE|COLUMN)\b/i);
    expect(CODE).toMatch(/ADD COLUMN IF NOT EXISTS session_count integer NOT NULL DEFAULT 1\s+CHECK \(session_count BETWEEN 1 AND 20\)/);
  });

  it('sperrt die Anzahl Termine nach der ersten Reservation', () => {
    expect(CODE).toContain('OR NEW.session_count IS DISTINCT FROM OLD.session_count');
    expect(CODE).toContain('NEW.byos_ref_code := OLD.byos_ref_code;');
  });

  it('Löschen: nur eigene Kurse, nur ohne belegte, wartende oder bezahlte Buchungen', () => {
    const fn = CODE.slice(CODE.indexOf('FUNCTION public.delete_my_box_course'));
    expect(fn).toMatch(/SECURITY DEFINER\s+SET search_path = ''/);
    expect(fn).toContain('v_course.tutor_id IS DISTINCT FROM private.my_tutor_id()');
    expect(fn).toContain("v_course.status NOT IN ('draft', 'gathering', 'cancelled')");
    expect(fn).toContain("b.status IN ('reserved', 'payment_sent', 'paid', 'waitlist', 'refunded')");
    expect(fn).toContain('b.paid_at IS NOT NULL');
    expect(CODE).toContain('REVOKE ALL ON FUNCTION public.delete_my_box_course(uuid) FROM PUBLIC, anon;');
    expect(CODE).toContain('GRANT EXECUTE ON FUNCTION public.delete_my_box_course(uuid) TO authenticated;');
  });

  it('Rückweg stellt den Schutz-Trigger ohne session_count wieder her', () => {
    expect(DOWN).toContain('DROP FUNCTION IF EXISTS public.delete_my_box_course(uuid);');
    expect(DOWN).toContain('CREATE OR REPLACE FUNCTION private.protect_box_course_columns()');
    expect(DOWN.slice(DOWN.indexOf('CREATE OR REPLACE'))).not.toContain('NEW.session_count');
  });

  it('enthält kein scharfes S', () => {
    expect(SQL).not.toContain('ß');
    expect(DOWN).not.toContain('ß');
  });
});
