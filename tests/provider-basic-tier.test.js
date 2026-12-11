/**
 * Anbieterprofil & Anbietersuche — Basic-Anbieter vs. bezahlte Pakete.
 *
 * Befund (11.12.2026): Die Anbietersuche (/search?tab=anbieter) zeigte nur
 * Anbieter mit package_tier in (pro, premium, enterprise) UND gesetztem
 * profile_published_at — rund 12 von 86 Anbietern mit veröffentlichten Kursen.
 *
 * Neu:
 *   - Alle Anbieter mit mindestens einem veröffentlichten Kurs (und Slug)
 *     erscheinen. Bezahlte (mit veröffentlichtem Profil) zuerst, danach
 *     Basic nach Anzahl veröffentlichter Kurse.
 *   - Basic-Profile werden ohne externe Kontaktwege ausgeliefert
 *     (keine Website, keine E-Mail, kein Telefon, keine Social-Links).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const PROFILES = [
  {
    id: 'paid-1', full_name: 'Bezahlt Eins', slug: 'bezahlt-eins', package_tier: 'pro',
    profile_published_at: '2026-01-01T00:00:00.000Z', verification_status: 'verified',
    website_url: 'https://bezahlt.example', phone: '044 000 00 00', show_email_publicly: false,
    social_instagram: 'https://instagram.com/bezahlt', city: 'Zürich', canton: 'Zürich',
  },
  {
    id: 'basic-few', full_name: 'Basic Wenig', slug: 'basic-wenig', package_tier: 'basic',
    profile_published_at: null, verification_status: 'verified',
    website_url: 'https://basic-wenig.example', phone: '031 000 00 00', show_email_publicly: true,
    social_instagram: 'https://instagram.com/basic', city: 'Bern', canton: 'Bern',
  },
  {
    id: 'basic-many', full_name: 'Basic Viel', slug: 'basic-viel', package_tier: 'basic',
    profile_published_at: null, verification_status: null,
    website_url: 'https://basic-viel.example', city: 'Basel', canton: 'Basel-Stadt',
  },
  {
    id: 'basic-draft-only', full_name: 'Nur Entwurf', slug: 'nur-entwurf', package_tier: 'basic',
    profile_published_at: null, website_url: 'https://entwurf.example',
  },
  {
    id: 'basic-no-slug', full_name: 'Ohne Slug', slug: null, package_tier: 'basic',
    profile_published_at: null,
  },
];

const COURSES = [
  { id: 1, user_id: 'paid-1', title: 'P1', status: 'published', booking_type: 'lead' },
  { id: 2, user_id: 'basic-few', title: 'B1', status: 'published', booking_type: 'lead' },
  { id: 3, user_id: 'basic-many', title: 'M1', status: 'published', booking_type: 'lead' },
  { id: 4, user_id: 'basic-many', title: 'M2', status: 'published', booking_type: 'lead' },
  { id: 5, user_id: 'basic-many', title: 'M3', status: null, booking_type: 'lead' },
  { id: 6, user_id: 'basic-draft-only', title: 'D1', status: 'draft', booking_type: 'lead' },
  { id: 7, user_id: 'basic-no-slug', title: 'N1', status: 'published', booking_type: 'lead' },
];

const getUserById = vi.fn(async () => ({ data: { user: { email: 'geheim@anbieter.example' } }, error: null }));

function makeSupabaseMock() {
  const from = vi.fn((table) => {
    const state = { table, eq: {}, in: {}, notNull: [], range: null, single: false, publishedOnly: false };
    const chain = {};
    for (const method of ['select', 'order', 'limit', 'ilike']) chain[method] = vi.fn(() => chain);
    chain.single = vi.fn(() => { state.single = true; return chain; });
    chain.eq = vi.fn((column, value) => { state.eq[column] = value; return chain; });
    chain.in = vi.fn((column, values) => { state.in[column] = values; return chain; });
    chain.not = vi.fn((column) => { state.notNull.push(column); return chain; });
    chain.or = vi.fn((expr) => { if (String(expr).includes('status.eq.published')) state.publishedOnly = true; return chain; });
    chain.range = vi.fn((fromIdx, toIdx) => { state.range = [fromIdx, toIdx]; return chain; });
    chain.then = (onFulfilled, onRejected) => Promise.resolve(resolveTable(state)).then(onFulfilled, onRejected);
    return chain;
  });
  return { from, auth: { admin: { getUserById } } };
}

function applyFilters(rows, state) {
  let result = rows;
  for (const [column, value] of Object.entries(state.eq)) result = result.filter(r => r[column] === value);
  for (const [column, values] of Object.entries(state.in)) result = result.filter(r => values.includes(r[column]));
  for (const column of state.notNull) result = result.filter(r => r[column] !== null && r[column] !== undefined);
  return result;
}

function resolveTable(state) {
  if (state.table === 'provider_slug_aliases') return { data: null, error: { message: 'No rows found' } };

  if (state.table === 'profiles') {
    const rows = applyFilters(PROFILES, state);
    if (state.single) return rows[0] ? { data: rows[0], error: null } : { data: null, error: { message: 'No rows' } };
    return { data: rows, error: null };
  }

  if (state.table === 'courses') {
    let rows = applyFilters(COURSES, state);
    if (state.publishedOnly) rows = rows.filter(c => c.status === 'published' || c.status === null);
    if (state.range) rows = rows.slice(state.range[0], state.range[1] + 1);
    return { data: rows, error: null };
  }

  return { data: [], error: null };
}

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => makeSupabaseMock()),
}));

const { default: handler } = await import('../api/provider.js');

function makeRes() {
  const res = { statusCode: null, body: null, headers: {} };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (payload) => { res.body = payload; return res; };
  return res;
}

async function call(query) {
  const res = makeRes();
  await handler({ method: 'GET', query }, res);
  return res;
}

beforeEach(() => {
  process.env.VITE_SUPABASE_URL = 'https://example.supabase.co';
  process.env.VITE_SUPABASE_ANON_KEY = 'test-key';
  getUserById.mockClear();
});

describe('/api/provider?action=profile — Basic ohne externe Links', () => {
  it('liefert ein Basic-Profil mit Kursen, aber ohne Website, E-Mail, Telefon und Social-Links', async () => {
    const res = await call({ action: 'profile', slug: 'basic-wenig' });

    expect(res.statusCode).toBe(200);
    expect(res.body.provider.name).toBe('Basic Wenig');
    expect(res.body.provider.websiteUrl).toBeNull();
    expect(res.body.provider.contactEmail).toBeNull();
    expect(res.body.provider.phone).toBeNull();
    expect(res.body.provider.socialInstagram).toBeNull();
    expect(res.body.entitlements.homepageLinkRel).toBeNull();
    expect(res.body.entitlements.isPaidProfile).toBe(false);
    expect(res.body.schema.sameAs).toBeUndefined();
    expect(res.body.courses.every(c => c.instructor_website_url === null)).toBe(true);
    // E-Mail-Adresse wird bei Basic gar nicht erst nachgeschlagen.
    expect(getUserById).not.toHaveBeenCalled();
    expect(JSON.stringify(res.body)).not.toContain('basic-wenig.example');
  });

  it('liefert für bezahlte Profile weiterhin Website und Link-Attribut', async () => {
    const res = await call({ action: 'profile', slug: 'bezahlt-eins' });

    expect(res.statusCode).toBe(200);
    expect(res.body.provider.websiteUrl).toBe('https://bezahlt.example');
    expect(res.body.provider.phone).toBe('044 000 00 00');
    expect(res.body.entitlements.homepageLinkRel).toBe('nofollow noopener');
    expect(res.body.entitlements.isPaidProfile).toBe(true);
  });

  it('gibt 404 für Basic-Anbieter ohne veröffentlichten Kurs', async () => {
    const res = await call({ action: 'profile', slug: 'nur-entwurf' });
    expect(res.statusCode).toBe(404);
  });
});

describe('/api/provider?action=directory — alle Anbieter mit veröffentlichten Kursen', () => {
  it('zeigt bezahlte Anbieter zuerst, danach Basic nach Kursanzahl', async () => {
    const res = await call({ action: 'directory' });

    expect(res.statusCode).toBe(200);
    expect(res.body.providers.map(p => p.slug)).toEqual(['bezahlt-eins', 'basic-viel', 'basic-wenig']);
    expect(res.body.pagination.total).toBe(3);
    expect(res.body.pagination.hasMore).toBe(false);
  });

  it('markiert nur bezahlte Anbieter als hervorgehoben/verifiziert', async () => {
    const res = await call({ action: 'directory' });
    const bySlug = Object.fromEntries(res.body.providers.map(p => [p.slug, p]));

    expect(bySlug['bezahlt-eins']).toMatchObject({ isPaid: true, isVerified: true, courseCount: 1 });
    expect(bySlug['basic-viel']).toMatchObject({ isPaid: false, isVerified: false, tier: 'basic', courseCount: 3 });
    // Basic, obwohl verifiziert: kein Badge in der Anbietersuche.
    expect(bySlug['basic-wenig']).toMatchObject({ isPaid: false, isVerified: false });
  });

  it('lässt Anbieter ohne veröffentlichten Kurs oder ohne Slug weg', async () => {
    const res = await call({ action: 'directory' });
    const slugs = res.body.providers.map(p => p.slug);
    expect(slugs).not.toContain('nur-entwurf');
    expect(res.body.providers.some(p => p.name === 'Ohne Slug')).toBe(false);
  });

  it('sortiert über alle Treffer und schneidet erst danach die Seite aus', async () => {
    const first = await call({ action: 'directory', limit: '2', offset: '0' });
    const second = await call({ action: 'directory', limit: '2', offset: '2' });

    expect(first.body.providers.map(p => p.slug)).toEqual(['bezahlt-eins', 'basic-viel']);
    expect(first.body.pagination).toMatchObject({ total: 3, hasMore: true });
    expect(second.body.providers.map(p => p.slug)).toEqual(['basic-wenig']);
    expect(second.body.pagination).toMatchObject({ total: 3, hasMore: false });
  });
});
