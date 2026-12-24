/**
 * «Kurs wünschen» in der Kurssuche: Karte bei 0–3 Treffern, dezenter
 * Balken am Ende jeder längeren Liste – nur mit Kurs-in-a-Box-Schalter.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';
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

const basic = makeCourse('c1', 'Excel Grundkurs');
const many = ['a', 'b', 'c', 'd'].map((id) => makeCourse(id, `Excel ${id}`));

beforeEach(() => {
  resetBoxCourseCardsCache();
  window.history.replaceState({}, '', '/search');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('«Kurs wünschen» in der Suche', () => {
  it('0 Treffer: prominente Karte mit Link inkl. Suchbegriff', async () => {
    vi.stubEnv('VITE_ENABLE_KURS_IN_A_BOX', 'true');
    mockList([]);
    render(<SearchPageView {...makeProps({ searchQuery: 'ChatGPT für HR', courses: [basic], filteredCourses: [] })} />);
    const card = await screen.findByTestId('wish-prompt-card');
    expect(card.textContent).toContain('Keinen passenden Kurs gefunden?');
    expect(card.textContent).toContain('Wünsch dir deinen Kurs – wir finden eine Kursleitung für dich!');
    const link = screen.getByTestId('wish-prompt-card-link');
    expect(link.getAttribute('href')).toBe('/kurs-wuenschen?q=ChatGPT%20f%C3%BCr%20HR');
    expect(screen.queryByTestId('wish-prompt-bar')).toBeNull();
    fireEvent.click(link);
    expect(window.location.pathname).toBe('/kurs-wuenschen');
    expect(new URLSearchParams(window.location.search).get('q')).toBe('ChatGPT für HR');
  });

  it('1–3 Treffer: ebenfalls die Karte unter der Liste', async () => {
    vi.stubEnv('VITE_ENABLE_KURS_IN_A_BOX', 'true');
    mockList([]);
    render(<SearchPageView {...makeProps({ courses: [basic], filteredCourses: [basic], filteredCoursesPreCategory: [basic] })} />);
    expect(await screen.findByTestId('wish-prompt-card')).toBeTruthy();
  });

  it('mehr als 3 Treffer: nur der dezente 1-Zeilen-Balken am Ende der Liste', async () => {
    vi.stubEnv('VITE_ENABLE_KURS_IN_A_BOX', 'true');
    mockList([]);
    render(<SearchPageView {...makeProps({ searchQuery: 'Excel', courses: many, filteredCourses: many, filteredCoursesPreCategory: many })} />);
    const bar = await screen.findByTestId('wish-prompt-bar');
    expect(bar.getAttribute('href')).toBe('/kurs-wuenschen?q=Excel');
    expect(screen.queryByTestId('wish-prompt-card')).toBeNull();
  });

  it('ohne Schalter: kein Hinweis', async () => {
    mockList([]);
    render(<SearchPageView {...makeProps({ courses: [basic], filteredCourses: [] })} />);
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByTestId('wish-prompt-card')).toBeNull();
    expect(screen.queryByTestId('wish-prompt-bar')).toBeNull();
  });
});
