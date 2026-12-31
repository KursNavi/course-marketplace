/**
 * Kurs-in-a-Box im Anbieter-Dashboard:
 *  - «Meine Kurse»: Karten mit Reservierungsstand, «Link kopieren & teilen»,
 *    «Kursseite öffnen», «Bearbeiten» (BoxCoursesList)
 *  - Profil-Tab: Kursleitungs-Profil (Foto, Rolle, «Über mich») vorausgefüllt
 *    und speicherbar (BoxTutorProfileSection)
 *  - ohne Kursleitungs-Profil (klassische Anbieter): nichts wird angezeigt
 */
import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';

const db = vi.hoisted(() => ({ tutor: null, courses: [], bookings: [], refCodes: [], updates: [], updateError: null }));

vi.mock('../src/lib/supabase', () => {
  const query = (table) => {
    const state = {};
    const result = () => {
      if (table === 'tutor_profiles' && state.update) {
        db.updates.push(state.update);
        return { data: null, error: db.updateError };
      }
      if (table === 'tutor_profiles') return { data: db.tutor, error: null };
      if (table === 'box_bookings') return { data: db.bookings, error: null };
      return { data: db.courses, error: null };
    };
    const chain = {
      select: () => chain,
      update: (row) => { state.update = row; return chain; },
      eq: () => chain,
      in: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: () => Promise.resolve(result()),
      then: (resolve, reject) => Promise.resolve(result()).then(resolve, reject),
    };
    return chain;
  };
  return {
    supabase: {
      from: vi.fn(query),
      rpc: vi.fn(async (name) => (name === 'get_my_box_course_ref_codes'
        ? { data: db.refCodes, error: null }
        : { data: null, error: null })),
      auth: { getSession: vi.fn(async () => ({ data: { session: { access_token: 'tok' } } })) },
    },
  };
});

import BoxCoursesList from '../src/components/BoxCoursesList';
import BoxTutorProfileSection from '../src/components/BoxTutorProfileSection';
import { formatActiveBoxCourses, useMyBoxCourseCount } from '../src/lib/useMyBoxCourseCount';

const COURSE = {
  id: 'c1', tutor_id: 't1', slug: 'vorsorge-abc12', title: 'Vorsorge verstehen', description: 'Säule 3a einfach erklärt.',
  learning_outcomes: [], location_mode: 'online', location_text: null,
  start_at: '2027-02-06T17:00:00Z', duration_minutes: 120, session_count: 1,
  min_participants: 4, max_participants: 10, tutor_price_chf: 80, display_price_chf: 86,
  status: 'gathering',
};

let clipboard;
beforeEach(() => {
  clipboard = vi.fn(async () => {});
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: clipboard }, configurable: true });
});

afterEach(() => {
  cleanup();
  db.tutor = null;
  db.courses = [];
  db.bookings = [];
  db.refCodes = [];
  db.updates = [];
  db.updateError = null;
});

describe('«Meine Kurse»: Kurs-in-a-Box-Karten', () => {
  it('zeigt Titel, Startdatum, Preis, «X von Y Plätzen reserviert» und Status', async () => {
    db.tutor = { id: 't1', stripe_connect_account_id: 'acct_1', stripe_onboarding_complete: true };
    db.courses = [COURSE];
    db.bookings = [
      { course_id: 'c1', status: 'paid' },
      { course_id: 'c1', status: 'reserved' },
      { course_id: 'c1', status: 'payment_sent' },
      { course_id: 'c1', status: 'waitlist' },
      { course_id: 'c1', status: 'cancelled' },
    ];
    const onCount = vi.fn();
    render(<BoxCoursesList userId="u1" onCountChange={onCount} />);
    const card = await screen.findByTestId('box-card-vorsorge-abc12');
    expect(card.textContent).toContain('Vorsorge verstehen');
    expect(card.textContent).toContain('6. Februar 2027');
    expect(screen.getByTestId('box-card-price-vorsorge-abc12').textContent).toContain('CHF 86 pro Person');
    const seats = screen.getByTestId('box-card-seats-vorsorge-abc12').textContent;
    expect(seats).toContain('3 von 10 Plätzen reserviert');
    expect(seats).toContain('mind. 4');
    expect(seats).toContain('1 auf der Warteliste');
    expect(screen.getByTestId('box-course-status-vorsorge-abc12').textContent).toBe('Sammelt Teilnehmende');
    expect(screen.getByTestId('box-participants-toggle-vorsorge-abc12').textContent).toContain('Teilnehmende (3)');
    expect(screen.getByTestId('box-edit-vorsorge-abc12')).toBeTruthy();
    const link = screen.getByTestId('box-course-link-vorsorge-abc12');
    expect(link.textContent).toContain('Kursseite öffnen');
    expect(link.getAttribute('href')).toBe('/k/vorsorge-abc12');
    await waitFor(() => expect(onCount).toHaveBeenCalledWith(1));
  });

  it('«Link kopieren & teilen» kopiert den persönlichen Link mit Empfehlungscode', async () => {
    db.tutor = { id: 't1' };
    db.courses = [COURSE];
    db.refCodes = [{ course_id: 'c1', byos_ref_code: 'abc123def456' }];
    const { supabase } = await import('../src/lib/supabase');
    render(<BoxCoursesList userId="u1" />);
    const button = await screen.findByTestId('box-card-copy-vorsorge-abc12');
    await waitFor(() => expect(supabase.rpc).toHaveBeenCalledWith('get_my_box_course_ref_codes'));
    // Codes kommen asynchron: kurz warten, bis der Zustand gesetzt ist.
    await new Promise((r) => setTimeout(r, 0));
    fireEvent.click(button);
    await waitFor(() => expect(clipboard).toHaveBeenCalled());
    expect(clipboard.mock.calls[0][0]).toMatch(/\/k\/vorsorge-abc12\?ref=abc123def456$/);
    expect(await screen.findByText('Link kopiert – jetzt teilen')).toBeTruthy();
  });

  it('ohne Kursleitungs-Profil (klassischer Anbieter): nichts sichtbar, Anzahl 0', async () => {
    db.tutor = null;
    const onCount = vi.fn();
    const { container } = render(<BoxCoursesList userId="u1" onCountChange={onCount} />);
    await waitFor(() => expect(onCount).toHaveBeenCalledWith(0));
    expect(container.innerHTML).toBe('');
  });
});

describe('Übersicht: Kachel «Live-Kurse»', () => {
  function Probe({ userId, enabled }) {
    const state = useMyBoxCourseCount(userId, enabled);
    return <p data-testid="probe">{state.loaded ? `${state.total}/${state.active}` : 'lädt'}</p>;
  }

  it('zählt aktive Kurse (ohne Archiv)', async () => {
    db.tutor = { id: 't1' };
    db.courses = [
      { id: 'a', status: 'gathering' },
      { id: 'b', status: 'confirmed' },
      { id: 'c', status: 'draft' },
      { id: 'd', status: 'completed' },
      { id: 'e', status: 'cancelled' },
    ];
    render(<Probe userId="u1" enabled />);
    await waitFor(() => expect(screen.getByTestId('probe').textContent).toBe('5/3'));
  });

  it('ohne Kursleitungs-Profil oder ohne Schalter: 0, ohne Abfrage', async () => {
    const { supabase } = await import('../src/lib/supabase');
    supabase.from.mockClear();
    render(<Probe userId="u1" enabled={false} />);
    await waitFor(() => expect(screen.getByTestId('probe').textContent).toBe('0/0'));
    expect(supabase.from).not.toHaveBeenCalled();
    cleanup();
    db.tutor = null;
    render(<Probe userId="u1" enabled />);
    await waitFor(() => expect(screen.getByTestId('probe').textContent).toBe('0/0'));
  });

  it('Kurzinfo: «1 aktiver Kurs» / «3 aktive Kurse»', () => {
    expect(formatActiveBoxCourses(1)).toBe('1 aktiver Kurs');
    expect(formatActiveBoxCourses(3)).toBe('3 aktive Kurse');
  });
});

describe('Profil-Tab: Kursleitungs-Profil', () => {
  const TUTOR = {
    id: 't1',
    display_name: 'Patrick Muster',
    headline: 'Ehem. Bankangestellter',
    bio: 'Ich habe 20 Jahre in der Vorsorgeberatung gearbeitet.',
    photo_url: 'https://example.supabase.co/storage/v1/object/public/course-images/box-tutors/u1/photo.jpg',
  };

  it('ist mit Foto, Rolle und «Über mich» vorausgefüllt und speichert Änderungen', async () => {
    db.tutor = { ...TUTOR };
    db.courses = [{ slug: 'vorsorge-abc12', status: 'gathering' }];
    const onPresence = vi.fn();
    const notify = vi.fn();
    render(<BoxTutorProfileSection userId="u1" onPresence={onPresence} showNotification={notify} />);
    await screen.findByTestId('box-tutor-profile');
    expect(onPresence).toHaveBeenCalledWith(true);
    expect(screen.getByTestId('box-tutor-photo').getAttribute('src')).toBe(TUTOR.photo_url);
    expect(screen.getByLabelText('Rolle / Kurzbeschreibung').value).toBe('Ehem. Bankangestellter');
    expect(screen.getByLabelText('Über mich').value).toBe(TUTOR.bio);
    expect((await screen.findByTestId('box-tutor-course-link')).getAttribute('href')).toBe('/k/vorsorge-abc12');

    const save = screen.getByTestId('box-tutor-save');
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Rolle / Kurzbeschreibung'), { target: { value: '  Ehem. Bankangestellter, Vorsorge-Coach ' } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(notify).toHaveBeenCalledWith('Kursleitungs-Profil gespeichert'));
    expect(db.updates).toEqual([{ headline: 'Ehem. Bankangestellter, Vorsorge-Coach', bio: TUTOR.bio }]);
  });

  it('zu kurze Bio wird nicht gespeichert', async () => {
    db.tutor = { ...TUTOR };
    render(<BoxTutorProfileSection userId="u1" />);
    await screen.findByTestId('box-tutor-profile');
    fireEvent.change(screen.getByLabelText('Über mich'), { target: { value: 'Zu kurz.' } });
    fireEvent.click(screen.getByTestId('box-tutor-save'));
    expect((await screen.findByRole('alert')).textContent).toContain('mind. 20 Zeichen');
    expect(db.updates).toEqual([]);
  });

  it('ohne Kursleitungs-Profil (klassischer Anbieter): nichts sichtbar', async () => {
    db.tutor = null;
    const onPresence = vi.fn();
    const { container } = render(<BoxTutorProfileSection userId="u1" onPresence={onPresence} />);
    await waitFor(() => expect(onPresence).toHaveBeenCalledWith(false));
    expect(container.innerHTML).toBe('');
  });
});
