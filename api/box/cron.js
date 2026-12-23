/**
 * Kurs-in-a-Box: täglicher Job — GET /api/box/cron (Vercel Cron, CRON_SECRET)
 *
 *  - Kurse mit erreichter Mindestzahl, die jetzt ins 30-Tage-Fenster vor
 *    Kursstart rutschen → bestätigen und 48h-Bezahllinks versenden.
 *  - Abgelaufene Bezahllinks → Buchung «expired».
 *
 * Ohne ENABLE_KURS_IN_A_BOX=true passiert nichts (Production).
 *
 * Bewusst NOCH NICHT in vercel.json eingeplant: Vercel führt Crons nur in
 * Production aus, wo der Schalter aus ist. Beim Go-live (Sprint 3B) den
 * Eintrag { "path": "/api/box/cron", "schedule": "0 7 * * *" } ergänzen.
 * In der Preview lässt er sich manuell mit dem CRON_SECRET aufrufen.
 */
import { isKursInABoxServerEnabled } from '../_lib/box-course-assist.js';
import { getBaseUrl } from '../_lib/base-url.js';
import { requireCronSecret } from '../_lib/cron-auth.js';
import { runBoxDailyJobs } from '../_lib/box-booking.js';
import { getBoxResend, getBoxServiceClient } from '../_lib/box-runtime.js';

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!requireCronSecret(req, res, 'box-cron')) return undefined;
  if (!isKursInABoxServerEnabled()) return res.status(200).json({ skipped: 'feature_disabled' });

  const supabase = getBoxServiceClient();
  if (!supabase) return res.status(503).json({ error: 'not_configured' });
  try {
    const summary = await runBoxDailyJobs({ supabase, stripe: null, resend: getBoxResend(), baseUrl: getBaseUrl(req) });
    return res.status(200).json({ ok: true, ...summary });
  } catch (error) {
    console.error('[box-cron]', error?.message || error);
    return res.status(500).json({ error: 'box_cron_failed' });
  }
}
