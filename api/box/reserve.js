/**
 * Kurs-in-a-Box: kostenlose Reservation (CHF 0) — POST /api/box/reserve
 *
 * Body: { slug, name, email, phone?, company?, ref? }
 *  - Preise rechnet der Server; ref (persönlicher Link) wird gegen
 *    box_courses.byos_ref_code geprüft, nie dem Browser geglaubt.
 *  - Volle Kurse → Warteliste. Gleiche E-Mail pro Kurs → 409.
 *  - Mindestzahl erreicht (≤ 30 Tage vor Start) → Kurs bestätigt, alle
 *    erhalten 48h-Bezahllinks; bereits bestätigter Kurs → Link sofort.
 *
 * Nur mit ENABLE_KURS_IN_A_BOX=true, sonst 404.
 */
import { isKursInABoxServerEnabled } from '../_lib/box-course-assist.js';
import { getBaseUrl } from '../_lib/base-url.js';
import { reserveBoxBooking } from '../_lib/box-booking.js';
import { getBoxResend, getBoxServiceClient, parseJsonBody, sendJson } from '../_lib/box-runtime.js';

export default async function handler(req, res) {
  if (!isKursInABoxServerEnabled()) return sendJson(res, 404, { error: 'not_found' });
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });

  const supabase = getBoxServiceClient();
  if (!supabase) return sendJson(res, 503, { error: 'Reservierungen sind gerade nicht möglich.' });

  const body = parseJsonBody(req);
  // Honeypot: Bots füllen das unsichtbare Feld aus → still verwerfen.
  if (String(body.website || '').trim()) {
    return sendJson(res, 201, { ok: true, status: 'reserved', message: 'Danke!' });
  }

  try {
    const result = await reserveBoxBooking({
      supabase,
      stripe: null,
      resend: getBoxResend(),
      baseUrl: getBaseUrl(req),
    }, body);
    return sendJson(res, result.status, result.body);
  } catch (error) {
    console.error('[box-reserve]', error?.code || '', error?.message || error);
    return sendJson(res, 500, { error: 'Die Reservierung hat nicht geklappt. Bitte versuche es in einem Moment erneut.' });
  }
}
