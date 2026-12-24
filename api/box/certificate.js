/**
 * Kurs-in-a-Box: Teilnahmebestätigung als PDF —
 * GET /k/bestaetigung/<certificate_hash>  (vercel.json → /api/box/certificate?hash=…)
 *
 * Nur für bezahlte (nicht erstattete) Buchungen, erst nach Kursende und nie
 * für abgesagte Kurse. Der Code im PDF ist gleichzeitig der Prüf-Link.
 * Nur mit ENABLE_KURS_IN_A_BOX=true, sonst 404.
 */
import { isKursInABoxServerEnabled } from '../_lib/box-course-assist.js';
import { getBaseUrl } from '../_lib/base-url.js';
import { loadBoxBookingBy, loadBoxCourseBy, loadTutorContact } from '../_lib/box-booking.js';
import { escapeHtml } from '../_lib/box-booking-emails.js';
import { boxCourseEndsAt, buildBoxCertificatePdf } from '../_lib/box-documents.js';
import { buildBoxCertificateUrl } from '../_lib/box-lifecycle.js';
import { getBoxServiceClient } from '../_lib/box-runtime.js';

const HASH_RE = /^[0-9a-f]{64}$/;

function sendPage(res, status, title, text) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  res.end(`<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)} | KursNavi</title></head>`
    + '<body style="font-family:Helvetica,Arial,sans-serif;background:#FAF5EF;margin:0;padding:48px 16px;color:#1F2937">'
    + '<main style="max-width:520px;margin:0 auto;background:#fff;border-radius:16px;padding:32px;box-shadow:0 1px 3px rgba(0,0,0,.08)">'
    + `<h1 style="margin:0 0 12px;font-size:22px">${escapeHtml(title)}</h1><p style="line-height:1.6">${escapeHtml(text)}</p>`
    + '<p style="margin-top:24px"><a href="/" style="color:#FA6E28;font-weight:bold">Zur Startseite von KursNavi</a></p>'
    + '</main></body></html>');
}

function slugify(text) {
  return String(text || 'kurs').toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'kurs';
}

export default async function handler(req, res) {
  if (!isKursInABoxServerEnabled()) return sendPage(res, 404, 'Seite nicht gefunden', 'Diese Seite gibt es nicht.');
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendPage(res, 405, 'Nicht erlaubt', 'Bitte öffne den Link direkt aus deiner E-Mail.');

  const raw = Array.isArray(req.query?.hash) ? req.query.hash[0] : req.query?.hash;
  const hash = String(raw || '').trim().toLowerCase();
  const notFound = () => sendPage(res, 404, 'Teilnahmebestätigung nicht gefunden', 'Zu diesem Code gibt es keine gültige Teilnahmebestätigung.');
  if (!HASH_RE.test(hash)) return notFound();

  const supabase = getBoxServiceClient();
  if (!supabase) return sendPage(res, 503, 'Gerade nicht verfügbar', 'Bitte versuche es später erneut.');

  try {
    const booking = await loadBoxBookingBy(supabase, 'certificate_hash', hash);
    if (!booking || booking.status !== 'paid') return notFound();
    const course = await loadBoxCourseBy(supabase, 'id', booking.course_id);
    if (!course || course.status === 'cancelled') return notFound();

    const endsAt = boxCourseEndsAt(course);
    if (!endsAt || endsAt.getTime() > Date.now()) {
      return sendPage(res, 425, 'Noch nicht verfügbar', 'Die Teilnahmebestätigung steht nach Kursende zum Download bereit. Wir schicken dir den Link nach dem Kurs auch per E-Mail.');
    }

    const tutor = await loadTutorContact(supabase, course.tutor_id).catch(() => null);
    const pdf = await buildBoxCertificatePdf({
      booking, course, tutor, verifyUrl: buildBoxCertificateUrl(getBaseUrl(req), hash),
    });
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.setHeader('Content-Disposition', `inline; filename="Teilnahmebestaetigung-${slugify(course.title)}.pdf"`);
    res.end(pdf);
    return undefined;
  } catch (error) {
    console.error('[box-certificate]', error?.message || error);
    return sendPage(res, 500, 'Gerade nicht verfügbar', 'Bitte versuche es in einem Moment erneut.');
  }
}
