/**
 * Kurs-in-a-Box: 1-Klick-Storno ohne Login — /api/box/cancel-reservation?token=…
 *
 * GET   Bestätigungsseite («Reservation für … kostenlos stornieren?»). Ändert
 *       NICHTS – E-Mail-Programme öffnen Links oft automatisch zur Prüfung.
 * POST  Storniert nach dem Klick auf den Knopf:
 *        - Vorab-Reservation/Reservation (nur reserved, payment_sent, waitlist;
 *          bezahlte Buchungen nie) → «cancelled», Platz sofort frei, die
 *          Warteliste rückt nach, der Zähler auf /k/<slug> sinkt.
 *        - Wunsch-Unterstützung (+1) → zurückgezogen.
 *
 * Der Code im Link ist nur als SHA-256-Hash gespeichert.
 * Nur mit ENABLE_KURS_IN_A_BOX=true, sonst 404.
 */
import { isKursInABoxServerEnabled } from '../_lib/box-course-assist.js';
import { getBaseUrl } from '../_lib/base-url.js';
import { escapeHtml } from '../_lib/box-booking-emails.js';
import { getBoxResend, getBoxServiceClient } from '../_lib/box-runtime.js';
import { performCancellation, previewCancellation } from '../_lib/box-wish.js';
import { formatBoxDateLong } from '../../src/lib/boxCoursePublic.js';

const button = 'display:inline-block;background:#FA6E28;color:#fff;border:0;border-radius:999px;padding:14px 28px;font-size:16px;font-weight:bold;cursor:pointer';

export function renderCancelPage({ status = 200, title, text, form = null, link = null }) {
  const formHtml = form
    ? `<form method="post" action="/api/box/cancel-reservation" style="margin-top:24px">`
      + `<input type="hidden" name="token" value="${escapeHtml(form.token)}">`
      + `<button type="submit" style="${button}">${escapeHtml(form.label)}</button></form>`
      + '<p style="margin-top:16px;font-size:14px;color:#6B7280">Du kannst dieses Fenster auch einfach schliessen – dann bleibt alles, wie es ist.</p>'
    : '';
  const linkHtml = link
    ? `<p style="margin-top:24px"><a href="${escapeHtml(link.href)}" style="color:#FA6E28;font-weight:bold">${escapeHtml(link.label)}</a></p>`
    : '<p style="margin-top:24px"><a href="/" style="color:#FA6E28;font-weight:bold">Zur Startseite von KursNavi</a></p>';
  return {
    status,
    html: `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)} | KursNavi</title></head>`
      + '<body style="font-family:Helvetica,Arial,sans-serif;background:#FAF5EF;margin:0;padding:48px 16px;color:#1F2937">'
      + '<main style="max-width:520px;margin:0 auto;background:#fff;border-radius:16px;padding:32px;box-shadow:0 1px 3px rgba(0,0,0,.08)">'
      + `<h1 style="margin:0 0 12px;font-size:22px">${escapeHtml(title)}</h1><p style="line-height:1.6">${escapeHtml(text)}</p>`
      + formHtml + linkHtml
      + '</main></body></html>',
  };
}

function send(res, page) {
  res.statusCode = page.status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  res.end(page.html);
}

function readFormToken(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return String(req.body.token || '');
  const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body || '');
  try {
    if (raw.trim().startsWith('{')) return String(JSON.parse(raw).token || '');
  } catch {
    // weiter als Formular
  }
  return String(new URLSearchParams(raw).get('token') || '');
}

const INVALID = { status: 404, title: 'Link ungültig', text: 'Dieser Storno-Link ist ungültig oder unvollständig. Bitte öffne den Link direkt aus deiner E-Mail.' };

function pageForPreview(result, token) {
  if (result.state === 'invalid') return renderCancelPage(INVALID);
  if (result.state === 'done') {
    return renderCancelPage({
      title: 'Bereits erledigt',
      text: result.kind === 'booking'
        ? `Deine Reservation für «${result.title}» ist bereits storniert. Es entstehen dir keine Kosten.`
        : `Du hast den Kurs-Wunsch «${result.title}» bereits zurückgezogen.`,
    });
  }
  if (result.state === 'not_allowed') {
    return renderCancelPage({
      status: 409,
      title: 'Stornieren nicht mehr möglich',
      text: result.bookingStatus === 'paid'
        ? `Die Buchung für «${result.title}» ist bereits bezahlt und kann hier nicht storniert werden. Bitte melde dich bei info@kursnavi.ch.`
        : `Für «${result.title}» ist hier nichts mehr zu stornieren.`,
    });
  }
  if (result.kind === 'supporter') {
    return renderCancelPage({
      title: `Kurs-Wunsch «${result.title}» zurückziehen?`,
      text: 'Wir merken dir dann keinen Platz vor, wenn jemand diesen Kurs anbietet. Das ist kostenlos.',
      form: { token, label: 'Ja, Wunsch zurückziehen' },
    });
  }
  const date = result.course?.start_at ? ` am ${formatBoxDateLong(result.course.start_at)}` : '';
  return renderCancelPage({
    title: `Reservation für «${result.title}» kostenlos stornieren?`,
    text: `Dein Platz${date} wird sofort wieder frei. Es entstehen dir keinerlei Kosten.`,
    form: { token, label: 'Ja, kostenlos stornieren' },
  });
}

function pageForResult(result, baseUrl) {
  if (result.state === 'cancelled') {
    return renderCancelPage({
      title: result.kind === 'booking' ? 'Storniert – kostenlos' : 'Wunsch zurückgezogen',
      text: result.kind === 'booking'
        ? `Deine Reservation für «${result.title}» ist storniert. Dein Platz ist wieder frei, es entstehen dir keine Kosten. Eine Bestätigung haben wir dir per E-Mail geschickt.`
        : `Du unterstützt den Kurs-Wunsch «${result.title}» nicht mehr. Danke für deine Rückmeldung!`,
      link: { href: `${baseUrl}/search`, label: 'Weitere Kurse entdecken' },
    });
  }
  return pageForPreview(result, '');
}

export default async function handler(req, res) {
  if (!isKursInABoxServerEnabled()) return send(res, renderCancelPage({ status: 404, title: 'Seite nicht gefunden', text: 'Diese Seite gibt es nicht.' }));
  const supabase = getBoxServiceClient();
  if (!supabase) return send(res, renderCancelPage({ status: 503, title: 'Gerade nicht verfügbar', text: 'Bitte versuche es in ein paar Minuten erneut. Dein Link bleibt gültig.' }));
  const ctx = { supabase, resend: getBoxResend(), baseUrl: getBaseUrl(req) };

  try {
    if (req.method === 'GET' || req.method === 'HEAD') {
      const token = String((Array.isArray(req.query?.token) ? req.query.token[0] : req.query?.token) || '');
      return send(res, pageForPreview(await previewCancellation(ctx, token), token));
    }
    if (req.method === 'POST') {
      return send(res, pageForResult(await performCancellation(ctx, readFormToken(req)), ctx.baseUrl));
    }
    return send(res, renderCancelPage({ status: 405, title: 'Nicht erlaubt', text: 'Bitte öffne den Link direkt aus deiner E-Mail.' }));
  } catch (error) {
    console.error('[box-cancel]', error?.code || '', error?.message || error);
    return send(res, renderCancelPage({ status: 500, title: 'Das hat nicht geklappt', text: 'Bitte versuche es in einem Moment erneut. Dein Link bleibt gültig.' }));
  }
}
