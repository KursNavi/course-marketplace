/**
 * Kurs-in-a-Box: täglicher Automatik-Job — GET /api/box/cron-lifecycle
 * (Vercel Cron, 1× täglich, CRON_SECRET).
 *
 * Production-Sicherheit: Ist ENABLE_KURS_IN_A_BOX aus, antwortet der Job
 * GANZ AM ANFANG mit 200 { skipped: 'feature_disabled' } — ohne Datenbank,
 * ohne Stripe, ohne Secret-Prüfung. So läuft der Eintrag in vercel.json auf
 * kursnavi.ch fehlerfrei, bis Kurs-in-a-Box eingeschaltet wird.
 *
 * Was er tut: siehe api/_lib/box-lifecycle.js.
 */
import { isKursInABoxServerEnabled } from '../_lib/box-course-assist.js';
import { getBaseUrl } from '../_lib/base-url.js';
import { requireCronSecret } from '../_lib/cron-auth.js';
import { runBoxLifecycle } from '../_lib/box-lifecycle.js';
import { getBoxCronBaseUrl, getBoxResend, getBoxServiceClient, getBoxStripeKeyProblem } from '../_lib/box-runtime.js';
import { getStripeClient } from '../_lib/stripe.js';

export default async function handler(req, res) {
  if (!isKursInABoxServerEnabled()) return res.status(200).json({ skipped: 'feature_disabled' });
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!requireCronSecret(req, res, 'box-cron-lifecycle')) return undefined;

  const supabase = getBoxServiceClient();
  if (!supabase) return res.status(503).json({ error: 'not_configured' });
  const keyProblem = getBoxStripeKeyProblem();
  if (keyProblem) {
    console.error('[box-cron-lifecycle] Stripe-Konfiguration', keyProblem.code, keyProblem.message);
    return res.status(503).json({ error: keyProblem.code });
  }

  try {
    const result = await runBoxLifecycle({
      supabase,
      stripe: getStripeClient(),
      resend: getBoxResend(),
      baseUrl: getBoxCronBaseUrl(req, getBaseUrl),
    });
    return res.status(result.ok ? 200 : 500).json(result);
  } catch (error) {
    console.error('[box-cron-lifecycle]', error?.message || error);
    return res.status(500).json({ error: 'box_cron_failed' });
  }
}
