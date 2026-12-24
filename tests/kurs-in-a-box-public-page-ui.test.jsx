/**
 * Kurs-in-a-Box Sprint 2: Darstellung der Kursseite /k/<slug>, Werbe-Paket im
 * Dashboard und Admin-Freigabe.
 */
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { toPublicBoxCourse } from '../src/lib/boxCoursePublic.js';

const db = vi.hoisted(() => ({ tutor: null, courses: [], tutors: [], updates: [], refCodes: [], rpcError: null }));

vi.mock('../src/lib/supabase', () => {
  const query = (table) => {
    const state = {};
    const result = () => {
      if (table === 'tutor_profiles' && state.update) {
        db.updates.push(state.update);
        return { data: { id: 'tp1', ...state.update }, error: null };
      }
      if (table === 'tutor_profiles' && state.list) return { data: db.tutors, error: null };
      if (table === 'tutor_profiles') return { data: db.tutor, error: null };
      if (table === 'box_bookings') return { data: db.bookings || [], error: null };
      return { data: db.courses, error: null };
    };
    const chain = {
      select: () => chain,
      update: (row) => { state.update = row; return chain; },
      eq: () => chain,
      in: () => chain,
      order: () => { state.list = true; return table === 'box_courses' ? Promise.resolve(result()) : chain; },
      limit: () => chain,
      single: () => Promise.resolve(result()),
      maybeSingle: () => Promise.resolve(result()),
      then: (resolve, reject) => Promise.resolve(result()).then(resolve, reject),
    };
    return chain;
  };
  return {
    supabase: {
      from: vi.fn(query),
      rpc: vi.fn(async (name) => (name === 'get_my_box_course_ref_codes'
        ? { data: db.rpcError ? null : db.refCodes, error: db.rpcError }
        : { data: null, error: new Error('unknown rpc') })),
      auth: { getSession: vi.fn(async () => ({ data: { session: { access_token: 't' } } })) },
      storage: { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: 'https://x/cv.pdf' }, error: null }) }) },
    },
  };
});

import BoxCoursePage from '../src/components/BoxCoursePage';
import { getBoxSlugFromPath, resolveBoxRef } from '../src/lib/boxCourseClient';
import BoxCoursesList from '../src/components/BoxCoursesList';
import AdminBoxTutors from '../src/components/admin/AdminBoxTutors';

const COURSE = {
  id: 'c1', tutor_id: 't1', slug: 'excel-abc12', title: 'Excel im Büro', description: 'Pivot-Tabellen im KMU-Alltag.',
  learning_outcomes: ['Pivot-Tabellen erstellen'], location_mode: 'online', location_text: null,
  start_at: '2027-02-06T08:00:00Z', duration_minutes: 180, confirm_deadline: '2027-01-30T08:00:00Z',
  min_participants: 4, max_participants: 8, tutor_price_chf: 200, buyer_service_fee_pct: 7, display_price_chf: 214,
  status: 'gathering',
};
const TUTOR = { id: 't1', display_name: 'Anna Muster', headline: 'Excel-Trainerin', bio: 'Seit 10 Jahren im Controlling.', linkedin_url: 'https://www.linkedin.com/in/anna', verification_status: 'verified' };

function fetchReturning(payload, status = 200) {
  return vi.fn(async () => ({ status, ok: status < 400, json: async () => payload }));
}

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  window.history.replaceState({}, '', '/');
  db.tutor = null;
  db.courses = [];
  db.tutors = [];
  db.updates = [];
  db.refCodes = [];
  db.rpcError = null;
});

describe('Kursseite /k/<slug>', () => {
  it('liest den Slug aus der Adresse', () => {
    expect(getBoxSlugFromPath('/k/excel-abc12')).toBe('excel-abc12');
    expect(getBoxSlugFromPath('/k/excel-abc12/')).toBe('excel-abc12');
    expect(getBoxSlugFromPath('/courses/x')).toBeNull();
  });

  it('merkt sich ?ref= in der Sitzung', () => {
    expect(resolveBoxRef('excel-abc12', '?ref=abc123def456')).toBe('abc123def456');
    expect(window.sessionStorage.getItem('kursnavi.boxRef.excel-abc12')).toBe('abc123def456');
    expect(resolveBoxRef('excel-abc12', '')).toBe('abc123def456');
    expect(resolveBoxRef('anderer-kurs', '')).toBeNull();
  });

  it('zeigt Endpreis, Fortschritt, Versprechen, Kursleitung und Arbeitgeber-Box', async () => {
    const fetchImpl = fetchReturning(toPublicBoxCourse(COURSE, TUTOR, { reservedCount: 2 }));
    render(<BoxCoursePage slug="excel-abc12" fetchImpl={fetchImpl} />);
    await screen.findByTestId('box-course-page');
    expect(fetchImpl).toHaveBeenCalledWith('/api/box-course?slug=excel-abc12');
    expect(screen.getByTestId('box-course-title').textContent).toBe('Excel im Büro');
    expect(screen.getByTestId('box-price').textContent).toBe('CHF 214');
    expect(screen.getByTestId('box-price-note').textContent).toBe('Endpreis inkl. 7 % Servicegebühr');
    expect(screen.getByTestId('box-progress').textContent).toContain('Noch 2 Plätze bis der Kurs sicher stattfindet');
    expect(screen.getByTestId('box-progress').textContent).toContain('2 von 4 reserviert · max. 8 Plätze');
    expect(screen.getByTestId('box-risk-promise').textContent).toContain('CHF 0 Risiko: Du reservierst kostenlos. Bezahlt wird mit TWINT oder Karte erst, sobald genug Teilnehmende dabei sind.');
    expect(screen.getByTestId('box-verified-badge').textContent).toContain('Geprüfter Praktiker');
    expect(screen.getByTestId('box-linkedin').getAttribute('href')).toBe('https://www.linkedin.com/in/anna');
    expect(screen.getByTestId('box-employer-box').textContent).toContain('Spesenquittung als PDF');
    expect(document.body.textContent).toContain('Online');
    expect(document.title).toBe('Excel im Büro – Live-Praxiskurs | KursNavi');
  });

  it('mit gültigem persönlichem Link: Direktpreis und Reservierung als byos markiert', async () => {
    window.history.replaceState({}, '', '/k/excel-abc12?ref=abc123def456');
    const fetchImpl = fetchReturning(toPublicBoxCourse(COURSE, TUTOR, { reservedCount: 5, viaRef: true }));
    render(<BoxCoursePage slug="excel-abc12" fetchImpl={fetchImpl} />);
    await screen.findByTestId('box-course-page');
    expect(fetchImpl).toHaveBeenCalledWith('/api/box-course?slug=excel-abc12&ref=abc123def456');
    expect(screen.getByTestId('box-price').textContent).toBe('CHF 200');
    expect(screen.getByTestId('box-price-note').textContent).toBe('0 % Servicegebühr über persönlichen Empfehlungslink');
    // Mindestzahl erreicht, Kurs aber noch «Sammelt Teilnehmende» → noch nicht «gesichert»
    expect(screen.getByTestId('box-progress').textContent).toContain('Mindestzahl erreicht – Bestätigung folgt in Kürze');
    expect(screen.getByTestId('box-progress').textContent).toContain('(5 von 8 reserviert)');
    expect(screen.getByTestId('box-progress').textContent).not.toContain('Durchführung gesichert');
    fireEvent.click(screen.getByTestId('box-reserve-button'));
    expect(screen.getByTestId('box-reservation-form').getAttribute('data-source-ref')).toBe('byos');
  });

  it('Reservierung geht an /api/box/reserve — ohne Preis, nur mit Daten und Code', async () => {
    const coursePayload = toPublicBoxCourse(COURSE, TUTOR, {});
    const fetchImpl = vi.fn(async (url) => (String(url).startsWith('/api/box/reserve')
      ? { status: 201, ok: true, json: async () => ({ ok: true, status: 'reserved', pay_url: null, message: 'Dein Platz ist kostenlos reserviert.' }) }
      : { status: 200, ok: true, json: async () => coursePayload }));
    render(<BoxCoursePage slug="excel-abc12" fetchImpl={fetchImpl} />);
    await screen.findByTestId('box-course-page');
    fireEvent.click(screen.getByTestId('box-reserve-button'));
    expect(screen.getByTestId('box-reservation-form').getAttribute('data-source-ref')).toBe('marketplace');
    fireEvent.change(screen.getByLabelText('Vor- und Nachname'), { target: { value: 'Lea Test' } });
    fireEvent.change(screen.getByLabelText('E-Mail'), { target: { value: 'lea@example.ch' } });
    fireEvent.click(screen.getByText('Kostenlos reservieren'));
    expect(await screen.findByTestId('box-reservation-success')).toHaveTextContent('Dein Platz ist kostenlos reserviert.');
    const [url, init] = fetchImpl.mock.calls.find(([u]) => u === '/api/box/reserve');
    expect(url).toBe('/api/box/reserve');
    const sent = JSON.parse(init.body);
    expect(sent).toMatchObject({ slug: 'excel-abc12', name: 'Lea Test', email: 'lea@example.ch' });
    for (const key of ['price', 'source_ref', 'applied_total_chf', 'amount']) expect(sent).not.toHaveProperty(key);
  });

  it('unbekannter Kurs: freundliche Meldung', async () => {
    render(<BoxCoursePage slug="gibts-nicht" fetchImpl={fetchReturning({ error: 'not_found' }, 404)} />);
    expect(await screen.findByTestId('box-course-not-found')).toBeTruthy();
  });
});

describe('Dashboard: Werbe-Paket pro Kurs', () => {
  it('zeigt Direktlink /k/<slug> und klappt das Werbe-Paket auf (Code über RPC)', async () => {
    db.tutor = { id: 'tp1' };
    db.courses = [COURSE];
    db.refCodes = [{ course_id: 'c1', byos_ref_code: 'abc123def456' }];
    render(<BoxCoursesList userId="u1" />);
    const link = await screen.findByTestId('box-course-link-excel-abc12');
    expect(link.getAttribute('href')).toBe('/k/excel-abc12');
    fireEvent.click(screen.getByTestId('box-share-toggle-excel-abc12'));
    const kit = screen.getByTestId('box-share-kit');
    await screen.findByTestId('box-share-link');
    expect(kit.textContent).toContain('Teile deinen Kurs & spare deinen Kontakten die Servicegebühr (nur 4 % Pauschale für dich)');
    expect(screen.getByTestId('box-share-link').value).toMatch(/\/k\/excel-abc12\?ref=abc123def456$/);
    expect(screen.getByTestId('box-share-linkedin').value).toContain('0 % Plattform-Servicegebühr über meinen Link');
    expect(screen.getByTestId('box-share-whatsapp').value).toContain('Excel im Büro');
    expect(screen.getByTestId('box-share-flyer-A4')).toBeTruthy();
    expect(screen.getByTestId('box-share-flyer-A5')).toBeTruthy();
  });

  it('ohne Code (RPC-Fehler) keine falschen 0-%-Texte, Flyer bleibt', async () => {
    db.tutor = { id: 'tp1' };
    db.courses = [COURSE];
    db.rpcError = { code: 'PGRST202', message: 'not found' };
    render(<BoxCoursesList userId="u1" />);
    fireEvent.click(await screen.findByTestId('box-share-toggle-excel-abc12'));
    expect(await screen.findByTestId('box-share-error')).toBeTruthy();
    expect(screen.queryByTestId('box-share-link')).toBeNull();
    expect(screen.queryByTestId('box-share-linkedin')).toBeNull();
    expect(screen.getByTestId('box-share-flyer-A4')).toBeTruthy();
  });

  it('Code eines fremden Kurses wird nicht verwendet', async () => {
    db.tutor = { id: 'tp1' };
    db.courses = [COURSE];
    db.refCodes = [{ course_id: 'anderer-kurs', byos_ref_code: 'fremd1234567' }];
    render(<BoxCoursesList userId="u1" />);
    fireEvent.click(await screen.findByTestId('box-share-toggle-excel-abc12'));
    expect(await screen.findByTestId('box-share-error')).toBeTruthy();
    expect(document.body.textContent).not.toContain('fremd1234567');
  });
});

describe('Admin: Kurs-in-a-Box Tutoren', () => {
  it('setzt mit 1 Klick auf verified', async () => {
    db.tutors = [{ id: 'tp1', display_name: 'Anna Muster', linkedin_url: 'https://www.linkedin.com/in/anna', cv_file_path: 'u1/lebenslauf.pdf', verification_status: 'pending', created_at: '2026-12-20T10:00:00Z' }];
    const notify = vi.fn();
    render(<AdminBoxTutors showNotification={notify} />);
    const verify = await screen.findByTestId('admin-box-verify-tp1');
    expect(screen.getByText('Lebenslauf öffnen')).toBeTruthy();
    expect(screen.getByText('LinkedIn öffnen')).toBeTruthy();
    fireEvent.click(verify);
    await waitFor(() => expect(db.updates).toEqual([{ verification_status: 'verified' }]));
    await waitFor(() => expect(notify).toHaveBeenCalledWith('Anna Muster ist jetzt «Geprüfter Praktiker».'));
    // Aus der Ansicht «Zu prüfen» verschwunden
    expect(screen.queryByTestId('admin-box-tutor-tp1')).toBeNull();
  });
});
