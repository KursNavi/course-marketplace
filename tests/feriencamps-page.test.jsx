import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import FeriencampsPage from '../src/components/FeriencampsPage';
import FeriencampBanner from '../src/components/FeriencampBanner';
import { CANONICAL_BASE_URL } from '../src/lib/siteConfig';

const camp = (id, title, canton, overrides = {}) => ({
  id,
  title,
  canton,
  status: 'published',
  instructor_name: 'Camp AG',
  category_type: 'kinder_jugend',
  kinder_kursart: 'feriencamp',
  all_categories: [{ category_type: 'kinder', category_area: 'sport_bewegung' }],
  ...overrides,
});

const COURSES = [
  camp(1, 'Sommer-Tagescamp Fussball', 'Zürich', { start_date: '2027-07-12', min_age: 6 }),
  camp(2, 'Skilager Sportferien', 'Bern', { start_date: '2027-02-08', min_age: 10 }),
  camp(3, 'Kreativcamp', 'ZH', { instructor_tier: 'premium', instructor_name: 'Atelier Partner' }),
  camp(4, 'Ballett jeden Mittwoch', 'Zürich', { kinder_kursart: 'freizeitkurs' }),
];

const titles = () => within(screen.getByTestId('camp-courses')).getAllByRole('heading', { level: 3 }).map((node) => node.textContent);

function fillFinder() {
  fireEvent.change(screen.getByLabelText('Kanton / Region *'), { target: { value: 'Bern' } });
  fireEvent.click(screen.getByLabelText('Sommerferien'));
  fireEvent.change(screen.getByLabelText('Alter des Kindes / der Kinder *'), { target: { value: '8 und 11 Jahre' } });
  fireEvent.click(screen.getByLabelText('Egal'));
  fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'Mia Muster' } });
  fireEvent.change(screen.getByLabelText('E-Mail *'), { target: { value: 'mia@beispiel.ch' } });
}

describe('FeriencampsPage', () => {
  beforeEach(() => {
    window.Cookiebot = { consent: { statistics: false, marketing: false } };
    window.gtag = vi.fn();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete window.Cookiebot;
    delete window.gtag;
    document.head.querySelectorAll('link[rel="canonical"], meta[name="robots"], script[type="application/ld+json"]').forEach((tag) => tag.remove());
  });

  it('setzt Title, H1, Subheadline, Self-Canonical und FAQ-JSON-LD', () => {
    render(<FeriencampsPage courses={COURSES} />);

    expect(document.title).toBe('Feriencamps & Ferienkurse für Kinder in der Schweiz (2027) | KursNavi');
    expect(screen.getByRole('heading', { level: 1, name: 'Feriencamps & Ferienkurse für Kinder in der Schweiz (2027)' })).toBeInTheDocument();
    expect(screen.getByText(/Geprüfte Tagescamps, Sport-, Kreativ-, Technik- & Sprachcamps in allen Kantonen/)).toBeInTheDocument();
    expect(document.head.querySelector('link[rel="canonical"]').getAttribute('href')).toBe(`${CANONICAL_BASE_URL}/feriencamps`);
    const faq = JSON.parse(document.head.querySelector('script[data-schema="feriencamps-faq"]').text);
    expect(faq['@type']).toBe('FAQPage');
    expect(faq.mainEntity).toHaveLength(5);
  });

  it('zeigt nur Camps, KursNavi-Partner zuerst, und filtert nach Ferien, Alter und Camp-Art', () => {
    render(<FeriencampsPage courses={COURSES} />);

    expect(titles()[0]).toBe('Kreativcamp');
    expect(titles()).not.toContain('Ballett jeden Mittwoch');
    expect(screen.getByText('KursNavi-Partner')).toBeInTheDocument();
    expect(screen.getAllByText('Mehrere Termine / Saison 2027').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Sportferien (Feb)' }));
    expect(titles()).toEqual(['Kreativcamp', 'Skilager Sportferien']);

    fireEvent.click(screen.getByRole('button', { name: 'Alle' }));
    fireEvent.change(screen.getByLabelText('Nach Alter filtern'), { target: { value: '5-7' } });
    expect(titles()).not.toContain('Skilager Sportferien');

    fireEvent.change(screen.getByLabelText('Nach Alter filtern'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Nach Camp-Art filtern'), { target: { value: 'uebernachtung' } });
    expect(titles()).toEqual(['Skilager Sportferien']);
  });

  it('zeigt auf Kantonsseiten nur diesen Kanton und setzt robots nach Bestand', () => {
    const { unmount } = render(<FeriencampsPage courses={COURSES} cantonSlug="zuerich" />);
    expect(screen.getByRole('heading', { level: 1, name: 'Feriencamps für Kinder im Kanton Zürich (2027)' })).toBeInTheDocument();
    expect(titles().sort()).toEqual(['Kreativcamp', 'Sommer-Tagescamp Fussball']);
    expect(document.head.querySelector('link[rel="canonical"]').getAttribute('href')).toBe(`${CANONICAL_BASE_URL}/feriencamps/zuerich`);
    expect(document.head.querySelector('meta[name="robots"]').getAttribute('content')).toBe('index,follow');
    expect(screen.getByLabelText('Nach Kanton filtern')).toHaveValue('zuerich');
    unmount();

    render(<FeriencampsPage courses={COURSES} cantonSlug="bern" />);
    expect(document.head.querySelector('meta[name="robots"]').getAttribute('content')).toBe('noindex,follow');
  });

  it('verlinkt Kantonsseiten mit genügend Camps', () => {
    render(<FeriencampsPage courses={COURSES} />);
    const links = within(screen.getByTestId('camp-canton-links')).getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['/feriencamps/zuerich']);
  });

  it('zeigt einen leeren Zustand mit Weg zum Finder', () => {
    render(<FeriencampsPage courses={[]} />);
    expect(screen.getByTestId('camps-empty')).toBeInTheDocument();
  });

  it('sendet den Finder als camp_finder und bestätigt ihn', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => ({ success: true, event_id: 'evt-1' }) });
    render(<FeriencampsPage courses={[]} />);

    fireEvent.click(screen.getByLabelText('Geschwister (2+ Kinder)'));
    fillFinder();
    fireEvent.click(screen.getByRole('button', { name: 'Robotik/Technik' }));
    fireEvent.submit(screen.getByTestId('camp-finder-form'));

    await waitFor(() => expect(screen.getByTestId('camp-finder-success')).toBeInTheDocument());
    const body = JSON.parse(fetchSpy.mock.calls[0][1].body);
    expect(fetchSpy.mock.calls[0][0]).toBe('/api/send-lead');
    expect(body).toMatchObject({
      intent: 'camp_finder',
      requesterType: 'siblings',
      region: 'Bern',
      holiday: 'sommer',
      childAges: '8 und 11 Jahre',
      format: 'egal',
      interests: ['technik'],
      name: 'Mia Muster',
      email: 'mia@beispiel.ch',
      sourcePath: '/feriencamps',
      analyticsConsent: false,
    });
  });

  it('zeigt Pflichtfeld-Fehler und sendet nichts', () => {
    const fetchSpy = vi.spyOn(global, 'fetch');
    render(<FeriencampsPage courses={[]} />);
    fireEvent.submit(screen.getByTestId('camp-finder-form'));
    expect(screen.getByText('Bitte wähle, wer anfragt.')).toBeInTheDocument();
    expect(screen.getByText('Bitte gib das Alter des Kindes bzw. der Kinder an.')).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('der HR-Kasten wählt «Firma / HR» vor und sendet camp_corporate_hr', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => ({ success: true }) });
    render(<FeriencampsPage courses={[]} />);

    expect(screen.getByRole('heading', { name: 'Für Arbeitgeber & HR: Ferienbetreuung als Mitarbeiter-Benefit' })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('camp-hr-cta'));
    expect(screen.getByLabelText('Firma / HR (Ferienbetreuung)')).toBeChecked();

    fillFinder();
    fireEvent.submit(screen.getByTestId('camp-finder-form'));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    expect(JSON.parse(fetchSpy.mock.calls[0][1].body)).toMatchObject({ intent: 'camp_corporate_hr', requesterType: 'company_hr' });
  });

  it('aktiviert den Radar mit Kanton, Alter und E-Mail', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => ({ success: true }) });
    render(<FeriencampsPage courses={[]} cantonSlug="luzern" />);

    const radar = screen.getByTestId('camp-radar');
    expect(within(radar).getByRole('heading', { name: 'Kostenloser Feriencamp-Radar für deinen Kanton' })).toBeInTheDocument();
    expect(within(radar).getByLabelText('Kanton')).toHaveValue('luzern');
    fireEvent.change(within(radar).getByLabelText('Alter des Kindes'), { target: { value: '8-10' } });
    fireEvent.change(within(radar).getByLabelText('E-Mail'), { target: { value: 'eltern@beispiel.ch' } });
    fireEvent.click(within(radar).getByRole('button', { name: 'Radar aktivieren' }));

    await waitFor(() => expect(screen.getByTestId('camp-radar-success')).toBeInTheDocument());
    expect(fetchSpy.mock.calls[0][0]).toBe('/api/camp-radar');
    expect(JSON.parse(fetchSpy.mock.calls[0][1].body)).toMatchObject({ canton: 'luzern', ageGroup: '8-10', email: 'eltern@beispiel.ch', sourcePath: '/feriencamps/luzern' });
  });
});

describe('FeriencampBanner', () => {
  afterEach(cleanup);

  it('ist ein echter Link auf /feriencamps', () => {
    render(<FeriencampBanner />);
    expect(screen.getByTestId('feriencamp-banner')).toHaveAttribute('href', '/feriencamps');
  });
});
