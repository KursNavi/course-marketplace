/**
 * Kurs-in-a-Box Sprint 3A: Oberfläche des Buchungsflusses.
 *  - Kursseite: Reservation → Checkout-Button, Warteliste, Hinweise nach der Zahlung
 *  - Dashboard: Live-Teilnehmerliste, Stripe-Auszahlungskonto, 1-Klick-Absage
 */
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { toPublicBoxCourse } from '../src/lib/boxCoursePublic.js';
import { summarizeBoxParticipants } from '../src/lib/kursInABox.js';

const db = vi.hoisted(() => ({ tutor: null, courses: [], bookings: [], bookingSelects: [] }));

vi.mock('../src/lib/supabase', () => {
  const query = (table) => {
    const result = () => {
      if (table === 'tutor_profiles') return { data: db.tutor, error: null };
      if (table === 'box_bookings') return { data: db.bookings, error: null };
      return { data: db.courses, error: null };
    };
    const chain = {
      select: (cols) => { if (table === 'box_bookings') db.bookingSelects.push(cols); return chain; },
      eq: () => chain,
      in: () => chain,
      order: () => Promise.resolve(result()),
      maybeSingle: () => Promise.resolve(result()),
      then: (resolve, reject) => Promise.resolve(result()).then(resolve, reject),
    };
    return chain;
  };
  return {
    supabase: {
      from: vi.fn(query),
      rpc: vi.fn(async () => ({ data: [], error: null })),
      auth: { getSession: vi.fn(async () => ({ data: { session: { access_token: 'tok' } } })) },
    },
  };
});

import BoxCoursePage from '../src/components/BoxCoursePage';
import BoxCoursesList from '../src/components/BoxCoursesList';

const COURSE = {
  id: 'c1', tutor_id: 't1', slug: 'excel-abc12', title: 'Excel im Büro', description: 'Pivot-Tabellen.',
  learning_outcomes: [], location_mode: 'online', location_text: null,
  start_at: '2027-02-06T08:00:00Z', duration_minutes: 180, confirm_deadline: '2027-01-30T08:00:00Z',
  min_participants: 2, max_participants: 3, tutor_price_chf: 200, buyer_service_fee_pct: 7, display_price_chf: 214,
  status: 'confirmed',
};
const TUTOR = { id: 't1', display_name: 'Anna Muster', verification_status: 'pending' };

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  window.history.replaceState({}, '', '/');
  db.tutor = null;
  db.courses = [];
  db.bookings = [];
  db.bookingSelects = [];
});

function routedFetch(routes) {
  return vi.fn(async (url, init) => {
    const key = Object.keys(routes).find((prefix) => String(url).startsWith(prefix));
    const [status, payload] = typeof routes[key] === 'function' ? routes[key](url, init) : routes[key];
    return { status, ok: status < 400, json: async () => payload };
  });
}

async function fillAndSubmit(buttonText) {
  fireEvent.change(screen.getByLabelText('Vor- und Nachname'), { target: { value: 'Lea Test' } });
  fireEvent.change(screen.getByLabelText('E-Mail'), { target: { value: 'lea@example.ch' } });
  fireEvent.change(screen.getByLabelText(/Handynummer/), { target: { value: '079 123 45 67' } });
  fireEvent.change(screen.getByLabelText(/Firma/), { target: { value: 'Muster AG' } });
  fireEvent.click(screen.getByText(buttonText));
}

describe('Kursseite: Reservieren und bezahlen', () => {
  it('bestätigter Kurs mit freiem Platz: «Jetzt mit TWINT oder Karte buchen» → «Weiter zur Zahlung» → direkt zu Stripe', async () => {
    const fetchImpl = routedFetch({
      '/api/box-course': [200, toPublicBoxCourse(COURSE, TUTOR, { reservedCount: 2 })],
      '/api/box/reserve': [201, { ok: true, status: 'payment_sent', pay_url: '/api/box/pay?token=abc', message: 'Der Kurs findet statt!' }],
    });
    const navigate = vi.fn();
    render(<BoxCoursePage slug="excel-abc12" fetchImpl={fetchImpl} onNavigate={navigate} />);
    const start = await screen.findByTestId('box-reserve-button');
    expect(start.textContent).toBe('Jetzt mit TWINT oder Karte buchen');
    expect(screen.getByTestId('box-risk-promise').textContent).toContain('Durchführung gesichert');
    fireEvent.click(start);
    expect(screen.queryByText('Kostenlos reservieren')).toBeNull();
    await fillAndSubmit('Weiter zur Zahlung (TWINT / Karte)');
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/api/box/pay?token=abc'));
    // Fallback-Knopf, falls die Weiterleitung blockiert wird
    const pay = await screen.findByTestId('box-pay-now');
    expect(pay.textContent).toBe('Jetzt mit TWINT oder Karte buchen');
    expect(pay.getAttribute('href')).toBe('/api/box/pay?token=abc');
    const body = JSON.parse(fetchImpl.mock.calls.find(([u]) => u === '/api/box/reserve')[1].body);
    expect(body).toMatchObject({ phone: '079 123 45 67', company: 'Muster AG' });
  });

  it('persönlicher Link: schickt den Code mit (der Server prüft ihn)', async () => {
    window.history.replaceState({}, '', '/k/excel-abc12?ref=abc123def456');
    const fetchImpl = routedFetch({
      '/api/box-course': [200, toPublicBoxCourse({ ...COURSE, status: 'gathering' }, TUTOR, { viaRef: true })],
      '/api/box/reserve': [201, { ok: true, status: 'reserved', message: 'Reserviert.' }],
    });
    render(<BoxCoursePage slug="excel-abc12" fetchImpl={fetchImpl} />);
    fireEvent.click(await screen.findByTestId('box-reserve-button'));
    await fillAndSubmit('Kostenlos reservieren');
    await screen.findByTestId('box-reservation-success');
    expect(screen.queryByTestId('box-pay-now')).toBeNull();
    const body = JSON.parse(fetchImpl.mock.calls.find(([u]) => u === '/api/box/reserve')[1].body);
    expect(body.ref).toBe('abc123def456');
  });

  it('ausgebuchter Kurs: Warteliste statt «ausgebucht»', async () => {
    const fetchImpl = routedFetch({
      '/api/box-course': [200, toPublicBoxCourse(COURSE, TUTOR, { reservedCount: 3 })],
      '/api/box/reserve': [201, { ok: true, status: 'waitlist', message: 'Du stehst kostenlos auf der Warteliste.' }],
    });
    render(<BoxCoursePage slug="excel-abc12" fetchImpl={fetchImpl} />);
    const button = await screen.findByTestId('box-reserve-button');
    expect(button.textContent).toBe('Auf die Warteliste setzen');
    fireEvent.click(button);
    expect(screen.getByTestId('box-waitlist-hint')).toBeTruthy();
    await fillAndSubmit('Auf die Warteliste');
    expect((await screen.findByTestId('box-reservation-success')).getAttribute('data-status')).toBe('waitlist');
  });

  it('doppelte E-Mail: verständliche Fehlermeldung, Formular bleibt, Zähler bleibt', async () => {
    const fetchImpl = routedFetch({
      '/api/box-course': [200, toPublicBoxCourse({ ...COURSE, status: 'gathering' }, TUTOR, { reservedCount: 1 })],
      '/api/box/reserve': [409, { error: 'Mit dieser E-Mail-Adresse besteht für diesen Kurs bereits eine Reservation.', code: 'already_reserved' }],
    });
    render(<BoxCoursePage slug="excel-abc12" fetchImpl={fetchImpl} />);
    fireEvent.click(await screen.findByTestId('box-reserve-button'));
    await fillAndSubmit('Kostenlos reservieren');
    expect(await screen.findByRole('alert')).toHaveTextContent('bereits eine Reservation');
    expect(screen.getByTestId('box-reservation-form')).toBeTruthy();
    expect(screen.getByTestId('box-progress').textContent).toContain('1 von 2 reserviert');
  });

  it('nach der Reservation zählt der Fortschritt sofort hoch (0 von 2 → 1 von 2) und lädt frisch nach', async () => {
    let served = 0;
    const gathering = { ...COURSE, status: 'gathering' };
    const fetchImpl = routedFetch({
      '/api/box-course': () => [200, toPublicBoxCourse(gathering, TUTOR, { reservedCount: served++ === 0 ? 0 : 1 })],
      '/api/box/reserve': [201, { ok: true, status: 'reserved', pay_url: null, message: 'Dein Platz ist kostenlos reserviert.' }],
    });
    render(<BoxCoursePage slug="excel-abc12" fetchImpl={fetchImpl} />);
    await screen.findByTestId('box-course-page');
    expect(screen.getByTestId('box-progress').textContent).toContain('0 von 2 reserviert');
    fireEvent.click(screen.getByTestId('box-reserve-button'));
    await fillAndSubmit('Kostenlos reservieren');
    await screen.findByTestId('box-reservation-success');
    expect(screen.getByTestId('box-progress').textContent).toContain('1 von 2 reserviert');
    await waitFor(() => expect(fetchImpl.mock.calls.filter(([u]) => String(u).startsWith('/api/box-course'))).toHaveLength(2));
    expect(screen.getByTestId('box-progress').textContent).toContain('1 von 2 reserviert');
  });

  it('Reservation erreicht die Mindestzahl: «Durchführung gesichert», Bezahl-Knopf, keine automatische Weiterleitung', async () => {
    // Wie in echt: Vor der Reservation 1, danach (frisch vom Server) 2 und «confirmed».
    let reserved = false;
    const fetchImpl = routedFetch({
      '/api/box-course': () => [200, reserved
        ? toPublicBoxCourse({ ...COURSE, status: 'confirmed' }, TUTOR, { reservedCount: 2 })
        : toPublicBoxCourse({ ...COURSE, status: 'gathering' }, TUTOR, { reservedCount: 1 })],
      '/api/box/reserve': () => {
        reserved = true;
        return [201, { ok: true, status: 'payment_sent', course_confirmed: true, pay_url: '/api/box/pay?token=xyz', message: 'Der Kurs findet statt!' }];
      },
    });
    const navigate = vi.fn();
    render(<BoxCoursePage slug="excel-abc12" fetchImpl={fetchImpl} onNavigate={navigate} />);
    fireEvent.click(await screen.findByTestId('box-reserve-button'));
    await fillAndSubmit('Kostenlos reservieren');
    expect((await screen.findByTestId('box-pay-now')).getAttribute('href')).toBe('/api/box/pay?token=xyz');
    // sofort (lokal) und nach dem Nachladen (Server) gleich
    expect(screen.getByTestId('box-progress').textContent).toContain('Durchführung gesichert');
    await waitFor(() => expect(fetchImpl.mock.calls.filter(([u]) => String(u).startsWith('/api/box-course'))).toHaveLength(2));
    expect(screen.getByTestId('box-progress').textContent).toContain('Durchführung gesichert');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('nach der Zahlung: Hinweis «Danke für deine Zahlung»', async () => {
    window.history.replaceState({}, '', '/k/excel-abc12?zahlung=erfolgreich');
    render(<BoxCoursePage slug="excel-abc12" fetchImpl={routedFetch({ '/api/box-course': [200, toPublicBoxCourse(COURSE, TUTOR, {})] })} />);
    expect((await screen.findByTestId('box-payment-notice')).textContent).toContain('Danke für deine Zahlung');
  });

  it('abgesagter Kurs: Hinweis auch auf der «nicht gefunden»-Seite', async () => {
    window.history.replaceState({}, '', '/k/excel-abc12?zahlung=abgesagt');
    render(<BoxCoursePage slug="excel-abc12" fetchImpl={routedFetch({ '/api/box-course': [404, { error: 'not_found' }] })} />);
    await screen.findByTestId('box-course-not-found');
    expect(screen.getByTestId('box-payment-notice').textContent).toContain('zurückerstattet');
  });
});

describe('Dashboard: Teilnehmerliste, Auszahlungskonto, Absage', () => {
  const BOOKINGS = [
    { id: 'b1', buyer_name: 'Lea Bezahlt', status: 'paid', source_ref: 'marketplace', tutor_payout_chf: 184, company_name: 'Muster AG' },
    { id: 'b2', buyer_name: 'Ben Link', status: 'payment_sent', source_ref: 'byos', tutor_payout_chf: 192 },
    { id: 'b3', buyer_name: 'Wanda Warte', status: 'waitlist', source_ref: 'marketplace', tutor_payout_chf: 184 },
    { id: 'b4', buyer_name: 'Rolf Retour', status: 'refunded', source_ref: 'marketplace', tutor_payout_chf: 184 },
  ];

  it('Kennzahlen: erwartete Auszahlung zählt nur belegte Plätze', () => {
    expect(summarizeBoxParticipants(BOOKINGS)).toEqual({ seats: 2, paid: 1, waitlist: 1, payoutPaidChf: 184, payoutExpectedChf: 376 });
  });

  it('zeigt Name, Status, Herkunft und erwartete Auszahlung — ohne Stripe-Interna abzufragen', async () => {
    db.tutor = { id: 't1', stripe_connect_account_id: null, stripe_onboarding_complete: false };
    db.courses = [COURSE];
    db.bookings = BOOKINGS;
    render(<BoxCoursesList userId="u1" />);
    fireEvent.click(await screen.findByTestId('box-participants-toggle-excel-abc12'));
    const panel = await screen.findByTestId('box-participants-excel-abc12');
    await within(panel).findByText('Lea Bezahlt');
    const row = (id) => screen.getByTestId(`box-participant-${id}`).textContent;
    expect(row('b1')).toContain('Bezahlt');
    expect(row('b1')).toContain('Marktplatz');
    expect(row('b1')).toContain('CHF 184');
    expect(row('b2')).toContain('Zahlungslink gesendet');
    expect(row('b2')).toContain('Eigener Link');
    expect(row('b2')).toContain('CHF 192');
    expect(row('b3')).toContain('Warteliste');
    expect(row('b4')).toContain('Rückerstattet');
    expect(screen.getByTestId('box-participants-summary').textContent).toContain('erwartete Auszahlung CHF 376');
    expect(db.bookingSelects[0]).not.toMatch(/stripe|token|certificate/);
  });

  it('«Kurs absagen» fragt nach und löst die Absage erst nach «Ja» aus', async () => {
    db.tutor = { id: 't1' };
    db.courses = [COURSE];
    db.bookings = BOOKINGS;
    const fetchImpl = routedFetch({ '/api/box/tutor': [200, { ok: true, refunded: 1, cancelled: 2, failed: [] }] });
    render(<BoxCoursesList userId="u1" fetchImpl={fetchImpl} />);
    fireEvent.click(await screen.findByTestId('box-participants-toggle-excel-abc12'));
    await screen.findByText('Lea Bezahlt');
    fireEvent.click(screen.getByTestId('box-cancel-excel-abc12'));
    const dialog = screen.getByTestId('box-cancel-confirm');
    expect(dialog.textContent).toContain('3 Personen werden per E-Mail informiert');
    expect(dialog.textContent).toContain('1 bezahlte Buchung wird automatisch aufs ursprüngliche Zahlungsmittel (TWINT/Karte) zurückerstattet');
    expect(fetchImpl).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('box-cancel-yes'));
    expect(await screen.findByTestId('box-cancel-result')).toHaveTextContent('1 Zahlung(en) zurückerstattet');
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('/api/box/tutor');
    expect(init.headers.Authorization).toBe('Bearer tok');
    expect(JSON.parse(init.body)).toEqual({ action: 'cancel-course', course_id: 'c1' });
    await waitFor(() => expect(screen.getByTestId('box-course-status-excel-abc12').textContent).toBe('Abgesagt'));
  });

  it('«Nein, zurück» bricht ab', async () => {
    db.tutor = { id: 't1' };
    db.courses = [COURSE];
    const fetchImpl = vi.fn();
    render(<BoxCoursesList userId="u1" fetchImpl={fetchImpl} />);
    fireEvent.click(await screen.findByTestId('box-participants-toggle-excel-abc12'));
    fireEvent.click(await screen.findByTestId('box-cancel-excel-abc12'));
    fireEvent.click(screen.getByText('Nein, zurück'));
    expect(screen.queryByTestId('box-cancel-confirm')).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('1-Klick «Stripe-Auszahlungskonto verbinden» holt den Onboarding-Link', async () => {
    db.tutor = { id: 't1', stripe_connect_account_id: null, stripe_onboarding_complete: false };
    db.courses = [COURSE];
    const fetchImpl = routedFetch({ '/api/box/tutor': [200, { url: 'https://connect.stripe.test/onboarding' }] });
    const assign = vi.fn();
    render(<BoxCoursesList userId="u1" fetchImpl={fetchImpl} onNavigate={assign} />);
    fireEvent.click(await screen.findByTestId('box-connect-button'));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://connect.stripe.test/onboarding'));
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({ action: 'connect-onboarding' });
  });

  it('verbundenes Konto: «Auszahlungskonto verbunden»', async () => {
    db.tutor = { id: 't1', stripe_connect_account_id: 'acct_1', stripe_onboarding_complete: true };
    db.courses = [COURSE];
    render(<BoxCoursesList userId="u1" />);
    const status = await screen.findByTestId('box-connect-status');
    expect(status.textContent).toContain('Auszahlungskonto verbunden');
    expect(screen.queryByTestId('box-connect-button')).toBeNull();
  });

  it('nach der Rückkehr von Stripe wird der Status nachgefragt', async () => {
    window.history.replaceState({}, '', '/dashboard?box_connect=done');
    db.tutor = { id: 't1', stripe_connect_account_id: 'acct_1', stripe_onboarding_complete: false };
    db.courses = [COURSE];
    const fetchImpl = routedFetch({ '/api/box/tutor': [200, { connected: true, onboardingComplete: true }] });
    render(<BoxCoursesList userId="u1" fetchImpl={fetchImpl} />);
    await waitFor(() => expect(screen.getByTestId('box-connect-status').getAttribute('data-complete')).toBe('true'));
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({ action: 'connect-status' });
  });
});
