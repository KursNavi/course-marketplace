/**
 * Kurs-in-a-Box Sprint 3B: Automatik-Kreislauf, PDF-Belege, Bewertungen.
 *  - Cron ohne Schalter: 200 { skipped } OHNE Datenbank
 *  - Mindestzahl (30 Tage), Stichtag verpasst, Warteliste rückt nach
 *  - Erinnerung mit Meeting-Link nur an Bezahlte, nie doppelt
 *  - Auszahlung 2 Tage nach Start: EIN Transfer, Kurs «completed»;
 *    ohne Stripe-Konto / bei Streitfall / Fehler: markieren + informieren
 *  - Nachfass-Mail mit Bewertungslink + Teilnahmebestätigung
 *  - Quittung (Kursleistung vs. Servicegebühr) und Teilnahmebestätigung
 *  - Bewertung 1× pro bezahlter Buchung
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createBoxFakeDb, createStripeFake, makeBooking } from './helpers/boxFakeDb.js';

const holder = vi.hoisted(() => ({ db: null, createClientCalls: 0 }));
vi.mock('@supabase/supabase-js', () => ({ createClient: vi.fn(() => { holder.createClientCalls += 1; return holder.db; }) }));

const { createPaymentToken, hashPaymentToken, processBoxWebhookEvent, reserveBoxBooking } = await import('../api/_lib/box-booking.js');
const {
  confirmReady, cancelMissedDeadlines, expireAndPromote, releasePayouts, runBoxLifecycle, sendFollowups, sendReminders,
} = await import('../api/_lib/box-lifecycle.js');
const { buildBoxCertificateModel, buildBoxReceiptModel, buildBoxReceiptPdf, buildBoxCertificatePdf } = await import('../api/_lib/box-documents.js');
const { default: cronHandler } = await import('../api/box/cron-lifecycle.js');
const { default: reviewHandler } = await import('../api/box/review.js');
const { default: certificateHandler } = await import('../api/box/certificate.js');

const NOW = new Date('2027-02-10T07:00:00.000Z');
const BASE = 'https://preview.kursnavi.test';
const H = 60 * 60 * 1000;
const at = (hoursFromNow) => new Date(NOW.getTime() + hoursFromNow * H).toISOString();

const COURSE = {
  id: 'course-1', tutor_id: 'tutor-1', slug: 'excel-abc12', title: 'Excel im Büro',
  location_mode: 'online', location_text: null, canton: null, meeting_link_hidden: 'https://zoom.us/j/123',
  start_at: at(30), duration_minutes: 180, confirm_deadline: at(-24 * 7),
  min_participants: 2, max_participants: 3, tutor_price_chf: 200, buyer_service_fee_pct: 7, display_price_chf: 214,
  tutor_fee_pct: 8, byos_fee_pct: 4, byos_ref_code: 'abc123def456', status: 'confirmed',
  learning_outcomes: ['Pivot-Tabellen erstellen', 'Diagramme gestalten'],
  payout_status: null, payout_reminder_sent_at: null,
};
const TUTOR = {
  id: 'tutor-1', user_id: 'user-tutor', display_name: 'Anna Muster', address_line: 'Kramgasse 1', postal_code: '3011', city: 'Bern',
  stripe_connect_account_id: 'acct_1', stripe_onboarding_complete: true,
};

let db; let stripe; let mails; let ctx;
function setup({ course = {}, bookings = [], tutor = {}, courses } = {}) {
  db = createBoxFakeDb({
    box_courses: courses || [{ ...COURSE, ...course }],
    box_bookings: bookings,
    tutor_profiles: [{ ...TUTOR, ...tutor }],
    __users: { x: { id: 'user-tutor', email: 'anna@example.ch' } },
  });
  holder.db = db;
  stripe = createStripeFake();
  mails = [];
  const resend = { emails: { send: async (mail) => { mails.push(mail); return mail.__fail ? { error: { message: 'x' } } : { data: { id: 'm' }, error: null }; } } };
  ctx = { supabase: db, stripe, resend, baseUrl: BASE, now: () => NOW };
}
const bookingsOf = () => db.tables.box_bookings;
const courseRow = () => db.tables.box_courses[0];
const paid = (o = {}) => makeBooking({ status: 'paid', stripe_payment_intent_id: `pi_${Math.random()}`, certificate_hash: hashPaymentToken(String(Math.random())), paid_at: at(-24 * 20), ...o });

beforeEach(() => {
  process.env.ADMIN_EMAIL = 'admin@kursnavi.test';
  setup();
});

// ---------------------------------------------------------------------------
describe('Cron /api/box/cron-lifecycle', () => {
  const makeRes = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });

  afterEach(() => { delete process.env.ENABLE_KURS_IN_A_BOX; delete process.env.CRON_SECRET; });

  it('ohne Schalter: sofort 200 { skipped } — keine Datenbank, keine Secret-Prüfung', async () => {
    process.env.ENABLE_KURS_IN_A_BOX = 'false';
    delete process.env.CRON_SECRET;
    holder.createClientCalls = 0;
    const res = makeRes();
    await cronHandler({ method: 'GET', headers: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ skipped: 'feature_disabled' });
    expect(holder.createClientCalls).toBe(0);
  });

  it('mit Schalter: nur mit CRON_SECRET', async () => {
    process.env.ENABLE_KURS_IN_A_BOX = 'true';
    process.env.CRON_SECRET = 'geheim';
    const res = makeRes();
    await cronHandler({ method: 'GET', headers: { authorization: 'Bearer falsch' } }, res);
    expect(res.statusCode).toBe(401);
  });

  it('ein fehlerhafter Schritt stoppt die anderen nicht', async () => {
    setup({ bookings: [paid({ id: 'b1', buyer_email: 'a@example.ch' })] });
    const original = db.from;
    db.from = (t) => { const q = original(t); if (t === 'box_courses') { const realEq = q.eq; q.eq = (c, v) => (c === 'status' && v === 'gathering' ? { then: (r) => r({ data: null, error: { message: 'kaputt' } }), gt: () => ({ lte: () => ({ then: (r) => r({ data: null, error: { message: 'kaputt' } }) }) }), lt: () => ({ then: (r) => r({ data: null, error: { message: 'kaputt' } }) }) } : realEq(c, v)); } return q; };
    const result = await runBoxLifecycle(ctx);
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual(expect.arrayContaining(['confirmReady', 'cancelMissed']));
    expect(result.summary.reminders).toEqual({ sent: 1 });
  });
});

// ---------------------------------------------------------------------------
describe('Mindestzahl und Stichtag', () => {
  it('Mindestzahl erreicht (≤ 30 Tage): bestätigt und verschickt 48h-Links', async () => {
    setup({ course: { status: 'gathering', start_at: at(24 * 20), confirm_deadline: at(24 * 10) }, bookings: [makeBooking({ buyer_email: 'a@x.ch' }), makeBooking({ buyer_email: 'b@x.ch' })] });
    expect(await confirmReady(ctx)).toEqual({ confirmed: 1, linksSent: 2 });
    expect(courseRow().status).toBe('confirmed');
    expect(mails.map((m) => m.subject)).toEqual(['Dein Kurs findet statt – jetzt bezahlen: Excel im Büro', 'Dein Kurs findet statt – jetzt bezahlen: Excel im Büro']);
  });

  it('Stichtag verpasst, zu wenige: Kurs abgesagt, höfliche Mail an alle, Info an Kursleitung — CHF 0', async () => {
    setup({
      course: { status: 'gathering', start_at: at(24 * 5), confirm_deadline: at(-2) },
      bookings: [makeBooking({ buyer_email: 'a@x.ch' })],
    });
    expect(await cancelMissedDeadlines(ctx)).toEqual({ cancelled: 1 });
    expect(courseRow().status).toBe('cancelled');
    expect(bookingsOf()[0].status).toBe('cancelled');
    expect(stripe.state.refunds).toHaveLength(0);
    const toBuyer = mails.find((m) => m.to === 'a@x.ch');
    expect(toBuyer.html).toContain('nicht genug Teilnehmende');
    expect(toBuyer.html).toContain('keinerlei Kosten');
    expect(mails.find((m) => m.to === 'anna@example.ch').subject).toBe('Kurs nicht zustande gekommen: Excel im Büro');
  });

  it('Stichtag verpasst, aber Mindestzahl erreicht: nicht absagen', async () => {
    setup({ course: { status: 'gathering', start_at: at(24 * 40), confirm_deadline: at(-2) }, bookings: [makeBooking({ buyer_email: 'a@x.ch' }), makeBooking({ buyer_email: 'b@x.ch' })] });
    expect(await cancelMissedDeadlines(ctx)).toEqual({ cancelled: 0 });
    expect(courseRow().status).toBe('gathering');
  });
});

// ---------------------------------------------------------------------------
describe('Abgelaufene Links und Warteliste', () => {
  it('abgelaufener Link → «expired», die/der Erste auf der Warteliste erhält den 48h-Link', async () => {
    setup({
      course: { start_at: at(24 * 10) },
      bookings: [
        paid({ id: 'b-paid', buyer_email: 'p@x.ch' }),
        makeBooking({ id: 'b-exp', buyer_email: 'e@x.ch', status: 'payment_sent', payment_link_expires_at: at(-1) }),
        makeBooking({ id: 'b-ok', buyer_email: 'o@x.ch', status: 'payment_sent', payment_link_expires_at: at(20) }),
        makeBooking({ id: 'w-2', buyer_email: 'w2@x.ch', status: 'waitlist', created_at: '2027-01-05T10:00:00.000Z' }),
        makeBooking({ id: 'w-1', buyer_email: 'w1@x.ch', status: 'waitlist', created_at: '2027-01-02T10:00:00.000Z' }),
      ],
    });
    expect(await expireAndPromote(ctx)).toEqual({ expired: 1, promoted: 1 });
    const byId = Object.fromEntries(bookingsOf().map((b) => [b.id, b]));
    expect(byId['b-exp'].status).toBe('expired');
    expect(byId['b-ok'].status).toBe('payment_sent');
    expect(byId['w-1'].status).toBe('payment_sent');
    expect(byId['w-1'].payment_token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(byId['w-2'].status).toBe('waitlist');
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: 'w1@x.ch', subject: 'Ein Platz ist frei – jetzt bezahlen: Excel im Büro' });
    mails.length = 0;
    expect(await expireAndPromote(ctx)).toEqual({ expired: 0, promoted: 0 });
    expect(mails).toHaveLength(0);
  });

  it('Kurs sammelt noch: Nachrücken als kostenlose Reservation', async () => {
    setup({
      course: { status: 'gathering', start_at: at(24 * 40), max_participants: 2 },
      bookings: [makeBooking({ buyer_email: 'a@x.ch' }), makeBooking({ id: 'w', buyer_email: 'w@x.ch', status: 'waitlist' })],
    });
    expect((await expireAndPromote(ctx)).promoted).toBe(1);
    expect(bookingsOf().find((b) => b.id === 'w').status).toBe('reserved');
    expect(mails[0].subject).toBe('Ein Platz ist frei – du bist reserviert: Excel im Büro');
  });

  it('fair: wer neu reserviert, während jemand wartet, kommt hinten auf die Warteliste', async () => {
    setup({
      course: { start_at: at(24 * 10) },
      bookings: [paid({ buyer_email: 'p@x.ch' }), makeBooking({ buyer_email: 'w@x.ch', status: 'waitlist' })],
    });
    const result = await reserveBoxBooking(ctx, { slug: COURSE.slug, name: 'Neu Person', email: 'neu@x.ch' });
    expect(result.body.status).toBe('waitlist');
  });
});

// ---------------------------------------------------------------------------
describe('Erinnerung mit Meeting-Link', () => {
  it('nur bezahlte Personen, 1–2 Tage vorher, mit geheimem Link, nie doppelt', async () => {
    setup({ bookings: [paid({ id: 'p', buyer_email: 'p@x.ch' }), makeBooking({ id: 's', buyer_email: 's@x.ch', status: 'payment_sent', payment_link_expires_at: at(5) })] });
    expect(await sendReminders(ctx)).toEqual({ sent: 1 });
    expect(mails).toHaveLength(1);
    expect(mails[0].to).toBe('p@x.ch');
    expect(mails[0].html).toContain('https://zoom.us/j/123');
    expect(bookingsOf().find((b) => b.id === 'p').reminder_sent_at).toBe(NOW.toISOString());
    expect(await sendReminders(ctx)).toEqual({ sent: 0 });
    expect(mails).toHaveLength(1);
  });

  it('vor Ort: Adresse statt Link; Kurs in 3 Tagen: noch keine Erinnerung', async () => {
    setup({ course: { location_mode: 'own_space', location_text: 'Kramgasse 1, Bern', meeting_link_hidden: null }, bookings: [paid({ buyer_email: 'p@x.ch' })] });
    await sendReminders(ctx);
    expect(mails[0].html).toContain('Kramgasse 1, Bern');
    setup({ course: { start_at: at(72) }, bookings: [paid({ buyer_email: 'p@x.ch' })] });
    expect(await sendReminders(ctx)).toEqual({ sent: 0 });
  });

  it('Versand scheitert: Markierung zurückgenommen, nächster Lauf versucht es erneut', async () => {
    setup({ bookings: [paid({ id: 'p', buyer_email: 'p@x.ch' })] });
    ctx.resend = { emails: { send: async () => ({ error: { message: 'down' } }) } };
    expect(await sendReminders(ctx)).toEqual({ sent: 0 });
    expect(bookingsOf()[0].reminder_sent_at).toBeNull();
  });
});

// ---------------------------------------------------------------------------
describe('Auszahlung 2 Tage nach Kursstart', () => {
  const started = { start_at: at(-49) };

  it('EIN Transfer über die Summe der Auszahlungen (184 + 192), Kurs «completed»', async () => {
    setup({ course: started, bookings: [
      paid({ id: 'm', buyer_email: 'm@x.ch', tutor_payout_chf: 184 }),
      paid({ id: 'b', buyer_email: 'b@x.ch', source_ref: 'byos', applied_total_chf: 200, tutor_payout_chf: 192 }),
      makeBooking({ id: 'r', status: 'refunded', tutor_payout_chf: 184 }),
    ] });
    expect(await releasePayouts(ctx)).toMatchObject({ released: 1 });
    expect(stripe.state.transfers).toHaveLength(1);
    expect(stripe.state.transfers[0].params).toMatchObject({ amount: 37600, currency: 'chf', destination: 'acct_1', transfer_group: 'box_course_course-1' });
    expect(courseRow()).toMatchObject({ status: 'completed', payout_status: 'released', stripe_transfer_id: 'tr_1', payout_total_chf: 376, payout_released_at: NOW.toISOString() });
    const byId = Object.fromEntries(bookingsOf().map((b) => [b.id, b]));
    expect(byId.m).toMatchObject({ stripe_transfer_id: 'tr_1', payout_released_at: NOW.toISOString() });
    expect(byId.r.stripe_transfer_id).toBeNull();
    expect(mails.find((m) => m.to === 'anna@example.ch').html).toContain('CHF 376');
    // zweiter Lauf: Kurs ist «completed» → kein zweiter Transfer
    await releasePayouts(ctx);
    expect(stripe.state.transfers).toHaveLength(1);
  });

  it('existiert der Transfer schon (z. B. Absturz nach Stripe), wird er wiederverwendet', async () => {
    setup({ course: started, bookings: [paid({ tutor_payout_chf: 184 })] });
    stripe.state.existingTransfers.push({ id: 'tr_alt', transfer_group: 'box_course_course-1', destination: 'acct_1', reversed: false });
    await releasePayouts(ctx);
    expect(stripe.state.transfers).toHaveLength(0);
    expect(courseRow()).toMatchObject({ status: 'completed', stripe_transfer_id: 'tr_alt' });
  });

  it('noch nicht 48h vorbei: nichts', async () => {
    setup({ course: { start_at: at(-47) }, bookings: [paid()] });
    await releasePayouts(ctx);
    expect(stripe.state.transfers).toHaveLength(0);
    expect(courseRow().status).toBe('confirmed');
  });

  it('ohne verbundenes Stripe-Konto: markiert, Mail an Kursleitung + Admin, kein Absturz, nicht täglich', async () => {
    setup({ course: started, bookings: [paid({ tutor_payout_chf: 184 })], tutor: { stripe_connect_account_id: null, stripe_onboarding_complete: false } });
    expect(await releasePayouts(ctx)).toMatchObject({ blocked_no_connect: 1 });
    expect(courseRow()).toMatchObject({ status: 'confirmed', payout_status: 'blocked_no_connect', payout_total_chf: 184, payout_reminder_sent_at: NOW.toISOString() });
    expect(mails.map((m) => m.to).sort()).toEqual(['admin@kursnavi.test', 'anna@example.ch']);
    expect(mails.find((m) => m.to === 'anna@example.ch').subject).toBe('Bitte Auszahlungskonto verbinden: Excel im Büro');
    mails.length = 0;
    await releasePayouts(ctx);
    expect(mails).toHaveLength(0);
    expect(stripe.state.transfers).toHaveLength(0);
  });

  it('Konto inzwischen fertig (ohne Webhook): Status bei Stripe nachfragen und auszahlen', async () => {
    setup({ course: started, bookings: [paid({ tutor_payout_chf: 184 })], tutor: { stripe_onboarding_complete: false } });
    stripe.state.retrieved.acct_1 = { id: 'acct_1', details_submitted: true, payouts_enabled: true };
    expect(await releasePayouts(ctx)).toMatchObject({ released: 1 });
    expect(db.tables.tutor_profiles[0].stripe_onboarding_complete).toBe(true);
  });

  it('offener Streitfall: keine Auszahlung, Admin informiert', async () => {
    setup({ course: started, bookings: [paid({ disputed_at: at(-10) })] });
    expect(await releasePayouts(ctx)).toMatchObject({ blocked_dispute: 1 });
    expect(stripe.state.transfers).toHaveLength(0);
    expect(courseRow().payout_status).toBe('blocked_dispute');
    expect(mails[0].to).toBe('admin@kursnavi.test');
  });

  it('Transfer scheitert (z. B. Guthaben noch nicht verfügbar): «failed», Admin-Warnung, morgen erneut', async () => {
    setup({ course: started, bookings: [paid({ tutor_payout_chf: 184 })] });
    stripe.state.transferError = new Error('Insufficient funds in Stripe account');
    expect(await releasePayouts(ctx)).toMatchObject({ failed: 1 });
    expect(courseRow()).toMatchObject({ status: 'confirmed', payout_status: 'failed' });
    expect(courseRow().payout_note).toContain('Insufficient funds');
    expect(mails[0].subject).toContain('Auszahlung offen');
    stripe.state.transferError = null;
    expect(await releasePayouts(ctx)).toMatchObject({ released: 1 });
  });

  it('keine bezahlten Buchungen: «not_needed», Kurs abgeschlossen, kein Transfer', async () => {
    setup({ course: started, bookings: [] });
    expect(await releasePayouts(ctx)).toMatchObject({ not_needed: 1 });
    expect(courseRow()).toMatchObject({ status: 'completed', payout_status: 'not_needed' });
  });
});

// ---------------------------------------------------------------------------
describe('Nachfass-Mail: Bewertung + Teilnahmebestätigung', () => {
  it('an bezahlte Personen ohne Streitfall, einmal, mit gültigem Bewertungslink', async () => {
    setup({ course: { start_at: at(-49) }, bookings: [
      paid({ id: 'p', buyer_email: 'p@x.ch', certificate_hash: 'a'.repeat(64) }),
      paid({ id: 'd', buyer_email: 'd@x.ch', disputed_at: at(-1) }),
      makeBooking({ id: 'r', buyer_email: 'r@x.ch', status: 'refunded' }),
    ] });
    expect(await sendFollowups(ctx)).toEqual({ sent: 1 });
    expect(mails).toHaveLength(1);
    const mail = mails[0];
    expect(mail.to).toBe('p@x.ch');
    expect(mail.html).toContain(`${BASE}/k/bestaetigung/${'a'.repeat(64)}`);
    const token = mail.html.match(/\/k\/bewertung\/([A-Za-z0-9_-]{43})/)[1];
    expect(bookingsOf().find((b) => b.id === 'p').review_token_hash).toBe(hashPaymentToken(token));
    expect(await sendFollowups(ctx)).toEqual({ sent: 0 });
  });
});

// ---------------------------------------------------------------------------
describe('Kursreihen (mehrere Termine)', () => {
  const series = { session_count: 8, schedule_note: 'Jeden Donnerstag, 18:00–20:00 Uhr', duration_minutes: 120 };

  it('Nachfass-Mail erst 48h nach dem (geschätzten) letzten Termin, nicht nach dem ersten', async () => {
    setup({ course: { ...series, start_at: at(-49) }, bookings: [paid({ id: 'p', buyer_email: 'p@x.ch' })] });
    expect(await sendFollowups(ctx)).toEqual({ sent: 0 });
    // Start vor 7 Wochen + 52 Std.: letzter Termin (Woche 8) endete vor 49 Std.
    setup({ course: { ...series, start_at: at(-(7 * 7 * 24) - 52) }, bookings: [paid({ id: 'p', buyer_email: 'p@x.ch' })] });
    expect(await sendFollowups(ctx)).toEqual({ sent: 1 });
  });

  it('Quittung und Teilnahmebestätigung nennen Start und alle Termine', () => {
    const course = { ...COURSE, ...series, start_at: '2027-01-14T17:00:00.000Z' };
    const receipt = buildBoxReceiptModel({ booking: makeBooking({ paid_at: '2027-01-02T10:00:00.000Z' }), course, tutor: TUTOR });
    expect(receipt.courseSection.lines[0].detail).toContain('Start: 14. Januar 2027 · 8 Termine à 2 Std. (Jeden Donnerstag, 18:00–20:00 Uhr)');
    const cert = buildBoxCertificateModel({ booking: makeBooking({ buyer_name: 'Lea Muster' }), course, tutor: TUTOR, verifyUrl: `${BASE}/k/bestaetigung/x` });
    expect(cert.statement).toMatch(/^ab Donnerstag, 14\. Januar 2027 an der folgenden Live-Kursreihe/);
    expect(cert.facts.find((f) => f.label === 'Termine').value).toBe('8 Termine à 2 Std. (Jeden Donnerstag, 18:00–20:00 Uhr) · 16 Std. gesamt');
  });

  it('einmaliger Kurs: Teilnahmebestätigung wie bisher', () => {
    const cert = buildBoxCertificateModel({ booking: makeBooking({ buyer_name: 'Lea' }), course: { ...COURSE, start_at: '2027-01-14T17:00:00.000Z' }, tutor: TUTOR, verifyUrl: 'x' });
    expect(cert.statement).toMatch(/^am Donnerstag, 14\. Januar 2027 am folgenden Live-Kurs/);
    expect(cert.facts.map((f) => f.label)).toContain('Dauer');
  });
});

// ---------------------------------------------------------------------------
describe('PDF 1: Weiterbildungs- & Spesenquittung', () => {
  const tutor = TUTOR;

  it('Marktplatz: Kursleistung (Kursleitung, Adresse, Stellvertretung) und 7 % Servicegebühr getrennt', () => {
    const model = buildBoxReceiptModel({
      booking: makeBooking({ id: '1234abcd-0000-4000-8000-000000000000', paid_at: '2027-01-12T10:00:00.000Z', company_name: 'Muster AG', buyer_name: 'Lea Muster' }),
      course: COURSE,
      tutor,
    });
    expect(model.title).toBe('Quittung');
    expect(model.number).toBe('KN-2027-1234ABCD');
    expect(model.recipient).toEqual(['Lea Muster', 'Muster AG', 'lea@example.ch']);
    expect(model.courseSection.partner).toBe('Vertragspartner: Anna Muster, Kramgasse 1, 3011 Bern');
    expect(model.courseSection.agency).toContain('Inkasso durch LifeSkills360 GmbH in direkter Stellvertretung');
    expect(model.courseSection.lines[0].amount).toBe('200.00');
    expect(model.feeSection.provider).toContain('LifeSkills360 GmbH, Talrain 25, 6043 Adligenswil');
    expect(model.feeSection.vat).toBe("Nicht MWST-pflichtig (Jahresumsatz unter CHF 100'000)");
    expect(model.feeSection.lines[0]).toMatchObject({ amount: '14.00' });
    expect(model.feeSection.lines[0].label).toContain('7 %');
    expect(model.total).toBe('214.00');
    expect(JSON.stringify(model)).not.toContain('ß');
  });

  it('persönlicher Link: CHF 0 Servicegebühr, Total 200', () => {
    const model = buildBoxReceiptModel({
      booking: makeBooking({ source_ref: 'byos', applied_total_chf: 200, buyer_fee_chf: 0, paid_at: '2027-01-12T10:00:00.000Z' }),
      course: COURSE,
      tutor,
    });
    expect(model.courseSection.lines[0].amount).toBe('200.00');
    expect(model.feeSection.lines[0]).toMatchObject({ amount: '0.00', detail: '0 % Servicegebühr' });
    expect(model.total).toBe('200.00');
  });

  it('erzeugt ein PDF', async () => {
    const pdf = await buildBoxReceiptPdf({ booking: makeBooking({ paid_at: '2027-01-12T10:00:00.000Z' }), course: COURSE, tutor });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('hängt im Webhook direkt nach der Zahlung als PDF an; kurz vor Start mit Meeting-Link', async () => {
    setup({ course: { start_at: at(20) }, bookings: [makeBooking({ id: '9f8e7d6c-0000-4000-8000-000000000001', status: 'payment_sent' })] });
    await processBoxWebhookEvent(ctx, { type: 'checkout.session.completed', data: { object: { id: 'cs_1', payment_status: 'paid', amount_total: 21400, payment_intent: 'pi_1', metadata: { product_type: 'kurs_in_a_box', box_booking_id: '9f8e7d6c-0000-4000-8000-000000000001' } } } });
    expect(mails).toHaveLength(1);
    expect(mails[0].attachments[0].filename).toBe('Quittung-KursNavi-KN-2027-9F8E7D6C.pdf');
    expect(mails[0].attachments[0].content.subarray(0, 5).toString()).toBe('%PDF-');
    expect(mails[0].html).toContain('Quittung');
    expect(mails[0].html).toContain('https://zoom.us/j/123');
    expect(bookingsOf()[0].reminder_sent_at).toBe(NOW.toISOString());
  });

  it('Streitfall (Chargeback) aus dem Webhook hält die Auszahlung zurück', async () => {
    setup({ bookings: [paid({ id: 'x', stripe_payment_intent_id: 'pi_dispute' })] });
    await processBoxWebhookEvent(ctx, { type: 'charge.dispute.created', data: { object: { payment_intent: 'pi_dispute' } } });
    expect(bookingsOf()[0].disputed_at).toBe(NOW.toISOString());
    await processBoxWebhookEvent(ctx, { type: 'charge.dispute.closed', data: { object: { payment_intent: 'pi_dispute', status: 'won' } } });
    expect(bookingsOf()[0].disputed_at).toBeNull();
  });
});

// ---------------------------------------------------------------------------
describe('PDF 2: Teilnahmebestätigung', () => {
  it('strikt «Teilnahmebestätigung» — kein Diplom/Zertifikat/CAS, kein «ß»', async () => {
    const booking = paid({ buyer_name: 'Lea Muster', certificate_hash: 'b'.repeat(64) });
    const model = buildBoxCertificateModel({ booking, course: COURSE, tutor: TUTOR, verifyUrl: `${BASE}/k/bestaetigung/${'b'.repeat(64)}` });
    expect(model.title).toBe('Teilnahmebestätigung');
    expect(model.participant).toBe('Lea Muster');
    expect(model.courseTitle).toBe('Excel im Büro');
    expect(model.facts.map((f) => f.label)).toEqual(['Datum', 'Dauer', 'Durchführung', 'Kursleitung']);
    expect(model.facts.find((f) => f.label === 'Dauer').value).toBe('3 Std.');
    expect(model.facts.find((f) => f.label === 'Kursleitung').value).toBe('Anna Muster');
    expect(model.outcomes).toEqual(['Pivot-Tabellen erstellen', 'Diagramme gestalten']);
    expect(model.verification.code).toBe('b'.repeat(64));
    const text = JSON.stringify(model);
    expect(text).not.toMatch(/Diplom|Zertifikat|\bCAS\b|\bDAS\b|\bMAS\b|ECTS|ß/);
    const pdf = await buildBoxCertificatePdf({ booking, course: COURSE, tutor: TUTOR });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  });
});

// ---------------------------------------------------------------------------
describe('Abruf /k/bestaetigung/<hash> und Bewertung', () => {
  const res = () => ({
    statusCode: 200, headers: {}, body: null,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(b) { this.body = b; },
    get json() { return JSON.parse(this.body); },
  });

  beforeEach(() => {
    process.env.ENABLE_KURS_IN_A_BOX = 'true';
    process.env.SUPABASE_URL = 'https://x.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service';
  });
  afterEach(() => { delete process.env.ENABLE_KURS_IN_A_BOX; });

  it('Teilnahmebestätigung erst nach Kursende, nur für bezahlte Buchungen', async () => {
    const hash = 'c'.repeat(64);
    setup({ course: { start_at: '2020-01-01T08:00:00.000Z', status: 'completed' }, bookings: [paid({ certificate_hash: hash })] });
    let r = res();
    await certificateHandler({ method: 'GET', headers: {}, query: { hash } }, r);
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('application/pdf');
    expect(r.headers['content-disposition']).toContain('Teilnahmebestaetigung-excel-im-buero.pdf');
    expect(Buffer.from(r.body).subarray(0, 5).toString()).toBe('%PDF-');

    setup({ course: { start_at: '2999-01-01T08:00:00.000Z' }, bookings: [paid({ certificate_hash: hash })] });
    r = res();
    await certificateHandler({ method: 'GET', headers: {}, query: { hash } }, r);
    expect(r.statusCode).toBe(425);

    setup({ course: { start_at: '2020-01-01T08:00:00.000Z' }, bookings: [makeBooking({ status: 'refunded', certificate_hash: hash })] });
    r = res();
    await certificateHandler({ method: 'GET', headers: {}, query: { hash } }, r);
    expect(r.statusCode).toBe(404);

    r = res();
    await certificateHandler({ method: 'GET', headers: {}, query: { hash: 'kaputt' } }, r);
    expect(r.statusCode).toBe(404);
  });

  it('Bewertung: 1× mit Sternen + Kommentar, nur Vorname, erscheint bei der Kursleitung', async () => {
    const { token, hash } = createPaymentToken();
    setup({ course: { status: 'completed', start_at: at(-50) }, bookings: [paid({ id: 'bk-r', buyer_name: 'Lea Muster', review_token_hash: hash })] });

    let r = res();
    await reviewHandler({ method: 'GET', headers: {}, query: { token } }, r);
    expect(r.statusCode).toBe(200);
    expect(r.json).toMatchObject({ course_title: 'Excel im Büro', tutor_name: 'Anna Muster', first_name: 'Lea', already_reviewed: false });

    r = res();
    await reviewHandler({ method: 'POST', headers: {}, body: { token, rating: 6 } }, r);
    expect(r.statusCode).toBe(400);

    r = res();
    await reviewHandler({ method: 'POST', headers: {}, body: { token, rating: 5, comment: '  Super praxisnah!  ' } }, r);
    expect(r.statusCode).toBe(201);
    expect(db.tables.box_reviews).toHaveLength(1);
    expect(db.tables.box_reviews[0]).toMatchObject({ booking_id: 'bk-r', course_id: 'course-1', tutor_id: 'tutor-1', rating: 5, comment: 'Super praxisnah!', reviewer_first_name: 'Lea' });

    r = res();
    await reviewHandler({ method: 'POST', headers: {}, body: { token, rating: 1 } }, r);
    expect(r.statusCode).toBe(409);
    expect(db.tables.box_reviews).toHaveLength(1);
  });

  it('Bewertung: ungültiger Link oder erstattete Buchung → 404', async () => {
    const { token, hash } = createPaymentToken();
    setup({ bookings: [makeBooking({ status: 'refunded', review_token_hash: hash })] });
    let r = res();
    await reviewHandler({ method: 'GET', headers: {}, query: { token } }, r);
    expect(r.statusCode).toBe(404);
    r = res();
    await reviewHandler({ method: 'POST', headers: {}, body: { token: 'x', rating: 5 } }, r);
    expect(r.statusCode).toBe(404);
  });
});

// ---------------------------------------------------------------------------
describe('Adresse der Kursleitung ist Pflicht (vollständige Quittung)', () => {
  it('Schritt 1 verlangt Strasse, PLZ (4-stellig) und Ort', async () => {
    const { validateTutorProfile } = await import('../src/lib/kursInABox.js');
    const base = { display_name: 'Anna Muster', bio: 'Seit zehn Jahren im Controlling tätig.', linkedin_url: 'https://www.linkedin.com/in/anna', legal_accepted: true };
    expect(Object.keys(validateTutorProfile(base)).sort()).toEqual(['address_line', 'city', 'postal_code']);
    expect(validateTutorProfile({ ...base, address_line: 'Kramgasse 1', postal_code: '301', city: 'Bern' }).postal_code).toBeTruthy();
    expect(validateTutorProfile({ ...base, address_line: 'Kramgasse 1', postal_code: '3011', city: 'Bern' })).toEqual({});
  });

  it('die Datenbank lässt ohne vollständige Adresse kein Veröffentlichen zu (auch ältere Profile)', async () => {
    const { readFileSync } = await import('node:fs');
    const sql = readFileSync('supabase/migrations/20261224120000_kurs_in_a_box_lifecycle.sql', 'utf8');
    const fn = sql.match(/CREATE OR REPLACE FUNCTION private\.protect_box_course_columns\(\)[\s\S]*?\$\$;/)[0];
    expect(fn).toContain("coalesce(btrim(tp.address_line), '') <> ''");
    expect(fn).toContain("coalesce(tp.postal_code, '') ~ '^[0-9]{4}$'");
    expect(fn).toContain("coalesce(btrim(tp.city), '') <> ''");
    expect(fn).toContain('IF NOT coalesce(v_address_ok, false) THEN');
    // Bisherige Regeln bleiben drin
    expect(fn).toContain('Bitte bestätige zuerst die Eigenverantwortung');
    expect(fn).toContain('Dieser Statuswechsel ist nicht erlaubt');
    expect(fn).toContain('Preis und Termin können nach der ersten Reservation nicht mehr geändert werden.');
    expect(sql).toMatch(/REVOKE EXECUTE ON FUNCTION private\.protect_box_course_columns\(\) FROM PUBLIC, anon, authenticated;/);
    const rollback = readFileSync('supabase/rollback/20261224120000_kurs_in_a_box_lifecycle_down.sql', 'utf8');
    expect(rollback).toContain('CREATE OR REPLACE FUNCTION private.protect_box_course_columns()');
    expect(rollback).not.toContain('v_address_ok');
  });
});
