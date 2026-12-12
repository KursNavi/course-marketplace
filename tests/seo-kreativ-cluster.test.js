import { describe, expect, it } from 'vitest';
import {
  buildCategoryLocationHeading,
  buildCategoryLocationIntro,
  buildCategoryLocationLinks,
  buildCategoryLocationRoutes,
  buildCategoryLocationSeo,
  getCategoryLocationPathForCourse,
  getIndexableCategoryLocationPaths,
} from '../src/lib/categoryLocation.js';
import { buildCourseJsonLdList, buildCourseStructuredData, getCourseMode } from '../src/lib/courseSeo.js';
import {
  buildProviderJsonLdList,
  buildProviderSeo,
  mapProfileRowToPublicProvider,
} from '../src/lib/providerSeo.js';

const BASE = 'https://kursnavi.ch';

function kunstCourse(id, canton, overrides = {}) {
  return {
    id,
    title: `Workshop ${id}`,
    description: 'Kreativ arbeiten in kleinen Gruppen.',
    status: 'published',
    canton,
    price: 120,
    booking_type: 'lead',
    instructor_name: 'Atelier Beispiel',
    category_type: 'privat',
    category_area: 'kunst',
    all_categories: [{
      is_primary: true,
      category_type: 'privat',
      category_area: 'kunst',
      category_area_label: 'Kunst & Kreativität',
    }],
    ...overrides,
  };
}

const COURSES = [
  kunstCourse(1, 'Zürich'),
  kunstCourse(2, 'Zürich'),
  kunstCourse(3, 'Zürich'),
  kunstCourse(4, 'Bern'),
  kunstCourse(5, 'Bern'),
  kunstCourse(6, 'Luzern'), // nur ein Kurs → nicht indexierbar
  kunstCourse(7, 'Zürich', { status: 'draft' }),
];

describe('Kreativ × Kanton: genau eine Zielseite pro Kombination, keine neuen URLs', () => {
  it('nutzt die bestehenden /courses/{thema}/{kanton}-Pfade und lässt dünne Seiten weg', () => {
    const paths = [...getIndexableCategoryLocationPaths(COURSES)];
    expect(paths).toEqual(['/courses/kunst/bern', '/courses/kunst/zuerich']);
  });

  it('liefert lokalen Title, H1 und Einleitung für Kunst & Kreativität', () => {
    const route = buildCategoryLocationRoutes(COURSES).find((r) => r.path === '/courses/kunst/zuerich');
    expect(route.title).toBe('Kreativ- & Kunst-Workshops in Zürich – 3 Kurse | KursNavi');
    expect(route.description.length).toBeLessThanOrEqual(160);
    expect(route.ogTitle).toBe('Kreativ- & Kunst-Workshops in Zürich');

    expect(buildCategoryLocationHeading({ topicSlug: 'kunst', topicLabel: 'Kunst & Kreativität', locationLabel: 'Basel-Stadt' }))
      .toBe('Kreativ- & Kunst-Workshops in Basel-Stadt');
    expect(buildCategoryLocationIntro({
      topicSlug: 'kunst', topicLabel: 'Kunst & Kreativität', locationLabel: 'Zürich', stats: { totalCourses: 3, providers: 2 },
    })).toContain('3 Kreativkurse und Workshops von 2 Anbietern in Zürich');
  });

  it('formuliert Kreativität (Kinder) bewusst anders, damit sich die Seiten nicht kannibalisieren', () => {
    const kids = buildCategoryLocationHeading({ topicSlug: 'kreativitaet', topicLabel: 'Kreativität', locationLabel: 'Bern' });
    const adults = buildCategoryLocationHeading({ topicSlug: 'kunst', topicLabel: 'Kunst & Kreativität', locationLabel: 'Bern' });
    expect(kids).toBe('Kreativkurse für Kinder & Jugendliche in Bern');
    expect(kids).not.toBe(adults);
  });

  it('lässt andere Themen bei den bisherigen Texten', () => {
    const seo = buildCategoryLocationSeo({
      topicSlug: 'yoga-achtsamkeit', topicLabel: 'Yoga & Achtsamkeit', locationLabel: 'Bern',
      stats: { totalCourses: 4, avgPrice: 100, bookableCourses: 0 },
    });
    expect(seo.title).toBe('Yoga & Achtsamkeit in Bern - 4 Kurse vergleichen | KursNavi');
  });

  it('baut interne Links nur auf indexierbare Kantonsseiten, nach Kursanzahl sortiert', () => {
    const links = buildCategoryLocationLinks(COURSES, 'kunst');
    expect(links.map((link) => link.path)).toEqual(['/courses/kunst/zuerich', '/courses/kunst/bern']);
    expect(links[0]).toMatchObject({ label: 'Kreativ- & Kunst-Workshops in Zürich', totalCourses: 3 });
  });

  it('ordnet jeden Kurs seiner Thema/Kanton-Seite zu', () => {
    expect(getCategoryLocationPathForCourse(COURSES[0])).toBe('/courses/kunst/zuerich');
    expect(getCategoryLocationPathForCourse(kunstCourse(9, 'Online'))).toBeNull();
  });
});

describe('Kurs-JSON-LD: Course + CourseInstance, ohne externe Anbieter-Links', () => {
  it('nennt den Anbieter nur mit Namen und verlinkt nie nach aussen', () => {
    const { course } = buildCourseStructuredData(
      { ...kunstCourse(1, 'Zürich'), instructor_website_url: 'https://extern.example' },
      BASE
    );
    expect(course.provider).toEqual({ '@type': 'Organization', name: 'Atelier Beispiel' });
    expect(JSON.stringify(course)).not.toContain('extern.example');
    expect(JSON.stringify(course)).not.toContain('/teacher/');
  });

  it('enthält Preis in CHF, Kursformat und Ort', () => {
    const { course } = buildCourseStructuredData(kunstCourse(1, 'Zürich', { delivery_types: ['presence'] }), BASE);
    expect(course.offers).toMatchObject({ priceCurrency: 'CHF', price: 120, category: 'Paid' });
    expect(course.hasCourseInstance[0]).toMatchObject({
      '@type': 'CourseInstance',
      courseMode: 'onsite',
      location: { '@type': 'Place', address: { addressRegion: 'Zürich', addressCountry: 'CH' } },
    });
  });

  it('übernimmt feste Termine in CourseInstance und EducationEvent', () => {
    const now = new Date('2026-12-01T00:00:00Z');
    const schemas = buildCourseJsonLdList(
      kunstCourse(1, 'Zürich', { course_events: [{ start_date: '2027-01-10T09:00:00Z', end_date: '2027-01-10T12:00:00Z' }] }),
      BASE,
      { now }
    );
    const course = schemas.find((schema) => schema['@type'] === 'Course');
    const event = schemas.find((schema) => schema['@type'] === 'EducationEvent');
    expect(course.hasCourseInstance[0]).toMatchObject({ startDate: '2027-01-10T09:00:00Z', endDate: '2027-01-10T12:00:00Z' });
    expect(event).toMatchObject({
      startDate: '2027-01-10T09:00:00Z',
      organizer: { '@type': 'Organization', name: 'Atelier Beispiel' },
      eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    });
  });

  it('erkennt Online- und gemischte Kurse', () => {
    expect(getCourseMode({ delivery_types: ['online_live'] })).toBe('online');
    expect(getCourseMode({ delivery_types: ['presence', 'online_live'] })).toBe('blended');
    expect(getCourseMode({ delivery_type: 'presence' })).toBe('onsite');
    const { course } = buildCourseStructuredData(kunstCourse(1, 'Online', { delivery_types: ['online_live'] }), BASE);
    expect(course.hasCourseInstance[0].location).toBeUndefined();
  });

  it('lässt den Anbieter weg statt ihn zu erfinden', () => {
    const { course } = buildCourseStructuredData(kunstCourse(1, 'Zürich', { instructor_name: '' }), BASE);
    expect(course.provider).toBeUndefined();
  });

  it('Breadcrumb zeigt nur auf eine indexierbare Thema/Kanton-Seite, sonst auf /search', () => {
    const withPage = buildCourseStructuredData(kunstCourse(1, 'Zürich'), BASE, { categoryLocationPath: '/courses/kunst/zuerich' });
    expect(withPage.breadcrumb.itemListElement[1]).toMatchObject({
      name: 'Kunst & Kreativität in Zürich',
      item: `${BASE}/courses/kunst/zuerich`,
    });

    const withoutPage = buildCourseStructuredData(kunstCourse(6, 'Luzern'), BASE);
    expect(withoutPage.breadcrumb.itemListElement[1]).toMatchObject({ name: 'Kurse', item: `${BASE}/search` });
  });
});

describe('Basic-Anbieterprofil: indexierbar, eindeutig, ohne externe Links', () => {
  const basicRow = {
    id: 'basic-1',
    full_name: 'Atelier Basic',
    slug: 'atelier-basic',
    bio_text: '',
    logo_url: null,
    website_url: 'https://atelier-basic.example',
    phone: '+41 00 000 00 00',
    city: 'Bern',
    canton: 'Bern',
    package_tier: 'basic',
    profile_published_at: null,
  };

  it('bekommt eindeutigen Title und Description mit Region und Kursanzahl', () => {
    const provider = mapProfileRowToPublicProvider(basicRow, { courseCount: 4 });
    const seo = buildProviderSeo(provider, BASE);
    expect(seo.title).toBe('Atelier Basic – Kurse & Workshops in Bern | KursNavi');
    expect(seo.description).toBe('Atelier Basic: 4 Kurse und Workshops in Bern. Angebote vergleichen und unverbindlich anfragen auf KursNavi.');
    expect(seo.canonicalUrl).toBe(`${BASE}/anbieter/atelier-basic`);
  });

  it('gibt weder Website noch Telefon weiter — auch nicht im JSON-LD', () => {
    const provider = mapProfileRowToPublicProvider(basicRow, { courseCount: 1 });
    expect(provider.websiteUrl).toBeNull();
    expect(provider.phone).toBeNull();
    const serialized = JSON.stringify(buildProviderJsonLdList(provider, BASE));
    expect(serialized).not.toContain('atelier-basic.example');
    expect(serialized).not.toContain('+41');
  });

  it('bezahlte, veröffentlichte Profile behalten ihre externen Links', () => {
    const provider = mapProfileRowToPublicProvider({
      ...basicRow, package_tier: 'pro', profile_published_at: '2026-01-01T00:00:00Z',
    });
    expect(provider.websiteUrl).toBe('https://atelier-basic.example');
  });

  it('fällt ohne Kanton und Ort auf «der Schweiz» zurück', () => {
    const provider = mapProfileRowToPublicProvider({ ...basicRow, city: null, canton: null });
    expect(buildProviderSeo(provider, BASE).title).toBe('Atelier Basic – Kurse & Workshops in der Schweiz | KursNavi');
  });
});
