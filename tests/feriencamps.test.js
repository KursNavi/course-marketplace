/**
 * Feriencamps (/feriencamps): Camp-Erkennung, Kantone, Filter (Ferien, Alter,
 * Camp-Art), Reihenfolge, indexierbare Kantonsseiten, Formular-Validierung,
 * FAQ-JSON-LD und erstes HTML.
 */
import { describe, expect, it } from 'vitest';
import {
  buildCampCantonSeo,
  buildFeriencampsFaqJsonLd,
  buildFeriencampsStaticHtml,
  CAMP_FLEXIBLE_DATE_LABEL,
  countCampsByCanton,
  FERIENCAMPS_FAQS,
  FERIENCAMPS_SEO,
  filterCampCourses,
  getCampAgeLabel,
  getCampAgeRange,
  getCampCantonBySlug,
  getCampDateLabel,
  getCampFormat,
  getCampSchedule,
  getHolidayForDate,
  getIndexableCampCantons,
  isCampCourse,
  isCampTestCourse,
  matchesCampAgeGroup,
  normalizeCampInterests,
  resolveCampCanton,
  validateCampFinderForm,
  validateCampRadarForm,
} from '../src/lib/feriencamps.js';

const TODAY = '2027-01-10';

const camp = (id, title, canton, overrides = {}) => ({
  id,
  title,
  canton,
  status: 'published',
  instructor_name: 'Camp AG',
  category_type: 'kinder_jugend',
  kinder_kursart: 'feriencamp',
  created_at: `2026-12-${String(10 + id).padStart(2, '0')}T10:00:00Z`,
  ...overrides,
});

describe('Camp-Erkennung', () => {
  it('erkennt Kinder-Ferienkurse über Kinder-Kursart oder Camp-Wort', () => {
    expect(isCampCourse(camp(1, 'Fussballcamp', 'Zürich'))).toBe(true);
    expect(isCampCourse(camp(2, 'Programmieren für Kids', 'Bern', { kinder_kursart: 'ferienkurs' }))).toBe(true);
    expect(isCampCourse(camp(3, 'Sommer-Tagescamp Kreativ', 'Bern', { kinder_kursart: null }))).toBe(true);
    expect(isCampCourse(camp(4, 'Ballett jeden Mittwoch', 'Bern', { kinder_kursart: 'freizeitkurs' }))).toBe(false);
  });

  it('nimmt keine Erwachsenenkurse, Entwürfe oder Testkurse', () => {
    expect(isCampCourse(camp(1, 'Yoga Camp', 'Zürich', { category_type: 'privat', kinder_kursart: null }))).toBe(false);
    expect(isCampCourse(camp(2, 'Fussballcamp', 'Zürich', { status: 'draft' }))).toBe(false);
    expect(isCampTestCourse({ title: 'Test Feriencamp' })).toBe(true);
    expect(isCampTestCourse({ title: 'ICH' })).toBe(true);
    expect(isCampTestCourse({ title: 'Sommercamp', instructor_name: 'ICH' })).toBe(true);
    expect(isCampTestCourse({ title: 'Ich kann schwimmen – Ferienkurs' })).toBe(false);
    expect(isCampCourse(camp(3, 'Testkurs Camp', 'Zürich'))).toBe(false);
  });

  it('erkennt Kinderkurse auch über die Kategorien', () => {
    const course = camp(1, 'Skilager Engelberg', 'Obwalden', { category_type: null, kinder_kursart: null, all_categories: [{ category_type: 'kinder' }] });
    expect(isCampCourse(course)).toBe(true);
  });
});

describe('Kantone', () => {
  it('nutzt deutsche Slugs und ordnet jede Schreibweise zu', () => {
    expect(getCampCantonBySlug('waadt')).toMatchObject({ label: 'Waadt' });
    expect(getCampCantonBySlug('vaud')).toBeNull();
    expect(resolveCampCanton('Vaud')?.slug).toBe('waadt');
    expect(resolveCampCanton('VD')?.slug).toBe('waadt');
    expect(resolveCampCanton('Zürich')?.slug).toBe('zuerich');
    expect(resolveCampCanton('ZH')?.slug).toBe('zuerich');
    expect(resolveCampCanton('Genève')?.slug).toBe('genf');
    expect(resolveCampCanton('St. Gallen')?.slug).toBe('st-gallen');
    expect(resolveCampCanton('Online')).toBeNull();
  });

  it('baut Kantons-Überschrift und Title', () => {
    const seo = buildCampCantonSeo(getCampCantonBySlug('luzern'));
    expect(seo.heading).toBe('Feriencamps für Kinder im Kanton Luzern (2027)');
    expect(seo.title).toBe('Feriencamps für Kinder im Kanton Luzern (2027) | KursNavi');
    expect(FERIENCAMPS_SEO.heading).toBe('Feriencamps & Ferienkurse für Kinder in der Schweiz (2027)');
  });
});

describe('Alter', () => {
  it('liest min_age, Spannen im Text und target_age_groups', () => {
    expect(getCampAgeRange(camp(1, 'Camp', 'Bern', { min_age: 8 }))).toEqual({ min: 8, max: null });
    expect(getCampAgeRange(camp(2, 'Robotik-Camp für 8 bis 12 Jahre', 'Bern'))).toEqual({ min: 8, max: 12 });
    expect(getCampAgeRange(camp(3, 'Camp', 'Bern', { description: 'Für Kinder ab 6 Jahren' }))).toEqual({ min: 6, max: null });
    expect(getCampAgeRange(camp(4, 'Camp', 'Bern', { target_age_groups: ['age_7_9', 'age_10_12'] }))).toEqual({ min: 7, max: 12 });
    expect(getCampAgeRange(camp(5, 'Camp', 'Bern'))).toEqual({ min: null, max: null });
    expect(getCampAgeLabel(camp(6, 'Camp 5-7 Jahre', 'Bern'))).toBe('5–7 Jahre');
  });

  it('filtert nach Altersgruppe und lässt Camps ohne Altersangabe drin', () => {
    expect(matchesCampAgeGroup(camp(1, 'Camp 8–12 Jahre', 'Bern'), '5-7')).toBe(false);
    expect(matchesCampAgeGroup(camp(2, 'Camp 8–12 Jahre', 'Bern'), '11-13')).toBe(true);
    expect(matchesCampAgeGroup(camp(3, 'Camp', 'Bern', { min_age: 14 }), '14+')).toBe(true);
    expect(matchesCampAgeGroup(camp(4, 'Camp', 'Bern', { min_age: 14 }), '8-10')).toBe(false);
    expect(matchesCampAgeGroup(camp(5, 'Camp', 'Bern'), '5-7')).toBe(true);
  });
});

describe('Camp-Art', () => {
  it('erkennt Tagescamp und Übernachtung, sonst unbekannt', () => {
    expect(getCampFormat(camp(1, 'Tagescamp Sport', 'Bern'))).toBe('tagescamp');
    expect(getCampFormat(camp(2, 'Sommerlager', 'Bern'))).toBe('uebernachtung');
    expect(getCampFormat(camp(3, 'Camp', 'Bern', { description: 'Eine Woche mit Übernachtung und Vollpension.' }))).toBe('uebernachtung');
    expect(getCampFormat(camp(4, 'Camp', 'Bern', { description: 'Betreuung von 8 bis 17 Uhr, ohne Übernachtung.' }))).toBe('tagescamp');
    expect(getCampFormat(camp(5, 'Internationales Sprachcamp', 'Bern'))).toBeNull();
  });
});

describe('Termine und Schulferien', () => {
  it('ordnet Daten den Ferienfenstern zu', () => {
    expect(getHolidayForDate('2027-02-08')).toBe('sport');
    expect(getHolidayForDate('2027-04-12')).toBe('fruehling');
    expect(getHolidayForDate('2027-07-19')).toBe('sommer');
    expect(getHolidayForDate('2027-10-11')).toBe('herbst');
    expect(getHolidayForDate('2027-11-20')).toBeNull();
  });

  it('zählt nur kommende, nicht abgesagte Termine', () => {
    const course = camp(1, 'Camp', 'Bern', {
      start_date: '2026-07-10',
      course_events: [
        { start_date: '2027-07-12T08:00:00Z' },
        { start_date: '2027-10-04', cancelled_at: '2026-12-01' },
        { start_date: '2027-02-15' },
      ],
    });
    const schedule = getCampSchedule(course, TODAY);
    expect(schedule.upcoming).toEqual(['2027-02-15', '2027-07-12']);
    expect([...schedule.holidays].sort()).toEqual(['sommer', 'sport']);
    expect(getCampDateLabel(course, TODAY)).toBe('ab 15. Februar 2027 (+1 weitere)');
  });

  it('zeigt Camps ohne kommenden Termin als «Mehrere Termine / Saison 2027»', () => {
    const course = camp(1, 'Camp', 'Bern', { start_date: '2026-07-10' });
    expect(getCampSchedule(course, TODAY).flexible).toBe(true);
    expect(getCampDateLabel(course, TODAY)).toBe(CAMP_FLEXIBLE_DATE_LABEL);
    expect(CAMP_FLEXIBLE_DATE_LABEL).toBe('Mehrere Termine / Saison 2027');
  });
});

describe('filterCampCourses', () => {
  const COURSES = [
    camp(1, 'Sommer-Tagescamp', 'Zürich', { start_date: '2027-07-12', min_age: 6 }),
    camp(2, 'Sportferien Skilager', 'Bern', { start_date: '2027-02-08', min_age: 10 }),
    camp(3, 'Kreativcamp', 'ZH'),
    camp(4, 'Herbst-Robotik-Camp', 'Zürich', { start_date: '2027-10-04', instructor_tier: 'pro' }),
    camp(5, 'Ballett', 'Zürich', { kinder_kursart: 'freizeitkurs' }),
  ];
  const ids = (list) => list.map((course) => course.id);

  it('zeigt KursNavi-Partner zuerst und blendet Nicht-Camps aus', () => {
    const result = filterCampCourses(COURSES, { today: TODAY });
    expect(ids(result)[0]).toBe(4);
    expect(ids(result)).not.toContain(5);
    expect(result).toHaveLength(4);
  });

  it('filtert nach Kanton in jeder Schreibweise', () => {
    expect(ids(filterCampCourses(COURSES, { cantonSlug: 'zuerich', today: TODAY })).sort()).toEqual([1, 3, 4]);
    expect(ids(filterCampCourses(COURSES, { cantonSlug: 'bern', today: TODAY }))).toEqual([2]);
  });

  it('filtert nach Ferien, behält aber Camps ohne festes Datum (danach)', () => {
    expect(ids(filterCampCourses(COURSES, { holiday: 'sommer', today: TODAY }))).toEqual([1, 3]);
    expect(ids(filterCampCourses(COURSES, { holiday: 'sport', today: TODAY }))).toEqual([2, 3]);
  });

  it('filtert nach Alter und Camp-Art', () => {
    expect(ids(filterCampCourses(COURSES, { age: '5-7', today: TODAY }))).toEqual([4, 1, 3]);
    expect(ids(filterCampCourses(COURSES, { format: 'uebernachtung', today: TODAY }))).toEqual([2]);
    expect(ids(filterCampCourses(COURSES, { format: 'tagescamp', today: TODAY }))).not.toContain(2);
  });

  it('indexiert nur Kantone mit mindestens 2 Camps', () => {
    expect(countCampsByCanton(COURSES).get('zuerich')).toBe(3);
    expect(getIndexableCampCantons(COURSES).map((canton) => canton.slug)).toEqual(['zuerich']);
  });
});

describe('Formulare', () => {
  const VALID = { requesterType: 'siblings', region: 'Zürich', holiday: 'sommer', childAges: '8 und 11 Jahre', format: 'egal', name: 'Mia', email: 'mia@beispiel.ch' };

  it('verlangt alle Pflichtangaben des Finders', () => {
    expect(validateCampFinderForm(VALID)).toEqual({});
    expect(Object.keys(validateCampFinderForm({}))).toEqual(['requesterType', 'region', 'holiday', 'childAges', 'format', 'name', 'email']);
    expect(validateCampFinderForm({ ...VALID, email: 'mia@' }).email.type).toBe('invalid');
    expect(validateCampFinderForm({ ...VALID, region: 'Mond' }).region).toBeTruthy();
  });

  it('lässt nur bekannte Interessen zu', () => {
    expect(normalizeCampInterests(['technik', 'quatsch', 'sport', 'sport'])).toEqual(['sport', 'technik']);
    expect(normalizeCampInterests('sport')).toEqual([]);
  });

  it('Radar braucht Kanton, Alter und E-Mail', () => {
    expect(validateCampRadarForm({ canton: 'bern', ageGroup: '8-10', email: 'a@b.ch' })).toEqual({});
    expect(Object.keys(validateCampRadarForm({ canton: 'mond', ageGroup: '3-4', email: '' }))).toEqual(['canton', 'ageGroup', 'email']);
  });
});

describe('SEO', () => {
  it('liefert ein FAQPage-JSON-LD mit 5 Eltern-Fragen', () => {
    const jsonLd = buildFeriencampsFaqJsonLd();
    expect(jsonLd['@type']).toBe('FAQPage');
    expect(jsonLd.mainEntity).toHaveLength(5);
    expect(FERIENCAMPS_FAQS.map((faq) => faq.q).join(' ')).toMatch(/Tagescamp.*kostet.*Alter.*abgesichert.*anmelden/s);
  });

  it('baut erstes HTML mit H1, Camp-Links und Kantonslinks', () => {
    const html = buildFeriencampsStaticHtml({
      canton: getCampCantonBySlug('bern'),
      courseLinks: [{ path: '/courses/sport/bern/1-camp', title: 'Camp <Bern>', provider: 'Camp AG', canton: 'Bern' }],
      cantonLinks: [getCampCantonBySlug('bern'), getCampCantonBySlug('zuerich')],
    });
    expect(html).toContain('<h1 class="text-3xl md:text-5xl font-heading font-bold leading-tight">Feriencamps für Kinder im Kanton Bern (2027)</h1>');
    expect(html).toContain('href="/courses/sport/bern/1-camp">Camp &lt;Bern&gt;</a>');
    expect(html).toContain('href="/feriencamps/zuerich"');
    expect(html).not.toContain('href="/feriencamps/bern"');
  });
});
