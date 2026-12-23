/**
 * Kurs-in-a-Box: eigener Stripe-Webhook — POST /api/box/stripe-webhook
 *
 * KOMPLETT GETRENNT vom Verzeichnis-Webhook (api/webhook.js):
 *  - eigenes Secret STRIPE_BOX_WEBHOOK_SECRET (eigener Endpoint im
 *    Stripe-Dashboard),
 *  - verarbeitet nur Sessions mit metadata.product_type = 'kurs_in_a_box'.
 *
 * Events: checkout.session.completed, checkout.session.async_payment_succeeded
 * (TWINT/asynchrone Zahlarten), checkout.session.async_payment_failed,
 * charge.dispute.created/closed (Streitfall hält die Auszahlung zurück),
 * account.updated (Stripe-Connect-Onboarding der Kursleitung).
 * Idempotent: wiederholte Events ändern nichts und senden keine zweite Mail.
 */
import { isKursInABoxServerEnabled } from '../_lib/box-course-assist.js';
import { getBaseUrl } from '../_lib/base-url.js';
import { processBoxWebhookEvent } from '../_lib/box-booking.js';
import { getBoxResend, getBoxServiceClient, getBoxStripeKeyProblem, sendJson } from '../_lib/box-runtime.js';
import { getStripeClient, logStripeError } from '../_lib/stripe.js';

export const config = {
  api: {
    bodyParser: false,
  },
};

async function readRawBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return Buffer.from(req.body);
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

export default async function handler(req, res) {
  if (!isKursInABoxServerEnabled()) return sendJson(res, 404, { error: 'not_found' });
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });

  const secret = String(process.env.STRIPE_BOX_WEBHOOK_SECRET || '').trim();
  const supabase = getBoxServiceClient();
  if (!secret || !supabase) {
    console.error('[box-webhook] STRIPE_BOX_WEBHOOK_SECRET oder Supabase nicht konfiguriert');
    return sendJson(res, 503, { error: 'not_configured' });
  }

  const keyProblem = getBoxStripeKeyProblem();
  if (keyProblem) {
    console.error('[box-webhook] Stripe-Konfiguration', keyProblem.code, keyProblem.message);
    return sendJson(res, 503, { error: keyProblem.code });
  }

  const stripe = getStripeClient();
  // Optional zweites Secret: Stripe schickt Events der verbundenen Konten
  // (account.updated) an einen eigenen «Connect»-Endpoint mit eigenem Secret.
  const connectSecret = String(process.env.STRIPE_BOX_CONNECT_WEBHOOK_SECRET || '').trim();
  let event;
  try {
    const raw = await readRawBody(req);
    const signature = req.headers['stripe-signature'];
    try {
      event = stripe.webhooks.constructEvent(raw, signature, secret);
    } catch (primaryError) {
      if (!connectSecret) throw primaryError;
      event = stripe.webhooks.constructEvent(raw, signature, connectSecret);
    }
  } catch (error) {
    console.error('[box-webhook] Signatur ungültig', error?.message || error);
    return sendJson(res, 400, { error: 'invalid_signature' });
  }

  try {
    const result = await processBoxWebhookEvent({
      supabase,
      stripe,
      resend: getBoxResend(),
      baseUrl: getBaseUrl(req),
    }, event);
    return sendJson(res, result.status, result.body);
  } catch (error) {
    // 500 → Stripe wiederholt das Event; die Verarbeitung ist idempotent.
    logStripeError(`[box-webhook] ${event?.type} fehlgeschlagen`, error);
    return sendJson(res, 500, { error: 'processing_failed' });
  }
}
