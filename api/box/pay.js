/**
 * Kurs-in-a-Box: 48h-Bezahllink — GET /api/box/pay?token=…
 *
 * Prüft Token, Ablaufzeit und Status und erstellt ERST JETZT eine frische
 * Stripe-Checkout-Session (CHF, TWINT + Karte; eine Session lebt max. 24h).
 * Leitet direkt zu Stripe weiter. Bei bezahlten, abgesagten oder abgelaufenen
 * Buchungen geht es zurück zur Kursseite mit ?zahlung=… (dort erklärt).
 *
 * Nur mit ENABLE_KURS_IN_A_BOX=true, sonst 404.
 */
import { isKursInABoxServerEnabled } from '../_lib/box-course-assist.js';
import { getBaseUrl } from '../_lib/base-url.js';
import { startBoxCheckout } from '../_lib/box-booking.js';
import { escapeHtml } from '../_lib/box-booking-emails.js';
import { getBoxServiceClient, getBoxStripeKeyProblem } from '../_lib/box-runtime.js';
import { getStripeClient, logStripeError } from '../_lib/stripe.js';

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

function redirect(res, url) {
  res.statusCode = 303;
  res.setHeader('Location', url);
  res.setHeader('Cache-Control', 'no-store');
  res.end();
}

export default async function handler(req, res) {
  if (!isKursInABoxServerEnabled()) return sendPage(res, 404, 'Seite nicht gefunden', 'Diese Seite gibt es nicht.');
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendPage(res, 405, 'Nicht erlaubt', 'Bitte öffne den Link direkt aus deiner E-Mail.');

  const supabase = getBoxServiceClient();
  if (!supabase) return sendPage(res, 503, 'Gerade nicht verfügbar', 'Die Zahlung ist im Moment nicht möglich. Bitte versuche es später erneut.');

  const keyProblem = getBoxStripeKeyProblem();
  if (keyProblem) {
    console.error('[box-pay] Stripe-Konfiguration', keyProblem.code, keyProblem.message);
    return sendPage(res, 503, 'Zahlung gerade nicht möglich', 'Die Zahlung ist in dieser Umgebung noch nicht eingerichtet. Dein Link bleibt gültig – bitte versuche es später erneut.');
  }

  const token = Array.isArray(req.query?.token) ? req.query.token[0] : req.query?.token;
  try {
    const result = await startBoxCheckout({
      supabase,
      stripe: getStripeClient(),
      resend: null,
      baseUrl: getBaseUrl(req),
    }, String(token || ''));
    if (result.redirect) return redirect(res, result.redirect);
    return sendPage(res, result.page.status, result.page.title, result.page.text);
  } catch (error) {
    logStripeError('[box-pay] Checkout fehlgeschlagen', error);
    return sendPage(res, 502, 'Zahlung gerade nicht möglich', 'Die Verbindung zum Zahlungsanbieter hat nicht geklappt. Bitte versuche es in 1–2 Minuten erneut – dein Link bleibt gültig.');
  }
}
