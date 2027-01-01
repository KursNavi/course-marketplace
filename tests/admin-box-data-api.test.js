/**
 * /api/admin?action=box-data — Kurs-in-a-Box-Daten für den Admin-Impersonate-
 * Modus: Kursleitungs-Profil, Live-Kurse (inkl. Empfehlungscode) und
 * Reservierungen der angezeigten Person, per Service-Rolle. Nur für Admins.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

process.env.SUPABASE_URL = 'https://example.supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-key';

const ADMIN_ID = '11111111-1111-4111-8111-111111111111';
const TEACHER_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_ID = '44444444-4444-4444-8444-444444444444';

let db;
const selects = [];

const matches = (row, filters) => filters.every(([kind, col, val]) => (
  kind === 'in' ? val.includes(row[col]) : row[col] === val
));

const makeBuilder = (table) => {
  const state = { filters: [], maybe: false, single: false };
  const run = () => {
    const found = (db[table] || []).filter((row) => matches(row, state.filters));
    if (state.single) return found[0] ? { data: found[0], error: null } : { data: null, error: { message: 'not found' } };
    if (state.maybe) return { data: found[0] || null, error: null };
    return { data: found, error: null };
  };
  const builder = {
    select(cols) { selects.push([table, cols]); return builder; },
    eq(col, val) { state.filters.push(['eq', col, val]); return builder; },
    in(col, vals) { state.filters.push(['in', col, vals]); return builder; },
    order() { return builder; },
    single() { state.single = true; return builder; },
    maybeSingle() { state.maybe = true; return builder; },
    then(resolve, reject) { return Promise.resolve(run()).then(resolve, reject); },
  };
  return builder;
};

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (table) => makeBuilder(table),
    auth: {
      getUser: async (token) => {
        if (token === 'admin-token') return { data: { user: { id: ADMIN_ID } }, error: null };
        if (token === 'teacher-token') return { data: { user: { id: TEACHER_ID } }, error: null };
        return { data: null, error: { message: 'bad token' } };
      },
    },
  }),
}));

const admin = await import('../api/admin.js');
const handler = admin.default;
const { BOX_BOOKING_TUTOR_COLUMNS, BOX_COURSE_PUBLIC_COLUMNS } = await import('../src/lib/kursInABox.js');

const call = async (token, userId) => {
  const headers = {};
  const res = {
    statusCode: null,
    body: null,
    status(code) { res.statusCode = code; return res; },
    json(payload) { res.body = payload; return res; },
    setHeader(name, value) { headers[name] = value; },
  };
  await handler({ method: 'GET', headers: { authorization: `Bearer ${token}` }, query: { action: 'box-data', userId }, body: {} }, res);
  return { ...res, headers };
};

beforeEach(() => {
  selects.length = 0;
  db = {
    profiles: [{ id: ADMIN_ID, role: 'admin' }, { id: TEACHER_ID, role: 'teacher' }],
    tutor_profiles: [{ id: 't1', user_id: TEACHER_ID, display_name: 'Patrick', headline: 'Coach', bio: 'Bio', photo_url: null, stripe_connect_account_id: null, stripe_onboarding_complete: false }],
    box_courses: [
      { id: 'c1', tutor_id: 't1', slug: 'vorsorge-abc12', status: 'gathering', byos_ref_code: 'abc123def456' },
      { id: 'c9', tutor_id: 't9', slug: 'fremd', status: 'gathering', byos_ref_code: 'fremdcode' },
    ],
    box_bookings: [
      { id: 'b1', course_id: 'c1', status: 'reserved' },
      { id: 'b9', course_id: 'c9', status: 'paid' },
    ],
  };
});

describe('/api/admin action=box-data', () => {
  it('liefert Profil, Kurse mit Empfehlungscode und Reservierungen der angezeigten Person', async () => {
    const res = await call('admin-token', TEACHER_ID);
    expect(res.statusCode).toBe(200);
    expect(res.headers['Cache-Control']).toContain('no-store');
    expect(res.body.tutor.display_name).toBe('Patrick');
    expect(res.body.courses.map((c) => c.id)).toEqual(['c1']);
    expect(res.body.courses[0].byos_ref_code).toBe('abc123def456');
    expect(res.body.bookings.map((b) => b.id)).toEqual(['b1']);
  });

  it('ohne Kursleitungs-Profil: leer', async () => {
    const res = await call('admin-token', OTHER_ID);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ tutor: null, courses: [], bookings: [] });
  });

  it('nur für Admins', async () => {
    const res = await call('teacher-token', TEACHER_ID);
    expect(res.statusCode).toBe(403);
    expect(res.body.courses).toBeUndefined();
  });

  it('ungültige userId wird abgelehnt', async () => {
    const res = await call('admin-token', 'nicht-uuid');
    expect(res.statusCode).toBe(400);
  });

  it('lädt dieselben Spalten wie das Dashboard selbst', async () => {
    expect(admin.ADMIN_BOX_COURSE_COLUMNS).toBe(BOX_COURSE_PUBLIC_COLUMNS);
    expect(admin.ADMIN_BOX_BOOKING_COLUMNS).toBe(BOX_BOOKING_TUTOR_COLUMNS);
  });
});
