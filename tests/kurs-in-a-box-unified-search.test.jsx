/**
 * Kurssuche «wie aus einem Guss»: Verzeichnis-Kurse und Kurs-in-a-Box-Kurse
 * stehen gleichwertig in EINER Trefferliste (kein Extrablock mehr).
 *  - Kurs-in-a-Box nur mit Schalter, mit denselben Filtern
 *  - bezahlte Partner (is_prio) bleiben innerhalb einer Relevanzstufe vorne
 *  - Abzeichen: «KursNavi-Partner» (Pro/Premium/Enterprise), «Etablierter
 *    Anbieter» (Basic), «Direkt buchbar (TWINT)» + «Geprüfter Praktiker»
 *  - Verzeichnis-Kurse verlinken weiterhin auf /courses/…, Kurs-in-a-Box auf /k/<slug>
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within, cleanup } from '@testing-library/react';
import React from 'react';

vi.mock('../src/hooks/useTaxonomy', () => ({
  useTaxonomy: () => ({ areas: [], types: [], specialties: [], focuses: [], courseCounts: { level1: {}, level2: {}, level3: {}, level4: {} } }),
}));
vi.mock('../src/lib/supabase', () => ({
  supabase: { from: () => ({ insert: vi.fn(() => Promise.resolve({ error: null })) }) },
}));
vi.mock('../src/lib/siteConfig', () => ({
  BASE_URL: 'https://kursnavi.ch',
  buildCoursePath: (course) => `/courses/test/${course?.id ?? 'unknown'}`,
}));
vi.mock('../src/lib/bereichLandingConfig', () => ({
  getBereichByAreaSlug: () => null,
  getBereichUrl: () => '/bereich/test',
}));
vi.mock('../src/lib/formatPrice', () => ({
  formatPriceCHF: (v) => String(v),
  getPriceLabel: (course) => (course?.price ? `CHF ${course.price}` : 'Preis auf Anfrage'),
}));
vi.mock('../src/lib/imageUtils', () => ({ DEFAULT_COURSE_IMAGE: '/placeholder.jpg' }));
vi.mock('../src/lib/themeWorldService', () => ({ fetchPublishedThemeWorldAreaLabels: vi.fn(async () => new Map()) }));
vi.mock('../src/lib/analytics', () => ({ trackCourseCardCta: vi.fn(), trackSearch: vi.fn() }));

import SearchPageView from '../src/components/SearchPageView';
import { resetBoxCourseCardsCache } from '../src/lib/useBoxCourseCards';
import { toBoxCourseCard, toBoxSearchItem } from '../src/lib/boxCoursePublic';
import { sortCoursesByRelevance } from '../src/lib/searchRelevance';

function makeProps(overrides = {}) {
  const noop = () => {};
  return {
    courses: [], filteredCoursesPreCategory: [],
    searchQuery: '', setSearchQuery: vi.fn(), searchType: '', setSearchType: vi.fn(),
    searchArea: '', setSearchArea: vi.fn(), searchSpecialty: '', setSearchSpecialty: vi.fn(),
    searchFocus: '', setSearchFocus: vi.fn(), selectedLocations: [], setSelectedLocations: vi.fn(),
    locMenuOpen: false, setLocMenuOpen: noop, locMenuRef: { current: null },
    loading: false, filteredCourses: [], setSelectedCourse: noop, setView: noop,
    t: { search_refine: 'Suche verfeinern…', currency: 'CHF', lbl_max_price: 'Max', opt_all_levels: 'Alle', lbl_professional_filter: 'Verifiziert', lbl_direct_booking_filter: 'Direkt' },
    filterDateFrom: '', setFilterDateFrom: vi.fn(), filterDateTo: '', setFilterDateTo: vi.fn(),
    filterPriceMax: '', setFilterPriceMax: vi.fn(), filterLevel: 'All', setFilterLevel: vi.fn(),
    filterPro: false, setFilterPro: vi.fn(), filterDirectBooking: false, setFilterDirectBooking: vi.fn(),
    selectedLanguages: [], setSelectedLanguages: vi.fn(), langMenuOpen: false, setLangMenuOpen: noop, langMenuRef: { current: null },
    selectedDeliveryTypes: [], setSelectedDeliveryTypes: vi.fn(), deliveryMenuOpen: false, setDeliveryMenuOpen: noop, deliveryMenuRef: { current: null },
    savedCourseIds: [], onToggleSaveCourse: noop, user: null,
    selectedSaule: '', setSelectedSaule: vi.fn(), selectedKursart: '', setSelectedKursart: vi.fn(),
    fetchError: false, onRetry: vi.fn(), setSelectedCatPath: vi.fn(), autoType: false, setAutoType: vi.fn(),
    ...overrides,
  };
}

function makeCourse(id, title, extra = {}) {
  return {
    id, title, status: 'published', image_url: null, canton: 'Zürich', instructor_name: `Anbieter ${id}`,
    booking_type: 'lead', price: 100, delivery_types: ['presence'],
    all_categories: [{ category_type: 'professionell', category_area: 'it_digital' }],
    category_type: 'professionell', instructor_tier: 'basic', created_at: new Date().toISOString(),
    ...extra,
  };
}

const BASE = {
  tutor_id: 't1', learning_outcomes: [], duration_minutes: 180, min_participants: 4, max_participants: 8,
  tutor_price_chf: 200, buyer_service_fee_pct: 7, display_price_chf: 214, status: 'gathering', start_at: '2027-02-06T08:00:00Z',
};
const BOX_CARDS = [
  toBoxCourseCard({ ...BASE, id: 'b1', slug: 'ki-im-buero', title: 'KI im Büroalltag', description: 'ChatGPT sicher nutzen.', topic_area: 'ki_praxis', location_mode: 'online' },
    { display_name: 'Anna Muster', verification_status: 'verified' }),
  toBoxCourseCard({ ...BASE, id: 'b2', slug: 'toepfern-zh', title: 'Töpfern für Einsteiger', description: 'Drehscheibe.', topic_area: 'kreativ_handwerk', location_mode: 'own_space', location_text: 'Werkstatt', canton: 'ZH' },
    { display_name: 'Ben Ton', verification_status: 'pending' }),
];

function mockList(cards = BOX_CARDS) {
  const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ courses: cards }) }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const partner = makeCourse('p1', 'Excel für Profis', { instructor_tier: 'premium', is_prio: true });
const basic = makeCourse('c1', 'Excel Grundkurs');

beforeEach(() => {
  resetBoxCourseCardsCache();
  window.history.replaceState({}, '', '/search');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const cardTitles = () => [...screen.getByTestId('course-grid').querySelectorAll('h3')].map((h) => h.textContent);

describe('Eine gemeinsame Trefferliste', () => {
  it('mit Schalter: Kurs-in-a-Box-Kurse stehen in derselben Liste, kein Extrablock, Zähler zählt alle', async () => {
    vi.stubEnv('VITE_ENABLE_KURS_IN_A_BOX', 'true');
    mockList();
    render(<SearchPageView {...makeProps({ courses: [partner, basic], filteredCourses: [partner, basic], filteredCoursesPreCategory: [partner, basic] })} />);
    await waitFor(() => expect(screen.getAllByTestId('box-course-card')).toHaveLength(2));
    expect(screen.queryByTestId('search-box-courses')).toBeNull();
    expect(screen.queryByText('Direkt buchbare Live-Praxiskurse')).toBeNull();
    const grid = screen.getByTestId('course-grid');
    expect(within(grid).getAllByTestId('box-course-card')).toHaveLength(2);
    expect(cardTitles()).toHaveLength(4);
    expect(screen.getByRole('status').textContent).toMatch(/4/);
    // Links: Verzeichnis → /courses/…, Kurs-in-a-Box → /k/<slug>
    expect(within(grid).getByRole('link', { name: /KI im Büroalltag/ }).getAttribute('href')).toBe('/k/ki-im-buero');
    expect(within(grid).getByRole('link', { name: /Excel für Profis/ }).getAttribute('href')).toBe('/courses/test/p1');
  });

  it('bezahlter Partner bleibt vorne', async () => {
    vi.stubEnv('VITE_ENABLE_KURS_IN_A_BOX', 'true');
    mockList();
    render(<SearchPageView {...makeProps({ courses: [basic, partner], filteredCourses: [basic, partner], filteredCoursesPreCategory: [basic, partner] })} />);
    await waitFor(() => expect(screen.getAllByTestId('box-course-card')).toHaveLength(2));
    expect(cardTitles()[0]).toBe('Excel für Profis');
  });

  it('Filter gelten auch für Kurs-in-a-Box (z. B. Freitext, Bereich, Preis)', async () => {
    vi.stubEnv('VITE_ENABLE_KURS_IN_A_BOX', 'true');
    mockList();
    const { unmount } = render(<SearchPageView {...makeProps({ searchQuery: 'töpfern', filteredCourses: [], courses: [basic] })} />);
    await waitFor(() => expect(screen.getAllByTestId('box-course-card')).toHaveLength(1));
    expect(screen.getByTestId('box-course-card').dataset.slug).toBe('toepfern-zh');
    unmount();
    render(<SearchPageView {...makeProps({ searchType: 'beruflich', filterPriceMax: '100', filteredCourses: [basic], courses: [basic] })} />);
    // KI-Kurs (CHF 214) ist teurer als CHF 100, Töpfern ist privat → keiner
    await new Promise((r) => setTimeout(r, 0));
    await waitFor(() => expect(cardTitles()).toEqual(['Excel Grundkurs']));
    expect(screen.queryByTestId('box-course-card')).toBeNull();
  });

  it('Bereich «IT & Digitales» (area=it_digitales) mit «ChatGPT»: KI-Kurs bleibt in der Liste', async () => {
    vi.stubEnv('VITE_ENABLE_KURS_IN_A_BOX', 'true');
    mockList();
    render(<SearchPageView {...makeProps({ searchType: 'beruflich', searchArea: 'it_digitales', searchQuery: 'ChatGPT', filteredCourses: [], courses: [basic] })} />);
    await waitFor(() => expect(screen.getAllByTestId('box-course-card')).toHaveLength(1));
    expect(screen.getByTestId('box-course-card').dataset.slug).toBe('ki-im-buero');
  });

  it('ohne Schalter: Liste und Karten wie bisher, kein Abruf, keine Anbieter-Abzeichen', async () => {
    vi.stubEnv('VITE_ENABLE_KURS_IN_A_BOX', '');
    const fetchMock = mockList();
    render(<SearchPageView {...makeProps({ courses: [partner, basic], filteredCourses: [partner, basic], filteredCoursesPreCategory: [partner, basic] })} />);
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(cardTitles()).toHaveLength(2);
    expect(screen.queryByTestId('box-course-card')).toBeNull();
    expect(screen.queryByTestId('search-card-partner-badge')).toBeNull();
    expect(screen.queryByTestId('search-card-established-badge')).toBeNull();
  });
});

describe('Abzeichen auf den Suchkarten', () => {
  it('KursNavi-Partner (Pro/Premium/Enterprise), Etablierter Anbieter (Basic), Direkt buchbar (TWINT) + Geprüfter Praktiker', async () => {
    vi.stubEnv('VITE_ENABLE_KURS_IN_A_BOX', 'true');
    mockList();
    const pro = makeCourse('p2', 'Python Pro', { instructor_tier: 'pro' });
    const enterprise = makeCourse('p3', 'SAP Enterprise', { instructor_tier: 'enterprise' });
    const list = [partner, pro, enterprise, basic];
    render(<SearchPageView {...makeProps({ courses: list, filteredCourses: list, filteredCoursesPreCategory: list })} />);
    await waitFor(() => expect(screen.getAllByTestId('box-course-card')).toHaveLength(2));
    const cardOf = (title) => screen.getByRole('heading', { name: title }).closest('article');
    for (const title of ['Excel für Profis', 'Python Pro', 'SAP Enterprise']) {
      expect(within(cardOf(title)).getByTestId('search-card-partner-badge').textContent).toBe('KursNavi-Partner');
      expect(within(cardOf(title)).queryByTestId('search-card-established-badge')).toBeNull();
    }
    expect(within(cardOf('Excel Grundkurs')).getByTestId('search-card-established-badge').textContent).toBe('Etablierter Anbieter');
    const ki = cardOf('KI im Büroalltag');
    expect(within(ki).getByTestId('box-course-badge').textContent).toBe('Direkt buchbar (TWINT)');
    expect(within(ki).getByTestId('box-course-verified-badge').textContent).toBe('Geprüfter Praktiker');
    expect(within(cardOf('Töpfern für Einsteiger')).queryByTestId('box-course-verified-badge')).toBeNull();
  });
});

describe('Ranking', () => {
  it('Kurs-in-a-Box ohne Hervorhebungs-Bonus: bezahlte Partner stehen bei gleicher Relevanz immer vorne', () => {
    const box = BOX_CARDS.map(toBoxSearchItem);
    const prio = [makeCourse('p1', 'A', { is_prio: true }), makeCourse('p2', 'B', { is_prio: true })];
    const basics = [makeCourse('c1', 'C'), makeCourse('c2', 'D')];
    for (const seed of [0.01, 0.3, 0.6, 0.99]) {
      const sorted = sortCoursesByRelevance([...basics, ...box, ...prio], { seed });
      expect(sorted.slice(0, 2).every((c) => c.is_prio)).toBe(true);
      expect(sorted).toHaveLength(6);
    }
  });

  it('Titeltreffer schlägt Hervorhebung auch für Kurs-in-a-Box (Relevanz zuerst, wie bisher)', () => {
    const box = BOX_CARDS.map(toBoxSearchItem);
    const sorted = sortCoursesByRelevance([makeCourse('p1', 'Office-Grundlagen', { is_prio: true, keywords: 'ki' }), ...box], { query: 'KI im Büroalltag', seed: 0.5 });
    expect(sorted[0].title).toBe('KI im Büroalltag');
  });
});
