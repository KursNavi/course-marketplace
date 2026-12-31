/**
 * Frühere Kursart-Seite /thema/kinder-jugend/feriencamps → /feriencamps.
 *
 * Vercel wendet `redirects` vor dem Dateisystem und den Rewrites an. Die
 * erste passende Regel gewinnt — die Feriencamp-Regeln müssen deshalb vor
 * der allgemeinen Unterstrich-Regel /thema/kinder_jugend/:path* stehen, sonst
 * entstünden zwei Sprünge.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SEGMENT_LANDING_CONFIG } from '../src/lib/segmentLandingConfig.js';
import { FERIENCAMPS_PATH, LEGACY_FERIENCAMPS_THEMA_PATH } from '../src/lib/feriencamps.js';

const vercelConfig = JSON.parse(readFileSync('./vercel.json', 'utf8'));

/** Minimaler Abgleich für die hier genutzten Muster (Literal und :name*). */
function matches(source, pathname) {
  const pattern = source
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\/:[A-Za-z0-9_]+\*/g, '(?:/[^/]+)*')
    .replace(/:[A-Za-z0-9_]+/g, '[^/]+');
  return new RegExp(`^${pattern}$`).test(pathname);
}

function firstRedirect(pathname) {
  return vercelConfig.redirects
    .filter((rule) => !(rule.has || []).length)
    .find((rule) => matches(rule.source, pathname)) || null;
}

describe('Redirect /thema/kinder-jugend/feriencamps → /feriencamps', () => {
  it.each([
    '/thema/kinder-jugend/feriencamps',
    '/thema/kinder-jugend/feriencamps/',
    '/thema/kinder_jugend/feriencamps',
  ])('%s leitet mit 301 direkt auf /feriencamps', (pathname) => {
    const rule = firstRedirect(pathname);
    expect(rule).toMatchObject({ destination: FERIENCAMPS_PATH, statusCode: 301 });
    expect(rule).not.toHaveProperty('permanent');
  });

  it('lässt die übrigen /thema/-Seiten unverändert', () => {
    expect(firstRedirect('/thema/kinder-jugend/ferienkurse')).toBeNull();
    expect(firstRedirect('/thema/kinder_jugend/ferienkurse')).toMatchObject({ destination: '/thema/kinder-jugend/:path*' });
  });

  it('interne Links zeigen direkt auf /feriencamps', () => {
    expect(LEGACY_FERIENCAMPS_THEMA_PATH).toBe('/thema/kinder-jugend/feriencamps');
    const tile = SEGMENT_LANDING_CONFIG.kinder_jugend.kursarten.find((entry) => entry.slug === 'feriencamps');
    expect(tile).toMatchObject({ href: '/feriencamps', view: 'feriencamps' });
    const allHrefs = Object.values(SEGMENT_LANDING_CONFIG).flatMap((segment) => (segment.kursarten || []).map((entry) => entry.href));
    expect(allHrefs).not.toContain(LEGACY_FERIENCAMPS_THEMA_PATH);
  });
});
