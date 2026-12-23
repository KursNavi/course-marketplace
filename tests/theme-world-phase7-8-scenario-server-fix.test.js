/**
 * Phase 7.8 — Scenario Admin Server Fix Tests (updated: Phase 7.8.1)
 *
 * Root cause: admin-theme-world-scenarios.js imports sanitize-html (CJS)
 * which requires htmlparser2. htmlparser2 v12+ is ESM-only, causing
 * ERR_REQUIRE_ESM → FUNCTION_INVOCATION_FAILED on Vercel (Node.js 20.x).
 *
 * Phase 7.8 attempted fix: engines.node ">=22" (wrong format — Vercel needs "22.x")
 * Phase 7.8.1 fix:
 *   1. engines.node: "22.x"  — correct Vercel format
 *   2. overrides.htmlparser2: "9.x"  — pin to last CJS version
 *
 * Dezember 2026: Der htmlparser2-Override ist wieder entfernt (domutils-
 * Sicherheitslücken sind nur in der ESM-Version 4.1+ behoben). Node 22.x auf
 * Vercel lädt ESM per require() — das prüft Abschnitt 3 in einem echten
 * Node-Prozess.
 *
 * Covers:
 *   1. package.json engines.node is "22.x" (correct Vercel format)
 *   2. kein htmlparser2-Override, nur domutils >= 4.1 installiert
 *   3. sanitize-html lädt per require() in echtem Node und sanitizes correctly
 *   5. admin-theme-world-scenarios.js module loads without error
 *   6. listScenarios API client sends correct URL and reads result.data
 *   7. getThemeWorld API client reads result.data (no wrapper mismatch)
 *   8. Regression: body.items fix from Phase 7.7 still in place
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { execFileSync } from 'child_process';

// ---------------------------------------------------------------------------
// Supabase mock
// ---------------------------------------------------------------------------

vi.mock('../src/lib/supabase', () => ({
  supabase: { auth: { getSession: vi.fn() }, from: vi.fn() },
}));

// ---------------------------------------------------------------------------
// 1. package.json engines.node is "22.x" (correct Vercel format)
// ---------------------------------------------------------------------------

describe('Phase 7.8.1: package.json engines.node', () => {
  it('has engines.node set to "22.x" (Vercel-recognized format)', () => {
    const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
    expect(pkg).toHaveProperty('engines');
    expect(pkg.engines).toHaveProperty('node');
    // Vercel recognizes "22.x" and "^22.0.0" — NOT ">=22" (wrong format)
    const nodeReq = pkg.engines.node;
    const match = nodeReq.match(/\d+/);
    const major = match ? parseInt(match[0], 10) : NaN;
    expect(major).toBeGreaterThanOrEqual(22);
    // Specifically must be "22.x" — the format Vercel's docs show
    expect(nodeReq).toBe('22.x');
  });
});

// ---------------------------------------------------------------------------
// 2. Keine verwundbare domutils-Version (Dezember 2026)
// ---------------------------------------------------------------------------
//
// Bis Dezember 2026 war htmlparser2 per npm-Override auf 9.x (CommonJS)
// festgesetzt. Die domutils-Lücken (GHSA-42h4-gpjh-8xhf u. a., alle Versionen
// <= 4.0.2) sind nur in domutils >= 4.1 behoben — und das gibt es nur als
// ES-Modul. Der Override ist deshalb entfernt: sanitize-html (CommonJS) lädt
// htmlparser2 12 / domutils 4 über require(esm). Das kann Node.js seit 22.12
// ohne Schalter; Vercel läuft auf "22.x" (Abschnitt 1).

function installedVersions(name) {
  const found = [];
  for (const dir of ['node_modules', 'node_modules/sanitize-html/node_modules', 'node_modules/htmlparser2/node_modules']) {
    try {
      found.push(JSON.parse(readFileSync(resolve(dir, name, 'package.json'), 'utf8')).version);
    } catch {
      // nicht vorhanden
    }
  }
  return found;
}

describe('Abhängigkeiten von sanitize-html', () => {
  it('hat keinen htmlparser2-Override mehr', () => {
    const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
    expect(pkg.overrides?.htmlparser2).toBeUndefined();
  });

  it('installiert nur domutils >= 4.1 (Sicherheitslücken bis 4.0.2)', () => {
    const versions = installedVersions('domutils');
    expect(versions.length).toBeGreaterThan(0);
    for (const version of versions) {
      const [major, minor] = version.split('.').map(Number);
      expect(major > 4 || (major === 4 && minor >= 1)).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// 3. sanitize-html lädt im echten Node.js per require() (wie auf Vercel)
// ---------------------------------------------------------------------------

describe('sanitize-html im Server-Laufzeitmodus', () => {
  it('Node.js kann ES-Module per require() laden (require(esm))', () => {
    expect(process.features.require_module).toBe(true);
  });

  it('require("sanitize-html") funktioniert in einem frischen Node-Prozess', () => {
    // Ausserhalb von Vitest, damit keine Modul-Umwandlung hilft: genau der
    // CommonJS-Weg, den die Server-Funktion auf Vercel nimmt.
    const out = execFileSync(process.execPath, [
      '-e',
      "const s=require('sanitize-html');process.stdout.write(s('<p>a<script>x()</script><b>b</b></p>',{allowedTags:['p','b']}))",
    ], { encoding: 'utf8' });
    expect(out).toBe('<p>a<b>b</b></p>');
  });

  it('can be imported as ESM default', async () => {
    const { default: sanitize } = await import('sanitize-html');
    expect(typeof sanitize).toBe('function');
  });

  it('sanitizes HTML correctly', async () => {
    const { default: sanitize } = await import('sanitize-html');
    const result = sanitize('<p>Safe <script>evil()</script> <b>world</b></p>', {
      allowedTags: ['p', 'b'],
    });
    expect(result).toBe('<p>Safe  <b>world</b></p>');
    expect(result).not.toContain('evil');
    expect(result).not.toContain('script');
  });
});

// ---------------------------------------------------------------------------
// 4. admin-theme-world-scenarios.js module loads without error
// ---------------------------------------------------------------------------

describe('Phase 7.8.1: admin-theme-world-scenarios.js module health', () => {
  it('exports a default handler function', async () => {
    process.env.SUPABASE_URL = 'https://omoapbvfligjfznzivyu.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key-for-import-check';

    const mod = await import('../api/admin-theme-world-scenarios.js');
    expect(typeof mod.default).toBe('function');
  });
});

// ---------------------------------------------------------------------------
// 5. API client: listScenarios sends correct URL, reads result.data
// ---------------------------------------------------------------------------

const { mockGetSession } = vi.hoisted(() => ({
  mockGetSession: vi.fn(),
}));

vi.mock('../src/lib/supabase', () => ({
  supabase: { auth: { getSession: mockGetSession } },
}));

import { listScenarios, getThemeWorld } from '../src/lib/themeWorldAdminApi.js';

const FAKE_TOKEN = 'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.test.sig';
const FAKE_TW_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

let fetchSpy;
beforeEach(() => {
  vi.clearAllMocks();
  mockGetSession.mockResolvedValue({
    data: { session: { access_token: FAKE_TOKEN } },
  });
  fetchSpy = vi.spyOn(global, 'fetch');
});
afterEach(() => fetchSpy.mockRestore());

function mockFetchResponse(status, body) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    json: () => Promise.resolve(body),
  });
}

describe('Phase 7.8.1: listScenarios API client', () => {
  it('calls the correct endpoint URL', async () => {
    fetchSpy.mockReturnValue(mockFetchResponse(200, { data: [] }));
    await listScenarios(FAKE_TW_ID);
    const [url] = fetchSpy.mock.calls[0];
    expect(url).toContain('/api/admin-theme-world-scenarios');
    expect(url).toContain('action=list');
    expect(url).toContain(`themeWorldId=${FAKE_TW_ID}`);
  });

  it('reads result.data from the response', async () => {
    const scenarios = [
      { id: 's1', label_de: 'Yoga für Anfänger', sort_order: 1 },
      { id: 's2', label_de: 'Stress abbauen', sort_order: 2 },
    ];
    fetchSpy.mockReturnValue(mockFetchResponse(200, { data: scenarios }));
    const result = await listScenarios(FAKE_TW_ID);
    expect(result).toEqual(scenarios);
    expect(result).toHaveLength(2);
  });

  it('returns [] when result.data is empty', async () => {
    fetchSpy.mockReturnValue(mockFetchResponse(200, { data: [] }));
    const result = await listScenarios(FAKE_TW_ID);
    expect(result).toEqual([]);
  });

  it('returns [] when result.data is null', async () => {
    fetchSpy.mockReturnValue(mockFetchResponse(200, { data: null }));
    const result = await listScenarios(FAKE_TW_ID);
    expect(result).toEqual([]);
  });

  it('returns 8 scenarios for Yoga-shaped payload', async () => {
    const yogaScenarios = Array.from({ length: 8 }, (_, i) => ({
      id: `yoga-id-${i}`,
      label_de: `Yoga Szenario ${i + 1}`,
      sort_order: i + 1,
      status: 'published',
    }));
    fetchSpy.mockReturnValue(mockFetchResponse(200, { data: yogaScenarios }));
    const result = await listScenarios(FAKE_TW_ID);
    expect(result).toHaveLength(8);
    expect(result[0].sort_order).toBe(1);
    expect(result[7].sort_order).toBe(8);
  });

  it('throws ApiError on 500 server error', async () => {
    fetchSpy.mockReturnValue(mockFetchResponse(500, { error: 'Interner Serverfehler.' }));
    await expect(listScenarios(FAKE_TW_ID)).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// 6. getThemeWorld reads result.data (not result directly)
// ---------------------------------------------------------------------------

describe('Phase 7.8.1: getThemeWorld API client', () => {
  it('reads result.data from the response', async () => {
    const tw = { id: FAKE_TW_ID, title_de: 'Yoga & Achtsamkeit', status: 'published' };
    fetchSpy.mockReturnValue(mockFetchResponse(200, { data: tw }));
    const result = await getThemeWorld(FAKE_TW_ID);
    expect(result).toEqual(tw);
    expect(result.status).toBe('published');
  });

  it('calls the correct endpoint URL for get action', async () => {
    fetchSpy.mockReturnValue(mockFetchResponse(200, { data: { id: FAKE_TW_ID } }));
    await getThemeWorld(FAKE_TW_ID);
    const [url] = fetchSpy.mock.calls[0];
    expect(url).toContain('/api/admin-theme-worlds');
    expect(url).toContain('action=get');
    expect(url).toContain(`id=${FAKE_TW_ID}`);
  });
});

// ---------------------------------------------------------------------------
// 7. Regression: Phase 7.7 body.items fix still in place
// ---------------------------------------------------------------------------

import {
  replaceFaqs,
  replaceEditorialSections,
  replaceSpecialties,
  replaceRegions,
  replaceTrustItems,
  reorderScenarios,
} from '../src/lib/themeWorldAdminApi.js';

describe('Phase 7.8.1 Regression: body.items fix (from Phase 7.7) still in place', () => {
  const CHECK_ITEMS = [{ id: 'x', sort_order: 1 }];

  it('replaceFaqs sends body.items', async () => {
    fetchSpy.mockReturnValue(mockFetchResponse(200, { data: { count: 1 } }));
    await replaceFaqs(FAKE_TW_ID, CHECK_ITEMS);
    const body = JSON.parse(fetchSpy.mock.calls[0][1].body);
    expect(body.items).toEqual(CHECK_ITEMS);
    expect(body.faqs).toBeUndefined();
  });

  it('replaceEditorialSections sends body.items', async () => {
    fetchSpy.mockReturnValue(mockFetchResponse(200, { data: { count: 1 } }));
    await replaceEditorialSections(FAKE_TW_ID, CHECK_ITEMS);
    const body = JSON.parse(fetchSpy.mock.calls[0][1].body);
    expect(body.items).toEqual(CHECK_ITEMS);
    expect(body.sections).toBeUndefined();
  });

  it('replaceSpecialties sends body.items', async () => {
    fetchSpy.mockReturnValue(mockFetchResponse(200, { data: { count: 1 } }));
    await replaceSpecialties(FAKE_TW_ID, CHECK_ITEMS);
    const body = JSON.parse(fetchSpy.mock.calls[0][1].body);
    expect(body.items).toEqual(CHECK_ITEMS);
    expect(body.specialties).toBeUndefined();
  });

  it('replaceRegions sends body.items', async () => {
    fetchSpy.mockReturnValue(mockFetchResponse(200, { data: { count: 1 } }));
    await replaceRegions(FAKE_TW_ID, CHECK_ITEMS);
    const body = JSON.parse(fetchSpy.mock.calls[0][1].body);
    expect(body.items).toEqual(CHECK_ITEMS);
    expect(body.regions).toBeUndefined();
  });

  it('replaceTrustItems sends body.items', async () => {
    fetchSpy.mockReturnValue(mockFetchResponse(200, { data: { count: 1 } }));
    await replaceTrustItems(FAKE_TW_ID, CHECK_ITEMS);
    const body = JSON.parse(fetchSpy.mock.calls[0][1].body);
    expect(body.items).toEqual(CHECK_ITEMS);
    expect(body.trustItems).toBeUndefined();
  });

  it('reorderScenarios sends body.items', async () => {
    fetchSpy.mockReturnValue(mockFetchResponse(200, { data: {} }));
    await reorderScenarios(FAKE_TW_ID, CHECK_ITEMS);
    const body = JSON.parse(fetchSpy.mock.calls[0][1].body);
    expect(body.items).toEqual(CHECK_ITEMS);
    expect(body.order).toBeUndefined();
  });
});
