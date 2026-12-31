/**
 * Frühere /thema/-Seiten zum Feriencamp-Thema → /feriencamps:
 *   /thema/kinder-jugend/feriencamps
 *   /thema/kinder-jugend/ferienkurse-camps
 *
 * Vercel wendet `redirects` vor dem Dateisystem und den Rewrites an. Die
 * erste passende Regel gewinnt — die Feriencamp-Regeln müssen deshalb vor
 * der allgemeinen Unterstrich-Regel /thema/kinder_jugend/:path* stehen, sonst
 * entstünden zwei Sprünge.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SEGMENT_LANDING_CONFIG } from '../src/lib/segmentLandingConfig.js';
import {
  FERIENCAMPS_PATH,
  isLegacyFeriencampsThemaKey,
  isLegacyFeriencampsThemaPath,
  LEGACY_FERIENCAMPS_THEMA_PATHS,
} from '../src/lib/feriencamps.js';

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

const LEGACY_VARIANTS = ['feriencamps', 'ferienkurse-camps'].flatMap((slug) => [
  `/thema/kinder-jugend/${slug}`,
  `/thema/kinder-jugend/${slug}/`,
  `/thema/kinder_jugend/${slug}`,
]);

describe('Redirect früherer Feriencamp-Themenseiten → /feriencamps', () => {
  it.each(LEGACY_VARIANTS)('%s leitet mit 301 direkt auf /feriencamps', (pathname) => {
    const rule = firstRedirect(pathname);
    expect(rule).toMatchObject({ destination: FERIENCAMPS_PATH, statusCode: 301 });
    expect(rule).not.toHaveProperty('permanent');
  });

  it('lässt die übrigen /thema/-Seiten unverändert', () => {
    expect(firstRedirect('/thema/kinder-jugend/ferienkurse')).toBeNull();
    expect(firstRedirect('/thema/kinder_jugend/ferienkurse')).toMatchObject({ destination: '/thema/kinder-jugend/:path*' });
  });

  it('erkennt die alten Adressen auch in der App', () => {
    expect(LEGACY_FERIENCAMPS_THEMA_PATHS).toEqual(['/thema/kinder-jugend/feriencamps', '/thema/kinder-jugend/ferienkurse-camps']);
    for (const pathname of LEGACY_VARIANTS) expect(isLegacyFeriencampsThemaPath(pathname)).toBe(true);
    expect(isLegacyFeriencampsThemaPath('/thema/kinder-jugend/ferienkurse')).toBe(false);
    expect(isLegacyFeriencampsThemaKey('kinder-jugend/ferienkurse-camps')).toBe(true);
    expect(isLegacyFeriencampsThemaKey('kinder-jugend/ferienkurse')).toBe(false);
  });

  it('interne Links zeigen direkt auf /feriencamps', () => {
    const tile = SEGMENT_LANDING_CONFIG.kinder_jugend.kursarten.find((entry) => entry.slug === 'feriencamps');
    expect(tile).toMatchObject({ href: '/feriencamps', view: 'feriencamps' });
    const allHrefs = Object.values(SEGMENT_LANDING_CONFIG).flatMap((segment) => (segment.kursarten || []).map((entry) => entry.href));
    for (const legacyPath of LEGACY_FERIENCAMPS_THEMA_PATHS) expect(allHrefs).not.toContain(legacyPath);
    const topicSlugs = Object.values(SEGMENT_LANDING_CONFIG).flatMap((segment) => (segment.themen || []).map((entry) => entry.slug));
    expect(topicSlugs).not.toContain('feriencamps');
    expect(topicSlugs).not.toContain('ferienkurse-camps');
  });
});
