/**
 * Kurs-in-a-Box Sprint 4 (Oberfläche): Startseiten-Bereich, Block in der
 * Kurssuche, Übersicht /live-praxiskurse, Hinweis-Banner und Menüpunkt.
 * Ohne Schalter oder ohne aktive Kurse darf nichts davon erscheinen.
 */
import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    auth: { getSession: vi.fn(async () => ({ data: { session: null } })), onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe() {} } } })) },
    from: vi.fn(() => ({ select: vi.fn(() => ({ eq: vi.fn(async () => ({ data: [], error: null })) })) })),
  },
}));

import { resetBoxCourseCardsCache } from '../src/lib/useBoxCourseCards';
import { toBoxCourseCard } from '../src/lib/boxCoursePublic';
import LivePraxisHomeSection from '../src/components/LivePraxisHomeSection';
import BoxSearchResults from '../src/components/BoxSearchResults';
import LivePraxisHintBanner from '../src/components/LivePraxisHintBanner';
import LivePraxiskursePage from '../src/components/LivePraxiskursePage';
import { Navbar } from '../src/components/Layout';

const BASE = {
  tutor_id: 't1', learning_outcomes: [], duration_minutes: 180, min_participants: 4, max_participants: 8,
  tutor_price_chf: 200, buyer_service_fee_pct: 7, display_price_chf: 214, status: 'gathering',
  start_at: '2027-02-06T08:00:00Z',
};
const TUTOR = { display_name: 'Anna Muster', verification_status: 'verified' };
const CARDS = [
  toBoxCourseCard({ ...BASE, id: 'c1', slug: 'ki-im-buero', title: 'KI im Büroalltag', description: 'ChatGPT sicher nutzen.', topic_area: 'ki_praxis', location_mode: 'online' }, TUTOR),
  toBoxCourseCard({ ...BASE, id: 'c2', slug: 'toepfern-zh', title: 'Töpfern für Einsteiger', description: 'Drehscheibe.', topic_area: 'kreativ_handwerk', location_mode: 'own_space', location_text: 'Werkstatt, Zürich', canton: 'ZH' }, TUTOR),
];

function mockList(courses) {
  const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ courses }) }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => {
  resetBoxCourseCardsCache();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  window.history.pushState({}, '', '/');
});

describe('Startseite: «Sofort buchbare Live-Praxiskurse (mit TWINT)»', () => {
  it('ohne Schalter: nichts, kein Abruf', () => {
    const fetchMock = mockList(CARDS);
    const { container } = render(<LivePraxisHomeSection enabled={false} />);
    expect(container).toBeEmptyDOMElement();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ohne aktive Kurse: blendet sich aus', async () => {
    const fetchMock = mockList([]);
    const { container } = render(<LivePraxisHomeSection enabled />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/box-course?format=list', expect.anything()));
    expect(container).toBeEmptyDOMElement();
  });

  it('Server nicht erreichbar: blendet sich aus', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    const { container } = render(<LivePraxisHomeSection enabled />);
    await new Promise((r) => setTimeout(r, 0));
    expect(container).toBeEmptyDOMElement();
  });

  it('mit Kursen: Überschrift, Karten mit Abzeichen und Link auf /k/<slug>', async () => {
    mockList(CARDS);
    render(<LivePraxisHomeSection enabled />);
    expect(await screen.findByText('Sofort buchbare Live-Praxiskurse (mit TWINT)')).toBeInTheDocument();
    const cards = screen.getAllByTestId('box-course-card');
    expect(cards).toHaveLength(2);
    expect(within(cards[0]).getByTestId('box-course-badge')).toHaveTextContent('Unabhängiger Praktiker · Direkt buchbar (TWINT)');
    expect(within(cards[0]).getByRole('link', { name: /KI im Büroalltag/ })).toHaveAttribute('href', '/k/ki-im-buero');
    expect(within(cards[0]).getByText('CHF 214')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Alle Live-Praxiskurse/ })).toHaveAttribute('href', '/live-praxiskurse');
  });
});

describe('Kurssuche: eigener Block über der Trefferliste', () => {
  it('zeigt nur passende Kurse (Freitext)', async () => {
    mockList(CARDS);
    render(<BoxSearchResults enabled searchQuery="töpfern" selectedDeliveryTypes={[]} selectedLocations={[]} />);
    expect(await screen.findByTestId('search-box-courses')).toBeInTheDocument();
    expect(screen.getAllByTestId('box-course-card').map((c) => c.dataset.slug)).toEqual(['toepfern-zh']);
  });

  it('Kanton: Online-Kurs passt immer, Präsenzkurs nur im gewählten Kanton', async () => {
    mockList(CARDS);
    render(<BoxSearchResults enabled selectedDeliveryTypes={[]} selectedLocations={['Bern']} />);
    await screen.findByTestId('search-box-courses');
    expect(screen.getAllByTestId('box-course-card').map((c) => c.dataset.slug)).toEqual(['ki-im-buero']);
  });

  it('nichts Passendes oder Schalter aus: kein Block', async () => {
    const fetchMock = mockList(CARDS);
    const { container, rerender } = render(<BoxSearchResults enabled searchQuery="yoga" selectedDeliveryTypes={[]} selectedLocations={[]} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(container).toBeEmptyDOMElement();
    rerender(<BoxSearchResults enabled={false} searchQuery="" selectedDeliveryTypes={[]} selectedLocations={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('Ausland gewählt: kein Block', async () => {
    mockList(CARDS);
    const { container } = render(<BoxSearchResults enabled selectedDeliveryTypes={[]} selectedLocations={['Ausland']} />);
    await new Promise((r) => setTimeout(r, 0));
    expect(container).toBeEmptyDOMElement();
  });
});

describe('Hinweis-Banner auf Berufs-Kursseiten', () => {
  it('ohne Schalter unsichtbar', () => {
    const { container } = render(<LivePraxisHintBanner enabled={false} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('mit Schalter: Text und beide Links', () => {
    render(<LivePraxisHintBanner enabled />);
    const banner = screen.getByTestId('live-praxis-hint-banner');
    expect(banner).toHaveTextContent('Neu auf KursNavi: Kompakte Live-Praxiskurse für CHF 190–250 direkt von erfahrenen Praktikern – entdecken oder selbst unterrichten');
    expect(within(banner).getByRole('link', { name: 'entdecken' })).toHaveAttribute('href', '/live-praxiskurse');
    expect(within(banner).getByRole('link', { name: 'selbst unterrichten' })).toHaveAttribute('href', '/kurs-anbieten');
  });

  it('Klick navigiert ohne Neuladen', () => {
    render(<LivePraxisHintBanner enabled />);
    fireEvent.click(screen.getByRole('link', { name: 'entdecken' }));
    expect(window.location.pathname).toBe('/live-praxiskurse');
  });
});

describe('Übersicht /live-praxiskurse', () => {
  it('listet Kurse, Filter Online / Vor Ort, setzt Titel und Canonical', async () => {
    mockList(CARDS);
    render(<LivePraxiskursePage enabled />);
    await screen.findByTestId('live-praxis-list');
    expect(screen.getAllByTestId('box-course-card')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Vor Ort' }));
    expect(screen.getAllByTestId('box-course-card').map((c) => c.dataset.slug)).toEqual(['toepfern-zh']);
    fireEvent.click(screen.getByRole('button', { name: 'Online live' }));
    expect(screen.getAllByTestId('box-course-card').map((c) => c.dataset.slug)).toEqual(['ki-im-buero']);
    expect(document.title).toContain('Live-Praxiskurse');
    expect(document.querySelector('link[rel="canonical"]').href).toMatch(/\/live-praxiskurse$/);
  });

  it('ohne Kurse: freundlicher Leerzustand mit Link zum Anbieten', async () => {
    mockList([]);
    render(<LivePraxiskursePage enabled />);
    expect(await screen.findByTestId('live-praxis-empty')).toHaveTextContent('Gerade sind keine Live-Praxiskurse ausgeschrieben.');
    expect(screen.getByRole('link', { name: /Selbst einen Kurs anbieten/ })).toHaveAttribute('href', '/kurs-anbieten');
  });
});

describe('Hauptmenü', () => {
  const t = { nav_professional: 'Beruf & Karriere', nav_private: 'Privat & Hobby', nav_kids: 'Kinder & Jugend', nav_login: 'Login' };
  const renderNav = () => render(<Navbar t={t} user={null} setView={() => {}} handleLogout={() => {}} />);

  it('ohne Schalter: kein Menüpunkt «Live-Praxiskurse»', () => {
    vi.stubEnv('VITE_ENABLE_KURS_IN_A_BOX', '');
    renderNav();
    expect(screen.queryByTestId('nav-live-praxiskurse')).toBeNull();
  });

  it('mit Schalter: «Live-Praxiskurse» als 2. Hauptpunkt', () => {
    vi.stubEnv('VITE_ENABLE_KURS_IN_A_BOX', 'true');
    renderNav();
    const link = screen.getByTestId('nav-live-praxiskurse');
    expect(link).toHaveAttribute('href', '/live-praxiskurse');
    const order = [...link.parentElement.children].map((el) => el.dataset.testid || el.querySelector('[data-testid]')?.dataset.testid);
    expect(order.slice(0, 4)).toEqual(['nav-discover', 'nav-live-praxiskurse', 'nav-anbieter', 'nav-kurs-anbieten']);
  });
});
