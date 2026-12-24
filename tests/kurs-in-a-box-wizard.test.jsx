/**
 * Kurs-in-a-Box: Wizard (entschlackter Schritt 3, keine Kursliste) und
 * Kursliste im Dashboard.
 */
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';

const db = vi.hoisted(() => ({
  tutor: null,
  courses: [],
  account: null,
  bookings: [],
  editCourse: null,
  activeCount: 0,
  updates: [],
  inserts: [],
  rpcCalls: [],
  deleteError: null,
}));

vi.mock('../src/lib/supabase', () => {
  const query = (table) => {
    const state = {};
    const result = () => {
      if (table === 'tutor_profiles') return { data: state.insert ? { id: 'tp-new', ...state.insert } : db.tutor, error: null };
      if (table === 'profiles') return { data: db.account, error: null };
      if (table === 'box_bookings') return state.head ? { count: db.activeCount, error: null } : { data: db.bookings, error: null };
      if (state.update) { db.updates.push(state.update); return { data: { id: 'c1' }, error: null }; }
      if (state.single) return { data: db.editCourse, error: null };
      return { data: db.courses, error: null };
    };
    const chain = {
      select: (_cols, opts) => { if (opts?.head) state.head = true; return chain; },
      insert: (row) => { state.insert = row; db.inserts.push({ table, row }); return chain; },
      update: (row) => { state.update = row; return chain; },
      eq: () => chain,
      in: () => chain,
      order: () => Promise.resolve(result()),
      single: () => Promise.resolve(result()),
      maybeSingle: () => { state.single = true; return Promise.resolve(result()); },
      then: (resolve, reject) => Promise.resolve(result()).then(resolve, reject),
    };
    return chain;
  };
  return {
    supabase: {
      from: vi.fn(query),
      rpc: vi.fn(async (name, args) => {
        db.rpcCalls.push({ name, args });
        if (name === 'get_box_course_meeting_link') return { data: 'https://zoom.us/j/42', error: null };
        if (name === 'delete_my_box_course') return db.deleteError ? { data: null, error: db.deleteError } : { data: true, error: null };
        return { data: null, error: null };
      }),
      auth: { getSession: vi.fn(async () => ({ data: { session: { access_token: 't' } } })) },
      storage: { from: () => ({ upload: async () => ({ error: null }), list: async () => ({ data: [] }), getPublicUrl: () => ({ data: { publicUrl: 'https://x/a.jpg' } }) }) },
    },
  };
});

import KursInABoxWizard from '../src/components/KursInABoxWizard';
import BoxCoursesList from '../src/components/BoxCoursesList';

afterEach(() => {
  cleanup();
  Object.assign(db, { tutor: null, courses: [], account: null, bookings: [], editCourse: null, activeCount: 0, updates: [], inserts: [], rpcCalls: [], deleteError: null });
  window.history.pushState({}, '', '/');
});

const tutorRow = {
  id: 'tp1', display_name: 'Anna', headline: null, bio: 'Ehemalige Dozentin mit Praxis.', linkedin_url: 'https://www.linkedin.com/in/anna',
  cv_file_path: null, address_line: 'Weg 1', postal_code: '6003', city: 'Luzern',
  legal_self_responsibility_accepted_at: '2026-12-18T10:00:00Z', verification_status: 'pending',
};
const courseRow = {
  id: 'c1', slug: 'excel-abc12', title: 'Excel im Büro', status: 'gathering', start_at: '2027-02-01T17:00:00Z',
  display_price_chf: 214, tutor_price_chf: 200, min_participants: 4, max_participants: 10,
};

describe('Wizard /kurs-erstellen', () => {
  it('Schritt 1: Strasse, PLZ und Ort sind Pflicht (für die Quittung) und ohne sie geht es nicht weiter', async () => {
    db.tutor = null;
    render(<KursInABoxWizard user={{ id: 'u1', name: 'Anna' }} />);
    await screen.findByTestId('box-step-profile');
    for (const label of [/Strasse und Nr\./, /^PLZ/, /^Ort/]) {
      expect(screen.getByLabelText(label).getAttribute('aria-required')).toBe('true');
    }
    expect(screen.getByTestId('box-address-hint').textContent).toContain('Quittung');
    fireEvent.click(screen.getByRole('button', { name: /Weiter/ }));
    expect(await screen.findByText('Bitte gib deine Adresse für die Quittung an.')).toBeTruthy();
    expect(screen.getByText('Bitte gib eine 4-stellige PLZ ein.')).toBeTruthy();
    expect(screen.getByText('Bitte gib deinen Ort ein.')).toBeTruthy();
    expect(screen.getByTestId('box-step-profile')).toBeTruthy();
  });

  it('zeigt keine Liste bestehender Kurse', async () => {
    db.tutor = tutorRow;
    db.courses = [courseRow];
    render(<KursInABoxWizard user={{ id: 'u1', name: 'Anna' }} />);
    await screen.findByTestId('box-step-idea');
    expect(screen.queryByText('Deine Kurse')).toBeNull();
    expect(screen.queryByText('Excel im Büro')).toBeNull();
  });

  it('Schritt 3 hat Titel, Beschreibung, Lernziele – aber keinen Untertitel und keinen Ablauf; nur 2 Ort-Optionen', async () => {
    db.tutor = tutorRow;
    render(<KursInABoxWizard user={{ id: 'u1', name: 'Anna' }} />);
    await screen.findByTestId('box-step-idea');
    fireEvent.change(screen.getByLabelText(/1\. Thema/), { target: { value: 'Excel für KMU' } });
    fireEvent.click(screen.getByText('Selbst ausfüllen'));
    await screen.findByTestId('box-step-review');
    expect(screen.getByLabelText('Titel')).toBeTruthy();
    expect(screen.getByLabelText('Beschreibung')).toBeTruthy();
    expect(screen.getByLabelText(/Lernziele/)).toBeTruthy();
    expect(screen.queryByLabelText('Untertitel')).toBeNull();
    expect(screen.queryByText('Ablauf')).toBeNull();
    expect(screen.queryByText(/Programmpunkt/)).toBeNull();
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(2);
    expect(screen.getByText('Vor Ort (eigener Raum / draussen)')).toBeTruthy();
    expect(screen.queryByText(/brauche noch einen Raum/)).toBeNull();
  });
});

describe('Dashboard: Kurs-in-a-Box-Kurse', () => {
  it('listet die eigenen Kurse mit Status', async () => {
    db.tutor = { id: 'tp1' };
    db.courses = [courseRow];
    render(<BoxCoursesList userId="u1" />);
    await waitFor(() => expect(screen.getByTestId('dashboard-box-courses')).toBeTruthy());
    expect(screen.getByText('Excel im Büro')).toBeTruthy();
    expect(screen.getByTestId('dashboard-box-courses').textContent).toMatch(/Sammelt Teilnehmende/);
    expect(screen.getByTestId('dashboard-box-courses').textContent).toMatch(/CHF 214/);
  });

  it('zeigt nichts ohne Kursleiter-Profil', async () => {
    render(<BoxCoursesList userId="u1" />);
    await new Promise((r) => setTimeout(r, 10));
    expect(screen.queryByTestId('dashboard-box-courses')).toBeNull();
  });
});

describe('Praxis-Test: Profil, Termine, Preis, Bild', () => {
  it('erstes Profil: übernimmt Name, Bio, Adresse und Foto aus dem KursNavi-Konto', async () => {
    db.account = {
      full_name: 'Anna Muster', bio_text: 'Ehemalige Berufsschullehrerin mit 20 Jahren Praxis.', street: 'Kramgasse 1',
      city: '3011 Bern', logo_url: 'https://x.supabase.co/storage/v1/object/public/course-images/anna.jpg',
    };
    render(<KursInABoxWizard user={{ id: 'u1', name: '' }} />);
    expect(await screen.findByTestId('box-profile-prefilled')).toBeTruthy();
    expect(screen.getByLabelText(/Name \(öffentlich\)/).value).toBe('Anna Muster');
    expect(screen.getByLabelText(/Kurz-Bio/).value).toMatch(/Berufsschullehrerin/);
    expect(screen.getByLabelText(/Strasse und Nr\./).value).toBe('Kramgasse 1');
    expect(screen.getByLabelText(/^PLZ/).value).toBe('3011');
    expect(screen.getByLabelText(/^Ort/).value).toBe('Bern');
    expect(screen.getByTestId('box-photo-prefill')).toBeTruthy();
    // LinkedIn und Lebenslauf sind freiwillig: nur Eigenverantwortung fehlt
    fireEvent.click(screen.getByRole('button', { name: /Weiter/ }));
    expect(await screen.findByText('Bitte bestätige die Eigenverantwortung.')).toBeTruthy();
    expect(screen.queryByText(/LinkedIn-Link angeben oder einen Lebenslauf/)).toBeNull();
    fireEvent.click(screen.getByTestId('box-legal-checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /Weiter/ }));
    await screen.findByTestId('box-step-idea');
    const insert = db.inserts.find((i) => i.table === 'tutor_profiles').row;
    expect(insert).toMatchObject({ display_name: 'Anna Muster', postal_code: '3011', city: 'Bern', linkedin_url: null, cv_file_path: null });
    expect(insert.photo_url).toBe('https://x.supabase.co/storage/v1/object/public/course-images/anna.jpg');
  });

  it('LinkedIn/Lebenslauf: als «optional» beschriftet, mit Vertrauens-Tipp', async () => {
    render(<KursInABoxWizard user={{ id: 'u1', name: 'Anna' }} />);
    await screen.findByTestId('box-step-profile');
    expect(screen.getByLabelText('LinkedIn-Profil (optional)')).toBeTruthy();
    expect(screen.getByText(/Lebenslauf \(optional/)).toBeTruthy();
    expect(screen.getByTestId('box-trust-tip').textContent).toBe('Optional, aber empfohlen: Mit LinkedIn-Link oder Lebenslauf prüfen wir dein Profil für das Abzeichen «Geprüfter Praktiker» – Kurse mit diesem Abzeichen werden deutlich häufiger gebucht.');
  });

  it('vollständiges Profil: startet in Schritt 2, «Dein Profil» bleibt per Klick erreichbar', async () => {
    db.tutor = tutorRow;
    render(<KursInABoxWizard user={{ id: 'u1', name: 'Anna' }} />);
    await screen.findByTestId('box-step-idea');
    fireEvent.click(screen.getByTestId('box-step-link-1'));
    expect(await screen.findByTestId('box-step-profile')).toBeTruthy();
  });

  it('Profil ohne Adresse: bleibt in Schritt 1', async () => {
    db.tutor = { ...tutorRow, address_line: null, postal_code: null, city: null };
    render(<KursInABoxWizard user={{ id: 'u1', name: 'Anna' }} />);
    expect(await screen.findByTestId('box-step-profile')).toBeTruthy();
  });

  it('Anzahl Termine > 1 zeigt «Rhythmus», Preis-Richtwert passt sich der Gesamtdauer an, Kursbild-Auswahl ist da', async () => {
    db.tutor = tutorRow;
    render(<KursInABoxWizard user={{ id: 'u1', name: 'Anna' }} />);
    await screen.findByTestId('box-step-idea');
    expect(screen.queryByLabelText('Rhythmus / weitere Termine')).toBeNull();
    fireEvent.change(screen.getByLabelText(/3a\. Dauer/), { target: { value: '120' } });
    fireEvent.change(screen.getByLabelText('Anzahl Termine'), { target: { value: '8' } });
    expect(screen.getByLabelText('Rhythmus / weitere Termine')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/1\. Thema/), { target: { value: 'Italienisch' } });
    fireEvent.click(screen.getByText('Selbst ausfüllen'));
    await screen.findByTestId('box-step-review');
    expect(screen.getByTestId('box-price-guide').textContent).toBe('Faire Schweizer Richtwerte (Kursreihe / Mehrtägig, 16 Std. gesamt): ca. CHF 720–1120 für alle Termine zusammen.');
    fireEvent.change(screen.getByLabelText('Anzahl Termine'), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('Dauer'), { target: { value: '60' } });
    expect(screen.getByTestId('box-price-guide').textContent).toBe('Faire Schweizer Richtwerte (Kurz-Workshop, 1 Std. gesamt): ca. CHF 60–130.');
    expect(screen.queryByText(/190–250/)).toBeNull();
    expect(screen.getByText('Bild hochladen')).toBeTruthy();
    expect(screen.getByText('Aus Bibliothek wählen')).toBeTruthy();
    // Rhythmus fehlt → kein Veröffentlichen
    fireEvent.change(screen.getByLabelText('Anzahl Termine'), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('Titel'), { target: { value: 'Italienisch für Einsteiger' } });
    fireEvent.click(screen.getByTestId('box-publish'));
    expect(await screen.findByText(/Bitte beschreibe kurz den Rhythmus/)).toBeTruthy();
    expect(db.inserts.find((i) => i.table === 'box_courses')).toBeUndefined();
  });
});

describe('Praxis-Test: Bearbeiten', () => {
  const editRow = {
    id: '11111111-2222-4333-8444-555555555555', slug: 'excel-abc12', title: 'Excel im Büro', status: 'gathering', description: 'Alt',
    learning_outcomes: ['Pivot'], topic_area: 'excel_office', location_mode: 'online', location_text: null, canton: null,
    start_at: '2027-03-01T17:00:00Z', duration_minutes: 180, session_count: 1, schedule_note: null,
    min_participants: 4, max_participants: 10, tutor_price_chf: 200, image_url: null,
  };

  it('mit Reservationen: Preis, Datum, Dauer, Termine gesperrt (mit Hinweis), Titel änderbar, nur erlaubte Felder gespeichert', async () => {
    db.tutor = tutorRow;
    db.editCourse = editRow;
    db.activeCount = 2;
    window.history.pushState({}, '', `/kurs-erstellen?edit=${editRow.id}`);
    render(<KursInABoxWizard user={{ id: 'u1', name: 'Anna' }} />);
    await screen.findByTestId('box-step-review');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Kurs bearbeiten');
    expect(screen.getByTestId('box-edit-locked-hint').textContent).toMatch(/2 Personen/);
    expect(screen.getByTestId('box-price-input').disabled).toBe(true);
    expect(screen.getByLabelText('Datum und Startzeit').disabled).toBe(true);
    expect(screen.getByLabelText('Dauer').disabled).toBe(true);
    expect(screen.getByLabelText('Anzahl Termine').disabled).toBe(true);
    expect(screen.getByLabelText('Titel').disabled).toBe(false);
    expect(screen.getByLabelText(/Meeting-Link/).value).toBe('https://zoom.us/j/42');
    fireEvent.change(screen.getByLabelText('Titel'), { target: { value: 'Excel im Büro – kompakt' } });
    fireEvent.click(screen.getByRole('button', { name: 'Änderungen speichern' }));
    await waitFor(() => expect(db.updates).toHaveLength(1));
    expect(Object.keys(db.updates[0]).sort()).toEqual(['description', 'image_url', 'learning_outcomes', 'meeting_link_hidden', 'title', 'topic_area']);
    expect(db.updates[0].title).toBe('Excel im Büro – kompakt');
  });

  it('ohne Reservationen: alles frei, inkl. Preis', async () => {
    db.tutor = tutorRow;
    db.editCourse = editRow;
    db.activeCount = 0;
    window.history.pushState({}, '', `/kurs-erstellen?edit=${editRow.id}`);
    render(<KursInABoxWizard user={{ id: 'u1', name: 'Anna' }} />);
    await screen.findByTestId('box-step-review');
    expect(screen.queryByTestId('box-edit-locked-hint')).toBeNull();
    expect(screen.getByTestId('box-price-input').disabled).toBe(false);
    fireEvent.change(screen.getByTestId('box-price-input'), { target: { value: '230' } });
    fireEvent.click(screen.getByRole('button', { name: 'Änderungen speichern' }));
    await waitFor(() => expect(db.updates).toHaveLength(1));
    expect(db.updates[0]).toMatchObject({ tutor_price_chf: 230, session_count: 1 });
    expect(db.updates[0]).not.toHaveProperty('slug');
    expect(db.updates[0]).not.toHaveProperty('status');
  });

  it('abgesagter Kurs: kein Bearbeiten', async () => {
    db.tutor = tutorRow;
    db.editCourse = { ...editRow, status: 'cancelled' };
    window.history.pushState({}, '', `/kurs-erstellen?edit=${editRow.id}`);
    render(<KursInABoxWizard user={{ id: 'u1', name: 'Anna' }} />);
    expect((await screen.findByTestId('box-edit-error')).textContent).toMatch(/nicht mehr bearbeitet/);
  });
});

describe('Praxis-Test: Dashboard Bearbeiten / Löschen / Absagen', () => {
  const draft = { ...courseRow, id: 'c-draft', slug: 'entwurf-1', title: 'Entwurf', status: 'draft' };
  const empty = { ...courseRow, id: 'c-empty', slug: 'leer-1', title: 'Noch leer', status: 'gathering' };
  const booked = { ...courseRow, id: 'c-booked', slug: 'gebucht-1', title: 'Gebucht', status: 'gathering' };
  const cancelledPaid = { ...courseRow, id: 'c-refunded', slug: 'erstattet-1', title: 'Erstattet', status: 'cancelled' };
  const cancelledFree = { ...courseRow, id: 'c-cancel-free', slug: 'abgesagt-1', title: 'Abgesagt leer', status: 'cancelled' };

  it('Löschen nur ohne Buchungen; mit Buchungen «Kurs absagen»; Bearbeiten öffnet das Formular', async () => {
    db.tutor = { id: 'tp1' };
    db.courses = [draft, empty, booked, cancelledPaid, cancelledFree];
    db.bookings = [
      { course_id: 'c-booked', status: 'reserved', paid_at: null, refunded_at: null },
      { course_id: 'c-refunded', status: 'refunded', paid_at: '2027-01-01T10:00:00Z', refunded_at: '2027-01-02T10:00:00Z' },
      { course_id: 'c-cancel-free', status: 'cancelled', paid_at: null, refunded_at: null },
    ];
    render(<BoxCoursesList userId="u1" />);
    await screen.findByTestId('dashboard-box-courses');
    expect(screen.getByTestId('box-delete-entwurf-1')).toBeTruthy();
    expect(screen.getByTestId('box-delete-leer-1')).toBeTruthy();
    expect(screen.getByTestId('box-delete-abgesagt-1')).toBeTruthy();
    expect(screen.queryByTestId('box-delete-gebucht-1')).toBeNull();
    expect(screen.queryByTestId('box-delete-erstattet-1')).toBeNull();
    expect(screen.getByTestId('box-cancel-open-gebucht-1').textContent).toMatch(/Kurs absagen/);
    expect(screen.queryByTestId('box-edit-erstattet-1')).toBeNull();

    fireEvent.click(screen.getByTestId('box-cancel-open-gebucht-1'));
    expect(await screen.findByTestId('box-cancel-confirm')).toBeTruthy();

    fireEvent.click(screen.getByTestId('box-edit-gebucht-1'));
    expect(window.location.pathname).toBe('/kurs-erstellen');
    expect(window.location.search).toBe('?edit=c-booked');
  });

  it('Löschen mit Sicherheitsabfrage «Kurs endgültig löschen?», dann weg', async () => {
    db.tutor = { id: 'tp1' };
    db.courses = [empty];
    db.bookings = [];
    render(<BoxCoursesList userId="u1" />);
    fireEvent.click(await screen.findByTestId('box-delete-leer-1'));
    expect(screen.getByTestId('box-delete-confirm').textContent).toMatch(/Kurs endgültig löschen\?/);
    expect(db.rpcCalls.filter((c) => c.name === 'delete_my_box_course')).toHaveLength(0);
    fireEvent.click(screen.getByTestId('box-delete-yes'));
    await waitFor(() => expect(screen.queryByTestId('dashboard-box-courses')).toBeNull());
    expect(db.rpcCalls.find((c) => c.name === 'delete_my_box_course').args).toEqual({ p_course_id: 'c-empty' });
  });

  it('Datenbank lehnt ab (inzwischen gebucht): klare Meldung, Kurs bleibt', async () => {
    db.tutor = { id: 'tp1' };
    db.courses = [empty];
    db.deleteError = { message: 'box_delete_has_bookings' };
    render(<BoxCoursesList userId="u1" />);
    fireEvent.click(await screen.findByTestId('box-delete-leer-1'));
    fireEvent.click(screen.getByTestId('box-delete-yes'));
    expect(await screen.findByText(/inzwischen Buchungen/)).toBeTruthy();
    expect(screen.getByText('Noch leer')).toBeTruthy();
  });
});

describe('Dashboard: Archiv für abgeschlossene & abgesagte Kurse', () => {
  it('aktive Kurse oben, abgesagte und durchgeführte eingeklappt im Archiv', async () => {
    db.tutor = { id: 'tp1' };
    db.courses = [
      { ...courseRow, id: 'a1', slug: 'entwurf-a', title: 'Entwurf A', status: 'draft' },
      { ...courseRow, id: 'a2', slug: 'sammelt-a', title: 'Sammelt A', status: 'gathering' },
      { ...courseRow, id: 'a3', slug: 'findet-a', title: 'Findet A', status: 'confirmed' },
      { ...courseRow, id: 'x1', slug: 'abgesagt-x', title: 'Abgesagt X', status: 'cancelled' },
      { ...courseRow, id: 'x2', slug: 'vorbei-x', title: 'Vorbei X', status: 'completed' },
    ];
    db.bookings = [];
    render(<BoxCoursesList userId="u1" />);
    const active = await screen.findByTestId('box-courses-active');
    expect(active.textContent).toMatch(/Entwurf A/);
    expect(active.textContent).toMatch(/Sammelt A/);
    expect(active.textContent).toMatch(/Findet A/);
    expect(active.textContent).not.toMatch(/Abgesagt X|Vorbei X/);
    const archive = screen.getByTestId('box-courses-archive');
    expect(archive.tagName).toBe('DETAILS');
    expect(archive.open).toBe(false);
    expect(archive.querySelector('summary').textContent).toBe('Archiv (abgeschlossene & abgesagte Kurse) · 2');
    expect(archive.textContent).toMatch(/Abgesagt X/);
    expect(archive.textContent).toMatch(/Vorbei X/);
    // Belege bleiben erreichbar: Teilnehmerliste auch im Archiv
    expect(screen.getByTestId('box-participants-toggle-abgesagt-x')).toBeTruthy();
  });

  it('ohne abgeschlossene Kurse kein Archiv', async () => {
    db.tutor = { id: 'tp1' };
    db.courses = [{ ...courseRow, status: 'gathering' }];
    render(<BoxCoursesList userId="u1" />);
    await screen.findByTestId('box-courses-active');
    expect(screen.queryByTestId('box-courses-archive')).toBeNull();
  });
});
