/**
 * Kurs-in-a-Box: Buchungsfluss «Erst reservieren, dann zahlen» (Sprint 3A).
 *
 *  1. Reservieren (CHF 0): box_reserve_booking() legt atomar «reserved» oder
 *     «waitlist» an. Preise rechnet AUSSCHLIESSLICH der Server aus der
 *     Kurszeile; der persönliche Link (byos) gilt nur, wenn der mitgeschickte
 *     Code serverseitig zu box_courses.byos_ref_code passt.
 *  2. Mindestzahl erreicht UND Kursstart höchstens 30 Tage entfernt → Kurs
 *     «confirmed», jede Reservation erhält einen 48h-Bezahllink. TWINT kennt
 *     keine Vorautorisierung, darum wird erst jetzt bezahlt.
 *  3. Klick auf den Link → frische Stripe-Checkout-Session (CHF, card+twint).
 *     Eine Session darf max. 24h leben, darum entsteht sie erst beim Klick.
 *  4. Separate Charges & Transfers: Das Geld bleibt auf dem Plattformkonto
 *     (KEIN transfer_data). Die Auszahlung an die Kursleitung folgt in
 *     Sprint 3B — Rückerstattungen bei Absage gehen so jederzeit ohne
 *     Negativsaldo.
 *
 * Alle Funktionen bekommen ihre Abhängigkeiten als ctx
 * ({ supabase, stripe, resend, baseUrl, now }) und sind so ohne Netzwerk
 * testbar. Nur für den Server (Service-Rolle).
 */

import { createHash, randomBytes } from 'node:crypto';
import { resolveUserEmail } from './email-config.js';
import {
  buildCancellationEmail,
  buildPaymentConfirmationEmail,
  buildPaymentLinkEmail,
  buildReservationEmail,
  buildTutorReservationEmail,
  buildWaitlistEmail,
  sendBoxEmail,
} from './box-booking-emails.js';
import { formatBoxDateLong, normalizeBoxRef, normalizeBoxSlug } from '../../src/lib/boxCoursePublic.js';
import { buildBoxReceiptPdf, receiptNumber } from './box-documents.js';
import { BOX_WISH_GRACE_HOURS } from '../../src/lib/courseWish.js';

export const BOX_PRODUCT_TYPE = 'kurs_in_a_box';
export const BOX_PAYMENT_LINK_HOURS = 48;
export const BOX_CONFIRM_WINDOW_DAYS = 30;
/** Erinnerung mit Zugang: bis 48h vor Kursbeginn. */
export const BOX_REMINDER_WINDOW_HOURS = 48;

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const COURSE_COLUMNS = [
  'id', 'tutor_id', 'slug', 'title', 'location_mode', 'location_text', 'canton', 'start_at',
  'duration_minutes', 'confirm_deadline', 'min_participants', 'max_participants', 'tutor_price_chf',
  'buyer_service_fee_pct', 'display_price_chf', 'tutor_fee_pct', 'byos_fee_pct', 'byos_ref_code', 'status',
  'learning_outcomes', 'session_count', 'schedule_note',
].join(', ');

const BOOKING_COLUMNS = [
  'id', 'course_id', 'buyer_name', 'buyer_email', 'buyer_phone', 'company_name', 'status', 'source_ref',
  'applied_total_chf', 'tutor_payout_chf', 'platform_fee_chf', 'buyer_fee_chf',
  'stripe_checkout_session_id', 'stripe_payment_intent_id', 'stripe_transfer_id', 'stripe_refund_id',
  'payment_link_expires_at', 'paid_at', 'certificate_hash',
  'reminder_sent_at', 'followup_sent_at', 'disputed_at', 'created_at',
].join(', ');

const nowOf = (ctx) => (ctx.now ? ctx.now() : new Date());

// ---------------------------------------------------------------------------
// Preise (in Rappen gerechnet, damit keine Rundungsfehler entstehen)
// ---------------------------------------------------------------------------

const toCents = (value) => Math.round(Number(value) * 100);
const fromCents = (cents) => cents / 100;

/**
 * Serverseitige Preisberechnung. Beispiel Kurspreis CHF 200:
 *  - marketplace: Teilnehmende zahlen 214 (display_price_chf), Kursleitung erhält 184 (−8 %)
 *  - byos:        Teilnehmende zahlen 200 (0 % Servicegebühr), Kursleitung erhält 192 (−4 %)
 */
export function computeBoxBookingAmounts(course, sourceRef) {
  const tutorCents = toCents(course?.tutor_price_chf);
  if (course?.tutor_price_chf == null || !Number.isFinite(tutorCents) || tutorCents < 0) {
    throw new Error('box_price_missing');
  }

  if (sourceRef === 'byos') {
    const feePct = Number(course.byos_fee_pct ?? 4);
    const payoutCents = Math.round((tutorCents * (100 - feePct)) / 100);
    return {
      source_ref: 'byos',
      applied_total_chf: fromCents(tutorCents),
      tutor_payout_chf: fromCents(payoutCents),
      platform_fee_chf: fromCents(tutorCents - payoutCents),
      buyer_fee_chf: 0,
    };
  }

  const buyerPct = Number(course.buyer_service_fee_pct ?? 7);
  const totalCents = course.display_price_chf != null
    ? toCents(course.display_price_chf)
    : Math.round((tutorCents * (100 + buyerPct)) / 100 / 100) * 100;
  const feePct = Number(course.tutor_fee_pct ?? 8);
  const payoutCents = Math.round((tutorCents * (100 - feePct)) / 100);
  return {
    source_ref: 'marketplace',
    applied_total_chf: fromCents(totalCents),
    tutor_payout_chf: fromCents(payoutCents),
    platform_fee_chf: fromCents(totalCents - payoutCents),
    buyer_fee_chf: fromCents(totalCents - tutorCents),
  };
}

/** byos nur, wenn der Code exakt zum Kurs passt — sonst Marktplatz. */
export function resolveBoxSourceRef(course, ref) {
  const normalized = normalizeBoxRef(ref);
  const own = String(course?.byos_ref_code || '').toLowerCase();
  return normalized && own && normalized === own ? 'byos' : 'marketplace';
}

// ---------------------------------------------------------------------------
// Eingaben, Mindestzahl, Token
// ---------------------------------------------------------------------------

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function validateReservationInput(body = {}) {
  const name = String(body.name ?? '').trim().replace(/\s+/g, ' ');
  const email = String(body.email ?? '').trim().toLowerCase();
  const phone = String(body.phone ?? '').trim();
  const company = String(body.company ?? '').trim();
  const slug = normalizeBoxSlug(body.slug);

  if (!slug) return { error: 'Ungültiger Kurs.' };
  if (name.length < 2 || name.length > 120) return { error: 'Bitte gib deinen Vor- und Nachnamen ein.' };
  if (email.length > 254 || !EMAIL_RE.test(email)) return { error: 'Bitte gib eine gültige E-Mail-Adresse ein.' };
  if (phone.length > 40 || (phone && !/^[0-9+()\s./-]{6,40}$/.test(phone))) return { error: 'Bitte prüfe die Handynummer.' };
  if (company.length > 160) return { error: 'Der Firmenname ist zu lang.' };

  return { value: { slug, name, email, phone, company, ref: normalizeBoxRef(body.ref) } };
}

/** Mindestzahl erreicht UND Start höchstens 30 Tage entfernt (und noch nicht vorbei)? */
export function shouldConfirmBoxCourse(course, activeCount, now = new Date()) {
  if (course?.status !== 'gathering') return false;
  if (Number(activeCount) < Number(course.min_participants)) return false;
  const start = Date.parse(course.start_at);
  if (!Number.isFinite(start)) return false;
  const msUntilStart = start - now.getTime();
  return msUntilStart > 0 && msUntilStart <= BOX_CONFIRM_WINDOW_DAYS * DAY;
}

export function hashPaymentToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

export function createPaymentToken() {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashPaymentToken(token) };
}

export function isPaymentTokenFormat(token) {
  return typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token);
}

/** 48h ab jetzt, aber nie über den Kursbeginn hinaus. */
export function computePaymentLinkExpiry(course, now = new Date()) {
  const regular = now.getTime() + BOX_PAYMENT_LINK_HOURS * HOUR;
  const start = Date.parse(course?.start_at);
  return new Date(Number.isFinite(start) ? Math.min(regular, start) : regular);
}

export function createCertificateHash(bookingId, paymentIntentId) {
  return createHash('sha256')
    .update(`${bookingId}:${paymentIntentId}:${randomBytes(16).toString('hex')}`)
    .digest('hex');
}

export const buildBoxPayUrl = (baseUrl, token) => `${baseUrl}/api/box/pay?token=${encodeURIComponent(token)}`;
export const buildBoxCourseUrl = (baseUrl, slug, query = '') => `${baseUrl}/k/${slug}${query ? `?${query}` : ''}`;

// ---------------------------------------------------------------------------
// Laden
// ---------------------------------------------------------------------------

async function loadCourseBy(supabase, column, value) {
  const { data, error } = await supabase.from('box_courses').select(COURSE_COLUMNS).eq(column, value).maybeSingle();
  if (error) throw error;
  return data || null;
}

async function loadBooking(supabase, column, value) {
  const { data, error } = await supabase.from('box_bookings').select(BOOKING_COLUMNS).eq(column, value).maybeSingle();
  if (error) throw error;
  return data || null;
}

export async function loadTutorContact(supabase, tutorId) {
  const { data } = await supabase
    .from('tutor_profiles')
    .select('id, user_id, display_name, address_line, postal_code, city, stripe_connect_account_id, stripe_onboarding_complete')
    .eq('id', tutorId)
    .maybeSingle();
  if (!data) return null;
  const email = await resolveUserEmail(supabase, data.user_id);
  return { ...data, email };
}

// ---------------------------------------------------------------------------
// Bezahllinks
// ---------------------------------------------------------------------------

/**
 * Für alle (oder eine) «reserved»-Buchungen eines Kurses einen 48h-Link
 * erzeugen, Status auf «payment_sent» setzen und die Zahlungs-E-Mail senden.
 * Bedingtes Update (nur wenn noch «reserved») → nie doppelt.
 * @returns {Promise<Record<string,string>>} booking_id → Bezahllink
 */
export async function issueBoxPaymentLinks(ctx, course, { onlyBookingId, variant } = {}) {
  const { supabase, resend, baseUrl } = ctx;
  let query = supabase.from('box_bookings').select(BOOKING_COLUMNS).eq('course_id', course.id).eq('status', 'reserved');
  if (onlyBookingId) query = query.eq('id', onlyBookingId);
  const { data, error } = await query;
  if (error) throw error;

  const now = nowOf(ctx);
  const links = {};
  for (const booking of data || []) {
    const { token, hash } = createPaymentToken();
    const expiresAt = computePaymentLinkExpiry(course, now).toISOString();
    const { data: updated, error: updateError } = await supabase
      .from('box_bookings')
      .update({
        status: 'payment_sent',
        payment_token_hash: hash,
        payment_link_expires_at: expiresAt,
        payment_link_sent_at: now.toISOString(),
      })
      .eq('id', booking.id)
      .eq('status', 'reserved')
      .select('id');
    if (updateError) {
      console.error('[box-booking] Bezahllink speichern fehlgeschlagen', booking.id, updateError.message || updateError);
      continue;
    }
    if (!updated || updated.length === 0) continue;

    const payUrl = buildBoxPayUrl(baseUrl, token);
    links[booking.id] = payUrl;
    await sendBoxEmail(resend, 'box-payment-link', booking.buyer_email, buildPaymentLinkEmail({ booking, course, payUrl, expiresAt, variant }));
  }
  return links;
}

/** gathering → confirmed (bedingt). true, wenn DIESER Aufruf umgeschaltet hat. */
export async function markCourseConfirmed(supabase, courseId) {
  const { data, error } = await supabase
    .from('box_courses')
    .update({ status: 'confirmed' })
    .eq('id', courseId)
    .eq('status', 'gathering')
    .select('id');
  if (error) throw error;
  return Array.isArray(data) && data.length > 0;
}

/**
 * «Kurs wünschen»: Wurde der Kurs gerade erst über einen Wunsch übernommen,
 * bekommen die Vorab-Reservierten Bedenkzeit (BOX_WISH_GRACE_HOURS). So lange
 * wird der Kurs nicht automatisch bestätigt und es gehen keine Bezahllinks
 * raus. Fehlt die Tabelle (Migration noch nicht eingespielt) → keine Bedenkzeit.
 */
export async function isBoxWishGraceActive(supabase, courseId, now = new Date()) {
  try {
    const { data, error } = await supabase
      .from('box_course_requests')
      .select('fulfilled_at')
      .eq('fulfilled_course_id', courseId)
      .eq('status', 'fulfilled')
      .gt('fulfilled_at', new Date(now.getTime() - BOX_WISH_GRACE_HOURS * HOUR).toISOString());
    if (error) return false;
    return Array.isArray(data) && data.length > 0;
  } catch {
    return false;
  }
}

async function readCourseStatus(supabase, courseId) {
  const { data, error } = await supabase.from('box_courses').select('status').eq('id', courseId).maybeSingle();
  if (error) throw error;
  return data?.status || null;
}

// ---------------------------------------------------------------------------
// 1. Reservieren
// ---------------------------------------------------------------------------

const MESSAGES = {
  reserved: 'Dein Platz ist kostenlos reserviert. Die Bestätigung kommt per E-Mail. Bezahlt wird erst, wenn der Kurs sicher stattfindet.',
  waitlist: 'Der Kurs ist ausgebucht – du stehst kostenlos auf der Warteliste. Wir melden uns, sobald ein Platz frei wird.',
  payment_sent: 'Der Kurs findet statt! Sichere dir deinen Platz jetzt mit TWINT oder Karte. Den Bezahllink (48 Stunden gültig) haben wir dir auch per E-Mail geschickt.',
  duplicate: 'Mit dieser E-Mail-Adresse besteht für diesen Kurs bereits eine Reservation. Schau in dein E-Mail-Postfach.',
};

/**
 * Nach einer neuen Reservation: Kurs bei erreichter Mindestzahl bestätigen
 * (dann Links an alle), bei bereits bestätigtem Kurs Link nur für diese Buchung.
 */
async function confirmAndIssueLinks(ctx, course, booking, courseStatusAtInsert, now) {
  const { supabase } = ctx;
  let courseStatus = courseStatusAtInsert;
  let payUrl = null;
  let courseConfirmed = false;
  if (courseStatus === 'gathering'
    && shouldConfirmBoxCourse({ ...course, status: 'gathering' }, booking.active_count, now)
    && !(await isBoxWishGraceActive(supabase, course.id, now))) {
    const flipped = await markCourseConfirmed(supabase, course.id);
    if (flipped) {
      courseConfirmed = true;
      const links = await issueBoxPaymentLinks(ctx, { ...course, status: 'confirmed' });
      payUrl = links[booking.id] || null;
    }
    courseStatus = flipped ? 'confirmed' : await readCourseStatus(supabase, course.id);
  }
  // Kurs findet schon statt (oder wurde gerade parallel bestätigt): direkt Link.
  if (!payUrl && courseStatus === 'confirmed') {
    const links = await issueBoxPaymentLinks(ctx, { ...course, status: 'confirmed' }, { onlyBookingId: booking.id });
    payUrl = links[booking.id] || null;
  }
  return { payUrl, courseConfirmed };
}

/**
 * @returns {Promise<{ status: number, body: object }>}
 */
export async function reserveBoxBooking(ctx, rawBody) {
  const { supabase, resend, baseUrl } = ctx;
  const parsed = validateReservationInput(rawBody);
  if (parsed.error) return { status: 400, body: { error: parsed.error } };
  const input = parsed.value;

  const course = await loadCourseBy(supabase, 'slug', input.slug);
  if (!course || !['gathering', 'confirmed'].includes(course.status)) {
    return { status: 404, body: { error: 'Dieser Kurs ist nicht (mehr) buchbar.' } };
  }
  const now = nowOf(ctx);
  if (!(Date.parse(course.start_at) > now.getTime())) {
    return { status: 409, body: { error: 'Dieser Kurs hat bereits begonnen.' } };
  }

  const sourceRef = resolveBoxSourceRef(course, input.ref);
  const amounts = computeBoxBookingAmounts(course, sourceRef);

  const { data, error } = await supabase.rpc('box_reserve_booking', {
    p_course_id: course.id,
    p_buyer_name: input.name,
    p_buyer_email: input.email,
    p_buyer_phone: input.phone || null,
    p_company_name: input.company || null,
    p_source_ref: amounts.source_ref,
    p_applied_total_chf: amounts.applied_total_chf,
    p_tutor_payout_chf: amounts.tutor_payout_chf,
    p_platform_fee_chf: amounts.platform_fee_chf,
    p_buyer_fee_chf: amounts.buyer_fee_chf,
  });
  if (error) {
    if (error.code === '23505') return { status: 409, body: { error: MESSAGES.duplicate, code: 'already_reserved' } };
    if (String(error.message || '').includes('box_course_not_bookable')) {
      return { status: 409, body: { error: 'Dieser Kurs ist nicht (mehr) buchbar.' } };
    }
    throw error;
  }
  const row = Array.isArray(data) ? data[0] : data;
  if (!row?.out_booking_id) throw new Error('box_reserve_booking: leere Antwort');
  if (row.out_duplicate) {
    return { status: 409, body: { error: MESSAGES.duplicate, code: 'already_reserved', status: row.out_status } };
  }

  const booking = {
    id: row.out_booking_id,
    buyer_name: input.name,
    buyer_email: input.email,
    company_name: input.company || null,
    status: row.out_status,
    active_count: Number(row.out_active_count) || 0,
    ...amounts,
  };

  // Die Reservation steht bereits. Hakt danach das Versenden der Links, gilt
  // sie trotzdem; der tägliche Job (runBoxDailyJobs) holt fehlende Links nach.
  let payUrl = null;
  let courseConfirmed = false;
  if (booking.status === 'reserved') {
    try {
      ({ payUrl, courseConfirmed } = await confirmAndIssueLinks(ctx, course, booking, row.out_course_status || course.status, now));
    } catch (linkError) {
      console.error('[box-booking] Bestätigung/Bezahllinks fehlgeschlagen', course.id, linkError?.message || linkError);
    }
    if (payUrl) booking.status = 'payment_sent';
  }

  const courseUrl = buildBoxCourseUrl(baseUrl, course.slug);
  if (booking.status === 'waitlist') {
    await sendBoxEmail(resend, 'box-waitlist', booking.buyer_email, buildWaitlistEmail({ booking, course, courseUrl }));
  } else if (booking.status === 'reserved') {
    await sendBoxEmail(resend, 'box-reservation', booking.buyer_email, buildReservationEmail({ booking, course, courseUrl }));
  }
  // payment_sent: Die Zahlungs-E-Mail (mit Reservationsbestätigung) ging schon raus.

  const tutor = await loadTutorContact(supabase, course.tutor_id).catch(() => null);
  if (tutor?.email) {
    await sendBoxEmail(resend, 'box-tutor-reservation', tutor.email, buildTutorReservationEmail({
      booking, course, dashboardUrl: `${baseUrl}/dashboard`,
    }));
  }

  return {
    status: 201,
    body: {
      ok: true,
      status: booking.status,
      source_ref: booking.source_ref,
      amount_chf: booking.applied_total_chf,
      course_confirmed: courseConfirmed,
      pay_url: payUrl,
      message: MESSAGES[booking.status],
    },
  };
}

// ---------------------------------------------------------------------------
// 2. Bezahllink → frische Checkout-Session
// ---------------------------------------------------------------------------

/**
 * @returns {Promise<{ redirect?: string, page?: { status: number, title: string, text: string } }>}
 */
export async function startBoxCheckout(ctx, token) {
  const { supabase, stripe, baseUrl } = ctx;
  const invalid = {
    page: {
      status: 404,
      title: 'Bezahllink ungültig',
      text: 'Dieser Bezahllink ist ungültig oder unvollständig. Bitte öffne den Link direkt aus deiner E-Mail.',
    },
  };
  if (!isPaymentTokenFormat(token)) return invalid;

  const booking = await loadBooking(supabase, 'payment_token_hash', hashPaymentToken(token));
  if (!booking) return invalid;
  const course = await loadCourseBy(supabase, 'id', booking.course_id);
  if (!course) return invalid;
  const back = (state) => ({ redirect: buildBoxCourseUrl(baseUrl, course.slug, `zahlung=${state}`) });

  if (booking.status === 'paid') return back('bezahlt');
  if (course.status === 'cancelled' || ['cancelled', 'refunded'].includes(booking.status)) return back('abgesagt');
  if (booking.status === 'expired') return back('abgelaufen');
  if (booking.status !== 'payment_sent') return back('ungueltig');

  const now = nowOf(ctx);
  const expiresAt = Date.parse(booking.payment_link_expires_at);
  if (!Number.isFinite(expiresAt) || expiresAt <= now.getTime()) {
    await supabase.from('box_bookings').update({ status: 'expired' }).eq('id', booking.id).eq('status', 'payment_sent');
    return back('abgelaufen');
  }

  // Bereits offene Session (z. B. zweiter Klick) wiederverwenden → keine Doppelzahlung.
  if (booking.stripe_checkout_session_id) {
    try {
      const existing = await stripe.checkout.sessions.retrieve(booking.stripe_checkout_session_id);
      if (existing?.status === 'complete') return back('bezahlt');
      if (existing?.status === 'open' && existing.url && existing.expires_at * 1000 - now.getTime() > 10 * MINUTE) {
        return { redirect: existing.url };
      }
    } catch (error) {
      console.warn('[box-pay] alte Session nicht lesbar', error?.message || error);
    }
  }

  // Stripe: expires_at zwischen 30 Min. und 24 Std. nach Erstellung.
  const sessionExpiresMs = Math.min(Math.max(expiresAt, now.getTime() + 31 * MINUTE), now.getTime() + 23 * HOUR + 59 * MINUTE);
  const metadata = {
    product_type: BOX_PRODUCT_TYPE,
    box_booking_id: booking.id,
    box_course_id: course.id,
    source_ref: booking.source_ref,
  };
  const description = `${course.title} – ${formatBoxDateLong(course.start_at)}`;

  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    currency: 'chf',
    payment_method_types: ['card', 'twint'],
    customer_email: booking.buyer_email,
    client_reference_id: booking.id,
    locale: 'de',
    line_items: [{
      quantity: 1,
      price_data: {
        currency: 'chf',
        unit_amount: toCents(booking.applied_total_chf),
        product_data: { name: course.title, description },
      },
    }],
    metadata,
    // Separate Charges & Transfers: KEIN transfer_data — Geld bleibt auf der Plattform.
    payment_intent_data: { metadata, description, transfer_group: `box_course_${course.id}` },
    expires_at: Math.floor(sessionExpiresMs / 1000),
    success_url: buildBoxCourseUrl(baseUrl, course.slug, 'zahlung=erfolgreich'),
    cancel_url: buildBoxCourseUrl(baseUrl, course.slug, 'zahlung=abgebrochen'),
  });

  await supabase.from('box_bookings').update({ stripe_checkout_session_id: session.id }).eq('id', booking.id);
  return { redirect: session.url };
}

// ---------------------------------------------------------------------------
// 3. Webhook (eigenes Secret, getrennt vom Verzeichnis-Webhook)
// ---------------------------------------------------------------------------

async function refundPayment(stripe, paymentIntentId, idempotencyKey, metadata) {
  return stripe.refunds.create(
    { payment_intent: paymentIntentId, reason: 'requested_by_customer', metadata },
    { idempotencyKey },
  );
}

const paymentIntentIdOf = (session) => (typeof session?.payment_intent === 'string'
  ? session.payment_intent
  : session?.payment_intent?.id || null);

/**
 * Zahlung verbuchen — idempotent: wiederholte Events ändern nichts und
 * senden keine zweite E-Mail.
 */
export async function processBoxPaidSession(ctx, session) {
  const { supabase, stripe, resend, baseUrl } = ctx;
  const bookingId = session?.metadata?.box_booking_id;
  const paymentIntentId = paymentIntentIdOf(session);
  if (!bookingId || !paymentIntentId) return { status: 200, body: { received: true, ignored: 'missing_metadata' } };

  const booking = await loadBooking(supabase, 'id', bookingId);
  if (!booking) {
    console.error('[box-webhook] Buchung nicht gefunden', bookingId);
    return { status: 200, body: { received: true, ignored: 'unknown_booking' } };
  }
  const course = await loadCourseBy(supabase, 'id', booking.course_id);
  const now = nowOf(ctx);

  if (booking.status === 'paid') {
    if (booking.stripe_payment_intent_id === paymentIntentId) {
      return { status: 200, body: { received: true, duplicate: true } };
    }
    // Zweite Zahlung für denselben Platz → sofort zurück.
    await refundPayment(stripe, paymentIntentId, `box-double-payment-${paymentIntentId}`, { box_booking_id: booking.id, reason: 'double_payment' });
    console.warn('[box-webhook] Doppelzahlung erstattet', booking.id, paymentIntentId);
    return { status: 200, body: { received: true, refunded: 'double_payment' } };
  }

  if (['cancelled', 'refunded'].includes(booking.status) || course?.status === 'cancelled') {
    // Zahlung kam nach der Absage an → vollständig zurück aufs Zahlungsmittel.
    const refund = await refundPayment(stripe, paymentIntentId, `box-late-payment-${paymentIntentId}`, { box_booking_id: booking.id, reason: 'course_cancelled' });
    if (booking.status !== 'refunded') {
      await supabase.from('box_bookings').update({
        status: 'refunded',
        stripe_payment_intent_id: paymentIntentId,
        stripe_refund_id: refund?.id || null,
        refunded_at: now.toISOString(),
      }).eq('id', booking.id).neq('status', 'refunded');
      if (course) {
        await sendBoxEmail(resend, 'box-late-payment-refund', booking.buyer_email, buildCancellationEmail({
          booking, course, refunded: true, searchUrl: `${baseUrl}/search`,
        }));
      }
    }
    return { status: 200, body: { received: true, refunded: 'course_cancelled' } };
  }

  const { data: updated, error } = await supabase
    .from('box_bookings')
    .update({
      status: 'paid',
      stripe_payment_intent_id: paymentIntentId,
      stripe_checkout_session_id: session.id,
      paid_at: now.toISOString(),
      certificate_hash: createCertificateHash(booking.id, paymentIntentId),
    })
    .eq('id', booking.id)
    .in('status', ['reserved', 'payment_sent', 'expired'])
    .select('id');
  if (error) {
    if (error.code === '23505') return { status: 200, body: { received: true, duplicate: true } };
    throw error;
  }
  if (!updated || updated.length === 0) {
    // Paralleles Event war schneller.
    return { status: 200, body: { received: true, duplicate: true } };
  }

  if (session.amount_total != null && session.amount_total !== toCents(booking.applied_total_chf)) {
    console.warn('[box-webhook] Betrag weicht ab', { bookingId: booking.id, expected: toCents(booking.applied_total_chf), got: session.amount_total });
  }

  if (course) {
    const paidBooking = { ...booking, status: 'paid', paid_at: now.toISOString() };
    const tutor = await loadTutorContact(supabase, course.tutor_id).catch(() => null);
    let attachments = [];
    try {
      const pdf = await buildBoxReceiptPdf({ booking: paidBooking, course, tutor });
      attachments = [{ filename: `Quittung-KursNavi-${receiptNumber(paidBooking)}.pdf`, content: pdf }];
    } catch (pdfError) {
      console.error('[box-webhook] Quittung konnte nicht erstellt werden', booking.id, pdfError?.message || pdfError);
    }
    // Zahlung kurz vor Kursbeginn: Zugang gleich mitschicken (die Erinnerung
    // des täglichen Jobs käme sonst womöglich zu spät).
    let access = null;
    const msUntilStart = Date.parse(course.start_at) - now.getTime();
    if (msUntilStart > 0 && msUntilStart <= BOX_REMINDER_WINDOW_HOURS * HOUR) {
      access = await loadBoxCourseAccess(supabase, course.id).catch(() => null);
    }
    const sent = await sendBoxEmail(resend, 'box-payment-confirmation', booking.buyer_email, {
      ...buildPaymentConfirmationEmail({
        booking: paidBooking, course, courseUrl: buildBoxCourseUrl(baseUrl, course.slug), access, receiptAttached: attachments.length > 0,
      }),
      attachments,
    });
    if (sent && access) {
      await supabase.from('box_bookings').update({ reminder_sent_at: now.toISOString() }).eq('id', booking.id).is('reminder_sent_at', null);
    }
  }
  return { status: 200, body: { received: true, paid: true } };
}

export function isBoxConnectComplete(account) {
  return Boolean(account?.details_submitted && account?.payouts_enabled);
}

export async function processBoxWebhookEvent(ctx, event) {
  const type = event?.type;
  const object = event?.data?.object;

  if (type === 'checkout.session.completed' || type === 'checkout.session.async_payment_succeeded') {
    if (object?.metadata?.product_type !== BOX_PRODUCT_TYPE) {
      return { status: 200, body: { received: true, ignored: 'not_kurs_in_a_box' } };
    }
    // TWINT/asynchron: «completed» kann noch «unpaid» sein → auf async_payment_succeeded warten.
    if (type === 'checkout.session.completed' && object.payment_status !== 'paid') {
      return { status: 200, body: { received: true, pending: true } };
    }
    return processBoxPaidSession(ctx, object);
  }

  if (type === 'checkout.session.async_payment_failed' && object?.metadata?.product_type === BOX_PRODUCT_TYPE) {
    console.warn('[box-webhook] Zahlung fehlgeschlagen', object.metadata.box_booking_id);
    return { status: 200, body: { received: true, failed: true } };
  }

  // Streitfall (Chargeback): Auszahlung für den Kurs zurückhalten.
  if ((type === 'charge.dispute.created' || type === 'charge.dispute.closed') && object?.payment_intent) {
    const paymentIntentId = typeof object.payment_intent === 'string' ? object.payment_intent : object.payment_intent.id;
    const open = type === 'charge.dispute.created' || object.status !== 'won';
    const { error } = await ctx.supabase
      .from('box_bookings')
      .update({ disputed_at: open ? nowOf(ctx).toISOString() : null })
      .eq('stripe_payment_intent_id', paymentIntentId);
    if (error) throw error;
    return { status: 200, body: { received: true, dispute: open ? 'open' : 'resolved' } };
  }

  if (type === 'account.updated' && object?.id) {
    const { error } = await ctx.supabase
      .from('tutor_profiles')
      .update({ stripe_onboarding_complete: isBoxConnectComplete(object) })
      .eq('stripe_connect_account_id', object.id);
    if (error) throw error;
    return { status: 200, body: { received: true, account: true } };
  }

  return { status: 200, body: { received: true, ignored: type || 'unknown' } };
}

// ---------------------------------------------------------------------------
// 4. Kursleitung: Absage mit Rückerstattung, Stripe Connect
// ---------------------------------------------------------------------------

/**
 * Kurs absagen: Status «cancelled», jede bezahlte Buchung wird über Stripe
 * aufs ursprüngliche Zahlungsmittel erstattet (kein Guthaben), alle anderen
 * aktiven Buchungen werden storniert, alle erhalten eine Absage-Mail.
 * Mehrfach aufrufbar: Ein zweiter Aufruf holt fehlgeschlagene Erstattungen nach.
 */
export async function cancelBoxCourse(ctx, course, { reason } = {}) {
  const { supabase, stripe, resend, baseUrl } = ctx;
  if (!['gathering', 'confirmed', 'cancelled'].includes(course.status)) {
    return { status: 409, body: { error: 'Dieser Kurs kann nicht mehr abgesagt werden.' } };
  }

  const { data: bookings, error } = await supabase
    .from('box_bookings')
    .select(BOOKING_COLUMNS)
    .eq('course_id', course.id)
    .in('status', ['reserved', 'payment_sent', 'paid', 'waitlist', 'expired']);
  if (error) throw error;

  if ((bookings || []).some((b) => b.status === 'paid' && b.stripe_transfer_id)) {
    return { status: 409, body: { error: 'Für diesen Kurs wurde bereits ausbezahlt. Bitte melde dich beim KursNavi-Support.' } };
  }

  if (course.status !== 'cancelled') {
    const { error: courseError } = await supabase.from('box_courses').update({ status: 'cancelled' }).eq('id', course.id);
    if (courseError) throw courseError;
  }

  const now = nowOf(ctx).toISOString();
  const searchUrl = `${baseUrl}/search`;
  const result = { refunded: 0, cancelled: 0, failed: [] };

  for (const booking of bookings || []) {
    if (booking.status === 'paid') {
      if (!booking.stripe_payment_intent_id) {
        result.failed.push({ id: booking.id, name: booking.buyer_name, reason: 'Zahlung ohne Stripe-Referenz' });
        continue;
      }
      try {
        const refund = await refundPayment(stripe, booking.stripe_payment_intent_id, `box-cancel-refund-${booking.id}`, {
          box_booking_id: booking.id, box_course_id: course.id, reason: 'course_cancelled',
        });
        const { error: updateError } = await supabase.from('box_bookings').update({
          status: 'refunded', stripe_refund_id: refund?.id || null, refunded_at: now,
        }).eq('id', booking.id).eq('status', 'paid');
        if (updateError) throw updateError;
        result.refunded += 1;
        await sendBoxEmail(resend, 'box-cancel-refund', booking.buyer_email, buildCancellationEmail({ booking, course, refunded: true, searchUrl, reason }));
      } catch (refundError) {
        console.error('[box-cancel] Rückerstattung fehlgeschlagen', booking.id, refundError?.message || refundError);
        result.failed.push({ id: booking.id, name: booking.buyer_name, reason: 'Rückerstattung fehlgeschlagen' });
      }
      continue;
    }

    const { error: updateError } = await supabase.from('box_bookings')
      .update({ status: 'cancelled', cancelled_at: now })
      .eq('id', booking.id)
      .eq('status', booking.status);
    if (updateError) {
      result.failed.push({ id: booking.id, name: booking.buyer_name, reason: 'Stornierung fehlgeschlagen' });
      continue;
    }
    result.cancelled += 1;
    await sendBoxEmail(resend, 'box-cancel', booking.buyer_email, buildCancellationEmail({ booking, course, refunded: false, searchUrl, reason }));
  }

  return { status: result.failed.length ? 207 : 200, body: { ok: result.failed.length === 0, ...result } };
}

/** Stripe-Express-Konto anlegen (falls nötig) und Onboarding-Link liefern. */
export async function startBoxConnectOnboarding(ctx, { tutor, email }) {
  const { supabase, stripe, baseUrl } = ctx;
  let accountId = tutor.stripe_connect_account_id || null;
  if (accountId) {
    try {
      await stripe.accounts.retrieve(accountId);
    } catch (error) {
      console.warn('[box-connect] bestehendes Konto ungültig, lege neu an', error?.message || error);
      accountId = null;
    }
  }
  if (!accountId) {
    const account = await stripe.accounts.create({
      type: 'express',
      country: 'CH',
      email: email || undefined,
      business_type: 'individual',
      capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
      metadata: { tutor_profile_id: tutor.id, product_type: BOX_PRODUCT_TYPE },
    });
    accountId = account.id;
    const { error } = await supabase.from('tutor_profiles')
      .update({ stripe_connect_account_id: accountId, stripe_onboarding_complete: false })
      .eq('id', tutor.id);
    if (error) throw error;
  }
  const link = await stripe.accountLinks.create({
    account: accountId,
    refresh_url: `${baseUrl}/dashboard?box_connect=refresh`,
    return_url: `${baseUrl}/dashboard?box_connect=done`,
    type: 'account_onboarding',
  });
  return { url: link.url, accountId };
}

/** Status bei Stripe nachfragen und speichern. */
export async function refreshBoxConnectStatus(ctx, { tutor }) {
  if (!tutor.stripe_connect_account_id) return { connected: false, onboardingComplete: false };
  const account = await ctx.stripe.accounts.retrieve(tutor.stripe_connect_account_id);
  const complete = isBoxConnectComplete(account);
  if (complete !== Boolean(tutor.stripe_onboarding_complete)) {
    const { error } = await ctx.supabase.from('tutor_profiles').update({ stripe_onboarding_complete: complete }).eq('id', tutor.id);
    if (error) throw error;
  }
  return { connected: true, onboardingComplete: complete };
}

/** Zugang zum Kurs (Meeting-Link bzw. Ort) — nur für bezahlte Personen verwenden. */
export async function loadBoxCourseAccess(supabase, courseId) {
  const { data, error } = await supabase
    .from('box_courses')
    .select('meeting_link_hidden, location_text')
    .eq('id', courseId)
    .maybeSingle();
  if (error) throw error;
  return { meetingLink: data?.meeting_link_hidden || null, locationText: data?.location_text || null };
}

export {
  BOOKING_COLUMNS as BOX_SERVER_BOOKING_COLUMNS,
  COURSE_COLUMNS as BOX_SERVER_COURSE_COLUMNS,
  loadBooking as loadBoxBookingBy,
  loadCourseBy as loadBoxCourseBy,
  nowOf as boxNowOf,
  refundPayment as refundBoxPayment,
};
