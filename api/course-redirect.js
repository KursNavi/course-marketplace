/**
 * Permanenter Redirect von einer Kurs-URL mit numerischem Themensegment auf die
 * kanonische Kurs-URL.
 *
 * Hintergrund: `courses.category_area` enthält bei neueren Kursen eine
 * numerische Taxonomie-ID. Die Sitemap hat daraus URLs wie
 *   /courses/12/zuerich/779-...
 * erzeugt, während Browser und Canonical
 *   /courses/kunst/zuerich/779-...
 * verwendeten. Beide Varianten lieferten HTTP 200 — klassisches Duplicate
 * Content. Der Client korrigierte das bisher nur per history.replaceState,
 * was für Suchmaschinen wirkungslos ist.
 *
 * Routing (vercel.json): Nur Pfade, deren Themensegment rein numerisch ist,
 * werden hierher umgeschrieben. Kanonische Kurs-URLs haben nie ein numerisches
 * Themensegment (siehe getCanonicalCourseTopicSlug) und lösen deshalb weder
 * einen Funktionsaufruf noch eine Redirect-Schleife aus.
 *
 * Erweiterung (SEO-Hygiene, Soft-404): Seit dem Kurs-Prerender existiert für
 * jede öffentliche Kurs- und jede indexierbare Thema/Kanton-Seite eine
 * statische Datei, die Vercel VOR den Rewrites ausliefert. Hier landen deshalb
 * nur noch Adressen OHNE Datei — für alle Themensegmente:
 *   - /courses/{thema}/{ort}/{id-slug}
 *       Kurs veröffentlicht, Adresse nicht kanonisch → 308 auf die kanonische URL
 *       Kurs veröffentlicht und Adresse kanonisch (neu seit dem Build) → SPA, 200
 *       Kurs öffentlich nicht vorhanden (gelöscht, Entwurf) → SPA mit HTTP 404
 *         und noindex. Die SPA lädt trotzdem: Anbieter sehen ihre eigenen
 *         Entwürfe weiterhin, Google bekommt aber kein «Soft-404» mehr.
 *   - /courses/{thema}/{ort}
 *       Ort ist kein Schweizer Kanton (z. B. …/online, Tippfehler) → 404
 *       Kanton in anderer Schreibweise (…/zh) → 308 auf den kanonischen Slug
 *       sonst → SPA, 200 (Seiten mit zu wenigen Kursen setzt die SPA noindex)
 *
 * Fällt die Datenbank aus, wird die SPA-Shell mit HTTP 200 ausgeliefert.
 * Ein Ausfall der Datenbank darf keine Kurs-URL in einen Fehler verwandeln.
 */

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { buildCanonicalCoursePath, hasStableCanonicalTopic } from '../src/lib/courseUrl.js';
import { attachPrimaryCategories, fetchCourseCategoryRows } from './_lib/course-categories.js';
import { resolveSwissCanton } from '../src/lib/categoryLocation.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Von der Rewrite-Regel injizierte Parameter — nie Teil der echten Query.
 *
 * Diese Namen müssen exakt den benannten Captures der Rewrite-Source in
 * vercel.json entsprechen: Vercel hängt jeden Source-Capture automatisch an die
 * Destination-Query an. Heisst ein Capture anders als der hier gelistete Name,
 * hält ihn diese Funktion für Besucherquery und schreibt ihn in den
 * 308-Location-Header.
 */
const INJECTED_PARAMS = ['__topic', '__loc', '__cseg'];

/** Cache für die SPA-Shell — pro Lambda-Instanz nur einmal von der Platte lesen. */
let shellCache;

function readSpaShell() {
  if (shellCache !== undefined) return shellCache;

  const candidates = [
    join(process.cwd(), 'dist', 'index.html'),
    join(__dirname, '..', 'dist', 'index.html'),
  ];

  for (const candidate of candidates) {
    try {
      shellCache = readFileSync(candidate, 'utf-8');
      return shellCache;
    } catch {
      // nächster Kandidat
    }
  }

  shellCache = null;
  return shellCache;
}

/**
 * Liest die von der Rewrite-Regel übergebenen Segmente sowie die vom Besucher
 * mitgeschickte Query (ohne die injizierten Parameter).
 */
export function parseCourseRedirectRequest(req) {
  const query = req?.query || {};
  const topic = query.__topic || '';
  const location = query.__loc || '';
  const courseSegment = query.__cseg || '';

  const passthrough = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (INJECTED_PARAMS.includes(key)) continue;
    for (const single of Array.isArray(value) ? value : [value]) {
      passthrough.append(key, single);
    }
  }

  return {
    topic,
    location,
    courseSegment,
    courseId: String(courseSegment).split('-')[0] || null,
    originalPath: topic && location && courseSegment
      ? `/courses/${topic}/${location}/${courseSegment}`
      : null,
    categoryPath: topic && location && !courseSegment ? `/courses/${topic}/${location}` : null,
    search: passthrough.toString(),
  };
}

/** Marker: Die Datenbank hat sicher geantwortet, der Kurs ist nicht öffentlich. */
const COURSE_NOT_PUBLIC = Symbol('course-not-public');

/**
 * Lädt genau einen veröffentlichten Kurs inklusive semantischer Kategorien.
 *
 * @returns {Promise<object|null|symbol>} Kurs; null bei Konfigurations- oder
 *   DB-Fehler (dann SPA mit 200); COURSE_NOT_PUBLIC, wenn die Abfrage gelang,
 *   aber keinen öffentlichen Kurs fand.
 */
async function loadCourse(courseId) {
  // Genau das öffentliche Paar, das auch der Browser nutzt (src/lib/supabase.js)
  // und das der Themenwelt-Prerender verwendet. Bewusst KEINE Fallback-Kette:
  // URL und Key müssen aus derselben Konfigurationsfamilie stammen, sonst
  // entsteht ein «Invalid API key». Service-Role-Rechte sind nicht nötig — der
  // Redirect soll exakt die öffentlichen Kursdaten sehen, die RLS auch einem
  // normalen Besucher freigibt.
  const supabaseUrl = process.env.VITE_SUPABASE_URL;
  const supabaseKey = process.env.VITE_SUPABASE_KEY;

  if (!supabaseUrl || !supabaseKey) {
    const missing = [
      supabaseUrl ? null : 'VITE_SUPABASE_URL',
      supabaseKey ? null : 'VITE_SUPABASE_KEY',
    ].filter(Boolean).join(' und ');
    // Nur die Namen der fehlenden Variablen, nie deren Werte.
    console.warn(`[course-redirect] Öffentliche Supabase-Konfiguration fehlt: ${missing}.`);
    return null;
  }

  const supabase = createClient(supabaseUrl, supabaseKey);

  const { data, error } = await supabase
    .from('courses')
    .select('id, title, category_type, category_area, category_specialty, category_focus, canton')
    .eq('id', courseId)
    .or('status.eq.published,status.is.null')
    .limit(1);

  if (error) {
    console.warn('[course-redirect] Kurs konnte nicht geladen werden:', error.message);
    return null;
  }

  const course = (data || [])[0];
  if (!course) return COURSE_NOT_PUBLIC;

  const { byCourseId, unresolvedIds } = await fetchCourseCategoryRows(supabase, [course.id]);
  const resolved = attachPrimaryCategories([course], byCourseId)[0];

  // Ein 308 ist dauerhaft — auf ein geratenes Themensegment darf er nie
  // zeigen. Sind die Kategorien gerade nicht abfragbar und ergeben die
  // eigenen Felder des Kurses kein semantisches Thema, lieber nicht
  // weiterleiten (der Client normalisiert die URL weiterhin selbst).
  if (unresolvedIds.has(course.id) && !hasStableCanonicalTopic(resolved)) {
    console.warn(`[course-redirect] Kurs ${course.id}: Kategorie nicht auflösbar — kein Redirect.`);
    return null;
  }

  return resolved;
}

/**
 * SPA-Shell mit HTTP 404 und noindex. Die App startet trotzdem (eigene
 * Entwürfe bleiben für eingeloggte Anbieter sichtbar), Suchmaschinen sehen
 * aber eindeutig «gibt es nicht» statt einer leeren 200er-Seite.
 */
function sendNotFoundShell(res) {
  const shell = readSpaShell();
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60');
  res.setHeader('X-Robots-Tag', 'noindex');
  if (!shell) return res.status(404).send('Not found');
  const html = shell
    .replace(/(<meta name="robots" content=")[^"]*(")/, '$1noindex,nofollow$2')
    .replace(/<title>[^<]*<\/title>/, '<title>Seite nicht gefunden | KursNavi</title>');
  return res.status(404).send(html);
}

function sendPermanentRedirect(res, path, search) {
  const target = search ? `${path}?${search}` : path;
  res.setHeader('Location', target);
  // Kurze CDN-Cachezeit: Eine Titel-/Kategorieänderung am Kurs verschiebt das
  // Redirect-Ziel, das darf nicht unbefristet zwischengespeichert werden.
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=300, stale-while-revalidate=600');
  return res.status(308).send(`Redirecting to ${target}`);
}

/** /courses/{thema}/{ort} ohne prerenderte Datei. */
function handleCategoryLocation(res, { topic, location, search }) {
  const canton = resolveSwissCanton(location);
  if (!canton) return sendNotFoundShell(res);
  if (canton.slug !== location) {
    return sendPermanentRedirect(res, `/courses/${topic}/${canton.slug}`, search);
  }
  return sendSpaShell(res);
}

function sendSpaShell(res) {
  const shell = readSpaShell();
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60');
  if (!shell) {
    // Ohne Shell nichts Sinnvolles auslieferbar — 404 ist ehrlicher als eine
    // leere 200-Seite.
    return res.status(404).send('Not found');
  }
  return res.status(200).send(shell);
}

export default async function handler(req, res) {
  const parsed = parseCourseRedirectRequest(req);
  const { courseId, originalPath, categoryPath, search } = parsed;

  if (categoryPath) return handleCategoryLocation(res, parsed);
  if (!originalPath) return sendSpaShell(res);

  // Kurs-IDs sind Zahlen. Eine andere ID kann es nicht geben.
  if (!/^\d+$/.test(String(courseId || ''))) return sendNotFoundShell(res);

  let course = null;
  try {
    course = await loadCourse(courseId);
  } catch (err) {
    console.warn('[course-redirect] Unerwarteter Fehler:', err?.message);
  }

  if (course === COURSE_NOT_PUBLIC) return sendNotFoundShell(res);
  if (!course) return sendSpaShell(res);

  const canonicalPath = buildCanonicalCoursePath(course);

  // Schleifenschutz: Wäre das Ziel identisch mit der aufgerufenen URL, wird
  // regulär ausgeliefert statt weitergeleitet.
  if (canonicalPath === originalPath) return sendSpaShell(res);

  return sendPermanentRedirect(res, canonicalPath, search);
}
