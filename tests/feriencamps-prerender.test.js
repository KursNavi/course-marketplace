/**
 * Erstes HTML für /feriencamps und /feriencamps/{kanton}: Self-Canonical,
 * Title, sichtbare H1, FAQ-JSON-LD — und vorsichtiges noindex für
 * Kantonsseiten ohne (bekannten) Camp-Bestand.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildFeriencampRouteData, loadCampCourses } from '../api/_lib/feriencamps-prerender.js';
import { CAMP_CANTONS } from '../src/lib/feriencamps.js';

const BASE = 'https://kursnavi.ch';
const ENV_KEYS = [
  'PRERENDER_DIST_DIR', 'VITE_SITE_URL', 'VITE_THEME_WORLD_DB_ENABLED', 'VITE_COURSE_PRERENDER_ENABLED',
  'VITE_SUPABASE_URL', 'VITE_SUPABASE_KEY', 'VERCEL', 'VERCEL_ENV',
];

let tempRoot;
let distDir;
const savedEnv = {};

beforeAll(async () => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  for (const key of ENV_KEYS) delete process.env[key];

  tempRoot = mkdtempSync(join(tmpdir(), 'kursnavi-feriencamps-'));
  distDir = join(tempRoot, 'dist');
  mkdirSync(distDir, { recursive: true });
  writeFileSync(join(distDir, 'index.html'), readFileSync(resolve('index.html'), 'utf-8'), 'utf-8');

  process.env.PRERENDER_DIST_DIR = distDir;
  process.env.VITE_SITE_URL = BASE;
  process.env.VITE_COURSE_PRERENDER_ENABLED = 'false';

  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.resetModules();
  await import('../scripts/prerender-static.mjs');
  log.mockRestore();
  warn.mockRestore();
});

afterAll(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
});

const page = (path) => readFileSync(join(distDir, ...path.split('/').filter(Boolean), 'index.html'), 'utf-8');

describe('Prerender: Feriencamps', () => {
  it('/feriencamps hat Title, Self-Canonical, H1 und FAQ-JSON-LD im ersten HTML', () => {
    const html = page('/feriencamps');
    expect(html).toContain('<title>Feriencamps &amp; Ferienkurse für Kinder in der Schweiz (2027) | KursNavi</title>');
    expect(html).toContain(`<link rel="canonical" href="${BASE}/feriencamps" />`);
    expect(html).toMatch(/<div id="root" class="notranslate"><main[^>]*>[\s\S]*<h1[^>]*>Feriencamps &amp; Ferienkurse für Kinder in der Schweiz \(2027\)<\/h1>/);
    expect(html).toContain('"@type":"FAQPage"');
    expect(html).not.toMatch(/noindex/);
  });

  it('schreibt jede Kantonsseite — ohne bekannten Bestand vorsichtshalber noindex', () => {
    for (const canton of CAMP_CANTONS) {
      expect(existsSync(join(distDir, 'feriencamps', canton.slug, 'index.html'))).toBe(true);
    }
    const html = page('/feriencamps/zuerich');
    expect(html).toContain('<title>Feriencamps für Kinder im Kanton Zürich (2027) | KursNavi</title>');
    expect(html).toContain(`<link rel="canonical" href="${BASE}/feriencamps/zuerich" />`);
    expect(html).toContain('<meta name="robots" content="noindex,follow" />');
    expect(html).toContain('Feriencamps für Kinder im Kanton Zürich (2027)</h1>');
  });

  it('schreibt für die früheren /thema/-Feriencamp-Seiten keine Datei (301 auf /feriencamps)', () => {
    expect(existsSync(join(distDir, 'thema', 'kinder-jugend', 'feriencamps', 'index.html'))).toBe(false);
    expect(existsSync(join(distDir, 'thema', 'kinder-jugend', 'ferienkurse-camps', 'index.html'))).toBe(false);
    expect(existsSync(join(distDir, 'thema', 'kinder-jugend', 'ferienkurse', 'index.html'))).toBe(true);
  });
});

describe('Feriencamp-Daten für Prerender und Sitemap', () => {
  const base = (id, canton, categoryType = 'kinder_jugend') => ({ id, title: `Kurs ${id}`, canton, status: 'published', category_type: categoryType, course_events: [] });

  function fakeSupabase(extraRows, error = null) {
    const requested = [];
    return {
      requested,
      from: () => ({
        select: () => ({
          in: async (_column, ids) => {
            requested.push(...ids);
            return error ? { data: null, error } : { data: extraRows.filter((row) => ids.includes(row.id)), error: null };
          },
        }),
      }),
    };
  }

  it('reichert nur Kinderkurse an und liefert die Camps', async () => {
    const supabase = fakeSupabase([
      { id: 1, kinder_kursart: 'feriencamp', description: '' },
      { id: 2, kinder_kursart: 'freizeitkurs', description: 'Jeden Mittwoch' },
      { id: 3, kinder_kursart: 'ferienkurs', description: '' },
    ]);
    const camps = await loadCampCourses({
      supabase,
      courses: [base(1, 'ZH'), base(2, 'ZH'), base(3, 'Zürich'), base(4, 'ZH', 'privat')],
    });
    expect(supabase.requested).toEqual([1, 2, 3]);
    expect(camps.map((course) => course.id).sort()).toEqual([1, 3]);

    const routes = buildFeriencampRouteData(camps);
    expect(routes.known).toBe(true);
    expect(routes.indexableCantons.map((canton) => canton.slug)).toEqual(['zuerich']);
    expect(routes.cantons.find((entry) => entry.canton.slug === 'zuerich')).toMatchObject({ count: 2, indexable: true });
    expect(routes.cantons.find((entry) => entry.canton.slug === 'bern')).toMatchObject({ count: 0, indexable: false });
  });

  it('meldet «unbekannt» statt abzubrechen, wenn die Zusatzfelder fehlen', async () => {
    const camps = await loadCampCourses({
      supabase: fakeSupabase([], { message: 'column missing' }),
      courses: [base(1, 'ZH')],
      logger: { warn: () => {} },
    });
    expect(camps).toBeNull();
    const routes = buildFeriencampRouteData(camps);
    expect(routes.known).toBe(false);
    expect(routes.indexableCantons).toEqual([]);
    expect(routes.cantons.every((entry) => entry.indexable === false)).toBe(true);
  });
});
