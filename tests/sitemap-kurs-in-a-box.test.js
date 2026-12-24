/**
 * Sitemap + Kurs-in-a-Box (Sprint 4): aktive /k/<slug>-Seiten sowie
 * /kurs-anbieten und /live-praxiskurse werden nur ANGEHÄNGT — keine
 * bestehende URL darf sich verändern oder verschwinden. Ohne Schalter ist
 * die Sitemap byte-genau dieselbe wie vorher.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';

function makeSupabaseMock(tables, calls) {
  return {
    from: vi.fn((table) => {
      calls.push(table);
      const config = tables[table] ?? { data: [], error: null };
      const filters = { in: [], gt: [] };
      const chain = {};
      for (const method of ['select', 'or', 'not', 'order', 'limit', 'neq', 'gte', 'eq']) {
        chain[method] = vi.fn(() => chain);
      }
      chain.in = vi.fn((column, values) => { filters.in.push({ column, values }); return chain; });
      chain.gt = vi.fn((column, value) => { filters.gt.push({ column, value }); return chain; });
      chain.then = (resolve, reject) => {
        if (config.error) return Promise.resolve({ data: null, error: config.error }).then(resolve, reject);
        let rows = config.data ?? [];
        for (const f of filters.in) rows = rows.filter((row) => f.values.includes(row[f.column]));
        for (const f of filters.gt) rows = rows.filter((row) => row[f.column] > f.value);
        return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
      };
      return chain;
    }),
  };
}

const mockState = { supabase: null };
vi.mock('@supabase/supabase-js', () => ({ createClient: vi.fn(() => mockState.supabase) }));

const FUTURE = new Date(Date.now() + 20 * 24 * 3600 * 1000).toISOString();
const PAST = new Date(Date.now() - 24 * 3600 * 1000).toISOString();

const TABLES = {
  courses: {
    data: [{
      id: 363, title: 'Spanisch Konversationskurs', status: 'published', user_id: 'u1',
      category_type: 'privat', category_area: 'sprachen_privat', category_specialty: null, category_focus: null,
      canton: 'Bern', created_at: '2026-01-02T00:00:00.000Z',
    }],
  },
  articles: { data: [{ id: 1, slug: 'ratgeber-a', title: 'A', created_at: '2026-01-01T00:00:00.000Z' }] },
  box_courses: {
    data: [
      { slug: 'ki-im-buero-abc12', status: 'gathering', start_at: FUTURE },
      { slug: 'excel-findet-statt', status: 'confirmed', start_at: FUTURE },
      { slug: 'entwurf-x', status: 'draft', start_at: FUTURE },
      { slug: 'vorbei-x', status: 'gathering', start_at: PAST },
      { slug: 'abgesagt-x', status: 'cancelled', start_at: FUTURE },
      { slug: 'durchgefuehrt-x', status: 'completed', start_at: PAST },
    ],
  },
};

async function renderSitemap({ enabled, tables = TABLES }) {
  vi.stubEnv('SUPABASE_URL', 'https://example.supabase.co');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service');
  vi.stubEnv('VITE_SITE_URL', 'https://kursnavi.ch');
  vi.stubEnv('ENABLE_KURS_IN_A_BOX', enabled ? 'true' : '');
  const calls = [];
  mockState.supabase = makeSupabaseMock(tables, calls);
  vi.resetModules();
  const { default: handler } = await import('../api/sitemap.js');
  const res = {
    _status: null, _sent: null, _headers: {},
    status(code) { this._status = code; return this; },
    json(body) { this._sent = body; return this; },
    setHeader(k, v) { this._headers[k] = v; },
    send(data) { this._sent = data; return this; },
  };
  await handler({ method: 'GET', headers: {}, query: {} }, res);
  return { res, calls, locs: [...String(res._sent).matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]) };
}

afterEach(() => vi.unstubAllEnvs());

describe('Sitemap mit Kurs-in-a-Box', () => {
  it('ohne Schalter: keine neuen URLs und keine Abfrage von box_courses', async () => {
    const { res, calls, locs } = await renderSitemap({ enabled: false });
    expect(res._status).toBe(200);
    expect(calls).not.toContain('box_courses');
    expect(locs.some((l) => l.includes('/k/'))).toBe(false);
    expect(locs).not.toContain('https://kursnavi.ch/live-praxiskurse');
    expect(locs).not.toContain('https://kursnavi.ch/kurs-anbieten');
    expect(locs).not.toContain('https://kursnavi.ch/kurs-wuenschen');
    expect(locs).not.toContain('https://kursnavi.ch/merkblatt-kursleiter');
  });

  it('mit Schalter: bestehende URLs unverändert in gleicher Reihenfolge, neue nur am Ende', async () => {
    const before = await renderSitemap({ enabled: false });
    const after = await renderSitemap({ enabled: true });
    expect(after.res._status).toBe(200);
    expect(after.locs.slice(0, before.locs.length)).toEqual(before.locs);
    expect(after.locs.slice(before.locs.length)).toEqual([
      'https://kursnavi.ch/kurs-anbieten',
      'https://kursnavi.ch/merkblatt-kursleiter',
      'https://kursnavi.ch/live-praxiskurse',
      'https://kursnavi.ch/kurs-wuenschen',
      'https://kursnavi.ch/k/ki-im-buero-abc12',
      'https://kursnavi.ch/k/excel-findet-statt',
    ]);
  });

  it('Datenbankfehler bei box_courses: restliche Sitemap bleibt vollständig', async () => {
    const before = await renderSitemap({ enabled: false });
    const after = await renderSitemap({ enabled: true, tables: { ...TABLES, box_courses: { error: { message: 'kaputt' } } } });
    expect(after.res._status).toBe(200);
    expect(after.locs).toEqual([...before.locs, 'https://kursnavi.ch/kurs-anbieten', 'https://kursnavi.ch/merkblatt-kursleiter', 'https://kursnavi.ch/live-praxiskurse', 'https://kursnavi.ch/kurs-wuenschen']);
  });
});
