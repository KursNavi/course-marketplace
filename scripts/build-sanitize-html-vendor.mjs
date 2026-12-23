/**
 * Baut sanitize-html für die Server-Funktionen als EINE CommonJS-Datei:
 *   api/_lib/vendor/sanitize-html.cjs
 *
 * Warum? sanitize-html ist CommonJS und lädt htmlparser2 per require().
 * htmlparser2 >= 11 und domutils >= 4.1 (Sicherheitskorrekturen, u. a.
 * GHSA-42h4-gpjh-8xhf) gibt es nur noch als ES-Modul. Der Funktions-Lader
 * von Vercel unterstützt require() von ES-Modulen NICHT (ERR_REQUIRE_ESM,
 * gesehen am 23.12.2026 auf nodejs22.x) — auch wenn Node 22 das an sich kann.
 * esbuild wandelt beim Bauen alles in CommonJS um; zur Laufzeit gibt es
 * keinen require() eines ES-Moduls mehr.
 *
 * Nach jedem Update von sanitize-html / htmlparser2 / domutils neu bauen:
 *   npm run vendor:sanitize-html
 * Ein Test (tests/theme-world-phase7-8-scenario-server-fix.test.js) schlägt
 * fehl, wenn die Datei nicht zu den installierten Versionen passt.
 */
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);

/** Version eines Pakets, wie Node es für sanitize-html auflöst (verschachtelt vor oben). */
function installedVersion(name) {
  for (const dir of [`node_modules/sanitize-html/node_modules/${name}`, `node_modules/htmlparser2/node_modules/${name}`, `node_modules/${name}`]) {
    if (existsSync(`${dir}/package.json`)) return JSON.parse(readFileSync(`${dir}/package.json`, 'utf8')).version;
  }
  return null;
}

const VENDOR_VERSIONS = {
  'sanitize-html': installedVersion('sanitize-html'),
  htmlparser2: installedVersion('htmlparser2'),
  domutils: installedVersion('domutils'),
};

const banner = [
  '/* eslint-disable */',
  '// GENERIERT von scripts/build-sanitize-html-vendor.mjs — nicht von Hand ändern.',
  `// vendor-versions: ${JSON.stringify(VENDOR_VERSIONS)}`,
].join('\n');

await build({
  entryPoints: [require.resolve('sanitize-html')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: 'api/_lib/vendor/sanitize-html.cjs',
  legalComments: 'inline',
  charset: 'ascii',
  banner: { js: banner },
  logLevel: 'warning',
});

console.log('api/_lib/vendor/sanitize-html.cjs gebaut:', VENDOR_VERSIONS);
