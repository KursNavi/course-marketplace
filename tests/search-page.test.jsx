/**
 * Tests for SearchPageView UX improvements:
 *   1. Results counter pluralisation (0 / 1 / n)
 *   2. Empty State A (no matches) vs B (catalog empty) selection
 *   3. "Filter zurücksetzen" resets all filters to defaults
 *   4. Scroll-to-results fires on filter change
 *   5. Filter chips for all active filters
 *   6. Price filter validation
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';

// --- Mocks for external modules ---
vi.mock('../src/hooks/useTaxonomy', () => ({
  useTaxonomy: () => ({ areas: [], types: [], specialties: [], focuses: [], courseCounts: { level1: {}, level2: {}, level3: {}, level4: {} } }),
}));
const { mockSupabaseInsert } = vi.hoisted(() => ({
  mockSupabaseInsert: vi.fn(() => Promise.resolve({ error: null })),
}));
vi.mock('../src/lib/supabase', () => ({
  supabase: { from: () => ({ insert: mockSupabaseInsert }) },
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
  getPriceLabel: (course) => course?.price ? `CHF ${course.price}` : 'Preis auf Anfrage',
}));
vi.mock('../src/lib/imageUtils', () => ({
  DEFAULT_COURSE_IMAGE: '/placeholder.jpg',
}));

const { mockFetchPublishedThemeWorldAreaLabels } = vi.hoisted(() => ({
  mockFetchPublishedThemeWorldAreaLabels: vi.fn(),
}));
const { mockTrackCourseCardCta } = vi.hoisted(() => ({
  mockTrackCourseCardCta: vi.fn(),
}));

vi.mock('../src/lib/themeWorldService', () => ({
  fetchPublishedThemeWorldAreaLabels: mockFetchPublishedThemeWorldAreaLabels,
}));
vi.mock('../src/lib/analytics', () => ({
  trackCourseCardCta: mockTrackCourseCardCta,
  trackSearch: vi.fn(),
}));

import SearchPageView from '../src/components/SearchPageView';

beforeEach(() => {
  mockFetchPublishedThemeWorldAreaLabels.mockResolvedValue(new Map());
  mockTrackCourseCardCta.mockClear();
  window.sessionStorage.clear();
  window.history.replaceState({}, '', '/search');
});

// --- Helper: build default props (all required by SearchPageView) ---
function makeProps(overrides = {}) {
  const noop = () => {};
  return {
    courses: [],
    filteredCoursesPreCategory: [],
    searchQuery: '', setSearchQuery: vi.fn(),
    searchType: '', setSearchType: vi.fn(),
    searchArea: '', setSearchArea: vi.fn(),
    searchSpecialty: '', setSearchSpecialty: vi.fn(),
    searchFocus: '', setSearchFocus: vi.fn(),
    selectedLocations: [], setSelectedLocations: vi.fn(),
    locMenuOpen: false, setLocMenuOpen: noop, locMenuRef: { current: null },
    loading: false,
    filteredCourses: [],
    setSelectedCourse: noop, setView: noop,
    t: { search_refine: 'Suche verfeinern…', currency: 'CHF', lbl_max_price: 'Max', opt_all_levels: 'Alle', lbl_professional_filter: 'Verifiziert', lbl_direct_booking_filter: 'Direkt' },
    filterDateFrom: '', setFilterDateFrom: vi.fn(),
    filterDateTo: '', setFilterDateTo: vi.fn(),
    filterPriceMax: '', setFilterPriceMax: vi.fn(),
    filterLevel: 'All', setFilterLevel: vi.fn(),
    filterPro: false, setFilterPro: vi.fn(),
    filterDirectBooking: false, setFilterDirectBooking: vi.fn(),
    selectedLanguages: [], setSelectedLanguages: vi.fn(),
    langMenuOpen: false, setLangMenuOpen: noop, langMenuRef: { current: null },
    selectedDeliveryTypes: [], setSelectedDeliveryTypes: vi.fn(),
    deliveryMenuOpen: false, setDeliveryMenuOpen: noop, deliveryMenuRef: { current: null },
    savedCourseIds: [], onToggleSaveCourse: noop,
    user: null,
    selectedSaule: '', setSelectedSaule: vi.fn(),
    selectedKursart: '', setSelectedKursart: vi.fn(),
    fetchError: false, onRetry: vi.fn(),
    setSelectedCatPath: vi.fn(),
    autoType: false, setAutoType: vi.fn(),
    ...overrides,
  };
}

// Helper: minimal course object
function makeCourse(id, title = 'Testkurs', type = 'professionell') {
  return {
    id,
    title,
    status: 'published',
    image_url: null,
    canton: 'Zürich',
    instructor_name: 'Test Trainer',
    booking_type: 'platform',
    price: 100,
    delivery_types: ['presence'],
    all_categories: [{ category_type: type, category_type_label: 'Beruflich', category_area: 'it_digital', category_area_label: 'IT & Digitales' }],
    created_at: new Date().toISOString(),
  };
}

describe('Lead CTA on search cards', () => {
  it('opens the selected lead course and hands the inquiry intent to the detail view', () => {
    const course = { ...makeCourse('lead-1', 'Keramikkurs'), booking_type: 'lead' };
    const setSelectedCourse = vi.fn();
    const setView = vi.fn();

    render(<SearchPageView {...makeProps({
      courses: [course],
      filteredCourses: [course],
      filteredCoursesPreCategory: [course],
      setSelectedCourse,
      setView,
    })} />);

    const cta = screen.getByTestId('lead-search-card-cta-lead-1');
    expect(cta).toHaveTextContent('Unverbindlich anfragen');
    expect(cta).toHaveClass('border-orange-300', 'min-h-10');
    expect(cta).not.toHaveClass('bg-primary');

    fireEvent.click(cta);

    expect(mockTrackCourseCardCta).toHaveBeenCalledWith(course, 'search_card');
    expect(window.sessionStorage.getItem('kn_open_lead_course')).toBe('lead-1');
    expect(setSelectedCourse).toHaveBeenCalledWith(course);
    expect(setView).toHaveBeenCalledWith('detail');
    expect(window.location.pathname).toBe('/courses/test/lead-1');
  });

  it.each([
    ['Ctrl', { ctrlKey: true }],
    ['Cmd', { metaKey: true }],
    ['Shift', { shiftKey: true }],
    ['Alt', { altKey: true }],
  ])('does not track or set inquiry intent for %s-clicks', (_modifier, modifiers) => {
    const course = { ...makeCourse('lead-modifier'), booking_type: 'lead' };
    const setSelectedCourse = vi.fn();
    const setView = vi.fn();

    render(<SearchPageView {...makeProps({
      courses: [course],
      filteredCourses: [course],
      filteredCoursesPreCategory: [course],
      setSelectedCourse,
      setView,
    })} />);

    fireEvent.click(screen.getByTestId('lead-search-card-cta-lead-modifier'), modifiers);

    expect(mockTrackCourseCardCta).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem('kn_open_lead_course')).toBeNull();
    expect(setSelectedCourse).not.toHaveBeenCalled();
    expect(setView).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/search');
  });

  it('keeps the save control outside the course link', () => {
    const course = { ...makeCourse('lead-2'), booking_type: 'lead' };
    render(<SearchPageView {...makeProps({
      courses: [course],
      filteredCourses: [course],
      filteredCoursesPreCategory: [course],
    })} />);

    const saveButton = screen.getByRole('button', { name: 'Kurs merken' });
    expect(saveButton.closest('a')).toBeNull();
  });
});

// ===================== 1. RESULTS COUNTER =====================
describe('Results counter', () => {
  it('shows "0 Ergebnisse" when filteredCourses is empty and catalog has courses', () => {
    const props = makeProps({
      courses: [makeCourse('1')],
      filteredCourses: [],
    });
    render(<SearchPageView {...props} />);
    expect(screen.getByTestId('results-counter')).toHaveTextContent('0 Ergebnisse');
  });

  it('shows "1 Ergebnis" for exactly one result', () => {
    const c = makeCourse('1');
    const props = makeProps({
      courses: [c],
      filteredCourses: [c],
      filteredCoursesPreCategory: [c],
    });
    render(<SearchPageView {...props} />);
    expect(screen.getByTestId('results-counter')).toHaveTextContent('1 Ergebnis');
  });

  it('shows "N Ergebnisse" for multiple results', () => {
    const courses = [makeCourse('1'), makeCourse('2'), makeCourse('3')];
    const props = makeProps({
      courses,
      filteredCourses: courses,
      filteredCoursesPreCategory: courses,
    });
    render(<SearchPageView {...props} />);
    expect(screen.getByTestId('results-counter')).toHaveTextContent('3 Ergebnisse');
  });

  it('shows search query context when text search is active', () => {
    const courses = [makeCourse('1', 'Yoga Kurs')];
    const props = makeProps({
      courses,
      filteredCourses: courses,
      filteredCoursesPreCategory: courses,
      searchQuery: 'Yoga',
    });
    render(<SearchPageView {...props} />);
    const counter = screen.getByTestId('results-counter');
    expect(counter).toHaveTextContent('1 Ergebnis');
    expect(counter).toHaveTextContent('Yoga');
  });

  it('shows loading text when loading is true', () => {
    const props = makeProps({ loading: true });
    render(<SearchPageView {...props} />);
    expect(screen.getByTestId('results-counter')).toHaveTextContent('Lade');
  });
});

// ===================== 2. EMPTY STATE SELECTION =====================
describe('Empty state differentiation', () => {
  it('shows "Keine Treffer" (State A) when catalog has courses but filters yield 0', () => {
    const props = makeProps({
      courses: [makeCourse('1')],
      filteredCourses: [],
      filteredCoursesPreCategory: [],
    });
    render(<SearchPageView {...props} />);
    expect(screen.getByTestId('empty-no-matches')).toBeInTheDocument();
    expect(screen.queryByTestId('empty-catalog')).not.toBeInTheDocument();
  });

  it('shows "Kursangebot im Aufbau" (State B) when catalog is genuinely empty', () => {
    const props = makeProps({
      courses: [],
      filteredCourses: [],
      filteredCoursesPreCategory: [],
    });
    render(<SearchPageView {...props} />);
    expect(screen.getByTestId('empty-catalog')).toBeInTheDocument();
    expect(screen.queryByTestId('empty-no-matches')).not.toBeInTheDocument();
  });

  it('shows State A even with searchType set, if courses exist in that type', () => {
    const c = makeCourse('1', 'Test', 'professionell');
    const props = makeProps({
      courses: [c],
      filteredCourses: [],
      filteredCoursesPreCategory: [],
      searchType: 'beruflich', // maps to dbSearchType 'professionell'
      searchQuery: 'asfjldsk',
    });
    render(<SearchPageView {...props} />);
    expect(screen.getByTestId('empty-no-matches')).toBeInTheDocument();
    expect(screen.queryByTestId('empty-catalog')).not.toBeInTheDocument();
    // Should show the nonsense query text
    expect(screen.getByTestId('empty-no-matches')).toHaveTextContent('asfjldsk');
  });

  it('shows error state when fetchError is true', () => {
    const props = makeProps({ fetchError: true });
    render(<SearchPageView {...props} />);
    expect(screen.getByTestId('error-state')).toBeInTheDocument();
  });
});

// ===================== 2b. SEO ROBOTS STATE =====================
describe('SEO robots state', () => {
  it('keeps /search indexable while the course catalogue is loading', () => {
    render(<SearchPageView {...makeProps({ loading: true })} />);

    expect(document.querySelector('meta[name="robots"]')?.content).not.toBe('noindex,follow');
  });

  it('sets noindex only after loading completed with no results', () => {
    render(<SearchPageView {...makeProps({ loading: false })} />);

    expect(document.querySelector('meta[name="robots"]')?.content).toBe('noindex,follow');
  });
});

// ===================== 3. FILTER RESET =====================
describe('Filter reset', () => {
  it('resets real filters but preserves searchType (segment context)', () => {
    const setters = {
      setSearchType: vi.fn(),
      setSearchArea: vi.fn(),
      setSearchSpecialty: vi.fn(),
      setSearchFocus: vi.fn(),
      setSelectedLocations: vi.fn(),
      setSearchQuery: vi.fn(),
      setFilterDateFrom: vi.fn(),
      setFilterDateTo: vi.fn(),
      setFilterPriceMax: vi.fn(),
      setFilterLevel: vi.fn(),
      setFilterPro: vi.fn(),
      setFilterDirectBooking: vi.fn(),
      setSelectedSaule: vi.fn(),
      setSelectedLanguages: vi.fn(),
      setSelectedDeliveryTypes: vi.fn(),
      setSelectedCatPath: vi.fn(),
    };

    const props = makeProps({
      ...setters,
      searchType: 'beruflich', // active segment — should be PRESERVED after reset
      courses: [makeCourse('1')],
      filteredCourses: [],
    });
    render(<SearchPageView {...props} />);

    const btn = screen.getByTestId('btn-reset-filters');
    fireEvent.click(btn);

    // searchType MUST NOT be cleared — it is segment context, not a filter
    expect(setters.setSearchType).not.toHaveBeenCalled();

    // All real filters must be reset
    expect(setters.setSearchArea).toHaveBeenCalledWith('');
    expect(setters.setSearchQuery).toHaveBeenCalledWith('');
    expect(setters.setSelectedLocations).toHaveBeenCalledWith([]);
    expect(setters.setFilterPro).toHaveBeenCalledWith(false);
    expect(setters.setFilterDirectBooking).toHaveBeenCalledWith(false);
    expect(setters.setFilterLevel).toHaveBeenCalledWith('All');
    expect(setters.setSelectedSaule).toHaveBeenCalledWith('');
    expect(setters.setSelectedLanguages).toHaveBeenCalledWith([]);
    expect(setters.setSelectedDeliveryTypes).toHaveBeenCalledWith([]);
    expect(setters.setSelectedCatPath).toHaveBeenCalledWith([]);
  });
});

// ===================== 4. SCROLL TO RESULTS =====================
describe('Scroll to results', () => {
  it('does NOT auto-scroll to results on filter change (user stays put, scrolls manually when done)', () => {
    const c1 = makeCourse('1');
    const c2 = makeCourse('2');

    const props = makeProps({
      courses: [c1, c2],
      filteredCourses: [c1, c2],
      filteredCoursesPreCategory: [c1, c2],
      loading: false,
    });

    const { rerender } = render(<SearchPageView {...props} />);

    // Spy on scrollIntoView of the results container
    const resultsEl = screen.getByTestId('results-counter').closest('main');
    const scrollSpy = vi.fn();
    if (resultsEl) resultsEl.scrollIntoView = scrollSpy;

    // Re-render with different filteredCourses (a filter/category/search change) — this must
    // NOT jump the page to the results on its own, since the user may not be done refining yet.
    rerender(<SearchPageView {...props} filteredCourses={[c1]} />);

    expect(scrollSpy).not.toHaveBeenCalled();
  });
});

// ===================== 5. FILTER CHIPS =====================
describe('Filter chips', () => {
  it('shows delivery type chips when delivery types are selected', () => {
    const c = makeCourse('1');
    const props = makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      selectedDeliveryTypes: ['presence', 'online_live'],
    });
    render(<SearchPageView {...props} />);
    const chips = screen.getByTestId('filter-chips');
    expect(chips).toHaveTextContent('Präsenz');
    expect(chips).toHaveTextContent('Online Live');
  });

  it('shows price max chip when price filter is set', () => {
    const c = makeCourse('1');
    const props = makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      filterPriceMax: '500',
    });
    render(<SearchPageView {...props} />);
    const chips = screen.getByTestId('filter-chips');
    expect(chips).toHaveTextContent('Max CHF');
    expect(chips).toHaveTextContent('500');
  });

  it('shows Verifiziert (not Pro) and direct booking chips when toggled', () => {
    const c = makeCourse('1');
    const props = makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      filterPro: true, filterDirectBooking: true,
    });
    render(<SearchPageView {...props} />);
    const chips = screen.getByTestId('filter-chips');
    expect(chips).toHaveTextContent('Verifiziert');
    expect(chips).not.toHaveTextContent('Pro');
    expect(chips).toHaveTextContent('Direkt');
  });

  it('shows level chip when level is not "All"', () => {
    const c = makeCourse('1');
    const props = makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      filterLevel: 'beginner',
    });
    render(<SearchPageView {...props} />);
    expect(screen.getByTestId('filter-chips')).toHaveTextContent('Einsteiger');
  });

  it('shows date range chips', () => {
    const c = makeCourse('1');
    const props = makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      filterDateFrom: '2026-01-01', filterDateTo: '2026-06-30',
    });
    render(<SearchPageView {...props} />);
    const chips = screen.getByTestId('filter-chips');
    expect(chips).toHaveTextContent('Ab 2026-01-01');
    expect(chips).toHaveTextContent('Bis 2026-06-30');
  });

  it('removes delivery type chip on click', () => {
    const setDT = vi.fn();
    const c = makeCourse('1');
    const props = makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      selectedDeliveryTypes: ['presence', 'online_live'],
      setSelectedDeliveryTypes: setDT,
    });
    render(<SearchPageView {...props} />);
    const chips = screen.getByTestId('filter-chips');
    // Click the Präsenz chip
    const presenceChip = Array.from(chips.querySelectorAll('span')).find(el => el.textContent.includes('Präsenz'));
    fireEvent.click(presenceChip);
    expect(setDT).toHaveBeenCalledWith(['online_live']);
  });

  it('does not show chip container when no filters are active', () => {
    const c = makeCourse('1');
    const props = makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
    });
    render(<SearchPageView {...props} />);
    expect(screen.queryByTestId('filter-chips')).not.toBeInTheDocument();
  });

  it('does NOT show the segment type as a filter chip (type is context, not filter)', () => {
    const c = makeCourse('1');
    const props = makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'beruflich',
    });
    render(<SearchPageView {...props} />);
    // No filter chips should appear from searchType alone
    expect(screen.queryByTestId('filter-chips')).not.toBeInTheDocument();
  });

});

// ===================== 6. PRICE VALIDATION =====================
// ===================== 7. RANKING LOGIC (v5.0) =====================
describe('Ranking logic v5.0', () => {
  // Helper: build a course with specific ranking flags
  function makeRankedCourse(id, title, { isPrio = false, isPro = false } = {}) {
    return {
      ...makeCourse(id, title),
      is_prio: isPrio,
      is_pro: isPro,
    };
  }

  it('free courses (no is_prio, no is_pro) still appear in the course grid', () => {
    const c = makeRankedCourse('free1', 'Freier Kurs');
    const props = makeProps({
      courses: [c],
      filteredCourses: [c],
      filteredCoursesPreCategory: [c],
    });
    render(<SearchPageView {...props} />);
    expect(screen.getByTestId('course-grid')).toHaveTextContent('Freier Kurs');
  });

  it('is_prio course always ranks before a non-prio course', () => {
    // Prio-Kurs hat Score 1.2 + jitter, Standard-Kurs hat 1.0 + jitter.
    // Da jitter max 0.15 ist, übertrumpft der Prio-Bonus (0.2) immer das Jitter-Maximum.
    const stdCourse = makeRankedCourse('std1', 'Standard Kurs', { isPrio: false, isPro: false });
    const prioCourse = makeRankedCourse('prio1', 'Prio Kurs', { isPrio: true, isPro: false });
    const courses = [stdCourse, prioCourse]; // stdCourse comes first in input
    const props = makeProps({
      courses,
      filteredCourses: courses,
      filteredCoursesPreCategory: courses,
    });
    render(<SearchPageView {...props} />);
    const grid = screen.getByTestId('course-grid');
    const allTitles = grid.querySelectorAll('[aria-label], a');
    const gridText = grid.textContent;
    const prioPos = gridText.indexOf('Prio Kurs');
    const stdPos = gridText.indexOf('Standard Kurs');
    expect(prioPos).toBeGreaterThanOrEqual(0);
    expect(stdPos).toBeGreaterThanOrEqual(0);
    expect(prioPos).toBeLessThan(stdPos); // Prio kommt zuerst
  });

  it('is_pro (verified) without is_prio does NOT rank above a plain non-prio course consistently', () => {
    // Beide Kurse haben Score 1.0 + Jitter — kein Unterschied durch Verifizierung.
    // Wir prüfen nur, dass der Pro-Kurs sichtbar ist (kein Filter-Ausschluss).
    const plain = makeRankedCourse('plain1', 'Normaler Kurs', { isPrio: false, isPro: false });
    const proOnly = makeRankedCourse('pro1', 'Verifizierter Kurs', { isPrio: false, isPro: true });
    const courses = [plain, proOnly];
    const props = makeProps({
      courses,
      filteredCourses: courses,
      filteredCoursesPreCategory: courses,
    });
    render(<SearchPageView {...props} />);
    const grid = screen.getByTestId('course-grid');
    expect(grid).toHaveTextContent('Normaler Kurs');
    expect(grid).toHaveTextContent('Verifizierter Kurs');
  });

  it('is_prio + is_pro course ranks same as is_prio-only course (both get 1.2x)', () => {
    // Zwei Prio-Kurse: einer auch verifiziert. Beide sollen denselben Basis-Score 1.2x haben.
    const prioOnly = makeRankedCourse('prio2', 'Nur Prio', { isPrio: true, isPro: false });
    const prioAndPro = makeRankedCourse('prio3', 'Prio und Verifiziert', { isPrio: true, isPro: true });
    // Standard-Kurs als Kontrolle: muss immer nach beiden Prio-Kursen erscheinen
    const std = makeRankedCourse('std2', 'Standard Kurs 2', { isPrio: false, isPro: false });
    const courses = [std, prioOnly, prioAndPro];
    const props = makeProps({
      courses,
      filteredCourses: courses,
      filteredCoursesPreCategory: courses,
    });
    render(<SearchPageView {...props} />);
    const grid = screen.getByTestId('course-grid');
    const gridText = grid.textContent;
    const stdPos = gridText.indexOf('Standard Kurs 2');
    const prioOnlyPos = gridText.indexOf('Nur Prio');
    const prioAndProPos = gridText.indexOf('Prio und Verifiziert');
    // Beide Prio-Kurse kommen vor dem Standard-Kurs
    expect(prioOnlyPos).toBeLessThan(stdPos);
    expect(prioAndProPos).toBeLessThan(stdPos);
  });
});


describe('Price filter validation', () => {
  it('shows German placeholder "Beliebig" instead of "Any"', () => {
    const c = makeCourse('1');
    const props = makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
    });
    render(<SearchPageView {...props} />);
    // Price input is in the "Weitere Filter" section — open it first
    const weitereBtn = screen.getByTestId('btn-weitere-filter');
    fireEvent.click(weitereBtn);
    expect(screen.getByPlaceholderText('Beliebig')).toBeInTheDocument();
  });

  it('has min="0" attribute on price input', () => {
    const c = makeCourse('1');
    const props = makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
    });
    render(<SearchPageView {...props} />);
    // Price input is in the "Weitere Filter" section — open it first
    const weitereBtn = screen.getByTestId('btn-weitere-filter');
    fireEvent.click(weitereBtn);
    const priceInput = screen.getByPlaceholderText('Beliebig');
    expect(priceInput).toHaveAttribute('min', '0');
  });
});

// ===================== 8. VERIFIZIERT-BADGE =====================
describe('Verifiziert-Badge auf Kurskarten', () => {
  function makeVerifiedCourse(id = 'v1', title = 'Verifizierter Yoga Kurs') {
    return {
      ...makeCourse(id, title),
      instructor_verified: true,
      is_pro: true,
    };
  }

  it('zeigt "Verifiziert"-Badge auf der Kurskarte wenn instructor_verified=true', () => {
    const c = makeVerifiedCourse();
    const props = makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
    });
    render(<SearchPageView {...props} />);
    const grid = screen.getByTestId('course-grid');
    expect(grid).toHaveTextContent('Verifiziert');
  });

  it('zeigt keinen "Featured"-Badge auf der Kurskarte', () => {
    const c = makeVerifiedCourse();
    const props = makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
    });
    render(<SearchPageView {...props} />);
    const grid = screen.getByTestId('course-grid');
    expect(grid).not.toHaveTextContent('Featured');
  });

  it('zeigt kein "Verifiziert"-Badge wenn instructor_verified=false', () => {
    const c = { ...makeCourse('u1', 'Nicht verifiziert'), instructor_verified: false, is_pro: false };
    const props = makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
    });
    render(<SearchPageView {...props} />);
    const grid = screen.getByTestId('course-grid');
    expect(grid).not.toHaveTextContent('Verifiziert');
  });

  it('Verifiziert-Filter-Chip heisst "Verifiziert", nicht "Pro" oder "Featured"', () => {
    const c = makeVerifiedCourse();
    const props = makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      filterPro: true,
    });
    render(<SearchPageView {...props} />);
    const chips = screen.getByTestId('filter-chips');
    expect(chips).toHaveTextContent('Verifiziert');
    expect(chips).not.toHaveTextContent('Featured');
  });
});

// ===================== 9. SEGMENT CONTEXT BANNER =====================
describe('Segment context (no redundant banner)', () => {
  it('does NOT show segment type as filter chip when type is set', () => {
    const c = makeCourse('1');
    render(<SearchPageView {...makeProps({ courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c], searchType: 'privat_hobby' })} />);
    // No chip container should appear if only type is active (no real filters)
    expect(screen.queryByTestId('filter-chips')).not.toBeInTheDocument();
  });

  it('does NOT show auto-type hint when autoType prop is false (default)', () => {
    const c = makeCourse('1');
    render(<SearchPageView {...makeProps({ courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c], searchType: 'privat_hobby', autoType: false })} />);
    expect(screen.queryByTestId('autotype-hint-label')).not.toBeInTheDocument();
  });

  it('shows auto-type hint when autoType prop is true', () => {
    const c = makeCourse('1');
    render(<SearchPageView {...makeProps({ courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c], searchType: 'privat_hobby', autoType: true })} />);
    expect(screen.getByTestId('autotype-hint-label')).toBeInTheDocument();
    // Switch buttons for other segments should appear
    expect(screen.getByTestId('switch-segment-beruflich')).toBeInTheDocument();
    expect(screen.getByTestId('switch-segment-kinder_jugend')).toBeInTheDocument();
  });

  it('does NOT render select-bereich (area now uses segment-specific testids in Weitere Filter)', () => {
    const c = makeCourse('1');
    render(<SearchPageView {...makeProps({ courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c], searchType: 'beruflich' })} />);
    expect(document.querySelector('[data-testid="select-bereich"]')).not.toBeInTheDocument();
  });
});

// ===================== 9b. DYNAMIC THEME WORLD SEARCH HEADER =====================
describe('Dynamic theme world search header', () => {
  it('uses the published readable area label as H1 for a dynamic area with location, delivery, specialty and focus filters', async () => {
    mockFetchPublishedThemeWorldAreaLabels.mockResolvedValue(new Map([
      ['kreativ_gestalten', 'Kreativ & Gestalten'],
    ]));

    render(<SearchPageView {...makeProps({
      searchType: 'privat_hobby',
      searchArea: 'kreativ_gestalten',
      selectedLocations: ['Zürich'],
      selectedDeliveryTypes: ['presence'],
      searchSpecialty: 'Malen',
      searchFocus: 'Aquarell',
    })} />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'Kreativ & Gestalten' })).toBeInTheDocument();
    });
    expect(screen.queryByRole('heading', { level: 1, name: 'Entdecke neue Leidenschaften' })).not.toBeInTheDocument();
  });

  it('keeps the specific static Sport header ahead of a published theme world label', () => {
    mockFetchPublishedThemeWorldAreaLabels.mockResolvedValue(new Map([
      ['sport_fitness_beruf', 'Sport & Fitness'],
    ]));

    render(<SearchPageView {...makeProps({
      searchType: 'beruflich',
      searchArea: 'sport_fitness_beruf',
      selectedLocations: ['Zürich'],
      selectedDeliveryTypes: ['presence'],
      searchSpecialty: 'Fitness-Trainer-Ausbildung',
      searchFocus: 'Basis-Ausbildung',
    })} />);

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Fitness-Trainer-Basis-Ausbildungen in Zürich');
  });
});

// ===================== 10. AUTO-HINT BAR =====================
describe('Auto-hint bar (separate from segment banner)', () => {
  it('renders autotype-hint-bar when autoType=true and searchType is set', () => {
    const c = makeCourse('1');
    render(<SearchPageView {...makeProps({ courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c], searchType: 'privat_hobby', autoType: true })} />);
    expect(screen.getByTestId('autotype-hint-bar')).toBeInTheDocument();
  });

  it('does NOT render autotype-hint-bar when autoType=false', () => {
    const c = makeCourse('1');
    render(<SearchPageView {...makeProps({ courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c], searchType: 'privat_hobby', autoType: false })} />);
    expect(screen.queryByTestId('autotype-hint-bar')).not.toBeInTheDocument();
  });

  it('does NOT render autotype-hint-bar when no searchType (even if autoType=true)', () => {
    const c = makeCourse('1');
    render(<SearchPageView {...makeProps({ courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c], searchType: '', autoType: true })} />);
    expect(screen.queryByTestId('autotype-hint-bar')).not.toBeInTheDocument();
  });
});

// ===================== 11. RESET BUTTON IN CHIP ZONE =====================
describe('Alle zurücksetzen button in chip zone', () => {
  it('shows btn-reset-all-chips when a location filter is active', () => {
    const c = makeCourse('1');
    render(<SearchPageView {...makeProps({ courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c], selectedLocations: ['Zürich'] })} />);
    expect(screen.getByTestId('btn-reset-all-chips')).toBeInTheDocument();
  });

  it('shows btn-reset-all-chips and searchQuery chip when only searchQuery is active', () => {
    const c = makeCourse('1');
    render(<SearchPageView {...makeProps({ courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c], searchQuery: 'Yoga' })} />);
    const chips = screen.getByTestId('filter-chips');
    expect(chips).toBeInTheDocument();
    expect(screen.getByTestId('btn-reset-all-chips')).toBeInTheDocument();
    // The searchQuery chip should display the query text
    expect(chips).toHaveTextContent('Yoga');
  });

  it('does NOT show chip container when no filters and no searchQuery', () => {
    const c = makeCourse('1');
    render(<SearchPageView {...makeProps({ courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c], searchQuery: '' })} />);
    // Still no chips if no real filter and no query
    expect(screen.queryByTestId('filter-chips')).not.toBeInTheDocument();
  });
});

// ===================== 12. LEVEL 2 TAXONOMY IN WEITERE FILTER =====================
describe('Level 2 taxonomy (Fachbereich/Themenwelt/Angebotsbereich) in Weitere Filter', () => {
  function makeCourseTyped(id, type, area) {
    return {
      id, title: `Kurs ${id}`, status: 'published', image_url: null, canton: 'Zürich',
      instructor_name: 'Trainer', booking_type: 'platform', price: 100,
      delivery_types: ['presence'],
      all_categories: [{ category_type: type, category_area: area }],
      created_at: new Date().toISOString(),
    };
  }

  it('shows select-fachbereich (not select-bereich) for beruflich type before an area is chosen', () => {
    const c = makeCourseTyped('1', 'professionell', 'it_digital');
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'beruflich', searchArea: '',
    })} />);
    expect(document.querySelector('[data-testid="select-fachbereich"]')).toBeInTheDocument();
    expect(document.querySelector('[data-testid="select-bereich"]')).not.toBeInTheDocument();
    expect(document.querySelector('[data-testid="select-themenwelt"]')).not.toBeInTheDocument();
    expect(document.querySelector('[data-testid="select-angebotsbereich"]')).not.toBeInTheDocument();
  });

  it('shows select-themenwelt for privat_hobby type before an area is chosen', () => {
    const c = makeCourseTyped('2', 'privat', 'yoga_pilates');
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'privat_hobby', searchArea: '',
    })} />);
    expect(document.querySelector('[data-testid="select-themenwelt"]')).toBeInTheDocument();
    expect(document.querySelector('[data-testid="select-bereich"]')).not.toBeInTheDocument();
    expect(document.querySelector('[data-testid="select-fachbereich"]')).not.toBeInTheDocument();
    expect(document.querySelector('[data-testid="select-angebotsbereich"]')).not.toBeInTheDocument();
  });

  it('shows select-angebotsbereich for kinder_jugend type before an area is chosen', () => {
    const c = makeCourseTyped('3', 'kinder', 'sport_bewegung');
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'kinder_jugend', searchArea: '',
    })} />);
    expect(document.querySelector('[data-testid="select-angebotsbereich"]')).toBeInTheDocument();
    expect(document.querySelector('[data-testid="select-bereich"]')).not.toBeInTheDocument();
    expect(document.querySelector('[data-testid="select-fachbereich"]')).not.toBeInTheDocument();
  });

  it('replaces select-fachbereich with a chip once an area is chosen (no redundant dropdown)', () => {
    const c = makeCourseTyped('1', 'professionell', 'it_digital');
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'beruflich', searchArea: 'it_digital',
    })} />);
    expect(document.querySelector('[data-testid="select-fachbereich"]')).not.toBeInTheDocument();
    expect(document.querySelector('[data-testid="desktop-area-chip"]')).toBeInTheDocument();
  });

  it('does NOT count area in secondaryFilterCount — area is now a primary filter', () => {
    const c = makeCourseTyped('1', 'professionell', 'it_digital');
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'beruflich', searchArea: 'it_digital',
    })} />);
    // Area moved to primary row — badge must NOT count it
    const btn = screen.getByTestId('btn-weitere-filter');
    expect(btn).not.toHaveTextContent('(1)');
    expect(btn).not.toHaveTextContent('(2)');
  });

  it('does NOT count specialty in secondaryFilterCount — specialty is a primary filter', () => {
    const c = makeCourseTyped('1', 'professionell', 'it_digital');
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'beruflich', searchArea: 'it_digital', searchSpecialty: 'Webentwicklung',
    })} />);
    // Neither area nor specialty are secondary — badge count stays 0
    const btn = screen.getByTestId('btn-weitere-filter');
    expect(btn).not.toHaveTextContent('(1)');
    expect(btn).not.toHaveTextContent('(2)');
  });

  it('area select not shown when no courses have areas for the segment', () => {
    // No courses → filteredCoursesPreCategory is empty → availableAreas = []
    render(<SearchPageView {...makeProps({
      courses: [], filteredCourses: [], filteredCoursesPreCategory: [],
      searchType: 'beruflich', searchArea: '',
      filterPriceMax: '100', // open Weitere Filter without area
    })} />);
    expect(document.querySelector('[data-testid="select-fachbereich"]')).not.toBeInTheDocument();
  });
});

// ===================== 13. CASCADE LOGIC IN WEITERE FILTER =====================
describe('Cascade logic: Fachbereich/Themenwelt/Angebotsbereich → Spezialgebiet → Fokus', () => {
  // Full taxonomy course helper
  function makeTaxCourse(id, type, area, specialty, focus) {
    return {
      id, title: `Kurs ${id}`, status: 'published', image_url: null, canton: 'Zürich',
      instructor_name: 'Trainer', booking_type: 'platform', price: 100,
      delivery_types: ['presence'],
      all_categories: [{
        category_type: type,
        category_area: area,
        category_specialty_label: specialty || null,
        category_focus_label: focus || null,
      }],
      created_at: new Date().toISOString(),
    };
  }

  it('select-specialty is not shown before an area is chosen (beruflich) — no redundant disabled field', () => {
    const c = makeTaxCourse('1', 'professionell', 'it_digital', 'Webentwicklung', null);
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'beruflich', searchArea: '',
      // Note: no filterPriceMax needed — taxonomy cascade is in the primary filter bar
    })} />);
    expect(document.querySelector('[data-testid="select-specialty"]')).not.toBeInTheDocument();
  });

  it('select-specialty is not shown before a Themenwelt is chosen (privat_hobby)', () => {
    const c = makeTaxCourse('2', 'privat', 'yoga_pilates', 'Yoga', null);
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'privat_hobby', searchArea: '',
    })} />);
    expect(document.querySelector('[data-testid="select-specialty"]')).not.toBeInTheDocument();
  });

  it('select-specialty is not shown before an Angebotsbereich is chosen (kinder_jugend)', () => {
    const c = makeTaxCourse('3', 'kinder', 'sport_bewegung', 'Fussball', null);
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'kinder_jugend', searchArea: '',
    })} />);
    expect(document.querySelector('[data-testid="select-specialty"]')).not.toBeInTheDocument();
  });

  it('select-specialty appears with options after area is selected', () => {
    const c = makeTaxCourse('1', 'professionell', 'it_digital', 'Webentwicklung', null);
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'beruflich', searchArea: 'it_digital',
    })} />);
    const sel = document.querySelector('[data-testid="select-specialty"]');
    expect(sel).toBeInTheDocument();
    expect(sel).not.toBeDisabled();
    expect(sel.querySelectorAll('option').length).toBeGreaterThan(1); // default + at least 1 option
    expect(sel).toHaveTextContent('Webentwicklung');
  });

  it('select-focus is not shown when area is set but no specialty chosen yet', () => {
    const c = makeTaxCourse('1', 'professionell', 'it_digital', 'Webentwicklung', 'Frontend');
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'beruflich', searchArea: 'it_digital', searchSpecialty: '',
    })} />);
    expect(document.querySelector('[data-testid="select-focus"]')).not.toBeInTheDocument();
  });

  it('select-focus is enabled and shows options after specialty is selected', () => {
    const c = makeTaxCourse('1', 'professionell', 'it_digital', 'Webentwicklung', 'Frontend');
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'beruflich', searchArea: 'it_digital', searchSpecialty: 'Webentwicklung',
    })} />);
    const sel = document.querySelector('[data-testid="select-focus"]');
    expect(sel).not.toBeDisabled();
    expect(sel).toHaveTextContent('Frontend');
  });

  it('clicking the area chip calls setSearchArea/Specialty/Focus("") — removes the whole selection', () => {
    const setArea = vi.fn();
    const setSpec = vi.fn();
    const setFocus = vi.fn();
    const c = makeTaxCourse('1', 'professionell', 'it_digital', 'Webentwicklung', 'Frontend');
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'beruflich', searchArea: 'it_digital',
      searchSpecialty: 'Webentwicklung', searchFocus: 'Frontend',
      setSearchArea: setArea, setSearchSpecialty: setSpec, setSearchFocus: setFocus,
    })} />);
    fireEvent.click(document.querySelector('[data-testid="desktop-area-chip"]'));
    expect(setArea).toHaveBeenCalledWith('');
    expect(setSpec).toHaveBeenCalledWith('');
    expect(setFocus).toHaveBeenCalledWith('');
  });

  it('clicking the specialty chip calls setSearchSpecialty/Focus("") — removes specialty and focus', () => {
    const setSpec = vi.fn();
    const setFocus = vi.fn();
    const c = makeTaxCourse('1', 'professionell', 'it_digital', 'Webentwicklung', 'Frontend');
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'beruflich', searchArea: 'it_digital',
      searchSpecialty: 'Webentwicklung', searchFocus: 'Frontend',
      setSearchSpecialty: setSpec, setSearchFocus: setFocus,
    })} />);
    fireEvent.click(document.querySelector('[data-testid="desktop-specialty-chip"]'));
    expect(setSpec).toHaveBeenCalledWith('');
    expect(setFocus).toHaveBeenCalledWith('');
  });

  it('deep link: auto-derives area when spec maps to exactly one area', () => {
    const setArea = vi.fn();
    const c = makeTaxCourse('1', 'professionell', 'it_digital', 'Webentwicklung', null);
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'beruflich', searchArea: '',
      searchSpecialty: 'Webentwicklung',
      setSearchArea: setArea,
    })} />);
    expect(setArea).toHaveBeenCalledWith('it_digital');
  });

  it('deep link: clears spec when it maps to multiple areas (ambiguous)', () => {
    const setSpec = vi.fn();
    const setFocus = vi.fn();
    const c1 = makeTaxCourse('1', 'professionell', 'it_digital', 'Marketing', null);
    const c2 = makeTaxCourse('2', 'professionell', 'wirtschaft', 'Marketing', null);
    render(<SearchPageView {...makeProps({
      courses: [c1, c2], filteredCourses: [c1, c2], filteredCoursesPreCategory: [c1, c2],
      searchType: 'beruflich', searchArea: '',
      searchSpecialty: 'Marketing',
      setSearchSpecialty: setSpec, setSearchFocus: setFocus,
    })} />);
    expect(setSpec).toHaveBeenCalledWith('');
    expect(setFocus).toHaveBeenCalledWith('');
  });
});

// ===================== 15. PRIMARY TAXONOMY + SECONDARY OPERATIONAL FILTERS =====================
describe('Primary taxonomy visible without Weitere Filter; operational filters in Weitere Filter', () => {
  function makeTaxC(id, type, area) {
    return {
      id, title: `Kurs ${id}`, status: 'published', image_url: null, canton: 'Zürich',
      instructor_name: 'Trainer', booking_type: 'platform', price: 100,
      delivery_types: ['presence'],
      all_categories: [{ category_type: type, category_area: area }],
      created_at: new Date().toISOString(),
    };
  }

  it('select-fachbereich is in DOM without opening Weitere Filter (primary filter)', () => {
    const c = makeTaxC('1', 'professionell', 'it_digital');
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'beruflich',
    })} />);
    expect(document.querySelector('[data-testid="select-fachbereich"]')).toBeInTheDocument();
  });

  it('select-specialty is in DOM without opening Weitere Filter (primary filter)', () => {
    // Specialty select renders when there are specialties available for the chosen area
    const c = {
      id: '1', title: 'Kurs 1', status: 'published', image_url: null, canton: 'Zürich',
      instructor_name: 'Trainer', booking_type: 'platform', price: 100,
      delivery_types: ['presence'],
      all_categories: [{ category_type: 'professionell', category_area: 'it_digital', category_specialty_label: 'Webentwicklung', category_focus_label: null }],
      created_at: new Date().toISOString(),
    };
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'beruflich', searchArea: 'it_digital',
    })} />);
    expect(document.querySelector('[data-testid="select-specialty"]')).toBeInTheDocument();
  });

  it('date inputs are NOT in DOM before opening Weitere Filter', () => {
    const c = makeTaxC('1', 'professionell', 'it_digital');
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
    })} />);
    expect(document.querySelectorAll('input[type="date"]').length).toBe(0);
  });

  it('date inputs appear after opening Weitere Filter', () => {
    const c = makeTaxC('1', 'professionell', 'it_digital');
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
    })} />);
    fireEvent.click(screen.getByTestId('btn-weitere-filter'));
    expect(document.querySelectorAll('input[type="date"]').length).toBeGreaterThanOrEqual(2);
  });

  it('badge counts selectedDeliveryTypes as secondary — NOT area', () => {
    const c = makeTaxC('1', 'professionell', 'it_digital');
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'beruflich', searchArea: 'it_digital',
      selectedDeliveryTypes: ['presence'],
    })} />);
    // delivery is secondary (1), area is primary (not counted)
    expect(screen.getByTestId('btn-weitere-filter')).toHaveTextContent('(1)');
  });

  it('badge counts filterDateFrom as one secondary filter', () => {
    const c = makeTaxC('1', 'professionell', 'it_digital');
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      filterDateFrom: '2026-07-01',
    })} />);
    expect(screen.getByTestId('btn-weitere-filter')).toHaveTextContent('(1)');
  });

  it('badge counts selectedKursart as one secondary filter (privat_hobby)', () => {
    const c = makeTaxC('1', 'privat', 'yoga_pilates');
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'privat_hobby', selectedKursart: 'Tageskurs',
    })} />);
    expect(screen.getByTestId('btn-weitere-filter')).toHaveTextContent('(1)');
  });
});

// ===================== 16. PROGRESSIVE MOBILE CASCADE: COMPACT CHIPS =====================
describe('Progressive mobile cascade: compact chips replace disabled selects', () => {
  function makeTaxC16(id, type, area, specialty = null, focus = null) {
    return {
      id, title: `Kurs ${id}`, status: 'published', image_url: null, canton: 'Zürich',
      instructor_name: 'Trainer', booking_type: 'platform', price: 100,
      delivery_types: ['presence'],
      all_categories: [{ category_type: type, category_area: area, category_specialty_label: specialty, category_focus_label: focus }],
      created_at: new Date().toISOString(),
    };
  }

  it('mobile area select shown when no area chosen (select-fachbereich-m)', () => {
    const c = makeTaxC16('1', 'professionell', 'it_digital', 'Webentwicklung');
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'beruflich', searchArea: '',
    })} />);
    expect(document.querySelector('[data-testid="select-fachbereich-m"]')).toBeInTheDocument();
    expect(document.querySelector('[data-testid="mobile-area-chip"]')).not.toBeInTheDocument();
  });

  it('mobile area chip replaces area select when area is chosen', () => {
    const c = makeTaxC16('1', 'professionell', 'it_digital', 'Webentwicklung');
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'beruflich', searchArea: 'it_digital',
    })} />);
    expect(document.querySelector('[data-testid="mobile-area-chip"]')).toBeInTheDocument();
    expect(document.querySelector('[data-testid="select-fachbereich-m"]')).not.toBeInTheDocument();
  });

  it('mobile specialty select appears after area is chosen (when specialties exist)', () => {
    const c = makeTaxC16('1', 'professionell', 'it_digital', 'Webentwicklung');
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'beruflich', searchArea: 'it_digital', searchSpecialty: '',
    })} />);
    expect(document.querySelector('[data-testid="select-specialty-m"]')).toBeInTheDocument();
    expect(document.querySelector('[data-testid="mobile-specialty-chip"]')).not.toBeInTheDocument();
  });

  it('mobile specialty chip replaces specialty select when specialty is chosen', () => {
    const c = makeTaxC16('1', 'professionell', 'it_digital', 'Webentwicklung', 'Frontend');
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'beruflich', searchArea: 'it_digital', searchSpecialty: 'Webentwicklung',
    })} />);
    expect(document.querySelector('[data-testid="mobile-specialty-chip"]')).toBeInTheDocument();
    expect(document.querySelector('[data-testid="select-specialty-m"]')).not.toBeInTheDocument();
  });

  it('mobile focus select appears when specialty chosen and focus options exist', () => {
    const c = makeTaxC16('1', 'professionell', 'it_digital', 'Webentwicklung', 'Frontend');
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'beruflich', searchArea: 'it_digital', searchSpecialty: 'Webentwicklung',
    })} />);
    expect(document.querySelector('[data-testid="select-focus-m"]')).toBeInTheDocument();
    expect(document.querySelector('[data-testid="mobile-focus-chip"]')).not.toBeInTheDocument();
  });

  it('no mobile focus select when specialty is set but no focus options exist (FIX 4)', () => {
    const c = makeTaxC16('1', 'kinder', 'sport_bewegung', 'Fussball', null);
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'kinder_jugend', searchArea: 'sport_bewegung', searchSpecialty: 'Fussball',
    })} />);
    expect(document.querySelector('[data-testid="select-focus-m"]')).not.toBeInTheDocument();
    expect(document.querySelector('[data-testid="mobile-focus-chip"]')).not.toBeInTheDocument();
    expect(document.querySelector('[data-testid="select-focus"]')).not.toBeInTheDocument();
  });

  it('Weitere Filter stays closed when only searchQuery is active (q is not a secondary filter)', () => {
    const c = makeTaxC16('1', 'privat', 'yoga_pilates');
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'privat_hobby', searchQuery: 'Yoga',
    })} />);
    // Date inputs live inside secondary panel — if not in DOM, Weitere Filter is closed
    expect(document.querySelectorAll('input[type="date"]').length).toBe(0);
  });
});

// ===================== 14. SEGMENT CONTEXT — SWITCH BUTTONS =====================
describe('Segment switch from banner', () => {
  it('clicking switch-segment button calls setSearchType and setAutoType(false)', () => {
    // autoType is now a prop — no URL mock needed
    const setType = vi.fn();
    const setArea = vi.fn();
    const setSpec = vi.fn();
    const setFocus = vi.fn();
    const setAutoTypeFn = vi.fn();
    const c = makeCourse('1');
    render(<SearchPageView {...makeProps({
      courses: [c], filteredCourses: [c], filteredCoursesPreCategory: [c],
      searchType: 'privat_hobby',
      autoType: true,
      setSearchType: setType, setSearchArea: setArea,
      setSearchSpecialty: setSpec, setSearchFocus: setFocus,
      setAutoType: setAutoTypeFn,
    })} />);

    // Should show "Auch in:" hint with switch buttons
    expect(screen.getByTestId('autotype-hint-label')).toBeInTheDocument();

    // Click beruflich switch button
    fireEvent.click(screen.getByTestId('switch-segment-beruflich'));
    expect(setType).toHaveBeenCalledWith('beruflich');
    expect(setArea).toHaveBeenCalledWith('');
    expect(setAutoTypeFn).toHaveBeenCalledWith(false);
  });
});

describe('Keine Impression-Zählung in der Suche', () => {
  // Früher schrieb die Suche für jede angezeigte Kurskarte eine Zeile in
  // course_views ("impression"). Das blähte die Tabelle auf (auch durch Bots)
  // und ist abgeschaltet: Gezählt wird nur noch auf der Kursdetailseite.
  it('schreibt beim Anzeigen von Kurskarten nichts in course_views', async () => {
    mockSupabaseInsert.mockClear();
    const courses = [makeCourse('imp-a'), makeCourse('imp-b')];
    const props = makeProps({ courses, filteredCourses: courses, filteredCoursesPreCategory: courses });

    const { rerender } = render(<SearchPageView {...props} />);
    rerender(<SearchPageView {...props} filteredCourses={[...courses]} />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mockSupabaseInsert).not.toHaveBeenCalled();
  });
});

describe('Trefferliste: 24 Kurse + "Weitere Kurse laden"', () => {
  function manyCourses(count, prefix) {
    return Array.from({ length: count }, (_, index) => makeCourse(`${prefix}-${index + 1}`, `Kurs ${prefix} ${index + 1}`));
  }
  const renderedCards = () => screen.getByTestId('course-grid').querySelectorAll('article');

  it('rendert zuerst 24 Karten, zeigt die echte Gesamtzahl und lädt in 24er-Schritten nach', () => {
    const courses = manyCourses(60, 'mehr');
    render(<SearchPageView {...makeProps({
      courses, filteredCourses: courses, filteredCoursesPreCategory: courses, searchQuery: 'mehr-laden',
    })} />);

    expect(renderedCards()).toHaveLength(24);
    expect(screen.getByText('60 Ergebnisse für «mehr-laden»')).toBeInTheDocument();
    expect(screen.getByTestId('results-progress')).toHaveTextContent('24 von 60 Kursen angezeigt');

    fireEvent.click(screen.getByTestId('btn-load-more'));
    expect(renderedCards()).toHaveLength(48);
    expect(screen.getByTestId('results-progress')).toHaveTextContent('48 von 60 Kursen angezeigt');

    fireEvent.click(screen.getByTestId('btn-load-more'));
    expect(renderedCards()).toHaveLength(60);
    expect(screen.getByTestId('results-progress')).toHaveTextContent('60 von 60 Kursen angezeigt');
    expect(screen.queryByTestId('btn-load-more')).toBeNull();
  });

  it('zeigt hervorgehobene Kurse auch dann zuerst, wenn sie im Katalog weit hinten stehen', () => {
    const courses = manyCourses(50, 'prio');
    courses[49] = { ...courses[49], title: 'Hervorgehoben ganz hinten', is_prio: true };
    render(<SearchPageView {...makeProps({
      courses, filteredCourses: courses, filteredCoursesPreCategory: courses,
    })} />);

    expect(renderedCards()).toHaveLength(24);
    expect(renderedCards()[0]).toHaveTextContent('Hervorgehoben ganz hinten');
  });

  it('setzt bei einem Filterwechsel auf die ersten 24 Treffer zurück', () => {
    const courses = manyCourses(60, 'reset');
    const props = makeProps({
      courses, filteredCourses: courses, filteredCoursesPreCategory: courses, searchQuery: 'reset-a',
    });
    const { rerender } = render(<SearchPageView {...props} />);
    fireEvent.click(screen.getByTestId('btn-load-more'));
    expect(renderedCards()).toHaveLength(48);

    // Neue Treffermenge nach einem Kantonsfilter.
    const narrowed = courses.slice(0, 40);
    rerender(<SearchPageView {...props} selectedLocations={['Bern']} filteredCourses={narrowed} />);
    expect(renderedCards()).toHaveLength(24);
    expect(screen.getByTestId('results-progress')).toHaveTextContent('24 von 40 Kursen angezeigt');
  });

  it('klappt die Liste bei einer Hintergrund-Aktualisierung derselben Suche nicht zusammen', () => {
    const courses = manyCourses(60, 'refresh');
    const props = makeProps({
      courses, filteredCourses: courses, filteredCoursesPreCategory: courses, searchQuery: 'refresh-a',
    });
    const { rerender } = render(<SearchPageView {...props} />);
    fireEvent.click(screen.getByTestId('btn-load-more'));
    rerender(<SearchPageView {...props} filteredCourses={[...courses]} />);
    expect(renderedCards()).toHaveLength(48);
  });

  it('zeigt bei wenigen Treffern keinen Nachlade-Button', () => {
    const courses = manyCourses(5, 'wenig');
    render(<SearchPageView {...makeProps({
      courses, filteredCourses: courses, filteredCoursesPreCategory: courses, searchQuery: 'wenig',
    })} />);
    expect(renderedCards()).toHaveLength(5);
    expect(screen.getByTestId('results-progress')).toHaveTextContent('5 von 5 Kursen angezeigt');
    expect(screen.queryByTestId('btn-load-more')).toBeNull();
  });
});
