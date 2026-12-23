/**
 * Kurs-in-a-Box Sprint 3A: die Endpunkte api/box/* selbst.
 *  - Schalter aus → 404 (Production unverändert)
 *  - Webhook prüft die Signatur mit STRIPE_BOX_WEBHOOK_SECRET — nicht mit
 *    dem Verzeichnis-Secret STRIPE_WEBHOOK_SECRET
 *  - /api/box/pay leitet direkt zu Stripe weiter
 *  - /api/box/tutor: Absage nur durch die eigene Kursleitung
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Readable } from 'node:stream';
import { createBoxFakeDb, createStripeFake, makeBooking } from './helpers/boxFakeDb.js';
import { createPaymentToken } from '../api/_lib/box-booking.js';

const holder = vi.hoisted(() => ({ db: null, stripe: null, mails: [], secretsSeen: [] }));

vi.mock('@supabase/supabase-js', () => ({ createClient: vi.fn(() => holder.db) }));
vi.mock('stripe', () => {
  // getStripeClient() merkt sich die Instanz → immer an den aktuellen Ersatz weiterreichen.
  function Stripe() { return new Proxy({}, { get: (_t, key) => holder.stripe[key] }); }
  Stripe.createFetchHttpClient = () => ({});
  return { default: Stripe };
});
vi.mock('resend', () => ({
  Resend: vi.fn(function Resend() {
    return { emails: { send: vi.fn(async (mail) => { holder.mails.push(mail); return { data: { id: 'm' }, error: null }; }) } };
  }),
}));

const { default: reserveHandler } = await import('../api/box/reserve.js');
const { default: payHandler } = await import('../api/box/pay.js');
const { default: webhookHandler } = await import('../api/box/stripe-webhook.js');
const { default: tutorHandler } = await import('../api/box/tutor.js');
const { default: cronHandler } = await import('../api/box/cron-lifecycle.js');

const COURSE = {
  id: 'course-1', tutor_id: 'tutor-1', slug: 'excel-abc12', title: 'Excel im Büro', location_mode: 'online',
  start_at: '2099-02-06T08:00:00.000Z', duration_minutes: 180, confirm_deadline: '2099-01-30T08:00:00.000Z',
  min_participants: 4, max_participants: 8, tutor_price_chf: 200, buyer_service_fee_pct: 7, display_price_chf: 214,
  tutor_fee_pct: 8, byos_fee_pct: 4, byos_ref_code: 'abc123def456', status: 'confirmed',
};

function makeRes() {
  return {
    statusCode: 200, headers: {}, body: '',
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(chunk) { if (chunk !== undefined) this.body = String(chunk); return this; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = JSON.stringify(payload); return this; },
    get json_() { return JSON.parse(this.body || '{}'); },
  };
}

function rawRequest(body, headers = {}) {
  const req = Readable.from([Buffer.from(body)]);
  req.method = 'POST';
  req.headers = { host: 'kursnavi.ch', ...headers };
  return req;
}

function seed(bookings = [], course = {}) {
  holder.db = createBoxFakeDb({
    box_courses: [{ ...COURSE, ...course }],
    box_bookings: bookings,
    tutor_profiles: [
      { id: 'tutor-1', user_id: 'user-tutor', display_name: 'Anna', stripe_connect_account_id: null, stripe_onboarding_complete: false },
      { id: 'tutor-2', user_id: 'user-other', display_name: 'Fremd', stripe_connect_account_id: null, stripe_onboarding_complete: false },
    ],
    profiles: [{ id: 'user-other', role: 'teacher' }],
    __users: {
      'token-tutor': { id: 'user-tutor', email: 'anna@example.ch' },
      'token-other': { id: 'user-other', email: 'fremd@example.ch' },
    },
  });
}

beforeEach(() => {
  process.env.ENABLE_KURS_IN_A_BOX = 'true';
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service';
  process.env.STRIPE_SECRET_KEY = 'sk_test_x';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_verzeichnis';
  process.env.STRIPE_BOX_WEBHOOK_SECRET = 'whsec_box';
  process.env.RESEND_API_KEY = 're_x';
  process.env.CRON_SECRET = 'cron-secret';
  holder.stripe = createStripeFake();
  holder.stripe.webhooks.constructEvent = (raw, sig, secret) => {
    holder.secretsSeen.push(secret);
    if (sig !== `sig:${secret}`) throw new Error('No signatures found matching the expected signature');
    return JSON.parse(raw.toString('utf8'));
  };
  holder.mails.length = 0;
  holder.secretsSeen.length = 0;
  seed();
});

afterEach(() => {
  delete process.env.ENABLE_KURS_IN_A_BOX;
  delete process.env.STRIPE_BOX_CONNECT_WEBHOOK_SECRET;
  delete process.env.VERCEL_ENV;
});

describe('Stripe-Schlüssel passend zur Umgebung', () => {
  it('Preview mit Live-Schlüssel: keine Zahlung, klare Meldung im Log', async () => {
    const { token, hash } = createPaymentToken();
    seed([makeBooking({ id: 'bk-1', status: 'payment_sent', payment_token_hash: hash, payment_link_expires_at: '2099-01-01T00:00:00.000Z' })]);
    process.env.VERCEL_ENV = 'preview';
    process.env.STRIPE_SECRET_KEY = 'sk_live_abc';
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = makeRes();
    await payHandler({ method: 'GET', headers: {}, query: { token } }, res);
    expect(res.statusCode).toBe(503);
    expect(res.body).toContain('Dein Link bleibt gültig');
    expect(holder.stripe.state.sessions).toHaveLength(0);
    expect(errors.mock.calls.flat().join(' ')).toContain('sk_test_');
    errors.mockRestore();
    process.env.STRIPE_SECRET_KEY = 'sk_test_x';
  });

  it('Kursleiter-Aktionen und Webhook ebenso', async () => {
    process.env.VERCEL_ENV = 'preview';
    process.env.STRIPE_SECRET_KEY = 'sk_live_abc';
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const tutorRes = makeRes();
    await tutorHandler({ method: 'POST', headers: { authorization: 'Bearer token-tutor' }, body: { action: 'connect-onboarding' } }, tutorRes);
    expect(tutorRes.statusCode).toBe(503);
    expect(tutorRes.json_.code).toBe('stripe_live_key_outside_production');
    const hookRes = makeRes();
    await webhookHandler(rawRequest('{}', { 'stripe-signature': 'sig:whsec_box' }), hookRes);
    expect(hookRes.statusCode).toBe(503);
    expect(holder.stripe.state.accounts).toHaveLength(0);
    errors.mockRestore();
    process.env.STRIPE_SECRET_KEY = 'sk_test_x';
  });

  it('Production mit Live-Schlüssel ist erlaubt', async () => {
    const { getBoxStripeKeyProblem } = await import('../api/_lib/box-runtime.js');
    expect(getBoxStripeKeyProblem({ VERCEL_ENV: 'production', STRIPE_SECRET_KEY: 'sk_live_x' })).toBeNull();
    expect(getBoxStripeKeyProblem({ VERCEL_ENV: 'preview', STRIPE_SECRET_KEY: 'sk_test_x' })).toBeNull();
    expect(getBoxStripeKeyProblem({ VERCEL_ENV: 'preview', STRIPE_SECRET_KEY: '' }).code).toBe('stripe_key_missing');
  });
});

describe('Schalter aus (Production)', () => {
  it('alle Endpunkte antworten wie unbekannt', async () => {
    process.env.ENABLE_KURS_IN_A_BOX = 'false';
    for (const [handler, req] of [
      [reserveHandler, { method: 'POST', headers: {}, body: { slug: 'excel-abc12' } }],
      [payHandler, { method: 'GET', headers: {}, query: { token: 'x' } }],
      [webhookHandler, rawRequest('{}')],
      [tutorHandler, { method: 'POST', headers: {}, body: {} }],
    ]) {
      const res = makeRes();
      await handler(req, res);
      expect(res.statusCode).toBe(404);
    }
    expect(holder.db.log.rpc).toHaveLength(0);
    expect(holder.stripe.state.sessions).toHaveLength(0);
  });

  it('Cron tut nichts', async () => {
    process.env.ENABLE_KURS_IN_A_BOX = 'false';
    const res = makeRes();
    await cronHandler({ method: 'GET', headers: { authorization: 'Bearer cron-secret' } }, res);
    expect(res.json_).toEqual({ skipped: 'feature_disabled' });
  });
});

describe('POST /api/box/reserve', () => {
  it('reserviert und antwortet mit Checkout-Link, wenn der Kurs schon stattfindet', async () => {
    const res = makeRes();
    await reserveHandler({ method: 'POST', headers: { host: 'kursnavi.ch' }, body: { slug: 'excel-abc12', name: 'Lea Muster', email: 'lea@example.ch' } }, res);
    expect(res.statusCode).toBe(201);
    expect(res.json_).toMatchObject({ ok: true, status: 'payment_sent' });
    expect(res.json_.pay_url).toMatch(/^https:\/\/kursnavi\.ch\/api\/box\/pay\?token=/);
  });

  it('Honeypot: Bots werden still verworfen', async () => {
    const res = makeRes();
    await reserveHandler({ method: 'POST', headers: {}, body: { slug: 'excel-abc12', name: 'Bot', email: 'b@x.ch', website: 'spam' } }, res);
    expect(res.statusCode).toBe(201);
    expect(holder.db.log.rpc).toHaveLength(0);
  });
});

describe('GET /api/box/pay', () => {
  it('leitet mit 303 direkt zur frischen Stripe-Session weiter', async () => {
    const { token, hash } = createPaymentToken();
    seed([makeBooking({ id: 'bk-1', status: 'payment_sent', payment_token_hash: hash, payment_link_expires_at: '2099-01-01T00:00:00.000Z' })]);
    const res = makeRes();
    await payHandler({ method: 'GET', headers: { host: 'kursnavi.ch' }, query: { token } }, res);
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe('https://checkout.stripe.test/1');
    expect(holder.stripe.state.sessions[0].payment_method_types).toEqual(['card', 'twint']);
  });

  it('unbekannter Token: freundliche Seite, keine Session', async () => {
    const res = makeRes();
    await payHandler({ method: 'GET', headers: {}, query: { token: createPaymentToken().token } }, res);
    expect(res.statusCode).toBe(404);
    expect(res.body).toContain('Bezahllink ungültig');
    expect(holder.stripe.state.sessions).toHaveLength(0);
  });
});

describe('POST /api/box/stripe-webhook (eigenes Secret)', () => {
  const paidEvent = JSON.stringify({
    type: 'checkout.session.completed',
    data: { object: { id: 'cs_1', payment_status: 'paid', amount_total: 21400, payment_intent: 'pi_1', metadata: { product_type: 'kurs_in_a_box', box_booking_id: 'bk-1' } } },
  });

  it('prüft mit STRIPE_BOX_WEBHOOK_SECRET und verbucht die Zahlung', async () => {
    seed([makeBooking({ id: 'bk-1', status: 'payment_sent' })]);
    const res = makeRes();
    await webhookHandler(rawRequest(paidEvent, { 'stripe-signature': 'sig:whsec_box' }), res);
    expect(res.statusCode).toBe(200);
    expect(holder.secretsSeen).toEqual(['whsec_box']);
    expect(holder.db.tables.box_bookings[0].status).toBe('paid');
  });

  it('eine mit dem Verzeichnis-Secret signierte Nachricht wird abgelehnt', async () => {
    seed([makeBooking({ id: 'bk-1', status: 'payment_sent' })]);
    const res = makeRes();
    await webhookHandler(rawRequest(paidEvent, { 'stripe-signature': 'sig:whsec_verzeichnis' }), res);
    expect(res.statusCode).toBe(400);
    expect(holder.secretsSeen).not.toContain('whsec_verzeichnis');
    expect(holder.db.tables.box_bookings[0].status).toBe('payment_sent');
  });

  it('ohne eigenes Secret: 503 statt Rückfall aufs Verzeichnis-Secret', async () => {
    delete process.env.STRIPE_BOX_WEBHOOK_SECRET;
    const res = makeRes();
    await webhookHandler(rawRequest(paidEvent, { 'stripe-signature': 'sig:whsec_verzeichnis' }), res);
    expect(res.statusCode).toBe(503);
    process.env.STRIPE_BOX_WEBHOOK_SECRET = 'whsec_box';
  });

  it('optionales Connect-Secret für account.updated', async () => {
    process.env.STRIPE_BOX_CONNECT_WEBHOOK_SECRET = 'whsec_box_connect';
    holder.db.tables.tutor_profiles[0].stripe_connect_account_id = 'acct_1';
    const res = makeRes();
    const body = JSON.stringify({ type: 'account.updated', data: { object: { id: 'acct_1', details_submitted: true, payouts_enabled: true } } });
    await webhookHandler(rawRequest(body, { 'stripe-signature': 'sig:whsec_box_connect' }), res);
    expect(res.statusCode).toBe(200);
    expect(holder.db.tables.tutor_profiles[0].stripe_onboarding_complete).toBe(true);
  });

  it('der Verzeichnis-Webhook bleibt eine eigene Datei mit eigenem Secret', async () => {
    const { readFileSync } = await import('node:fs');
    const directory = readFileSync('api/webhook.js', 'utf8');
    const box = readFileSync('api/box/stripe-webhook.js', 'utf8');
    expect(directory).not.toContain('STRIPE_BOX_WEBHOOK_SECRET');
    expect(directory).not.toContain('kurs_in_a_box');
    expect(box).not.toMatch(/process\.env\.STRIPE_WEBHOOK_SECRET\b/);
  });
});

describe('POST /api/box/tutor', () => {
  const req = (token, body) => ({ method: 'POST', headers: { host: 'kursnavi.ch', authorization: `Bearer ${token}` }, body });

  it('ohne Anmeldung: 401', async () => {
    const res = makeRes();
    await tutorHandler({ method: 'POST', headers: {}, body: { action: 'cancel-course', course_id: '00000000-0000-4000-8000-000000000001' } }, res);
    expect(res.statusCode).toBe(401);
  });

  it('fremde Kursleitung kann nicht absagen', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    seed([makeBooking({ course_id: id, status: 'paid', stripe_payment_intent_id: 'pi_1' })], { id });
    const res = makeRes();
    await tutorHandler(req('token-other', { action: 'cancel-course', course_id: id }), res);
    expect(res.statusCode).toBe(403);
    expect(holder.db.tables.box_courses[0].status).toBe('confirmed');
    expect(holder.stripe.state.refunds).toHaveLength(0);
  });

  it('eigene Kursleitung sagt ab → Rückerstattung über Stripe', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    seed([makeBooking({ course_id: id, status: 'paid', stripe_payment_intent_id: 'pi_1' })], { id });
    const res = makeRes();
    await tutorHandler(req('token-tutor', { action: 'cancel-course', course_id: id }), res);
    expect(res.statusCode).toBe(200);
    expect(res.json_).toMatchObject({ ok: true, refunded: 1 });
    expect(holder.stripe.state.refunds[0].params.payment_intent).toBe('pi_1');
  });

  it('Connect-Onboarding liefert den Stripe-Link', async () => {
    const res = makeRes();
    await tutorHandler(req('token-tutor', { action: 'connect-onboarding' }), res);
    expect(res.statusCode).toBe(200);
    expect(res.json_.url).toBe('https://connect.stripe.test/onboarding');
    expect(holder.db.tables.tutor_profiles[0].stripe_connect_account_id).toBe('acct_new');
  });
});
