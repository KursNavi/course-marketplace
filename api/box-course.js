/**
 * Kurs-in-a-Box: öffentliche Kursseite /k/<slug> (nur mit ENABLE_KURS_IN_A_BOX=true).
 *
 * GET  ?slug=…&format=html   SPA-Shell mit Titel/Beschreibung/OpenGraph-Tags
 *                            (vercel.json schreibt /k/:slug hierher um), damit
 *                            WhatsApp und LinkedIn eine saubere Vorschau zeigen.
 * GET  ?slug=…[&ref=…]       Öffentliche Kursdaten als JSON (ohne Meeting-Link,
 *                            ohne Empfehlungscode; Preis je nach gültigem ?ref=).
 * GET  ?slug=…&format=og     Vorschaubild 1200×630 (PNG, @vercel/og).
 * GET  ?format=list          Aktive Kurse als Karten (Suche, Startseite,
 *                            /live-praxiskurse) — ohne Schalter leere Liste.
 * POST action=flyer          QR-Flyer als PDF (A4/A5) — nur die eigene Kursleitung.
 * POST action=tutor-photo    Foto der Kursleitung hochladen (Bearer-Token).
 *
 * Ohne Schalter antwortet jede Variante wie eine unbekannte Seite (404).
 * Fällt die Datenbank aus, liefert format=html die unveränderte SPA-Shell mit
 * HTTP 200 — ein Datenbankausfall darf keinen geteilten Link zerstören.
 */

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { isKursInABoxServerEnabled } from './_lib/box-course-assist.js';
import { getBaseUrl } from './_lib/base-url.js';
import { escapeHtmlAttr, injectHeadMeta } from './_lib/html-head.js';
import {
  BOX_COURSE_NOT_FOUND,
  buildBoxFlyerPdf,
  buildBoxHeadMeta,
  buildBoxOgImageElement,
  loadBoxCourseCards,
  loadBoxCoursePublic,
  loadBoxCourseRow,
} from './_lib/box-course-public.js';
import {
  buildBoxCourseJsonLd,
  buildBoxTrackingLink,
  normalizeBoxRef,
  normalizeBoxSlug,
} from '../src/lib/boxCoursePublic.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

let shellCache;
function readSpaShell() {
  if (shellCache !== undefined) return shellCache;
  for (const candidate of [join(process.cwd(), 'dist', 'index.html'), join(__dirname, '..', 'dist', 'index.html')]) {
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

function getServiceClient() {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

function sendShell(res, status, html) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', status === 200 ? 'public, s-maxage=60, stale-while-revalidate=300' : 'no-store');
  res.end(html);
}

function notFoundShell(shell) {
  return injectHeadMeta(shell, {
    canonical: 'https://kursnavi.ch/',
    title: 'Seite nicht gefunden | KursNavi',
    description: 'Dieser Kurs ist nicht (mehr) verfügbar.',
    robots: 'noindex,follow',
  });
}

async function handleHtml(req, res, supabase, slug, ref) {
  const shell = readSpaShell();
  if (!shell) {
    res.statusCode = 500;
    res.end('SPA shell missing');
    return;
  }
  if (!isKursInABoxServerEnabled() || !slug) {
    sendShell(res, 404, notFoundShell(shell));
    return;
  }
  if (!supabase) {
    sendShell(res, 200, shell);
    return;
  }
  try {
    const data = await loadBoxCoursePublic(supabase, slug, ref);
    if (data === BOX_COURSE_NOT_FOUND) {
      sendShell(res, 404, notFoundShell(shell));
      return;
    }
    const baseUrl = getBaseUrl(req);
    const meta = buildBoxHeadMeta(data, { baseUrl, ref });
    // ogImage/canonical werden von injectHeadMeta roh eingesetzt → hier escapen.
    sendShell(res, 200, injectHeadMeta(shell, {
      ...meta,
      canonical: escapeHtmlAttr(meta.canonical),
      ogImage: escapeHtmlAttr(meta.ogImage),
      // Google: Veranstaltung mit Endpreis in CHF (immer der Marktplatz-Preis
      // der kanonischen URL, auch wenn die Seite über ?ref= aufgerufen wird).
      jsonLd: [buildBoxCourseJsonLd(data, { baseUrl })],
    }));
  } catch (error) {
    console.warn('[box-course] html: Datenbankfehler', error?.code || error?.message || error);
    sendShell(res, 200, shell);
  }
}

async function handleJson(res, supabase, slug, ref) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (!isKursInABoxServerEnabled() || !slug) {
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'not_found' }));
    return;
  }
  if (!supabase) {
    res.statusCode = 503;
    res.end(JSON.stringify({ error: 'not_configured' }));
    return;
  }
  try {
    const data = await loadBoxCoursePublic(supabase, slug, ref);
    if (data === BOX_COURSE_NOT_FOUND) {
      res.statusCode = 404;
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify({ error: 'not_found' }));
      return;
    }
    res.statusCode = 200;
    // Kein Edge-Cache: Fortschritt und Status müssen direkt nach einer
    // Reservation stimmen (sonst «0 von 2» statt «1 von 2»).
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify(data));
  } catch (error) {
    console.warn('[box-course] json: Datenbankfehler', error?.code || error?.message || error);
    res.statusCode = 503;
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify({ error: 'unavailable' }));
  }
}

async function handleList(res, supabase) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  // Ohne Schalter: leere Liste statt Fehler — Startseite und Suche blenden
  // den Bereich dann einfach aus.
  if (!isKursInABoxServerEnabled() || !supabase) {
    res.statusCode = 200;
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify({ courses: [] }));
    return;
  }
  try {
    const courses = await loadBoxCourseCards(supabase);
    res.statusCode = 200;
    // Kurz cachen: Fortschritt auf Karten darf eine Minute hinterherhinken.
    res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
    res.end(JSON.stringify({ courses }));
  } catch (error) {
    console.warn('[box-course] list: Datenbankfehler', error?.code || error?.message || error);
    res.statusCode = 200;
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify({ courses: [], error: 'unavailable' }));
  }
}

async function handleOgImage(res, supabase, slug, ref) {
  if (!isKursInABoxServerEnabled() || !slug || !supabase) {
    res.statusCode = 404;
    res.end();
    return;
  }
  try {
    const data = await loadBoxCoursePublic(supabase, slug, ref);
    if (data === BOX_COURSE_NOT_FOUND) {
      res.statusCode = 404;
      res.end();
      return;
    }
    const { ImageResponse } = await import('@vercel/og');
    const image = new ImageResponse(buildBoxOgImageElement(data), { width: 1200, height: 630 });
    const buffer = Buffer.from(await image.arrayBuffer());
    res.statusCode = 200;
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, s-maxage=600, stale-while-revalidate=3600');
    res.end(buffer);
  } catch (error) {
    console.warn('[box-course] og: Fehler', error?.code || error?.message || error);
    // Rückfall: Standardbild, damit die Vorschau nie leer bleibt.
    res.statusCode = 302;
    res.setHeader('Location', 'https://kursnavi.ch/og-default.png');
    res.end();
  }
}

// ---------------------------------------------------------------------------
// Angemeldete Aktionen
// ---------------------------------------------------------------------------

function parseBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  try {
    return JSON.parse(req.body || '{}');
  } catch {
    return {};
  }
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

async function authenticate(req, supabase) {
  const header = String(req.headers?.authorization || '');
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return null;
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data?.user?.id) return null;
  return data.user;
}

async function isAdminUser(supabase, userId) {
  const { data } = await supabase.from('profiles').select('role').eq('id', userId).maybeSingle();
  return data?.role === 'admin';
}

async function handleFlyer(req, res, supabase, user, body) {
  const slug = normalizeBoxSlug(body.slug);
  const size = body.size === 'A5' ? 'A5' : 'A4';
  if (!slug) return sendJson(res, 400, { error: 'Ungültiger Kurs.' });

  const course = await loadBoxCourseRow(supabase, slug, { includeDrafts: true });
  if (!course) return sendJson(res, 404, { error: 'Kurs nicht gefunden.' });
  const { data: tutor } = await supabase
    .from('tutor_profiles')
    .select('id, user_id, display_name')
    .eq('id', course.tutor_id)
    .maybeSingle();
  const isOwner = tutor?.user_id === user.id;
  if (!isOwner && !(await isAdminUser(supabase, user.id))) {
    return sendJson(res, 403, { error: 'Nur die eigene Kursleitung kann den Flyer herunterladen.' });
  }

  const link = buildBoxTrackingLink(getBaseUrl(req), course.slug, course.byos_ref_code);
  const pdf = await buildBoxFlyerPdf(course, { link, tutorName: tutor?.display_name, size });
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Disposition', `attachment; filename="kursnavi-flyer-${course.slug}-${size}.pdf"`);
  res.end(pdf);
  return undefined;
}

const PHOTO_BUCKET = 'course-images';
const PHOTO_MAX_BYTES = 1.5 * 1024 * 1024;
const PHOTO_TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

async function handleTutorPhoto(res, supabase, user, body) {
  const ext = String(body.fileName || '').split('.').pop()?.toLowerCase() || '';
  const contentType = PHOTO_TYPES[ext];
  const base64 = String(body.imageBase64 || '').replace(/^data:[^;]+;base64,/, '');
  if (!contentType || !base64) return sendJson(res, 400, { error: 'Bitte ein Foto als JPG, PNG oder WebP wählen.' });
  const buffer = Buffer.from(base64, 'base64');
  if (buffer.length === 0 || buffer.length > PHOTO_MAX_BYTES) {
    return sendJson(res, 400, { error: 'Das Foto ist zu gross (max. 1.5 MB).' });
  }

  const { data: tutor, error: tutorError } = await supabase
    .from('tutor_profiles')
    .select('id, photo_url')
    .eq('user_id', user.id)
    .maybeSingle();
  if (tutorError) {
    return sendJson(res, 503, { error: 'Fotos sind in dieser Umgebung noch nicht freigeschaltet.' });
  }
  if (!tutor) return sendJson(res, 400, { error: 'Bitte speichere zuerst dein Profil.' });

  const path = `box-tutors/${user.id}/photo-${Date.now()}.${ext === 'jpeg' ? 'jpg' : ext}`;
  const { error: uploadError } = await supabase.storage.from(PHOTO_BUCKET).upload(path, buffer, { contentType, upsert: false });
  if (uploadError) return sendJson(res, 500, { error: 'Das Foto konnte nicht hochgeladen werden.' });
  const { data: publicData } = supabase.storage.from(PHOTO_BUCKET).getPublicUrl(path);
  const photoUrl = publicData?.publicUrl;

  const { error: updateError } = await supabase.from('tutor_profiles').update({ photo_url: photoUrl }).eq('id', tutor.id);
  if (updateError) return sendJson(res, 500, { error: 'Das Foto konnte nicht gespeichert werden.' });

  // Altes Foto aufräumen (nur im eigenen Ordner).
  const marker = `/storage/v1/object/public/${PHOTO_BUCKET}/`;
  const oldPath = tutor.photo_url?.includes(marker) ? decodeURIComponent(tutor.photo_url.split(marker)[1]) : null;
  if (oldPath && oldPath.startsWith(`box-tutors/${user.id}/`)) {
    await supabase.storage.from(PHOTO_BUCKET).remove([oldPath]).catch(() => {});
  }
  return sendJson(res, 200, { photo_url: photoUrl });
}

export default async function handler(req, res) {
  const supabase = getServiceClient();

  if (req.method === 'POST') {
    if (!isKursInABoxServerEnabled()) return sendJson(res, 404, { error: 'not_found' });
    if (!supabase) return sendJson(res, 503, { error: 'not_configured' });
    try {
      const user = await authenticate(req, supabase);
      if (!user) return sendJson(res, 401, { error: 'Bitte melde dich an.' });
      const body = parseBody(req);
      if (body.action === 'flyer') return await handleFlyer(req, res, supabase, user, body);
      if (body.action === 'tutor-photo') return await handleTutorPhoto(res, supabase, user, body);
      return sendJson(res, 400, { error: 'Unknown action' });
    } catch (error) {
      console.error('[box-course] POST:', error?.message || error);
      return sendJson(res, 500, { error: 'Interner Fehler. Bitte später erneut versuchen.' });
    }
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendJson(res, 405, { error: 'Method not allowed' });
  }

  // Nach dem Rewrite kann ein Parameter doppelt ankommen (Array) → ersten nehmen.
  const first = (value) => (Array.isArray(value) ? value[0] : value);
  const slug = normalizeBoxSlug(first(req.query?.slug));
  const ref = normalizeBoxRef(first(req.query?.ref));
  const format = String(first(req.query?.format) || 'json');

  if (format === 'list') return handleList(res, supabase);
  if (format === 'html') return handleHtml(req, res, supabase, slug, ref);
  if (format === 'og') return handleOgImage(res, supabase, slug, ref);
  return handleJson(res, supabase, slug, ref);
}
