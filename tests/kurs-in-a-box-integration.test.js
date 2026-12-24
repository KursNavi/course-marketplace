/**
 * Kurs-in-a-Box Sprint 4: Einbindung in das laufende kursnavi.ch.
 *  - Kurskarten (Whitelist), Suchfilter, «aktiv» = sammelt/findet statt + Zukunft.
 *  - JSON-LD (EducationEvent) mit Endpreis in CHF auf /k/<slug>.
 *  - api/box-course?format=list: ohne Schalter leer, mit Schalter nur aktive Kurse.
 *  - E-Mails: «Es fehlt noch 1 Person», Knopf als Tabelle (Outlook-sicher).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  BOX_CARD_BADGE,
  BOX_LISTED_STATUSES,
  boxTopicSegments,
  buildBoxCourseJsonLd,
  BOX_VERIFIED_BADGE,
  boxTopicAreaSlugs,
  filterBoxCardsForUnifiedSearch,
  toBoxSearchItem,
  isBoxCourseListable,
  toBoxCourseCard,
  toPublicBoxCourse,
} from '../src/lib/boxCoursePublic.js';
import { buildEmailButtonHtml, generateEmailHtml } from '../api/_lib/email-template.js';
import { getSearchAreaSlugs } from '../src/lib/searchAreaAliases.js';
import LIVE_TAXONOMY from './fixtures/taxonomy-level2-live.json';
import { BOX_TOPIC_VALUES } from '../src/lib/kursInABox.js';
import { buildReservationEmail, missingPeopleText } from '../api/_lib/box-booking-emails.js';

const NOW = new Date('2027-01-10T08:00:00Z');

const COURSE = {
  id: 'c1',
  tutor_id: 't1',
  slug: 'ki-im-alltag-abc12',
  title: 'KI im Büroalltag',
  description: 'ChatGPT & Co. sicher im KMU einsetzen.',
  learning_outcomes: ['Prompts schreiben'],
  topic_area: 'ki_praxis',
  location_mode: 'online',
  location_text: null,
  canton: null,
  start_at: '2027-02-06T08:00:00Z',
  duration_minutes: 180,
  min_participants: 4,
  max_participants: 8,
  tutor_price_chf: 200,
  buyer_service_fee_pct: 7,
  display_price_chf: 214,
  byos_ref_code: 'abc123def456',
  meeting_link_hidden: 'https://zoom.us/j/geheim',
  status: 'gathering',
};

const TUTOR = { id: 't1', display_name: 'Anna Muster', verification_status: 'verified', photo_url: null, linkedin_url: 'https://www.linkedin.com/in/anna' };

describe('aktive Kurse (Listen, Sitemap)', () => {
  it('nur «sammelt» und «findet statt» mit Start in der Zukunft', () => {
    expect(BOX_LISTED_STATUSES).toEqual(['gathering', 'confirmed']);
    expect(isBoxCourseListable(COURSE, NOW)).toBe(true);
    expect(isBoxCourseListable({ ...COURSE, status: 'confirmed' }, NOW)).toBe(true);
    for (const status of ['draft', 'cancelled', 'completed']) {
      expect(isBoxCourseListable({ ...COURSE, status }, NOW)).toBe(false);
    }
    expect(isBoxCourseListable({ ...COURSE, start_at: '2027-01-09T08:00:00Z' }, NOW)).toBe(false);
  });
});

describe('Kurskarte', () => {
  it('enthält Link /k/<slug>, Marktplatz-Endpreis und Fortschritt — nie Meeting-Link oder Empfehlungscode', () => {
    const card = toBoxCourseCard(COURSE, TUTOR, { reservedCount: 1 });
    expect(card.path).toBe('/k/ki-im-alltag-abc12');
    expect(card.price_label).toBe('CHF 214');
    expect(card.price_chf).toBe(214);
    expect(card.progress.headline).toBe('Noch 3 Plätze bis der Kurs sicher stattfindet');
    expect(card.tutor).toEqual({ display_name: 'Anna Muster', photo_url: null, verified: true });
    const json = JSON.stringify(card);
    expect(json).not.toContain('zoom.us');
    expect(json).not.toContain('abc123def456');
    expect(json).not.toContain('linkedin');
  });

  it('Abzeichen-Texte', () => {
    expect(BOX_CARD_BADGE).toBe('Direkt buchbar (TWINT)');
    expect(BOX_VERIFIED_BADGE).toBe('Geprüfter Praktiker');
  });
});

describe('Suche: Kurs-in-a-Box gleichwertig in der Trefferliste', () => {
  const online = toBoxCourseCard(COURSE, TUTOR);
  const zh = toBoxCourseCard({ ...COURSE, id: 'c2', slug: 'toepfern-zh', title: 'Töpfern für Einsteiger', description: 'Drehscheibe ausprobieren.', topic_area: 'kreativ_handwerk', location_mode: 'own_space', location_text: 'Werkstatt, Zürich', canton: 'ZH', display_price_chf: 120 }, { ...TUTOR, verification_status: 'pending' });
  const cards = [online, zh];
  const run = (f) => filterBoxCardsForUnifiedSearch(cards, f).map((c) => c.slug);

  it('ohne Filter: alle', () => {
    expect(run({})).toEqual(['ki-im-alltag-abc12', 'toepfern-zh']);
  });

  it('Freitext wie die bestehende Suche: alle Wörter (AND), Alternativen mit OR, ohne Akzente', () => {
    expect(run({ query: 'ki büro' })).toEqual(['ki-im-alltag-abc12']);
    expect(run({ query: 'TÖPFERN' })).toEqual(['toepfern-zh']);
    expect(run({ query: 'yoga' })).toEqual([]);
    expect(run({ query: 'yoga OR töpfern' })).toEqual(['toepfern-zh']);
    expect(run({ query: 'Anna' })).toEqual(['ki-im-alltag-abc12', 'toepfern-zh']);
  });

  it('Bereich und Kategorie: Themen passen zur Taxonomie der Suche', () => {
    expect(boxTopicSegments('ki_praxis')).toEqual(['beruflich']);
    expect(run({ type: 'beruflich' })).toEqual(['ki-im-alltag-abc12']);
    expect(run({ type: 'professionell' })).toEqual(['ki-im-alltag-abc12']);
    expect(run({ type: 'privat_hobby' })).toEqual(['toepfern-zh']);
    expect(run({ type: 'kinder_jugend' })).toEqual([]);
    expect(boxTopicAreaSlugs('ki_praxis')).toContain('it_digitales');
    expect(run({ type: 'beruflich', areaSlugs: getSearchAreaSlugs('it_digitales') })).toEqual(['ki-im-alltag-abc12']);
    // Gemeldet: /search?type=beruflich&area=it_digitales&q=ChatGPT zeigte den KI-Kurs nicht
    expect(run({ type: 'beruflich', areaSlugs: getSearchAreaSlugs('it_digitales'), query: 'ChatGPT' })).toEqual(['ki-im-alltag-abc12']);
    expect(run({ areaSlugs: getSearchAreaSlugs('kunst') })).toEqual(['toepfern-zh']);
    expect(run({ areaSlugs: getSearchAreaSlugs('kunst_kreativ') })).toEqual(['toepfern-zh']);
    expect(run({ areaSlugs: ['musik'] })).toEqual([]);
    // Fachrichtung, Fokus, Säule oder Kursart gewählt: Kurs-in-a-Box passt nicht
    expect(run({ areaSlugs: ['it_digitales'], narrowCategory: true })).toEqual([]);
  });

  it('Ort und Format: Online passt zu jedem Kanton, Ausland nie', () => {
    expect(run({ locations: ['BE'] })).toEqual(['ki-im-alltag-abc12']);
    expect(run({ locations: ['ZH'] })).toEqual(['ki-im-alltag-abc12', 'toepfern-zh']);
    expect(run({ locations: ['Online'] })).toEqual(['ki-im-alltag-abc12']);
    expect(run({ locations: ['Ausland'] })).toEqual([]);
    expect(run({ deliveryTypes: ['online_live'] })).toEqual(['ki-im-alltag-abc12']);
    expect(run({ deliveryTypes: ['presence'] })).toEqual(['toepfern-zh']);
    expect(run({ deliveryTypes: ['self_study'] })).toEqual([]);
  });

  it('Preis (Endpreis), Datum, Verifiziert, Sprache, Niveau und Umkreis', () => {
    expect(run({ priceMax: 150 })).toEqual(['toepfern-zh']);
    expect(run({ priceMax: '214' })).toEqual(['ki-im-alltag-abc12', 'toepfern-zh']);
    expect(run({ dateFrom: '2027-02-06', dateTo: '2027-02-06' })).toEqual(['ki-im-alltag-abc12', 'toepfern-zh']);
    expect(run({ dateFrom: '2027-03-01' })).toEqual([]);
    expect(run({ proOnly: true })).toEqual(['ki-im-alltag-abc12']);
    expect(run({ languages: ['Deutsch', 'Englisch'] })).toEqual(['ki-im-alltag-abc12', 'toepfern-zh']);
    expect(run({ languages: ['Französisch'] })).toEqual([]);
    expect(run({ levelSet: true })).toEqual([]);
    expect(run({ radiusActive: true })).toEqual([]);
  });

  it('alle 9 Themen zeigen nur auf ECHTE Bereiche der Live-Taxonomie im passenden Bereich (Beruf/Privat)', () => {
    const bySlug = new Map(LIVE_TAXONOMY.areas.map((a) => [a.slug, a]));
    expect(BOX_TOPIC_VALUES).toHaveLength(9);
    for (const topic of BOX_TOPIC_VALUES) {
      const slugs = boxTopicAreaSlugs(topic);
      if (topic === 'sonstiges') {
        expect(slugs).toEqual([]);
        continue;
      }
      expect(slugs.length, topic).toBeGreaterThan(0);
      for (const slug of slugs) {
        expect(bySlug.has(slug), `${topic} → ${slug} fehlt in der Live-Taxonomie`).toBe(true);
        // mindestens erreichbar: Bereich gehört zu einem Segment, in dem das Thema vorkommt
        expect(['beruflich', 'privat_hobby']).toContain(bySlug.get(slug).segment);
      }
      // mindestens ein Bereich liegt in einem Segment des Themas (sonst nie gemeinsam mit «Bereich» wählbar)
      expect(slugs.some((slug) => boxTopicSegments(topic).includes(bySlug.get(slug).segment)), topic).toBe(true);
    }
    // die gemeldeten Fälle konkret
    expect(boxTopicAreaSlugs('ki_praxis')).toContain('it_digitales');
    expect(boxTopicAreaSlugs('excel_office')).toContain('it_digitales');
    expect(boxTopicAreaSlugs('ki_praxis')).not.toContain('it_digital');
  });

  it('Listeneintrag: Link-Karte, kein Hervorhebungs-Bonus', () => {
    const item = toBoxSearchItem(online);
    expect(item).toMatchObject({ id: 'box:c1', title: 'KI im Büroalltag', is_prio: false, booking_factor: 1, price: 214, instructor_name: 'Anna Muster' });
    expect(item.__box.path).toBe('/k/ki-im-alltag-abc12');
  });
});

describe('JSON-LD für /k/<slug>', () => {
  it('Online: EducationEvent mit VirtualLocation und Endpreis CHF', () => {
    const data = toPublicBoxCourse(COURSE, TUTOR, { reservedCount: 2 });
    const schema = buildBoxCourseJsonLd(data, { baseUrl: 'https://kursnavi.ch' });
    expect(schema).toMatchObject({
      '@context': 'https://schema.org',
      '@type': 'EducationEvent',
      name: 'KI im Büroalltag',
      url: 'https://kursnavi.ch/k/ki-im-alltag-abc12',
      startDate: '2027-02-06T08:00:00.000Z',
      endDate: '2027-02-06T11:00:00.000Z',
      eventStatus: 'https://schema.org/EventScheduled',
      eventAttendanceMode: 'https://schema.org/OnlineEventAttendanceMode',
      location: { '@type': 'VirtualLocation', url: 'https://kursnavi.ch/k/ki-im-alltag-abc12' },
      offers: { '@type': 'Offer', price: '214.00', priceCurrency: 'CHF', availability: 'https://schema.org/InStock' },
      performer: { '@type': 'Person', name: 'Anna Muster' },
      maximumAttendeeCapacity: 8,
    });
  });

  it('auch über einen ?ref=-Link immer der öffentliche Marktplatz-Endpreis', () => {
    const data = toPublicBoxCourse(COURSE, TUTOR, { viaRef: true });
    expect(data.price.label).toBe('CHF 200');
    expect(buildBoxCourseJsonLd(data).offers.price).toBe('214.00');
  });

  it('Vor Ort: Place mit Adresse; abgesagt: EventCancelled; voll: SoldOut', () => {
    const course = { ...COURSE, location_mode: 'own_space', location_text: 'Kramgasse 1, Bern', canton: 'BE', status: 'cancelled' };
    const schema = buildBoxCourseJsonLd(toPublicBoxCourse(course, TUTOR, { reservedCount: 8 }));
    expect(schema.eventAttendanceMode).toBe('https://schema.org/OfflineEventAttendanceMode');
    expect(schema.location).toEqual({
      '@type': 'Place',
      name: 'Kramgasse 1, Bern',
      address: { '@type': 'PostalAddress', streetAddress: 'Kramgasse 1, Bern', addressRegion: 'BE', addressCountry: 'CH' },
    });
    expect(schema.eventStatus).toBe('https://schema.org/EventCancelled');
    expect(schema.offers.availability).toBe('https://schema.org/SoldOut');
  });

  it('enthält nie den Meeting-Link oder den Empfehlungscode', () => {
    const json = JSON.stringify(buildBoxCourseJsonLd(toPublicBoxCourse(COURSE, TUTOR)));
    expect(json).not.toContain('zoom.us');
    expect(json).not.toContain('abc123def456');
  });
});

describe('E-Mails', () => {
  it('Singular/Plural: «Es fehlt noch 1 Person» / «Es fehlen noch 2 Personen»', () => {
    expect(missingPeopleText(1)).toBe('Es fehlt noch 1 Person');
    expect(missingPeopleText(2)).toBe('Es fehlen noch 2 Personen');
    const mail = buildReservationEmail({ booking: { buyer_name: 'Max', active_count: 3 }, course: COURSE, courseUrl: 'https://kursnavi.ch/k/x' });
    expect(mail.html).toContain('Es fehlt noch 1 Person');
    expect(mail.html).not.toContain('fehlen noch 1');
  });

  it('Kurs-in-a-Box-Knopf: Tabelle mit Inline-Styles, padding 12px 24px, border-radius 8px', () => {
    const mail = buildReservationEmail({ booking: { buyer_name: 'Max', active_count: 1 }, course: COURSE, courseUrl: 'https://kursnavi.ch/k/x' });
    expect(mail.html).toContain('<table role="presentation"');
    expect(mail.html).toContain('bgcolor="#FA6E28"');
    expect(mail.html).toMatch(/<a href="https:\/\/kursnavi\.ch\/k\/x"[^>]*style="[^"]*padding:12px 24px[^"]*border-radius:8px/);
    expect(mail.html).toContain('>Zur Kursseite</a>');
  });

  it('übrige Mails bleiben unverändert (CSS-Klasse wie bisher)', () => {
    const html = generateEmailHtml('Titel', '<p>x</p>', 'Zum Dashboard', 'https://kursnavi.ch/dashboard');
    expect(html).toContain('<a href="https://kursnavi.ch/dashboard" class="btn">Zum Dashboard</a>');
    expect(html).not.toContain('role="presentation"');
    expect(buildEmailButtonHtml('A', 'https://x.ch')).toContain('padding:12px 24px');
  });
});

// ---------------------------------------------------------------------------
// Server: api/box-course?format=list und JSON-LD im HTML
// ---------------------------------------------------------------------------

const db = vi.hoisted(() => ({ courses: [], tutors: [], bookings: [], queries: [] }));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal();
  const shell = '<!doctype html><html><head><title>KursNavi</title><meta name="description" content="x"><meta name="robots" content="index,follow"><meta property="og:title" content="x"><meta property="og:description" content="x"><meta property="og:url" content="x"><meta property="og:image" content="x"></head><body><div id="root"></div></body></html>';
  const readFileSync = (path, ...rest) => (String(path).endsWith('index.html') ? shell : actual.readFileSync(path, ...rest));
  return { ...actual, readFileSync, default: { ...actual, readFileSync } };
});

vi.mock('@supabase/supabase-js', () => {
  const chain = (table) => {
    const q = { table, in: {}, eq: {}, gt: {} };
    db.queries.push(q);
    const rows = () => {
      let list = table === 'box_courses' ? db.courses : table === 'tutor_profiles' ? db.tutors : table === 'box_bookings' ? db.bookings : [];
      for (const [k, values] of Object.entries(q.in)) list = list.filter((r) => values.includes(r[k]));
      for (const [k, v] of Object.entries(q.eq)) list = list.filter((r) => r[k] === v);
      for (const [k, v] of Object.entries(q.gt)) list = list.filter((r) => r[k] > v);
      const cols = String(q.cols || '*').split(',').map((s) => s.trim());
      return cols[0] === '*' ? list : list.map((r) => Object.fromEntries(cols.map((c) => [c, r[c]])));
    };
    const api = {
      select: (cols, opts) => { q.cols = cols; q.head = opts?.head; return api; },
      eq: (k, v) => { q.eq[k] = v; return api; },
      in: (k, values) => { q.in[k] = values; return api; },
      gt: (k, v) => { q.gt[k] = v; return api; },
      order: () => api,
      limit: () => api,
      maybeSingle: () => Promise.resolve({ data: rows()[0] || null, error: null }),
      then: (resolve, reject) => Promise.resolve(q.head ? { data: null, count: rows().length, error: null } : { data: rows(), error: null }).then(resolve, reject),
    };
    return api;
  };
  return { createClient: () => ({ from: chain }) };
});

function mockRes() {
  const res = { statusCode: 200, headers: {}, body: undefined };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.end = (body) => { res.body = body; };
  return res;
}

describe('api/box-course?format=list', () => {
  let handler;
  beforeEach(async () => {
    vi.stubEnv('ENABLE_KURS_IN_A_BOX', 'true');
    vi.stubEnv('SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service');
    const future = new Date(Date.now() + 20 * 24 * 3600 * 1000).toISOString();
    const past = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    db.courses = [
      { ...COURSE, start_at: future },
      { ...COURSE, id: 'c2', slug: 'entwurf-x', status: 'draft', start_at: future },
      { ...COURSE, id: 'c3', slug: 'vorbei-x', status: 'gathering', start_at: past },
      { ...COURSE, id: 'c4', slug: 'abgesagt-x', status: 'cancelled', start_at: future },
      { ...COURSE, id: 'c5', slug: 'findet-statt-x', status: 'confirmed', start_at: future },
    ];
    db.tutors = [TUTOR];
    db.bookings = [
      { course_id: 'c1', status: 'reserved' },
      { course_id: 'c1', status: 'paid' },
      { course_id: 'c1', status: 'waitlist' },
      { course_id: 'c5', status: 'refunded' },
    ];
    db.queries = [];
    ({ default: handler } = await import('../api/box-course.js'));
  });
  afterEach(() => vi.unstubAllEnvs());

  it('liefert nur aktive Kurse (sammelt/findet statt, Zukunft) mit belegten Plätzen', async () => {
    const res = mockRes();
    await handler({ method: 'GET', query: { format: 'list' }, headers: {} }, res);
    expect(res.statusCode).toBe(200);
    const { courses } = JSON.parse(res.body);
    expect(courses.map((c) => c.slug)).toEqual([COURSE.slug, 'findet-statt-x']);
    expect(courses[0].progress.headline).toBe('Noch 2 Plätze bis der Kurs sicher stattfindet');
    expect(courses[1].progress.headline).toBe('Noch 4 Plätze bis der Kurs sicher stattfindet');
    expect(res.body).not.toContain('zoom.us');
    expect(res.body).not.toContain('abc123def456');
    const courseQuery = db.queries.find((q) => q.table === 'box_courses');
    expect(courseQuery.cols).not.toContain('byos_ref_code');
    expect(courseQuery.cols).not.toContain('meeting_link_hidden');
    expect(res.headers['cache-control']).toContain('s-maxage=60');
  });

  it('ohne Schalter: leere Liste, keine Datenbankabfrage', async () => {
    vi.stubEnv('ENABLE_KURS_IN_A_BOX', '');
    const res = mockRes();
    await handler({ method: 'GET', query: { format: 'list' }, headers: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ courses: [] });
    expect(db.queries).toHaveLength(0);
  });

  it('HTML /k/<slug> enthält das JSON-LD mit Endpreis CHF', async () => {
    const res = mockRes();
    await handler({ method: 'GET', query: { format: 'html', slug: COURSE.slug }, headers: { host: 'kursnavi.ch' } }, res);
    expect(res.statusCode).toBe(200);
    const match = res.body.match(/<script type="application\/ld\+json" data-prerender-jsonld="0">([\s\S]*?)<\/script>/);
    expect(match).not.toBeNull();
    const schema = JSON.parse(match[1]);
    expect(schema['@type']).toBe('EducationEvent');
    expect(schema.offers).toMatchObject({ price: '214.00', priceCurrency: 'CHF' });
    expect(match[1]).not.toContain('zoom.us');
  });
});
