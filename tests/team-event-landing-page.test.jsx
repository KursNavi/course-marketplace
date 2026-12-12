import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TeamEventLandingPage from '../src/components/TeamEventLandingPage';
import TeamEventBanner from '../src/components/TeamEventBanner';
import { CANONICAL_BASE_URL } from '../src/lib/siteConfig';

const workshop = (id, title, canton, overrides = {}) => ({
  id,
  title,
  canton,
  status: 'published',
  instructor_name: 'Atelier Ton',
  category_type: 'privat',
  category_area: 'kunst',
  privat_kursart: 'workshop_event',
  all_categories: [{ category_type: 'privat', category_area: 'kunst', area_id: 12 }],
  ...overrides,
});

const COURSES = [
  workshop(1, 'Töpfern im Team', 'Zürich'),
  workshop(2, 'Graffiti-Workshop', 'Basel-Stadt'),
  workshop(3, 'Wochenkurs Malen', 'Zürich', { privat_kursart: 'kurs' }),
];

function fillRequiredFields() {
  fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'Mia Muster' } });
  fireEvent.change(screen.getByLabelText('E-Mail *'), { target: { value: 'mia@firma.ch' } });
  fireEvent.change(screen.getByLabelText('Kanton / Region *'), { target: { value: 'Bern' } });
  fireEvent.click(screen.getByLabelText('10–20 Personen'));
}

describe('TeamEventLandingPage', () => {
  beforeEach(() => {
    window.Cookiebot = { consent: { statistics: false, marketing: false } };
    window.gtag = vi.fn();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete window.Cookiebot;
    delete window.gtag;
    document.head.querySelectorAll('link[rel="canonical"], meta[name="robots"]').forEach((tag) => tag.remove());
  });

  it('setzt Title, H1, Self-Canonical und indexierbare Robots', () => {
    render(<TeamEventLandingPage courses={COURSES} />);

    expect(document.title).toBe('Kreative Teamevents & Gruppen-Workshops in der Schweiz | KursNavi');
    expect(screen.getByRole('heading', { level: 1, name: 'Kreative Teamevents & Gruppen-Workshops in der Schweiz' })).toBeInTheDocument();
    expect(screen.getByText(/Töpfern, Schmuck schmieden, Graffiti, Malen & Buchbinden/)).toBeInTheDocument();
    expect(document.head.querySelector('link[rel="canonical"]').getAttribute('href')).toBe(`${CANONICAL_BASE_URL}/teamevents-kreativ`);
    expect(document.head.querySelector('meta[name="robots"]').getAttribute('content')).toBe('index,follow');
  });

  it('zeigt nur Gruppen-Workshops und filtert nach Kanton', () => {
    render(<TeamEventLandingPage courses={COURSES} />);
    const list = screen.getByTestId('team-event-courses');

    expect(within(list).getByText('Töpfern im Team')).toBeInTheDocument();
    expect(within(list).getByText('Graffiti-Workshop')).toBeInTheDocument();
    expect(screen.queryByText('Wochenkurs Malen')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Basel-Stadt' }));
    expect(screen.getByRole('button', { name: 'Basel-Stadt' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(screen.getByTestId('team-event-courses')).queryByText('Töpfern im Team')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('team-event-courses')).getByText('Graffiti-Workshop')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Luzern' }));
    expect(screen.getByTestId('team-event-empty')).toBeInTheDocument();
  });

  it('zeigt Pflichtfeld-Fehler und sendet nichts', () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
    render(<TeamEventLandingPage courses={[]} />);

    fireEvent.click(screen.getByRole('button', { name: /Teamevent unverbindlich anfragen/ }));

    expect(screen.getByText('Bitte gib deinen Namen an.')).toBeInTheDocument();
    expect(screen.getByText('Bitte wähle einen Kanton oder eine Region.')).toBeInTheDocument();
    expect(screen.getByText('Bitte wähle die ungefähre Gruppengrösse.')).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('sendet die Concierge-Anfrage und bestätigt sie', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, lead_id: 'lead-c1', event_id: 'evt-1' }),
    });
    render(<TeamEventLandingPage courses={[]} />);

    fillRequiredFields();
    fireEvent.change(screen.getByLabelText(/Wunschthema/), { target: { value: 'Töpfern' } });
    fireEvent.click(screen.getByRole('button', { name: /Teamevent unverbindlich anfragen/ }));

    await waitFor(() => expect(screen.getByTestId('team-event-success')).toBeInTheDocument());
    expect(fetchSpy).toHaveBeenCalledWith('/api/send-lead', expect.objectContaining({ method: 'POST' }));
    const body = JSON.parse(fetchSpy.mock.calls[0][1].body);
    expect(body).toMatchObject({
      intent: 'team_event_concierge',
      name: 'Mia Muster',
      email: 'mia@firma.ch',
      region: 'Bern',
      groupSize: '10-20',
      topic: 'Töpfern',
      analyticsConsent: false,
      attribution: null,
    });
  });

  it('zeigt eine Serverfehlermeldung im Formular', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue({ ok: false, status: 429, json: async () => ({ error: 'Zu viele Anfragen in kurzer Zeit.' }) });
    render(<TeamEventLandingPage courses={[]} />);

    fillRequiredFields();
    fireEvent.click(screen.getByRole('button', { name: /Teamevent unverbindlich anfragen/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Zu viele Anfragen in kurzer Zeit.');
    expect(screen.queryByTestId('team-event-success')).not.toBeInTheDocument();
  });
});

describe('TeamEventBanner', () => {
  afterEach(cleanup);

  it('ist ein echter Link auf /teamevents-kreativ', () => {
    render(<TeamEventBanner />);
    expect(screen.getByTestId('team-event-banner')).toHaveAttribute('href', '/teamevents-kreativ');
  });
});
