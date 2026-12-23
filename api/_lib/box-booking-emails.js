/**
 * Kurs-in-a-Box: E-Mails im Buchungsfluss («Erst reservieren, dann zahlen»).
 *
 * Reine Text-Bausteine (testbar ohne Versand) + ein kleiner Versand-Helfer
 * über den bestehenden Anbieter (Resend, api/_lib/email-config.js). Ein
 * fehlgeschlagener Versand bricht den Buchungsfluss nie ab — er wird
 * protokolliert, die Buchung bleibt gültig.
 */

import { getEmailConfig, sendEmailOrThrow } from './email-config.js';
import { generateEmailHtml } from './email-template.js';
import {
  boxLocationLabel,
  formatBoxDateLong,
  formatBoxTimeRange,
  formatChf,
} from '../../src/lib/boxCoursePublic.js';

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const firstName = (name) => escapeHtml(String(name || '').trim().split(/\s+/)[0] || '');

function whenWhere(course) {
  const date = formatBoxDateLong(course.start_at);
  const time = formatBoxTimeRange(course.start_at, course.duration_minutes);
  return `<strong>${escapeHtml(course.title)}</strong><br>${escapeHtml([date, time].filter(Boolean).join(', '))}<br>${escapeHtml(boxLocationLabel(course))}`;
}

function formatDeadline(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('de-CH', {
    timeZone: 'Europe/Zurich', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit',
  }).format(date);
}

const SMALL = (text) => `<br><br><small style="color:#6B7280;">${text}</small>`;

/** Bestätigung der kostenlosen Reservation (Kurs sammelt noch). */
export function buildReservationEmail({ booking, course, courseUrl }) {
  const missing = Math.max(0, Number(course.min_participants || 0) - Number(booking.active_count || 0));
  return {
    subject: `Reservation bestätigt: ${course.title}`,
    html: generateEmailHtml(
      'Dein Platz ist reserviert 🎉',
      `Hallo ${firstName(booking.buyer_name)}<br><br>`
        + `Du hast kostenlos einen Platz reserviert für:<br>${whenWhere(course)}<br><br>`
        + '<strong>Du bezahlst jetzt noch nichts.</strong> '
        + (missing > 0
          ? 'Sobald genug Teilnehmende dabei sind, schicken wir dir einen persönlichen Bezahllink (TWINT oder Karte), der 48 Stunden gültig ist.'
            + `<br><br>Es fehlen noch ${missing} ${missing === 1 ? 'Person' : 'Personen'} – teile den Kurs gerne mit Kolleginnen und Kollegen.`
          : 'Die Mindestzahl ist erreicht. Deinen persönlichen Bezahllink (TWINT oder Karte, 48 Stunden gültig) erhältst du rund 30 Tage vor Kursbeginn.')
        + SMALL('Findet der Kurs nicht statt, entstehen dir keinerlei Kosten.'),
      'Zur Kursseite',
      courseUrl,
    ),
  };
}

/** Bestätigung Warteliste (Kurs ist voll). */
export function buildWaitlistEmail({ booking, course, courseUrl }) {
  return {
    subject: `Warteliste: ${course.title}`,
    html: generateEmailHtml(
      'Du bist auf der Warteliste',
      `Hallo ${firstName(booking.buyer_name)}<br><br>`
        + `Der Kurs ist im Moment ausgebucht:<br>${whenWhere(course)}<br><br>`
        + 'Wir haben dich kostenlos auf die Warteliste gesetzt. Wird ein Platz frei, melden wir uns per E-Mail.'
        + SMALL('Du bezahlst nur, wenn du tatsächlich einen Platz erhältst.'),
      'Zur Kursseite',
      courseUrl,
    ),
  };
}

/** Info an die Kursleitung bei jeder neuen Reservation. */
export function buildTutorReservationEmail({ booking, course, dashboardUrl }) {
  const origin = booking.source_ref === 'byos' ? 'über deinen persönlichen Link' : 'über den KursNavi-Marktplatz';
  const statusText = booking.status === 'waitlist' ? 'auf die Warteliste gesetzt' : 'einen Platz reserviert';
  return {
    subject: `Neue Reservation: ${course.title}`,
    html: generateEmailHtml(
      'Neue Reservation 🚀',
      `<strong>${escapeHtml(booking.buyer_name)}</strong> hat sich ${origin} ${statusText}:<br>${whenWhere(course)}<br><br>`
        + `Aktueller Stand: <strong>${Number(booking.active_count || 0)} von mindestens ${Number(course.min_participants)}</strong> Plätzen reserviert.`
        + (booking.tutor_payout_chf != null ? `<br>Deine erwartete Auszahlung für diese Buchung: <strong>${formatChf(booking.tutor_payout_chf)}</strong>.` : ''),
      'Teilnehmerliste ansehen',
      dashboardUrl,
    ),
  };
}

/** Der 48h-Bezahllink. */
export function buildPaymentLinkEmail({ booking, course, payUrl, expiresAt }) {
  return {
    subject: `Dein Kurs findet statt – jetzt bezahlen: ${course.title}`,
    html: generateEmailHtml(
      'Dein Kurs findet statt! ✅',
      `Hallo ${firstName(booking.buyer_name)}<br><br>`
        + `Gute Nachrichten: Genug Teilnehmende sind dabei, der Kurs findet statt.<br>${whenWhere(course)}<br><br>`
        + `Bitte sichere dir deinen Platz jetzt mit <strong>TWINT oder Karte</strong>: <strong>${formatChf(booking.applied_total_chf)}</strong>.<br>`
        + `Der Link ist bis <strong>${escapeHtml(formatDeadline(expiresAt))}</strong> gültig. Danach geben wir den Platz frei.`
        + SMALL('Sagt die Kursleitung den Kurs ab, erhältst du den vollen Betrag automatisch auf dein ursprüngliches Zahlungsmittel zurück.'),
      'Jetzt mit TWINT oder Karte bezahlen',
      payUrl,
    ),
  };
}

/** Zahlungsbestätigung (Belege als PDF folgen in Sprint 3B). */
export function buildPaymentConfirmationEmail({ booking, course, courseUrl }) {
  const online = course.location_mode === 'online';
  return {
    subject: `Zahlung erhalten – du bist dabei: ${course.title}`,
    html: generateEmailHtml(
      'Zahlung erhalten – du bist dabei! 🎉',
      `Hallo ${firstName(booking.buyer_name)}<br><br>`
        + `Wir haben deine Zahlung von <strong>${formatChf(booking.applied_total_chf)}</strong> erhalten. Dein Platz ist fix:<br>${whenWhere(course)}<br><br>`
        + (online ? 'Den Zugangslink zum Online-Kurs erhältst du vor Kursbeginn per E-Mail.<br><br>' : '')
        + (booking.company_name ? `Die Quittung stellen wir auf <strong>${escapeHtml(booking.company_name)}</strong> aus.<br><br>` : '')
        + SMALL('Die Quittung und die Teilnahmebestätigung erhältst du separat per E-Mail. KursNavi (LifeSkills360 GmbH) wickelt die Zahlung technisch ab; Vertragspartner für den Kurs ist die Kursleitung.'),
      'Zur Kursseite',
      courseUrl,
    ),
  };
}

/** Absage durch die Kursleitung — mit oder ohne Rückerstattung. */
export function buildCancellationEmail({ booking, course, refunded, searchUrl }) {
  const body = refunded
    ? `Den vollen Betrag von <strong>${formatChf(booking.applied_total_chf)}</strong> haben wir soeben auf dein ursprüngliches Zahlungsmittel (TWINT oder Karte) zurückerstattet. Je nach Bank dauert die Gutschrift einige Tage.`
    : 'Du hattest noch nichts bezahlt – es entstehen dir keinerlei Kosten. Ein bereits erhaltener Bezahllink ist nicht mehr gültig.';
  return {
    subject: `Kurs abgesagt: ${course.title}`,
    html: generateEmailHtml(
      'Der Kurs wurde leider abgesagt',
      `Hallo ${firstName(booking.buyer_name)}<br><br>`
        + `Leider muss die Kursleitung diesen Kurs absagen:<br>${whenWhere(course)}<br><br>`
        + `${body}<br><br>Wir entschuldigen uns für die Umstände und hoffen, dich bald in einem anderen Kurs zu sehen.`,
      'Andere Kurse entdecken',
      searchUrl,
    ),
  };
}

/**
 * Versand-Helfer: gibt true/false zurück, wirft nie.
 * @param {{ emails: { send: Function } } | null} resend
 */
export async function sendBoxEmail(resend, label, to, { subject, html }) {
  if (!resend || !to) return false;
  try {
    const { from, supportEmail } = getEmailConfig();
    await sendEmailOrThrow(resend, label, { from, to, replyTo: supportEmail, subject, html });
    return true;
  } catch (error) {
    console.error(`[box-email] ${label} fehlgeschlagen`, error?.message || error);
    return false;
  }
}
