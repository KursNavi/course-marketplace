/**
 * Kurs-in-a-Box: täglicher Automatik-Kreislauf (Sprint 3B).
 *
 * Reihenfolge (jeder Schritt einzeln abgesichert, ein Fehler stoppt die
 * anderen nicht; alles idempotent — ein zweiter Lauf am selben Tag ändert
 * nichts und versendet nichts doppelt):
 *
 *  1. expireAndPromote   abgelaufene 48h-Links → «expired»; freie Plätze an
 *                        die Warteliste (in der Reihenfolge der Anmeldung)
 *  2. confirmReady       Mindestzahl erreicht + ≤ 30 Tage vor Start → bestätigen,
 *                        Bezahllinks; fehlende Links in bestätigten Kursen nachholen
 *  3. cancelMissed       Stichtag (confirm_deadline) vorbei, Mindestzahl verpasst
 *                        → Kurs absagen, Mails an alle (CHF 0 Kosten)
 *  4. reminders          bezahlte Personen, Kurs startet in ≤ 48h → Erinnerung
 *                        mit Meeting-Link bzw. Adresse (einmal)
 *  5. payouts            Kursstart ≥ 48h vorbei → EIN Stripe-Connect-Transfer
 *                        (Summe tutor_payout_chf aller bezahlten Buchungen),
 *                        danach Kurs «completed». Ohne verbundenes Konto bzw.
 *                        bei Streitfall: Status markieren, Kursleitung + Admin
 *                        informieren, nichts abstürzen lassen.
 *  6. followups          Kursstart ≥ 48h vorbei → an bezahlte Personen (ohne
 *                        Streitfall) Bewertungslink + Teilnahmebestätigung (einmal)
 *
 * Schritt 6 hängt bewusst NICHT an der Auszahlung: Teilnehmende erhalten ihre
 * Bestätigung auch dann, wenn die Kursleitung ihr Stripe-Konto noch nicht
 * verbunden hat.
 */

import { getEmailConfig } from './email-config.js';
import {
  BOX_CONFIRM_WINDOW_DAYS,
  BOX_REMINDER_WINDOW_HOURS,
  BOX_SERVER_BOOKING_COLUMNS as BOOKING_COLUMNS,
  BOX_SERVER_COURSE_COLUMNS as COURSE_COLUMNS,
  boxNowOf,
  buildBoxCourseUrl,
  cancelBoxCourse,
  createPaymentToken,
  hashPaymentToken,
  isBoxConnectComplete,
  isBoxWishGraceActive,
  issueBoxPaymentLinks,
  loadBoxCourseAccess,
  loadTutorContact,
  markCourseConfirmed,
  shouldConfirmBoxCourse,
} from './box-booking.js';
import {
  buildAdminPayoutAlertEmail,
  buildFollowupEmail,
  buildReminderEmail,
  buildTutorConnectReminderEmail,
  buildTutorMinNotReachedEmail,
  buildTutorPayoutEmail,
  buildWaitlistPromotedEmail,
  sendBoxEmail,
} from './box-booking-emails.js';
import { BOX_MAX_SESSIONS, boxCourseEndEstimate, boxSessionCount } from '../../src/lib/boxCoursePublic.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** Auszahlung und Nachfass-Mail: 2 Tage nach Kursstart. */
export const BOX_PAYOUT_DELAY_HOURS = 48;
/** Nachfass-Mails nur für Kurse der letzten 30 Tage (begrenzt den Suchbereich). */
const FOLLOWUP_LOOKBACK_DAYS = 30;
/** Erinnerung an die Kursleitung «Konto verbinden» höchstens alle 3 Tage. */
const CONNECT_REMINDER_EVERY_DAYS = 3;

const SEAT_STATUSES = ['reserved', 'payment_sent', 'paid'];
const cents = (v) => Math.round(Number(v || 0) * 100);

async function countSeats(supabase, courseId) {
  const { count, error } = await supabase
    .from('box_bookings')
    .select('id', { count: 'exact', head: true })
    .eq('course_id', courseId)
    .in('status', SEAT_STATUSES);
  if (error) throw error;
  return count || 0;
}

async function loadCourses(supabase, filter) {
  const { data, error } = await filter(supabase.from('box_courses').select(COURSE_COLUMNS));
  if (error) throw error;
  return data || [];
}

async function paidBookings(supabase, courseId) {
  const { data, error } = await supabase
    .from('box_bookings')
    .select(BOOKING_COLUMNS)
    .eq('course_id', courseId)
    .eq('status', 'paid');
  if (error) throw error;
  return data || [];
}

// ---------------------------------------------------------------------------
// 1. Abgelaufene Links + Warteliste
// ---------------------------------------------------------------------------

/**
 * Freie Plätze eines Kurses an die Warteliste vergeben (älteste zuerst).
 * Bestätigter Kurs → sofort 48h-Link; Kurs sammelt noch → Reservation.
 */
export async function promoteBoxWaitlist(ctx, course) {
  const { supabase, resend, baseUrl } = ctx;
  const now = boxNowOf(ctx);
  if (!['gathering', 'confirmed'].includes(course.status)) return 0;
  if (!(Date.parse(course.start_at) > now.getTime())) return 0;

  const free = Number(course.max_participants) - await countSeats(supabase, course.id);
  if (free <= 0) return 0;

  const { data: waiting, error } = await supabase
    .from('box_bookings')
    .select(BOOKING_COLUMNS)
    .eq('course_id', course.id)
    .eq('status', 'waitlist')
    .order('created_at', { ascending: true })
    .limit(free);
  if (error) throw error;

  let promoted = 0;
  for (const booking of (waiting || []).slice(0, free)) {
    const { data: moved, error: moveError } = await supabase
      .from('box_bookings')
      .update({ status: 'reserved' })
      .eq('id', booking.id)
      .eq('status', 'waitlist')
      .select('id');
    if (moveError) throw moveError;
    if (!moved?.length) continue;
    promoted += 1;
    if (course.status === 'confirmed') {
      await issueBoxPaymentLinks(ctx, course, { onlyBookingId: booking.id, variant: 'waitlist' });
    } else {
      await sendBoxEmail(resend, 'box-waitlist-promoted', booking.buyer_email, buildWaitlistPromotedEmail({
        booking, course, courseUrl: buildBoxCourseUrl(baseUrl, course.slug),
      }));
    }
  }
  return promoted;
}

export async function expireAndPromote(ctx) {
  const { supabase } = ctx;
  const now = boxNowOf(ctx).toISOString();
  const { data: expired, error } = await supabase
    .from('box_bookings')
    .update({ status: 'expired' })
    .eq('status', 'payment_sent')
    .lt('payment_link_expires_at', now)
    .select('id');
  if (error) throw error;

  // Alle Kurse mit Warteliste prüfen (nicht nur die mit gerade abgelaufenen
  // Links) — so holt der Job auch verpasste Fälle nach.
  const { data: waiting, error: waitError } = await supabase
    .from('box_bookings')
    .select('course_id')
    .eq('status', 'waitlist');
  if (waitError) throw waitError;

  let promoted = 0;
  for (const courseId of [...new Set((waiting || []).map((b) => b.course_id))]) {
    const [course] = await loadCourses(supabase, (q) => q.eq('id', courseId));
    if (course) promoted += await promoteBoxWaitlist(ctx, course);
  }
  return { expired: expired?.length || 0, promoted };
}

// ---------------------------------------------------------------------------
// 2. Mindestzahl erreicht → bestätigen
// ---------------------------------------------------------------------------

export async function confirmReady(ctx) {
  const { supabase } = ctx;
  const now = boxNowOf(ctx);
  const windowEnd = new Date(now.getTime() + BOX_CONFIRM_WINDOW_DAYS * DAY).toISOString();
  let confirmed = 0;
  let linksSent = 0;

  const gathering = await loadCourses(supabase, (q) => q
    .eq('status', 'gathering')
    .gt('start_at', now.toISOString())
    .lte('start_at', windowEnd));
  for (const course of gathering) {
    if (!shouldConfirmBoxCourse(course, await countSeats(supabase, course.id), now)) continue;
    // «Kurs wünschen»: Bedenkzeit für Vorab-Reservierte → noch nicht bestätigen.
    if (await isBoxWishGraceActive(supabase, course.id, now)) continue;
    if (!(await markCourseConfirmed(supabase, course.id))) continue;
    confirmed += 1;
    linksSent += Object.keys(await issueBoxPaymentLinks(ctx, { ...course, status: 'confirmed' })).length;
  }

  // Nachholen: «reserved» in bereits bestätigten Kursen ohne Link.
  const confirmedCourses = await loadCourses(supabase, (q) => q.eq('status', 'confirmed').gt('start_at', now.toISOString()));
  for (const course of confirmedCourses) {
    linksSent += Object.keys(await issueBoxPaymentLinks(ctx, course)).length;
  }
  return { confirmed, linksSent };
}

// ---------------------------------------------------------------------------
// 3. Stichtag verpasst → absagen
// ---------------------------------------------------------------------------

export async function cancelMissedDeadlines(ctx) {
  const { supabase, resend, baseUrl } = ctx;
  const now = boxNowOf(ctx);
  const courses = await loadCourses(supabase, (q) => q.eq('status', 'gathering').lt('confirm_deadline', now.toISOString()));
  let cancelled = 0;
  for (const course of courses) {
    const seats = await countSeats(supabase, course.id);
    if (seats >= Number(course.min_participants)) continue;
    const result = await cancelBoxCourse(ctx, course, { reason: 'min_not_reached' });
    if (result.status >= 400) continue;
    cancelled += 1;
    const tutor = await loadTutorContact(supabase, course.tutor_id).catch(() => null);
    if (tutor?.email) {
      await sendBoxEmail(resend, 'box-tutor-min-not-reached', tutor.email, buildTutorMinNotReachedEmail({
        course, reservedCount: seats, dashboardUrl: `${baseUrl}/dashboard`,
      }));
    }
  }
  return { cancelled };
}

// ---------------------------------------------------------------------------
// 4. Erinnerung mit Zugang
// ---------------------------------------------------------------------------

/**
 * Erst «beanspruchen» (reminder_sent_at setzen, nur wenn noch leer), dann
 * senden; klappt der Versand nicht, wird die Markierung zurückgenommen und
 * der nächste Lauf versucht es erneut. So nie doppelt, nie verloren.
 */
async function claimAndSend(supabase, bookingId, column, nowIso, send) {
  const { data: claimed, error } = await supabase
    .from('box_bookings')
    .update({ [column]: nowIso })
    .eq('id', bookingId)
    .is(column, null)
    .select('id');
  if (error) throw error;
  if (!claimed?.length) return false;
  const ok = await send();
  if (!ok) await supabase.from('box_bookings').update({ [column]: null }).eq('id', bookingId);
  return ok;
}

export async function sendReminders(ctx) {
  const { supabase, resend, baseUrl } = ctx;
  const now = boxNowOf(ctx);
  const windowEnd = new Date(now.getTime() + BOX_REMINDER_WINDOW_HOURS * HOUR).toISOString();
  const courses = await loadCourses(supabase, (q) => q
    .eq('status', 'confirmed')
    .gt('start_at', now.toISOString())
    .lte('start_at', windowEnd));
  let sent = 0;
  for (const course of courses) {
    const bookings = (await paidBookings(supabase, course.id)).filter((b) => !b.reminder_sent_at);
    if (bookings.length === 0) continue;
    const access = await loadBoxCourseAccess(supabase, course.id);
    for (const booking of bookings) {
      const ok = await claimAndSend(supabase, booking.id, 'reminder_sent_at', now.toISOString(), () => sendBoxEmail(
        resend, 'box-reminder', booking.buyer_email,
        buildReminderEmail({ booking, course, access, courseUrl: buildBoxCourseUrl(baseUrl, course.slug) }),
      ));
      if (ok) sent += 1;
    }
  }
  return { sent };
}

// ---------------------------------------------------------------------------
// 5. Auszahlung per Stripe Connect
// ---------------------------------------------------------------------------

async function updateCourse(supabase, courseId, values) {
  const { error } = await supabase.from('box_courses').update(values).eq('id', courseId);
  if (error) throw error;
}

async function alertAdmin(ctx, course, tutor, totalChf, reason, note) {
  await sendBoxEmail(ctx.resend, 'box-admin-payout-alert', getEmailConfig().adminEmail, buildAdminPayoutAlertEmail({
    course, tutorName: tutor?.display_name, totalChf, reason, note, adminUrl: `${ctx.baseUrl}/admin`,
  }));
}

/** Gibt es für den Kurs schon einen Transfer? (Schutz gegen Doppelzahlung) */
async function findExistingTransfer(stripe, course, destination) {
  const list = await stripe.transfers.list({ transfer_group: `box_course_${course.id}`, limit: 10 });
  return (list?.data || []).find((t) => t.destination === destination && !t.reversed) || null;
}

export async function payoutCourse(ctx, course) {
  const { supabase, stripe, resend, baseUrl } = ctx;
  const now = boxNowOf(ctx);
  const nowIso = now.toISOString();
  const bookings = await paidBookings(supabase, course.id);
  const totalCents = bookings.reduce((sum, b) => sum + cents(b.tutor_payout_chf), 0);
  const totalChf = totalCents / 100;

  if (bookings.some((b) => b.disputed_at)) {
    if (course.payout_status !== 'blocked_dispute') {
      await updateCourse(supabase, course.id, { payout_status: 'blocked_dispute', payout_note: 'Offener Streitfall', payout_attempted_at: nowIso });
      await alertAdmin(ctx, course, await loadTutorContact(supabase, course.tutor_id).catch(() => null), totalChf, 'blocked_dispute');
    }
    return 'blocked_dispute';
  }

  if (totalCents === 0) {
    await updateCourse(supabase, course.id, { status: 'completed', payout_status: 'not_needed', payout_total_chf: 0, payout_attempted_at: nowIso });
    return 'not_needed';
  }

  const tutor = await loadTutorContact(supabase, course.tutor_id);
  let connected = Boolean(tutor?.stripe_connect_account_id && tutor.stripe_onboarding_complete);
  if (tutor?.stripe_connect_account_id && !connected) {
    // Vielleicht inzwischen fertig eingerichtet (ohne account.updated-Webhook).
    const account = await stripe.accounts.retrieve(tutor.stripe_connect_account_id).catch(() => null);
    connected = isBoxConnectComplete(account);
    if (connected) await supabase.from('tutor_profiles').update({ stripe_onboarding_complete: true }).eq('id', tutor.id);
  }

  if (!connected) {
    const last = Date.parse(course.payout_reminder_sent_at || '');
    const due = !Number.isFinite(last) || now.getTime() - last >= CONNECT_REMINDER_EVERY_DAYS * DAY;
    await updateCourse(supabase, course.id, {
      payout_status: 'blocked_no_connect',
      payout_note: 'Kein fertig eingerichtetes Stripe-Auszahlungskonto',
      payout_total_chf: totalChf,
      payout_attempted_at: nowIso,
      ...(due ? { payout_reminder_sent_at: nowIso } : {}),
    });
    if (due) {
      if (tutor?.email) {
        await sendBoxEmail(resend, 'box-tutor-connect-reminder', tutor.email, buildTutorConnectReminderEmail({
          course, totalChf, dashboardUrl: `${baseUrl}/dashboard`,
        }));
      }
      if (course.payout_status !== 'blocked_no_connect') await alertAdmin(ctx, course, tutor, totalChf, 'blocked_no_connect');
    }
    return 'blocked_no_connect';
  }

  let transfer;
  try {
    transfer = await findExistingTransfer(stripe, course, tutor.stripe_connect_account_id)
      || await stripe.transfers.create({
        amount: totalCents,
        currency: 'chf',
        destination: tutor.stripe_connect_account_id,
        transfer_group: `box_course_${course.id}`,
        description: `Kurs-in-a-Box: ${course.title}`,
        metadata: { product_type: 'kurs_in_a_box', box_course_id: course.id, bookings: String(bookings.length) },
      }, { idempotencyKey: `box-payout-${course.id}-${totalCents}` });
  } catch (error) {
    const note = String(error?.message || error).slice(0, 500);
    console.error('[box-payout] Transfer fehlgeschlagen', course.id, note);
    await updateCourse(supabase, course.id, { payout_status: 'failed', payout_note: note, payout_total_chf: totalChf, payout_attempted_at: nowIso });
    if (course.payout_status !== 'failed') await alertAdmin(ctx, course, tutor, totalChf, 'failed', note);
    return 'failed';
  }

  await updateCourse(supabase, course.id, {
    status: 'completed',
    payout_status: 'released',
    payout_note: null,
    payout_total_chf: totalChf,
    stripe_transfer_id: transfer.id,
    payout_released_at: nowIso,
    payout_attempted_at: nowIso,
  });
  const { error: bookingError } = await supabase
    .from('box_bookings')
    .update({ stripe_transfer_id: transfer.id, payout_released_at: nowIso })
    .eq('course_id', course.id)
    .eq('status', 'paid');
  if (bookingError) throw bookingError;

  if (tutor?.email) {
    await sendBoxEmail(resend, 'box-tutor-payout', tutor.email, buildTutorPayoutEmail({
      course, totalChf, paidCount: bookings.length, dashboardUrl: `${baseUrl}/dashboard`,
    }));
  }
  return 'released';
}

export async function releasePayouts(ctx) {
  const { supabase } = ctx;
  const cutoff = new Date(boxNowOf(ctx).getTime() - BOX_PAYOUT_DELAY_HOURS * HOUR).toISOString();
  const courses = await loadCourses(supabase, (q) => q.eq('status', 'confirmed').lte('start_at', cutoff));
  const result = { released: 0, not_needed: 0, blocked_no_connect: 0, blocked_dispute: 0, failed: 0 };
  for (const course of courses) {
    const { data: payout } = await supabase
      .from('box_courses')
      .select('payout_status, payout_reminder_sent_at')
      .eq('id', course.id)
      .maybeSingle();
    try {
      const outcome = await payoutCourse(ctx, { ...course, ...(payout || {}) });
      result[outcome] += 1;
    } catch (error) {
      console.error('[box-payout]', course.id, error?.message || error);
      result.failed += 1;
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// 6. Nachfass-Mail: Bewertung + Teilnahmebestätigung
// ---------------------------------------------------------------------------

export const buildBoxReviewUrl = (baseUrl, token) => `${baseUrl}/k/bewertung/${token}`;
export const buildBoxCertificateUrl = (baseUrl, hash) => `${baseUrl}/k/bestaetigung/${hash}`;

export async function sendFollowups(ctx) {
  const { supabase, resend, baseUrl } = ctx;
  const now = boxNowOf(ctx);
  const cutoff = new Date(now.getTime() - BOX_PAYOUT_DELAY_HOURS * HOUR).toISOString();
  const lookback = new Date(now.getTime() - FOLLOWUP_LOOKBACK_DAYS * DAY).toISOString();
  // Kursreihen: Start kann bis zu 19 Wochen vor dem letzten Termin liegen.
  const seriesLookback = new Date(Date.parse(lookback) - (BOX_MAX_SESSIONS - 1) * 7 * DAY).toISOString();
  const loaded = await loadCourses(supabase, (q) => q
    .in('status', ['confirmed', 'completed'])
    .lte('start_at', cutoff)
    .gte('start_at', seriesLookback));
  // Einmalige Kurse wie bisher (48h nach Start); Kursreihen erst 48h nach dem
  // (geschätzten) letzten Termin — sonst käme die Teilnahmebestätigung zu früh.
  const cutoffMs = Date.parse(cutoff);
  const lookbackMs = Date.parse(lookback);
  const courses = loaded.filter((course) => {
    if (boxSessionCount(course) <= 1) return Date.parse(course.start_at) >= lookbackMs;
    const end = boxCourseEndEstimate(course)?.getTime();
    return Number.isFinite(end) && end <= cutoffMs && end >= lookbackMs;
  });
  let sent = 0;
  for (const course of courses) {
    const bookings = (await paidBookings(supabase, course.id)).filter((b) => !b.followup_sent_at && !b.disputed_at && b.certificate_hash);
    for (const booking of bookings) {
      const { token, hash } = createPaymentToken();
      const ok = await claimAndSend(supabase, booking.id, 'followup_sent_at', now.toISOString(), async () => {
        const { error } = await supabase.from('box_bookings').update({ review_token_hash: hash }).eq('id', booking.id);
        if (error) return false;
        return sendBoxEmail(resend, 'box-followup', booking.buyer_email, buildFollowupEmail({
          booking,
          course,
          reviewUrl: buildBoxReviewUrl(baseUrl, token),
          certificateUrl: buildBoxCertificateUrl(baseUrl, booking.certificate_hash),
        }));
      });
      if (ok) sent += 1;
    }
  }
  return { sent };
}

export { hashPaymentToken as hashBoxReviewToken };

// ---------------------------------------------------------------------------
// Gesamtlauf
// ---------------------------------------------------------------------------

const STEPS = [
  ['expireAndPromote', expireAndPromote],
  ['confirmReady', confirmReady],
  ['cancelMissed', cancelMissedDeadlines],
  ['reminders', sendReminders],
  ['payouts', releasePayouts],
  ['followups', sendFollowups],
];

export async function runBoxLifecycle(ctx) {
  const summary = {};
  const errors = [];
  for (const [name, step] of STEPS) {
    try {
      summary[name] = await step(ctx);
    } catch (error) {
      console.error(`[box-lifecycle] ${name} fehlgeschlagen`, error?.code || '', error?.message || error);
      summary[name] = { error: String(error?.message || error).slice(0, 200) };
      errors.push(name);
    }
  }
  return { ok: errors.length === 0, errors, summary };
}
