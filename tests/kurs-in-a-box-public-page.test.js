/**
 * Kurs-in-a-Box Sprint 2: öffentliche Kursseite /k/<slug> — Logik und Server.
 *  - Endpreis: Marktplatz inkl. 7 % vs. persönlicher Link mit 0 %.
 *  - Fortschrittstexte bis zur Mindestteilnehmerzahl.
 *  - meeting_link_hidden und der Empfehlungscode verlassen den Server nie.
 *  - OpenGraph-Tags für WhatsApp/LinkedIn, QR-Flyer, Schalter aus = 404.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  buildBoxLinkedInPost,
  buildBoxProgress,
  buildBoxTrackingLink,
  buildBoxWhatsAppMessage,
  buildEmployerEmailTemplate,
  formatBoxDateLong,
  formatBoxDuration,
  formatBoxTimeRange,
  normalizeBoxRef,
  normalizeBoxSlug,
  resolveBoxPrice,
  summarizeBoxReviews,
  toPublicBoxCourse,
} from '../src/lib/boxCoursePublic.js';

const COURSE = {
  id: 'c1',
  tutor_id: 't1',
  slug: 'excel-im-buero-abc12',
  title: 'Excel im Büro',
  description: 'Pivot-Tabellen und Diagramme für den KMU-Alltag.',
  learning_outcomes: ['Pivot-Tabellen erstellen', 'Diagramme gestalten'],
  topic_area: 'excel_office',
  location_mode: 'online',
  location_text: null,
  start_at: '2027-02-06T08:00:00Z',
  duration_minutes: 180,
  confirm_deadline: '2027-01-30T08:00:00Z',
  min_participants: 4,
  max_participants: 8,
  tutor_price_chf: 200,
  buyer_service_fee_pct: 7,
  display_price_chf: 214,
  byos_ref_code: 'abc123def456',
  meeting_link_hidden: 'https://zoom.us/j/geheim',
  status: 'gathering',
};

describe('Endpreis (Preisbekanntgabeverordnung)', () => {
  it('Marktplatz: display_price_chf inkl. 7 % Servicegebühr', () => {
    const price = resolveBoxPrice(COURSE);
    expect(price.label).toBe('CHF 214');
    expect(price.sourceRef).toBe('marketplace');
    expect(price.note).toBe('Endpreis inkl. 7 % Servicegebühr');
  });

  it('persönlicher Link: tutor_price_chf, 0 % Servicegebühr, source_ref byos', () => {
    const price = resolveBoxPrice(COURSE, { viaRef: true });
    expect(price.label).toBe('CHF 200');
    expect(price.sourceRef).toBe('byos');
    expect(price.note).toBe('0 % Servicegebühr über persönlichen Empfehlungslink');
  });
});

describe('Fortschrittsbalken', () => {
  it('vor dem Minimum', () => {
    const p = buildBoxProgress(COURSE, 2);
    expect(p.headline).toBe('Noch 2 Plätze bis der Kurs sicher stattfindet');
    expect(p.detail).toBe('2 von 4 reserviert · max. 8 Plätze');
    expect(p.secured).toBe(false);
  });

  it('Einzahl bei 1 fehlendem Platz', () => {
    expect(buildBoxProgress(COURSE, 3).headline).toBe('Noch 1 Platz bis der Kurs sicher stattfindet');
  });

  it('Minimum erreicht, aber noch «Sammelt Teilnehmende»: Bestätigung folgt (z. B. 48 h Bedenkzeit)', () => {
    const p = buildBoxProgress({ ...COURSE, status: 'gathering' }, 5);
    expect(p.headline).toBe('Mindestzahl erreicht – Bestätigung folgt in Kürze');
    expect(p.detail).toBe('5 von 8 reserviert');
    expect(p.awaitingConfirmation).toBe(true);
    expect(p.headline).not.toContain('gesichert');
  });

  it('Minimum erreicht und bestätigt bzw. ausgebucht', () => {
    const p = buildBoxProgress({ ...COURSE, status: 'confirmed' }, 5);
    expect(p.headline).toBe('Durchführung gesichert');
    expect(p.detail).toBe('noch 3 Plätze frei · max. 8 Plätze');
    expect(p.awaitingConfirmation).toBe(false);
    const full = buildBoxProgress({ ...COURSE, status: 'confirmed' }, 8);
    expect(full.full).toBe(true);
    expect(full.detail).toBe('Ausgebucht');
  });
});

describe('Datum, Dauer, Eingaben', () => {
  it('zeigt Schweizer Zeit (Europe/Zurich), unabhängig vom Server', () => {
    expect(formatBoxDateLong(COURSE.start_at)).toBe('Samstag, 6. Februar 2027');
    expect(formatBoxTimeRange(COURSE.start_at, 180)).toBe('09:00–12:00 Uhr');
    expect(formatBoxDuration(90)).toBe('1 Std. 30 Min.');
    expect(formatBoxDuration(45)).toBe('45 Min.');
  });

  it('prüft Slug und Empfehlungscode streng', () => {
    expect(normalizeBoxSlug('Excel-im-Buero-ABC12')).toBe('excel-im-buero-abc12');
    expect(normalizeBoxSlug('../etc')).toBeNull();
    expect(normalizeBoxRef('abc123def456')).toBe('abc123def456');
    expect(normalizeBoxRef('<script>')).toBeNull();
  });
});

describe('Öffentliche Datenform', () => {
  it('enthält weder Meeting-Link noch Empfehlungscode', () => {
    const data = toPublicBoxCourse(COURSE, { id: 't1', display_name: 'Anna', verification_status: 'verified', address_line: 'Weg 1' }, { reservedCount: 2 });
    const json = JSON.stringify(data);
    expect(json).not.toContain('zoom.us');
    expect(json).not.toContain('meeting_link');
    expect(json).not.toContain('abc123def456');
    expect(json).not.toContain('Weg 1');
    expect(data.tutor.verified).toBe(true);
    expect(data.progress.reserved).toBe(2);
  });

  it('fasst Bewertungen zusammen (Schnitt, neueste mit Kommentar)', () => {
    const summary = summarizeBoxReviews([
      { rating: 5, comment: 'Super!', reviewer_first_name: 'Lea', created_at: '2027-01-02' },
      { rating: 4, comment: '', created_at: '2027-01-03' },
    ]);
    expect(summary).toMatchObject({ count: 2, average: 4.5 });
    expect(summary.latest).toHaveLength(1);
  });
});

describe('Werbe-Paket und Arbeitgeber-Vorlage', () => {
  const link = buildBoxTrackingLink('https://kursnavi.ch/', COURSE.slug, COURSE.byos_ref_code);

  it('baut den persönlichen Tracking-Link', () => {
    expect(link).toBe('https://kursnavi.ch/k/excel-im-buero-abc12?ref=abc123def456');
  });

  it('LinkedIn-Post mit Titel, Datum, Link und 0-%-Hinweis', () => {
    const post = buildBoxLinkedInPost(COURSE, link);
    expect(post).toContain('«Excel im Büro»');
    expect(post).toContain('Samstag, 6. Februar 2027');
    expect(post).toContain('CHF 200 – 0 % Plattform-Servicegebühr über meinen Link');
    expect(post).toContain(link);
  });

  it('WhatsApp-Nachricht kurz mit Preis ohne Servicegebühr', () => {
    const msg = buildBoxWhatsAppMessage(COURSE, link);
    expect(msg).toContain('CHF 200 – ohne Servicegebühr');
    expect(msg).toContain(link);
    expect(msg.split('\n')).toHaveLength(4);
  });

  it('E-Mail-Vorlage nennt Endpreis und Spesenquittung', () => {
    const mail = buildEmployerEmailTemplate(COURSE, { priceLabel: 'CHF 214', url: 'https://kursnavi.ch/k/x' });
    expect(mail).toContain('Kosten: CHF 214 (Endpreis)');
    expect(mail).toContain('Spesenquittung als PDF');
    expect(mail).toContain('https://kursnavi.ch/k/x');
  });
});

// ---------------------------------------------------------------------------
// Server: api/box-course.js
// ---------------------------------------------------------------------------

const db = vi.hoisted(() => ({ course: null, tutor: null, bookings: 0, reviews: [], admin: false, tutorUserId: 'u1' }));

vi.mock('@supabase/supabase-js', () => {
  const chain = (table) => {
    const state = { filters: {} };
    const result = () => {
      if (table === 'box_courses') {
        const c = db.course;
        const ok = c && c.slug === state.filters.slug && (!state.in || state.in.includes(c.status));
        if (!ok) return { data: null, error: null };
        // Wie Postgres: nur die angefragten Spalten zurückgeben.
        const cols = state.cols.split(',').map((s) => s.trim());
        return { data: Object.fromEntries(cols.map((k) => [k, c[k]])), error: null };
      }
      if (table === 'tutor_profiles') return { data: db.tutor ? { ...db.tutor, user_id: db.tutorUserId } : null, error: null };
      if (table === 'box_bookings') return { data: null, count: db.bookings, error: null };
      if (table === 'box_reviews') return { data: db.reviews, error: null };
      if (table === 'profiles') return { data: { role: db.admin ? 'admin' : 'student' }, error: null };
      return { data: null, error: null };
    };
    const api = {
      select: (cols) => { state.cols = cols; return api; },
      eq: (k, v) => { state.filters[k] = v; return api; },
      in: (_k, values) => { state.in = values; return api; },
      order: () => api,
      limit: () => Promise.resolve(result()),
      maybeSingle: () => Promise.resolve(result()),
      then: (resolve, reject) => Promise.resolve(result()).then(resolve, reject),
    };
    return api;
  };
  return {
    createClient: () => ({
      from: chain,
      auth: { getUser: async (token) => (token === 'good' ? { data: { user: { id: 'u1' } }, error: null } : { data: null, error: new Error('bad') }) },
    }),
  };
});

function mockRes() {
  const res = { statusCode: 200, headers: {}, body: undefined };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.end = (body) => { res.body = body; };
  return res;
}

describe('api/box-course', () => {
  let handler;
  beforeEach(async () => {
    vi.stubEnv('ENABLE_KURS_IN_A_BOX', 'true');
    vi.stubEnv('SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service');
    db.course = { ...COURSE };
    db.tutor = { id: 't1', display_name: 'Anna Muster', bio: 'Excel-Trainerin', verification_status: 'verified', linkedin_url: 'https://www.linkedin.com/in/anna' };
    db.bookings = 2;
    db.reviews = [];
    db.admin = false;
    db.tutorUserId = 'u1';
    ({ default: handler } = await import('../api/box-course.js'));
  });
  afterEach(() => vi.unstubAllEnvs());

  it('JSON: Marktplatzpreis, Fortschritt, ohne Meeting-Link und Empfehlungscode', async () => {
    const res = mockRes();
    await handler({ method: 'GET', query: { slug: COURSE.slug }, headers: {} }, res);
    expect(res.statusCode).toBe(200);
    const data = JSON.parse(res.body);
    expect(data.price.label).toBe('CHF 214');
    expect(data.via_ref).toBe(false);
    expect(data.progress.detail).toBe('2 von 4 reserviert · max. 8 Plätze');
    expect(res.body).not.toContain('zoom.us');
    expect(res.body).not.toContain('abc123def456');
  });

  it('JSON: kein Edge-Cache, damit der Fortschritt direkt nach einer Reservation stimmt', async () => {
    const res = mockRes();
    await handler({ method: 'GET', query: { slug: COURSE.slug }, headers: {} }, res);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('JSON: gültiger ?ref= ergibt den Direktpreis ohne Servicegebühr', async () => {
    const res = mockRes();
    await handler({ method: 'GET', query: { slug: COURSE.slug, ref: 'abc123def456' }, headers: {} }, res);
    const data = JSON.parse(res.body);
    expect(data.via_ref).toBe(true);
    expect(data.price).toMatchObject({ label: 'CHF 200', sourceRef: 'byos' });
  });

  it('JSON: falscher ?ref= bleibt beim Marktplatzpreis', async () => {
    const res = mockRes();
    await handler({ method: 'GET', query: { slug: COURSE.slug, ref: 'falsch12345' }, headers: {} }, res);
    expect(JSON.parse(res.body).price.label).toBe('CHF 214');
  });

  it('Entwürfe sind nicht öffentlich (404)', async () => {
    db.course.status = 'draft';
    const res = mockRes();
    await handler({ method: 'GET', query: { slug: COURSE.slug }, headers: {} }, res);
    expect(res.statusCode).toBe(404);
  });

  it('ohne Schalter: 404', async () => {
    vi.stubEnv('ENABLE_KURS_IN_A_BOX', '');
    const res = mockRes();
    await handler({ method: 'GET', query: { slug: COURSE.slug }, headers: {} }, res);
    expect(res.statusCode).toBe(404);
  });

  it('Flyer: nur mit Anmeldung und nur für die eigene Kursleitung', async () => {
    const anon = mockRes();
    await handler({ method: 'POST', body: { action: 'flyer', slug: COURSE.slug }, headers: {} }, anon);
    expect(anon.statusCode).toBe(401);

    db.tutorUserId = 'someone-else';
    const foreign = mockRes();
    await handler({ method: 'POST', body: { action: 'flyer', slug: COURSE.slug }, headers: { authorization: 'Bearer good' } }, foreign);
    expect(foreign.statusCode).toBe(403);

    db.tutorUserId = 'u1';
    const own = mockRes();
    await handler({ method: 'POST', body: { action: 'flyer', slug: COURSE.slug, size: 'A5' }, headers: { authorization: 'Bearer good' } }, own);
    expect(own.statusCode).toBe(200);
    expect(own.headers['content-type']).toBe('application/pdf');
    expect(Buffer.isBuffer(own.body)).toBe(true);
    expect(own.body.subarray(0, 4).toString()).toBe('%PDF');
    // genau eine Seite
    expect(own.body.toString('latin1').match(/\/Type \/Page\b/g)).toHaveLength(1);
  });
});

describe('OpenGraph-Kopfzeilen', () => {
  it('liefert Titel, Datum, Endpreis und «Live-Praxiskurs auf KursNavi.ch»', async () => {
    const { buildBoxHeadMeta } = await import('../api/_lib/box-course-public.js');
    const data = toPublicBoxCourse(COURSE, { id: 't1', display_name: 'Anna', verification_status: 'pending' }, { reservedCount: 0 });
    const meta = buildBoxHeadMeta(data, { baseUrl: 'https://kursnavi.ch', ref: null });
    expect(meta.canonical).toBe('https://kursnavi.ch/k/excel-im-buero-abc12');
    expect(meta.ogTitle).toBe('Excel im Büro · CHF 214');
    expect(meta.ogDescription).toContain('Live-Praxiskurs auf KursNavi.ch');
    expect(meta.ogDescription).toContain('Sa., 6. Feb. 2027');
    expect(meta.ogImage).toBe('https://kursnavi.ch/api/box-course?slug=excel-im-buero-abc12&format=og');
  });

  it('Rewrite /k/:slug zeigt auf die Server-Funktion, die die SPA-Shell mitliefert', () => {
    const config = JSON.parse(readFileSync('./vercel.json', 'utf8'));
    const rule = config.rewrites.find((r) => r.source === '/k/:slug');
    expect(rule.destination).toBe('/api/box-course?format=html&slug=:slug');
    expect(config.rewrites.indexOf(rule)).toBeLessThan(config.rewrites.findIndex((r) => r.source === '/(.*)'));
    expect(config.functions['api/box-course.js'].includeFiles).toBe('dist/index.html');
  });
});
