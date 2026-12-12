/**
 * /teamevents-kreativ: Kursauswahl, Kantonsfilter, Formularprüfung, erstes
 * HTML — sowie die Self-Canonical-Regel der Themen-Übersichten
 * (/courses/kunst, /courses/kreativitaet).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  buildTeamEventLandingStaticHtml,
  filterTeamEventCourses,
  getTeamEventGroupSize,
  isTeamEventLandingCourse,
  TEAM_EVENT_CANTON_FILTERS,
  TEAM_EVENT_LANDING_SEO,
  validateTeamEventConciergeForm,
} from '../src/lib/teamEventLanding.js';
import {
  getTopicHubPageByPath,
  getTopicHubPageForSearchState,
  TOPIC_HUB_PAGES,
} from '../src/lib/topicHubPages.js';
import { loadTeamEventLandingCourseLinks } from '../api/_lib/team-event-prerender.js';

const workshop = (id, overrides = {}) => ({
  id,
  title: `Workshop ${id}`,
  status: 'published',
  canton: 'Zürich',
  category_type: 'privat',
  category_area: 'kunst',
  privat_kursart: 'workshop_event',
  all_categories: [{ category_type: 'privat', category_area: 'kunst', area_id: 12 }],
  ...overrides,
});

describe('Teamevent-Landingpage: Texte', () => {
  it('nutzt exakt die vorgegebenen Title-, H1- und Subheadline-Texte', () => {
    expect(TEAM_EVENT_LANDING_SEO.title).toBe('Kreative Teamevents & Gruppen-Workshops in der Schweiz | KursNavi');
    expect(TEAM_EVENT_LANDING_SEO.heading).toBe('Kreative Teamevents & Gruppen-Workshops in der Schweiz');
    expect(TEAM_EVENT_LANDING_SEO.subheadline).toBe('Töpfern, Schmuck schmieden, Graffiti, Malen & Buchbinden in ausgewählten Schweizer Ateliers – unverbindlich anfragen, passende Offerten in der Regel innert 24–48 Stunden erhalten.');
    expect(TEAM_EVENT_LANDING_SEO.description.length).toBeLessThanOrEqual(160);
  });

  it('bietet genau die gewünschten Kantonsfilter an', () => {
    expect(TEAM_EVENT_CANTON_FILTERS.map((filter) => filter.label)).toEqual([
      'Alle', 'Zürich', 'Basel-Stadt', 'Bern', 'Luzern', 'Aargau', 'St. Gallen', 'Solothurn',
    ]);
  });
});

describe('Teamevent-Landingpage: Kursauswahl', () => {
  it('zeigt Teamentwicklung (Bereich 34) und Kreativ-/Koch-Workshops', () => {
    expect(isTeamEventLandingCourse(workshop(1))).toBe(true);
    expect(isTeamEventLandingCourse(workshop(2, {
      category_type: 'professionell', category_area: '34', privat_kursart: null,
      all_categories: [{ category_type: 'professionell', category_area: 'teamentwicklung_zusammenarbeit', area_id: 34 }],
    }))).toBe(true);
    expect(isTeamEventLandingCourse(workshop(3, {
      category_area: 'kochen_backen',
      all_categories: [{ category_type: 'privat', category_area: 'kochen_backen' }],
    }))).toBe(true);
  });

  it('lässt Wochenkurse, Kinderkurse, Entwürfe und Nachhaltigkeit/DIY weg', () => {
    expect(isTeamEventLandingCourse(workshop(1, { privat_kursart: 'kurs' }))).toBe(false);
    expect(isTeamEventLandingCourse(workshop(2, {
      category_type: 'kinder', category_area: 'kreativitaet', kinder_kursart: 'kurs',
      all_categories: [{ category_type: 'kinder', category_area: 'kreativitaet' }],
    }))).toBe(false);
    expect(isTeamEventLandingCourse(workshop(3, { status: 'draft' }))).toBe(false);
    expect(isTeamEventLandingCourse(workshop(4, {
      category_area: 'nachhaltigkeit_alltag',
      all_categories: [{ category_type: 'privat', category_area: 'nachhaltigkeit_alltag' }],
    }))).toBe(false);
  });

  it('filtert nach Kanton (Slug) und zeigt bei "Alle" jeden passenden Kurs', () => {
    const courses = [
      workshop(1, { canton: 'Zürich', title: 'B' }),
      workshop(2, { canton: 'Basel-Stadt', title: 'A' }),
      workshop(3, { canton: 'ZH', title: 'C' }),
      workshop(4, { canton: 'Bern', privat_kursart: 'kurs' }),
    ];
    expect(filterTeamEventCourses(courses).map((course) => course.id)).toEqual([2, 1, 3]);
    expect(filterTeamEventCourses(courses, 'zuerich').map((course) => course.id)).toEqual([1, 3]);
    expect(filterTeamEventCourses(courses, 'basel-stadt').map((course) => course.id)).toEqual([2]);
    expect(filterTeamEventCourses(courses, 'bern')).toEqual([]);
  });
});

describe('Teamevent-Landingpage: Formular', () => {
  it('verlangt Name, E-Mail, Region und Gruppengrösse', () => {
    expect(Object.keys(validateTeamEventConciergeForm({}))).toEqual(['name', 'email', 'region', 'groupSize']);
    expect(validateTeamEventConciergeForm({ name: 'Mia', email: 'mia@', region: 'Bern', groupSize: '5-10' }).email.type).toBe('invalid');
    expect(validateTeamEventConciergeForm({ name: 'Mia', email: 'mia@firma.ch', region: 'Mars', groupSize: '5-10' }).region).toBeDefined();
    expect(validateTeamEventConciergeForm({ name: 'Mia', email: 'mia@firma.ch', region: 'Bern', groupSize: '7' }).groupSize).toBeDefined();
    expect(validateTeamEventConciergeForm({ name: 'Mia', email: 'mia@firma.ch', region: 'Andere Region', groupSize: '20+' })).toEqual({});
  });

  it('speichert als Gruppengrösse die Untergrenze der Spanne', () => {
    expect(getTeamEventGroupSize('5-10').estimate).toBe(5);
    expect(getTeamEventGroupSize('10-20').estimate).toBe(10);
    expect(getTeamEventGroupSize('20+').estimate).toBe(20);
    expect(getTeamEventGroupSize('100')).toBeNull();
  });
});

describe('Teamevent-Landingpage: erstes HTML', () => {
  it('enthält H1, Subheadline und escapte Kurslinks', () => {
    const html = buildTeamEventLandingStaticHtml([
      { path: '/courses/kunst/zuerich/1-toepfern', title: 'Töpfern <für> Teams', canton: 'Zürich', provider: 'Atelier "Ton"' },
    ]);
    expect(html).toContain('<h1 class="text-3xl md:text-5xl font-heading font-bold leading-tight">Kreative Teamevents &amp; Gruppen-Workshops in der Schweiz</h1>');
    expect(html).toContain('Töpfern, Schmuck schmieden');
    expect(html).toContain('href="/courses/kunst/zuerich/1-toepfern"');
    expect(html).toContain('Töpfern &lt;für&gt; Teams');
    expect(html).toContain('Atelier &quot;Ton&quot;');
    expect(html).not.toContain('<für>');
  });

  it('kommt ohne Kurse aus (nur H1 und Subheadline)', () => {
    const html = buildTeamEventLandingStaticHtml([]);
    expect(html).toContain('<h1');
    expect(html).not.toContain('<ul');
  });

  it('lädt die Kursarten separat und fällt bei einem Fehler auf eine leere Liste zurück', async () => {
    const courses = [
      { id: 1, title: 'Töpfern', status: 'published', canton: 'Zürich', category_type: 'privat', category_area: 'kunst', all_categories: [{ category_type: 'privat', category_area: 'kunst' }] },
      { id: 2, title: 'Malkurs', status: 'published', canton: 'Bern', category_type: 'privat', category_area: 'kunst', all_categories: [{ category_type: 'privat', category_area: 'kunst' }] },
    ];
    const ok = {
      from: () => ({ select: () => ({ in: async () => ({ data: [{ id: 1, privat_kursart: 'workshop_event' }, { id: 2, privat_kursart: 'kurs' }], error: null }) }) }),
    };
    const links = await loadTeamEventLandingCourseLinks({ supabase: ok, courses });
    expect(links).toEqual([{ path: '/courses/kunst/zuerich/1-toepfern', title: 'Töpfern', canton: 'Zürich', provider: null }]);

    const failing = {
      from: () => ({ select: () => ({ in: async () => ({ data: null, error: { message: 'column privat_kursart does not exist' } }) }) }),
    };
    const logger = { warn: vi.fn() };
    expect(await loadTeamEventLandingCourseLinks({ supabase: failing, courses, logger })).toEqual([]);
    expect(logger.warn).toHaveBeenCalledOnce();
  });
});

describe('Themen-Übersichten /courses/kunst und /courses/kreativitaet', () => {
  it('erkennt die Adressen (auch mit Schrägstrich am Ende)', () => {
    expect(getTopicHubPageByPath('/courses/kunst')).toBe(TOPIC_HUB_PAGES.kunst);
    expect(getTopicHubPageByPath('/courses/kreativitaet/')).toBe(TOPIC_HUB_PAGES.kreativitaet);
    expect(getTopicHubPageByPath('/courses/yoga')).toBeNull();
    expect(getTopicHubPageByPath('/courses/kunst/zuerich')).toBeNull();
  });

  it('nennt die Übersicht als Canonical nur, wenn genau ihr Bereich gefiltert ist', () => {
    const base = { searchType: 'privat_hobby', searchArea: 'kunst_kreativ', searchQuery: '', selectedLocations: [], filterLevel: 'All', filterPro: false };
    expect(getTopicHubPageForSearchState(base)).toBe(TOPIC_HUB_PAGES.kunst);
    expect(getTopicHubPageForSearchState({ ...base, searchQuery: 'ton' })).toBeNull();
    expect(getTopicHubPageForSearchState({ ...base, selectedLocations: ['Bern'] })).toBeNull();
    expect(getTopicHubPageForSearchState({ ...base, filterPro: true })).toBeNull();
    expect(getTopicHubPageForSearchState({ ...base, searchArea: 'musik' })).toBeNull();
    expect(getTopicHubPageForSearchState({ searchType: 'kinder_jugend', searchArea: 'kreativitaet' })).toBe(TOPIC_HUB_PAGES.kreativitaet);
  });

  it('die Suche setzt das Canonical der Übersicht statt pauschal /search', () => {
    const source = readFileSync(resolve('src/components/SearchPageView.jsx'), 'utf8');
    expect(source).toContain("canonicalTag.href = `${BASE_URL}${topicHub ? topicHub.path : '/search'}`;");
  });
});
