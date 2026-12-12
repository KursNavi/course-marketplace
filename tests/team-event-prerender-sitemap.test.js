/**
 * Erstes HTML und Sitemap für /teamevents-kreativ sowie die
 * Themen-Übersichten /courses/kunst und /courses/kreativitaet:
 * Self-Canonical, Title, sichtbare H1 (Sitemap: tests/sitemap-theme-worlds.test.js).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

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

  tempRoot = mkdtempSync(join(tmpdir(), 'kursnavi-teamevent-'));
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

describe('Prerender: Teamevent-Landingpage', () => {
  it('hat Title, Self-Canonical und eine sichtbare H1 im ersten HTML', () => {
    const html = page('/teamevents-kreativ');
    expect(html).toContain('<title>Kreative Teamevents &amp; Gruppen-Workshops in der Schweiz | KursNavi</title>');
    expect(html).toContain(`<link rel="canonical" href="${BASE}/teamevents-kreativ" />`);
    expect(html).toMatch(/<div id="root" class="notranslate"><main[^>]*>[\s\S]*<h1[^>]*>Kreative Teamevents &amp; Gruppen-Workshops in der Schweiz<\/h1>/);
    expect(html).not.toMatch(/noindex/);
  });
});

describe('Prerender: Themen-Übersichten mit Self-Canonical', () => {
  it.each([
    ['/courses/kunst', 'Kreativ- &amp; Kunstkurse in der Schweiz | KursNavi'],
    ['/courses/kreativitaet', 'Kreativkurse für Kinder &amp; Jugendliche in der Schweiz | KursNavi'],
  ])('%s verweist auf sich selbst statt auf /search', (path, title) => {
    const html = page(path);
    expect(html).toContain(`<link rel="canonical" href="${BASE}${path}" />`);
    expect(html).not.toContain(`href="${BASE}/search"`);
    expect(html).toContain(`<title>${title}</title>`);
  });
});

