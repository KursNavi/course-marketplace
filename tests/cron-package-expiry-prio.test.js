/**
 * Täglicher Cron, Teil 4 (Paketablauf): Beim Rückfall auf Basic werden die
 * Hervorhebungen (courses.is_prio) des Anbieters entfernt – Basic enthält
 * keine (PLANS basic: maxPrioCourses 0). Entscheid PO 09.12.2026.
 * Aktiviert der Cron ein vorgebuchtes Paket, bleiben sie unberührt.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

let state;

/** Kettenfähiger Supabase-Ersatz: jede Abfrage liefert leere Daten, ausser
 *  der Suche nach abgelaufenen Paketen; Updates werden protokolliert. */
function buildDb(expiredProfiles) {
  const makeQuery = (table) => {
    const q = { table, op: 'select', filters: [], values: null };
    const result = () => {
      if (q.op === 'update') {
        state.updates.push({ table, values: q.values, filters: q.filters });
        return { data: null, error: null };
      }
      const isExpiryQuery = table === 'profiles' && q.filters.some(([m, col]) => m === 'lt' && col === 'package_expires_at');
      return { data: isExpiryQuery ? expiredProfiles : [], error: null, count: 0 };
    };
    const chain = new Proxy({}, {
      get(_target, prop) {
        if (prop === 'then') return (resolve, reject) => Promise.resolve(result()).then(resolve, reject);
        if (prop === 'update') return (values) => { q.op = 'update'; q.values = values; return chain; };
        if (prop === 'single' || prop === 'maybeSingle') return async () => ({ data: null, error: null });
        return (...args) => { q.filters.push([prop, ...args]); return chain; };
      },
    });
    return chain;
  };
  return {
    from: (table) => makeQuery(table),
    rpc: async () => ({ data: null, error: null }),
  };
}

vi.mock('@supabase/supabase-js', () => ({ createClient: vi.fn(() => state.db) }));
vi.mock('resend', () => ({
  Resend: vi.fn(function Resend() {
    return { emails: { send: vi.fn(async () => ({ data: { id: 'mail' }, error: null })) } };
  }),
}));

const makeRes = () => ({
  statusCode: null, body: null,
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
});

beforeEach(() => {
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service';
  process.env.RESEND_API_KEY = 're_x';
  process.env.CRON_SECRET = 'cron-secret';
  state = { updates: [], db: null };
});

const { default: cron } = await import('../api/cron.js');
const req = { method: 'GET', headers: { authorization: 'Bearer cron-secret' } };

describe('Cron: Paketablauf und Hervorhebungen', () => {
  it('entfernt beim Rückfall auf Basic alle Hervorhebungen des Anbieters', async () => {
    state.db = buildDb([{ id: 'prov-1', email: 'a@example.com', package_tier: 'enterprise', package_expires_at: '2026-12-31T00:00:00Z', pending_package_tier: null }]);
    const res = makeRes();
    await cron(req, res);

    expect(res.statusCode).toBe(200);
    const downgrade = state.updates.find((u) => u.table === 'profiles' && u.values.package_tier === 'basic');
    expect(downgrade).toBeTruthy();
    const prio = state.updates.find((u) => u.table === 'courses');
    expect(prio.values).toEqual({ is_prio: false });
    expect(prio.filters).toEqual(expect.arrayContaining([['eq', 'user_id', 'prov-1'], ['eq', 'is_prio', true]]));
  });

  it('lässt Hervorhebungen bei Aktivierung eines vorgebuchten Pakets unberührt', async () => {
    state.db = buildDb([{ id: 'prov-2', email: 'b@example.com', package_tier: 'premium', package_expires_at: '2026-12-31T00:00:00Z', pending_package_tier: 'pro', pending_package_expires_at: '2027-12-31T00:00:00Z' }]);
    const res = makeRes();
    await cron(req, res);

    expect(res.statusCode).toBe(200);
    expect(state.updates.find((u) => u.table === 'profiles' && u.values.package_tier === 'pro')).toBeTruthy();
    expect(state.updates.find((u) => u.table === 'courses')).toBeUndefined();
  });
});
