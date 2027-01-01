/**
 * Kurs-in-a-Box im Admin-Impersonate-Modus: Kachel-Zähler, Kurskarten,
 * Teilnehmerliste und Kursleitungs-Profil der angezeigten Person kommen über
 * /api/admin?action=box-data (nicht über die eigene Anmeldung des Admins).
 * Alles Ändernde ist sichtbar, aber gesperrt.
 */
import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../src/lib/supabase', () => ({
  supabase: {
    from: vi.fn(() => { throw new Error('Im Admin-Modus keine direkte Tabellen-Abfrage'); }),
    rpc: vi.fn(async () => { throw new Error('Im Admin-Modus kein get_my_box_course_ref_codes'); }),
    auth: { getSession: vi.fn(async () => ({ data: { session: { access_token: 'admin-tok' } } })) },
  },
}));

import BoxCoursesList from '../src/components/BoxCoursesList';
import BoxTutorProfileSection from '../src/components/BoxTutorProfileSection';
import { useMyBoxCourseCount } from '../src/lib/useMyBoxCourseCount';
import { resetAdminBoxDataCache } from '../src/lib/boxAdminData';

const PATRICK = '22222222-2222-4222-8222-222222222222';
const COURSE = {
  id: 'c1', slug: 'vorsorge-abc12', title: 'Vorsorge verstehen', description: 'Säule 3a.',
  learning_outcomes: [], location_mode: 'online', location_text: null,
  start_at: '2027-02-06T17:00:00Z', duration_minutes: 120, session_count: 1,
  min_participants: 4, max_participants: 10, tutor_price_chf: 80, display_price_chf: 86,
  status: 'gathering', byos_ref_code: 'abc123def456',
};
const PAYLOAD = {
  tutor: { id: 't1', display_name: 'Patrick Christener', headline: 'Vorsorge-Coach', bio: 'Ich habe 20 Jahre in der Vorsorge gearbeitet.', photo_url: null, stripe_connect_account_id: null, stripe_onboarding_complete: false },
  courses: [COURSE, { ...COURSE, id: 'c2', slug: 'alt-xyz', title: 'Alter Kurs', status: 'completed', byos_ref_code: 'old' }],
  bookings: [
    { id: 'b1', course_id: 'c1', status: 'reserved', buyer_name: 'Anna', created_at: '2027-01-01T10:00:00Z' },
    { id: 'b2', course_id: 'c1', status: 'paid', buyer_name: 'Ben', created_at: '2027-01-01T11:00:00Z' },
  ],
};

let fetchMock;
let clipboard;
beforeEach(() => {
  resetAdminBoxDataCache();
  fetchMock = vi.fn(async () => ({ ok: true, json: async () => PAYLOAD }));
  vi.stubGlobal('fetch', fetchMock);
  clipboard = vi.fn(async () => {});
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: clipboard }, configurable: true });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const adminCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/admin?'));

describe('Admin sieht Patricks Direktbuchung 1:1', () => {
  it('Karten, Reservierungsstand und persönlicher Link kommen über die Admin-Schnittstelle', async () => {
    render(<BoxCoursesList userId={PATRICK} adminView />);
    const card = await screen.findByTestId('box-card-vorsorge-abc12');
    expect(card.textContent).toContain('Vorsorge verstehen');
    expect(screen.getByTestId('box-card-seats-vorsorge-abc12').textContent).toContain('2 von 10 Plätzen reserviert');
    expect(screen.getByTestId('box-courses-archive').textContent).toContain('Alter Kurs');

    const [url, init] = adminCalls()[0];
    expect(url).toContain('action=box-data');
    expect(url).toContain(`userId=${PATRICK}`);
    expect(init.headers.Authorization).toBe('Bearer admin-tok');

    fireEvent.click(screen.getByTestId('box-card-copy-vorsorge-abc12'));
    await waitFor(() => expect(clipboard).toHaveBeenCalled());
    expect(clipboard.mock.calls[0][0]).toMatch(/\/k\/vorsorge-abc12\?ref=abc123def456$/);
  });

  it('Bearbeiten, Absagen und Stripe sind gesperrt; Teilnehmerliste lädt über Admin', async () => {
    render(<BoxCoursesList userId={PATRICK} adminView />);
    await screen.findByTestId('box-card-vorsorge-abc12');
    expect(screen.getByTestId('box-edit-vorsorge-abc12').disabled).toBe(true);
    expect(screen.getByTestId('box-cancel-open-vorsorge-abc12').disabled).toBe(true);
    expect(screen.getByTestId('box-connect-button').disabled).toBe(true);

    fireEvent.click(screen.getByTestId('box-participants-toggle-vorsorge-abc12'));
    expect(await screen.findByText('Anna')).toBeTruthy();
    expect(screen.getByText('Ben')).toBeTruthy();
    expect(screen.getByTestId('box-cancel-vorsorge-abc12').disabled).toBe(true);
  });

  it('Kachel zählt Patricks aktive Kurse', async () => {
    function Probe() {
      const s = useMyBoxCourseCount(PATRICK, true, true);
      return <p data-testid="probe">{s.loaded ? `${s.total}/${s.active}` : 'lädt'}</p>;
    }
    render(<Probe />);
    await waitFor(() => expect(screen.getByTestId('probe').textContent).toBe('2/1'));
  });

  it('Kursleitungs-Profil ist vorausgefüllt, aber nicht änderbar', async () => {
    const onPresence = vi.fn();
    render(<BoxTutorProfileSection userId={PATRICK} adminView onPresence={onPresence} />);
    await screen.findByTestId('box-tutor-profile');
    expect(onPresence).toHaveBeenCalledWith(true);
    expect(screen.getByLabelText('Rolle / Kurzbeschreibung').value).toBe('Vorsorge-Coach');
    expect(screen.getByLabelText('Rolle / Kurzbeschreibung').readOnly).toBe(true);
    expect(screen.getByLabelText('Über mich').value).toBe(PAYLOAD.tutor.bio);
    expect(screen.getByTestId('box-tutor-save').disabled).toBe(true);
    expect(screen.getByTestId('box-tutor-photo-input').disabled).toBe(true);
    expect(screen.getByTestId('box-admin-readonly')).toBeTruthy();
    expect(screen.getByTestId('box-tutor-course-link').getAttribute('href')).toBe('/k/vorsorge-abc12');
  });

  it('ohne Kursleitungs-Profil (klassischer Anbieter): nichts sichtbar', async () => {
    fetchMock.mockImplementation(async () => ({ ok: true, json: async () => ({ tutor: null, courses: [], bookings: [] }) }));
    const onCount = vi.fn();
    const { container } = render(<BoxCoursesList userId={PATRICK} adminView onCountChange={onCount} />);
    await waitFor(() => expect(onCount).toHaveBeenCalledWith(0));
    expect(container.innerHTML).toBe('');
  });
});
