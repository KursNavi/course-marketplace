/**
 * Kurs-in-a-Box Sprint 3A: «Erst reservieren, dann zahlen».
 *  - Serverseitige Preise: marketplace 214/184 vs. byos 200/192
 *  - Reservation CHF 0, Doppel-Reservation, Warteliste
 *  - Mindestzahl-Trigger (nur ≤ 30 Tage vor Start) → 48h-Bezahllinks
 *  - Bezahllink: Ablauf, frische Checkout-Session (CHF, card+twint, ohne Transfer)
 *  - Eigener Webhook: idempotent, TWINT async, Doppelzahlung, späte Zahlung
 *  - 1-Klick-Absage mit echter Stripe-Rückerstattung
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  cancelBoxCourse,
  computeBoxBookingAmounts,
  computePaymentLinkExpiry,
  createPaymentToken,
  hashPaymentToken,
  isPaymentTokenFormat,
  processBoxWebhookEvent,
  refreshBoxConnectStatus,
  reserveBoxBooking,
  resolveBoxSourceRef,
  shouldConfirmBoxCourse,
  startBoxCheckout,
  startBoxConnectOnboarding,
  validateReservationInput,
} from '../api/_lib/box-booking.js';
import { createBoxFakeDb, createStripeFake, makeBooking } from './helpers/boxFakeDb.js';
import { runBoxLifecycle } from '../api/_lib/box-lifecycle.js';

const NOW = new Date('2027-01-10T10:00:00.000Z');
const BASE = 'https://preview.kursnavi.test';

const COURSE = {
  id: 'course-1',
  tutor_id: 'tutor-1',
  slug: 'excel-im-buero-abc12',
  title: 'Excel im Büro',
  location_mode: 'online',
  location_text: null,
  canton: null,
  start_at: '2027-02-06T08:00:00.000Z', // 26.9 Tage nach NOW → im 30-Tage-Fenster
  duration_minutes: 180,
  confirm_deadline: '2027-01-30T08:00:00.000Z',
  min_participants: 3,
  max_participants: 4,
  tutor_price_chf: 200,
  buyer_service_fee_pct: 7,
  display_price_chf: 214,
  tutor_fee_pct: 8,
  byos_fee_pct: 4,
  byos_ref_code: 'abc123def456',
  status: 'gathering',
};

const TUTOR = { id: 'tutor-1', user_id: 'user-tutor', display_name: 'Anna Muster', stripe_connect_account_id: null, stripe_onboarding_complete: false };
const USERS = { 'token-tutor': { id: 'user-tutor', email: 'anna@example.ch' } };

let db;
let stripe;
let mails;
let ctx;

function setup({ course = {}, bookings = [], tutor = {} } = {}) {
  db = createBoxFakeDb({
    box_courses: [{ ...COURSE, ...course }],
    box_bookings: bookings,
    tutor_profiles: [{ ...TUTOR, ...tutor }],
    __users: USERS,
  });
  stripe = createStripeFake();
  mails = [];
  const resend = { emails: { send: async (mail) => { mails.push(mail); return { data: { id: 'm' }, error: null }; } } };
  ctx = { supabase: db, stripe, resend, baseUrl: BASE, now: () => NOW };
}

const bookingsOf = () => db.tables.box_bookings;
const courseRow = () => db.tables.box_courses[0];
const reserve = (body) => reserveBoxBooking(ctx, { slug: COURSE.slug, name: 'Lea Muster', email: 'lea@example.ch', ...body });

beforeEach(() => setup());

// ---------------------------------------------------------------------------
describe('Preisberechnung (nur Server)', () => {
  it('Marktplatz: Teilnehmende zahlen 214, Kursleitung erhält 184', () => {
    expect(computeBoxBookingAmounts(COURSE, 'marketplace')).toEqual({
      source_ref: 'marketplace', applied_total_chf: 214, tutor_payout_chf: 184, platform_fee_chf: 30, buyer_fee_chf: 14,
    });
  });

  it('Persönlicher Link: Teilnehmende zahlen 200 (0 %), Kursleitung erhält 192', () => {
    expect(computeBoxBookingAmounts(COURSE, 'byos')).toEqual({
      source_ref: 'byos', applied_total_chf: 200, tutor_payout_chf: 192, platform_fee_chf: 8, buyer_fee_chf: 0,
    });
  });

  it('rundet die Auszahlung auf Rappen wie ROUND(preis * 0.92, 2)', () => {
    const odd = { ...COURSE, tutor_price_chf: 199.95, display_price_chf: 214 };
    expect(computeBoxBookingAmounts(odd, 'marketplace').tutor_payout_chf).toBe(183.95);
    expect(computeBoxBookingAmounts(odd, 'byos').tutor_payout_chf).toBe(191.95);
  });

  it('byos nur mit exakt passendem Code des Kurses', () => {
    expect(resolveBoxSourceRef(COURSE, 'abc123def456')).toBe('byos');
    expect(resolveBoxSourceRef(COURSE, 'ABC123DEF456')).toBe('byos');
    expect(resolveBoxSourceRef(COURSE, 'fremd1234567')).toBe('marketplace');
    expect(resolveBoxSourceRef(COURSE, '')).toBe('marketplace');
    expect(resolveBoxSourceRef({ ...COURSE, byos_ref_code: null }, 'abc123def456')).toBe('marketplace');
  });

  it('ignoriert Preise und source_ref aus dem Browser', async () => {
    const result = await reserve({ source_ref: 'byos', applied_total_chf: 1, price: 1 });
    expect(result.status).toBe(201);
    expect(db.log.rpc[0].args).toMatchObject({ p_source_ref: 'marketplace', p_applied_total_chf: 214, p_tutor_payout_chf: 184 });
  });

  it('Reservation über den persönlichen Link speichert 200/192', async () => {
    const result = await reserve({ ref: 'abc123def456' });
    expect(result.body).toMatchObject({ source_ref: 'byos', amount_chf: 200 });
    expect(bookingsOf()[0]).toMatchObject({ source_ref: 'byos', applied_total_chf: 200, tutor_payout_chf: 192, buyer_fee_chf: 0 });
  });
});

// ---------------------------------------------------------------------------
describe('Reservation (CHF 0), Doppel-Reservation, Warteliste', () => {
  it('prüft Eingaben', () => {
    expect(validateReservationInput({ slug: COURSE.slug, name: 'L', email: 'lea@example.ch' }).error).toBeTruthy();
    expect(validateReservationInput({ slug: COURSE.slug, name: 'Lea', email: 'kein-mail' }).error).toBeTruthy();
    expect(validateReservationInput({ slug: COURSE.slug, name: 'Lea', email: 'lea@example.ch', phone: '<script>' }).error).toBeTruthy();
    expect(validateReservationInput({ slug: 'X Y', name: 'Lea', email: 'lea@example.ch' }).error).toBeTruthy();
    expect(validateReservationInput({ slug: COURSE.slug, name: ' Lea  Muster ', email: 'Lea@Example.CH', phone: '+41 79 123 45 67', company: 'Muster AG' }).value)
      .toMatchObject({ name: 'Lea Muster', email: 'lea@example.ch', phone: '+41 79 123 45 67', company: 'Muster AG' });
  });

  it('speichert «reserved» und mailt Teilnehmende und Kursleitung', async () => {
    const result = await reserve({ phone: '079 123 45 67', company: 'Muster AG' });
    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({ ok: true, status: 'reserved', pay_url: null, course_confirmed: false });
    expect(bookingsOf()[0]).toMatchObject({ status: 'reserved', buyer_phone: '079 123 45 67', company_name: 'Muster AG' });
    expect(mails.map((m) => m.to)).toEqual(['lea@example.ch', 'anna@example.ch']);
    expect(mails[0].subject).toBe('Reservation bestätigt: Excel im Büro');
    expect(mails[0].html).toContain('Du bezahlst jetzt noch nichts.');
    expect(mails[1].subject).toBe('Neue Reservation: Excel im Büro');
    expect(mails[1].html).toContain('über den KursNavi-Marktplatz');
    expect(mails[1].html).toContain('CHF 184');
  });

  it('verhindert eine zweite Reservation derselben E-Mail (auch Gross/Klein)', async () => {
    await reserve();
    mails.length = 0;
    const second = await reserve({ email: 'LEA@example.ch' });
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('already_reserved');
    expect(bookingsOf()).toHaveLength(1);
    expect(mails).toHaveLength(0);
  });

  it('setzt auf die Warteliste, sobald max_participants erreicht ist', async () => {
    setup({
      course: { status: 'confirmed' },
      bookings: [1, 2, 3, 4].map((n) => makeBooking({ buyer_email: `p${n}@example.ch`, status: n === 1 ? 'paid' : 'payment_sent', payment_link_expires_at: '2027-01-11T10:00:00.000Z' })),
    });
    const result = await reserve({ email: 'neu@example.ch' });
    expect(result.body).toMatchObject({ status: 'waitlist', pay_url: null });
    expect(bookingsOf().at(-1).status).toBe('waitlist');
    expect(mails[0].subject).toBe('Warteliste: Excel im Büro');
    expect(mails[1].html).toContain('auf die Warteliste gesetzt');
  });

  it('nimmt keine Reservation für Entwürfe, abgesagte oder begonnene Kurse an', async () => {
    setup({ course: { status: 'cancelled' } });
    expect((await reserve()).status).toBe(404);
    setup({ course: { status: 'draft' } });
    expect((await reserve()).status).toBe(404);
    setup({ course: { start_at: '2027-01-10T09:00:00.000Z' } });
    expect((await reserve()).status).toBe(409);
  });
});

// ---------------------------------------------------------------------------
describe('Mindestzahl-Trigger und 48h-Bezahllinks', () => {
  it('Regel: Mindestzahl UND höchstens 30 Tage vor Start', () => {
    expect(shouldConfirmBoxCourse(COURSE, 3, NOW)).toBe(true);
    expect(shouldConfirmBoxCourse(COURSE, 2, NOW)).toBe(false);
    expect(shouldConfirmBoxCourse({ ...COURSE, start_at: '2027-02-09T10:00:01.000Z' }, 3, NOW)).toBe(false); // 30 Tage + 1 s
    expect(shouldConfirmBoxCourse({ ...COURSE, start_at: '2027-02-09T10:00:00.000Z' }, 3, NOW)).toBe(true); // genau 30 Tage
    expect(shouldConfirmBoxCourse({ ...COURSE, status: 'confirmed' }, 5, NOW)).toBe(false);
    expect(shouldConfirmBoxCourse({ ...COURSE, start_at: '2027-01-01T10:00:00.000Z' }, 3, NOW)).toBe(false);
  });

  it('dritte Reservation bestätigt den Kurs und schickt allen einen 48h-Link', async () => {
    setup({ bookings: [makeBooking({ buyer_email: 'a@example.ch', buyer_name: 'Anna A' }), makeBooking({ buyer_email: 'b@example.ch', buyer_name: 'Beat B', source_ref: 'byos', applied_total_chf: 200, tutor_payout_chf: 192 })] });
    const result = await reserve({ email: 'c@example.ch' });

    expect(result.body).toMatchObject({ status: 'payment_sent', course_confirmed: true });
    expect(result.body.pay_url).toMatch(new RegExp(`^${BASE}/api/box/pay\\?token=[A-Za-z0-9_-]{43}$`));
    expect(courseRow().status).toBe('confirmed');
    for (const b of bookingsOf()) {
      expect(b.status).toBe('payment_sent');
      expect(b.payment_token_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(b.payment_link_expires_at).toBe('2027-01-12T10:00:00.000Z'); // NOW + 48h
    }
    // Nur der Hash wird gespeichert, nie der Link selbst.
    const token = new URL(result.body.pay_url).searchParams.get('token');
    expect(JSON.stringify(bookingsOf())).not.toContain(token);
    expect(bookingsOf().find((b) => b.buyer_email === 'c@example.ch').payment_token_hash).toBe(hashPaymentToken(token));

    const payMails = mails.filter((m) => m.subject.startsWith('Dein Kurs findet statt'));
    expect(payMails.map((m) => m.to).sort()).toEqual(['a@example.ch', 'b@example.ch', 'c@example.ch']);
    expect(payMails.find((m) => m.to === 'b@example.ch').html).toContain('CHF 200');
    expect(payMails.find((m) => m.to === 'a@example.ch').html).toContain('CHF 214');
    // Die neue Person bekommt nur die Zahlungs-Mail, keine zusätzliche Reservationsmail.
    expect(mails.filter((m) => m.to === 'c@example.ch')).toHaveLength(1);
  });

  it('Mindestzahl erreicht, aber Start > 30 Tage: Kurs sammelt weiter, keine Links', async () => {
    setup({
      course: { start_at: '2027-04-01T08:00:00.000Z', confirm_deadline: '2027-03-20T08:00:00.000Z' },
      bookings: [makeBooking({ buyer_email: 'a@example.ch' }), makeBooking({ buyer_email: 'b@example.ch' })],
    });
    const result = await reserve({ email: 'c@example.ch' });
    expect(result.body).toMatchObject({ status: 'reserved', course_confirmed: false, pay_url: null });
    expect(courseRow().status).toBe('gathering');
    expect(bookingsOf().every((b) => b.status === 'reserved')).toBe(true);
    expect(mails[0].html).toContain('rund 30 Tage vor Kursbeginn');
  });

  it('Kurs bereits bestätigt und Platz frei: neue Person erhält sofort den Checkout-Link', async () => {
    setup({ course: { status: 'confirmed' }, bookings: [makeBooking({ buyer_email: 'a@example.ch', status: 'paid' })] });
    const result = await reserve({ email: 'neu@example.ch' });
    expect(result.body.status).toBe('payment_sent');
    expect(result.body.pay_url).toContain('/api/box/pay?token=');
    expect(mails.map((m) => m.subject)).toContain('Dein Kurs findet statt – jetzt bezahlen: Excel im Büro');
    expect(bookingsOf()[0].status).toBe('paid'); // andere bleiben unberührt
  });

  it('Datenbank hakt beim Link-Versand: Reservation gilt, der tägliche Job holt den Link nach', async () => {
    setup({ course: { status: 'confirmed' } });
    const originalFrom = db.from;
    let failNext = true;
    db.from = (table) => {
      const q = originalFrom(table);
      if (table === 'box_bookings' && failNext) {
        const realEq = q.eq;
        q.eq = (c, v) => { if (c === 'status' && v === 'reserved') { failNext = false; return { eq: () => ({ then: (r) => r({ data: null, error: { message: 'timeout' } }) }), then: (r) => r({ data: null, error: { message: 'timeout' } }) }; } return realEq(c, v); };
      }
      return q;
    };
    const result = await reserve();
    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({ status: 'reserved', pay_url: null });
    db.from = originalFrom;
    mails.length = 0;
    expect((await runBoxLifecycle(ctx)).summary.confirmReady.linksSent).toBe(1);
    expect(bookingsOf()[0].status).toBe('payment_sent');
    expect(mails[0].subject).toContain('jetzt bezahlen');
  });

  it('Link läuft nie nach Kursbeginn ab', () => {
    const soon = { ...COURSE, start_at: '2027-01-11T08:00:00.000Z' };
    expect(computePaymentLinkExpiry(soon, NOW).toISOString()).toBe('2027-01-11T08:00:00.000Z');
    expect(computePaymentLinkExpiry(COURSE, NOW).toISOString()).toBe('2027-01-12T10:00:00.000Z');
  });

  it('täglicher Job: bestätigt Kurse, die ins 30-Tage-Fenster rutschen, und lässt alte Links ablaufen', async () => {
    setup({
      bookings: [
        makeBooking({ buyer_email: 'a@example.ch' }),
        makeBooking({ buyer_email: 'b@example.ch' }),
        makeBooking({ buyer_email: 'c@example.ch' }),
        makeBooking({ course_id: 'other', buyer_email: 'x@example.ch', status: 'payment_sent', payment_link_expires_at: '2027-01-09T10:00:00.000Z' }),
      ],
    });
    const { summary } = await runBoxLifecycle(ctx);
    expect(summary.confirmReady).toEqual({ confirmed: 1, linksSent: 3 });
    expect(summary.expireAndPromote).toEqual({ expired: 1, promoted: 0 });
    expect(courseRow().status).toBe('confirmed');
    expect(bookingsOf().find((b) => b.buyer_email === 'x@example.ch').status).toBe('expired');
    // Zweiter Lauf: nichts doppelt
    mails.length = 0;
    const again = (await runBoxLifecycle(ctx)).summary;
    expect(again.confirmReady).toEqual({ confirmed: 0, linksSent: 0 });
    expect(again.expireAndPromote).toEqual({ expired: 0, promoted: 0 });
    expect(mails).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
describe('Bezahllink /api/box/pay → frische Checkout-Session', () => {
  function withLink(overrides = {}) {
    const { token, hash } = createPaymentToken();
    setup({
      course: { status: 'confirmed' },
      bookings: [makeBooking({ id: 'bk-pay', status: 'payment_sent', payment_token_hash: hash, payment_link_expires_at: '2027-01-12T10:00:00.000Z', ...overrides })],
    });
    return token;
  }

  it('Token-Format', () => {
    expect(isPaymentTokenFormat(createPaymentToken().token)).toBe(true);
    expect(isPaymentTokenFormat('kurz')).toBe(false);
    expect(isPaymentTokenFormat(`${'a'.repeat(42)}!`)).toBe(false);
  });

  it('erstellt eine CHF-Session mit TWINT + Karte, Metadaten und OHNE Transfer', async () => {
    const token = withLink();
    const result = await startBoxCheckout(ctx, token);
    expect(result.redirect).toBe('https://checkout.stripe.test/1');
    const params = stripe.state.sessions[0];
    expect(params).toMatchObject({
      mode: 'payment',
      currency: 'chf',
      payment_method_types: ['card', 'twint'],
      customer_email: 'lea@example.ch',
      metadata: { product_type: 'kurs_in_a_box', box_booking_id: 'bk-pay', box_course_id: 'course-1', source_ref: 'marketplace' },
      success_url: `${BASE}/k/${COURSE.slug}?zahlung=erfolgreich`,
      cancel_url: `${BASE}/k/${COURSE.slug}?zahlung=abgebrochen`,
    });
    expect(params.line_items[0].price_data).toMatchObject({ currency: 'chf', unit_amount: 21400 });
    expect(params.payment_intent_data.transfer_data).toBeUndefined();
    expect(params.payment_intent_data.on_behalf_of).toBeUndefined();
    expect(params.payment_intent_data.metadata.product_type).toBe('kurs_in_a_box');
    // Session ≤ 24h, hier bis zum Link-Ablauf gekappt auf 23:59 h
    const lifetime = params.expires_at * 1000 - NOW.getTime();
    expect(lifetime).toBeGreaterThanOrEqual(30 * 60 * 1000);
    expect(lifetime).toBeLessThan(24 * 60 * 60 * 1000);
    expect(bookingsOf()[0].stripe_checkout_session_id).toBe('cs_test_1');
  });

  it('kurz vor Link-Ablauf: Session lebt bis zum Link-Ablauf, mindestens 31 Min.', async () => {
    const token = withLink({ payment_link_expires_at: '2027-01-10T10:05:00.000Z' });
    await startBoxCheckout(ctx, token);
    expect(stripe.state.sessions[0].expires_at * 1000 - NOW.getTime()).toBe(31 * 60 * 1000);
  });

  it('abgelaufener 48h-Link: keine Session, Buchung «expired», zurück zur Kursseite', async () => {
    const token = withLink({ payment_link_expires_at: '2027-01-10T09:59:59.000Z' });
    const result = await startBoxCheckout(ctx, token);
    expect(result.redirect).toBe(`${BASE}/k/${COURSE.slug}?zahlung=abgelaufen`);
    expect(stripe.state.sessions).toHaveLength(0);
    expect(bookingsOf()[0].status).toBe('expired');
  });

  it('bezahlt/abgesagt/unbekannt: keine Session', async () => {
    let token = withLink({ status: 'paid' });
    expect((await startBoxCheckout(ctx, token)).redirect).toContain('zahlung=bezahlt');
    token = withLink({ status: 'cancelled' });
    expect((await startBoxCheckout(ctx, token)).redirect).toContain('zahlung=abgesagt');
    expect((await startBoxCheckout(ctx, createPaymentToken().token)).page.status).toBe(404);
    expect((await startBoxCheckout(ctx, 'kaputt')).page.status).toBe(404);
    expect(stripe.state.sessions).toHaveLength(0);
  });

  it('zweiter Klick nutzt die noch offene Session (keine Doppelzahlung)', async () => {
    const token = withLink({ stripe_checkout_session_id: 'cs_open' });
    stripe.state.retrieved.cs_open = { id: 'cs_open', status: 'open', url: 'https://checkout.stripe.test/open', expires_at: Math.floor(NOW.getTime() / 1000) + 3600 };
    expect((await startBoxCheckout(ctx, token)).redirect).toBe('https://checkout.stripe.test/open');
    expect(stripe.state.sessions).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
describe('Eigener Webhook: Zahlung verbuchen (idempotent)', () => {
  const session = (overrides = {}) => ({
    id: 'cs_1',
    payment_status: 'paid',
    amount_total: 21400,
    payment_intent: 'pi_1',
    metadata: { product_type: 'kurs_in_a_box', box_booking_id: 'bk-w' },
    ...overrides,
  });
  const event = (type, obj) => ({ type, data: { object: obj } });

  beforeEach(() => {
    setup({ course: { status: 'confirmed' }, bookings: [makeBooking({ id: 'bk-w', status: 'payment_sent', company_name: 'Muster AG' })] });
  });

  it('checkout.session.completed → paid, Payment Intent, paid_at, certificate_hash, Bestätigung', async () => {
    const result = await processBoxWebhookEvent(ctx, event('checkout.session.completed', session()));
    expect(result).toEqual({ status: 200, body: { received: true, paid: true } });
    const b = bookingsOf()[0];
    expect(b).toMatchObject({ status: 'paid', stripe_payment_intent_id: 'pi_1', stripe_checkout_session_id: 'cs_1', paid_at: NOW.toISOString() });
    expect(b.certificate_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(mails).toHaveLength(1);
    expect(mails[0].subject).toBe('Zahlung erhalten – du bist dabei: Excel im Büro');
    expect(mails[0].html).toContain('CHF 214');
    expect(mails[0].html).toContain('Muster AG');
  });

  it('dasselbe Event zweimal: keine Änderung, keine zweite Mail', async () => {
    await processBoxWebhookEvent(ctx, event('checkout.session.completed', session()));
    const hash = bookingsOf()[0].certificate_hash;
    const again = await processBoxWebhookEvent(ctx, event('checkout.session.completed', session()));
    expect(again.body).toEqual({ received: true, duplicate: true });
    expect(bookingsOf()[0].certificate_hash).toBe(hash);
    expect(mails).toHaveLength(1);
    expect(stripe.state.refunds).toHaveLength(0);
  });

  it('TWINT/asynchron: «completed» ohne Zahlung wartet, async_payment_succeeded verbucht', async () => {
    const pending = await processBoxWebhookEvent(ctx, event('checkout.session.completed', session({ payment_status: 'unpaid' })));
    expect(pending.body.pending).toBe(true);
    expect(bookingsOf()[0].status).toBe('payment_sent');
    const done = await processBoxWebhookEvent(ctx, event('checkout.session.async_payment_succeeded', session()));
    expect(done.body.paid).toBe(true);
    expect(bookingsOf()[0].status).toBe('paid');
    // completed + async für dieselbe Zahlung → nur eine Mail
    await processBoxWebhookEvent(ctx, event('checkout.session.completed', session()));
    expect(mails).toHaveLength(1);
  });

  it('zweite Zahlung (anderer Payment Intent) für denselben Platz wird erstattet', async () => {
    await processBoxWebhookEvent(ctx, event('checkout.session.completed', session()));
    const result = await processBoxWebhookEvent(ctx, event('checkout.session.completed', session({ id: 'cs_2', payment_intent: 'pi_2' })));
    expect(result.body.refunded).toBe('double_payment');
    expect(stripe.state.refunds[0].params.payment_intent).toBe('pi_2');
    expect(stripe.state.refunds[0].options.idempotencyKey).toBe('box-double-payment-pi_2');
    expect(bookingsOf()[0].stripe_payment_intent_id).toBe('pi_1');
  });

  it('Zahlung nach der Absage: sofort zurück aufs Zahlungsmittel', async () => {
    db.tables.box_courses[0].status = 'cancelled';
    db.tables.box_bookings[0].status = 'cancelled';
    const result = await processBoxWebhookEvent(ctx, event('checkout.session.completed', session()));
    expect(result.body.refunded).toBe('course_cancelled');
    expect(stripe.state.refunds[0].params).toMatchObject({ payment_intent: 'pi_1' });
    expect(bookingsOf()[0]).toMatchObject({ status: 'refunded', stripe_refund_id: 're_1' });
    expect(mails[0].subject).toBe('Kurs abgesagt: Excel im Büro');
  });

  it('ignoriert fremde Sessions (z. B. Verzeichnis-Zahlungen)', async () => {
    const result = await processBoxWebhookEvent(ctx, event('checkout.session.completed', session({ metadata: { type: 'lead_unlock' } })));
    expect(result.body.ignored).toBe('not_kurs_in_a_box');
    expect(bookingsOf()[0].status).toBe('payment_sent');
  });

  it('account.updated setzt stripe_onboarding_complete', async () => {
    db.tables.tutor_profiles[0].stripe_connect_account_id = 'acct_1';
    await processBoxWebhookEvent(ctx, event('account.updated', { id: 'acct_1', details_submitted: true, payouts_enabled: true }));
    expect(db.tables.tutor_profiles[0].stripe_onboarding_complete).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe('1-Klick-Absage mit Rückerstattung', () => {
  beforeEach(() => {
    setup({
      course: { status: 'confirmed' },
      bookings: [
        makeBooking({ id: 'bk-p1', buyer_email: 'p1@example.ch', status: 'paid', stripe_payment_intent_id: 'pi_p1' }),
        makeBooking({ id: 'bk-p2', buyer_email: 'p2@example.ch', status: 'paid', stripe_payment_intent_id: 'pi_p2', applied_total_chf: 200 }),
        makeBooking({ id: 'bk-s', buyer_email: 's@example.ch', status: 'payment_sent' }),
        makeBooking({ id: 'bk-w', buyer_email: 'w@example.ch', status: 'waitlist' }),
      ],
    });
  });

  it('sagt ab, erstattet jede Zahlung über Stripe (kein Guthaben) und informiert alle', async () => {
    const result = await cancelBoxCourse(ctx, courseRow());
    expect(result).toEqual({ status: 200, body: { ok: true, refunded: 2, cancelled: 2, failed: [] } });
    expect(courseRow().status).toBe('cancelled');
    expect(stripe.state.refunds.map((r) => r.params.payment_intent).sort()).toEqual(['pi_p1', 'pi_p2']);
    expect(stripe.state.refunds[0].options.idempotencyKey).toBe('box-cancel-refund-bk-p1');
    expect(stripe.state.refunds[0].params.amount).toBeUndefined(); // voller Betrag
    const byId = Object.fromEntries(bookingsOf().map((b) => [b.id, b]));
    expect(byId['bk-p1']).toMatchObject({ status: 'refunded', stripe_refund_id: 're_1', refunded_at: NOW.toISOString() });
    expect(byId['bk-s'].status).toBe('cancelled');
    expect(byId['bk-w'].status).toBe('cancelled');
    expect(mails.map((m) => m.to).sort()).toEqual(['p1@example.ch', 'p2@example.ch', 's@example.ch', 'w@example.ch']);
    expect(mails.find((m) => m.to === 'p2@example.ch').html).toContain('CHF 200');
    expect(mails.find((m) => m.to === 'p2@example.ch').html).toContain('ursprüngliches Zahlungsmittel');
    expect(mails.find((m) => m.to === 's@example.ch').html).toContain('keinerlei Kosten');
  });

  it('fehlgeschlagene Erstattung bleibt «paid» und lässt sich erneut auslösen', async () => {
    stripe.state.refundError = new Error('Stripe down');
    const first = await cancelBoxCourse(ctx, courseRow());
    expect(first.status).toBe(207);
    expect(first.body.failed).toHaveLength(2);
    expect(bookingsOf().filter((b) => b.status === 'paid')).toHaveLength(2);
    expect(courseRow().status).toBe('cancelled');

    stripe.state.refundError = null;
    mails.length = 0;
    const retry = await cancelBoxCourse(ctx, courseRow());
    expect(retry.body).toMatchObject({ ok: true, refunded: 2, cancelled: 0 });
    expect(mails).toHaveLength(2);
  });

  it('verweigert die Absage, wenn bereits ausbezahlt wurde', async () => {
    db.tables.box_bookings[0].stripe_transfer_id = 'tr_1';
    const result = await cancelBoxCourse(ctx, courseRow());
    expect(result.status).toBe(409);
    expect(stripe.state.refunds).toHaveLength(0);
    expect(courseRow().status).toBe('confirmed');
  });
});

// ---------------------------------------------------------------------------
describe('Stripe Connect Express für Kursleitende', () => {
  it('legt ein Express-Konto (CH) an, speichert die ID und liefert den Onboarding-Link', async () => {
    const result = await startBoxConnectOnboarding(ctx, { tutor: db.tables.tutor_profiles[0], email: 'anna@example.ch' });
    expect(result).toEqual({ url: 'https://connect.stripe.test/onboarding', accountId: 'acct_new' });
    expect(stripe.state.accounts[0]).toMatchObject({ type: 'express', country: 'CH', email: 'anna@example.ch' });
    expect(db.tables.tutor_profiles[0].stripe_connect_account_id).toBe('acct_new');
    expect(stripe.state.accountLinks[0]).toMatchObject({
      account: 'acct_new',
      type: 'account_onboarding',
      return_url: `${BASE}/dashboard?box_connect=done`,
    });
  });

  it('Status: «verbunden» erst mit details_submitted und payouts_enabled', async () => {
    db.tables.tutor_profiles[0].stripe_connect_account_id = 'acct_1';
    stripe.state.retrieved.acct_1 = { id: 'acct_1', details_submitted: true, payouts_enabled: false };
    expect(await refreshBoxConnectStatus(ctx, { tutor: db.tables.tutor_profiles[0] })).toEqual({ connected: true, onboardingComplete: false });
    stripe.state.retrieved.acct_1.payouts_enabled = true;
    expect(await refreshBoxConnectStatus(ctx, { tutor: db.tables.tutor_profiles[0] })).toEqual({ connected: true, onboardingComplete: true });
    expect(db.tables.tutor_profiles[0].stripe_onboarding_complete).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe('Migration 20261223150000', () => {
  const sql = readFileSync('supabase/migrations/20261223150000_kurs_in_a_box_payments.sql', 'utf8')
    .split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');

  it('speichert nur den Token-Hash und blendet Interna für Kursleitende aus', () => {
    expect(sql).toMatch(/payment_token_hash text UNIQUE/);
    expect(sql).not.toMatch(/\bpayment_token text\b/);
    const grant = sql.match(/GRANT SELECT \(([\s\S]*?)\) ON public\.box_bookings TO authenticated;/)[1];
    for (const hidden of ['payment_token_hash', 'stripe_payment_intent_id', 'stripe_checkout_session_id', 'stripe_refund_id', 'certificate_hash']) {
      expect(grant).not.toContain(hidden);
    }
    expect(grant).toContain('tutor_payout_chf');
  });

  it('Reservations-RPC sperrt die Kurszeile und ist nur für den Server', () => {
    const fn = sql.match(/CREATE OR REPLACE FUNCTION public\.box_reserve_booking[\s\S]*?\$\$;/)[0];
    expect(fn).toContain('FOR UPDATE');
    expect(fn).toContain('SECURITY DEFINER');
    expect(fn).toContain("SET search_path = ''");
    expect(fn).toContain("'waitlist'");
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.box_reserve_booking\([^)]*\)\s+FROM PUBLIC, anon, authenticated;/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.box_reserve_booking\([^)]*\)\s+TO service_role;/);
  });

  it('ändert keine Daten und keine Tabellen ausserhalb von Kurs-in-a-Box', () => {
    expect(sql).not.toMatch(/\b(DELETE FROM|TRUNCATE|DROP TABLE)\b/i);
    expect(sql).not.toMatch(/\bUPDATE public\./i);
    const altered = [...sql.matchAll(/ALTER TABLE public\.(\w+)/g)].map((m) => m[1]);
    expect(new Set(altered)).toEqual(new Set(['box_bookings']));
  });
});
