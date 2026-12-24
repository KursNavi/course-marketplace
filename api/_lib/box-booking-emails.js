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
  boxSessionCount,
  formatBoxDateLong,
  formatBoxSchedule,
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
  const when = boxSessionCount(course) > 1 ? formatBoxSchedule(course) : [date, time].filter(Boolean).join(', ');
  return `<strong>${escapeHtml(course.title)}</strong><br>${escapeHtml(when)}<br>${escapeHtml(boxLocationLabel(course))}`;
}

function formatDeadline(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('de-CH', {
    timeZone: 'Europe/Zurich', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit',
  }).format(date);
}

/** Alle Kurs-in-a-Box-Mails: Knopf als Tabelle (Outlook-/Webmail-sicher). */
const boxEmailHtml = (title, bodyHtml, ctaText, ctaLink) => generateEmailHtml(
  title, bodyHtml, ctaText, ctaLink, { tableButton: true },
);

/** «Es fehlt noch 1 Person» / «Es fehlen noch 3 Personen». */
export function missingPeopleText(missing) {
  return missing === 1 ? 'Es fehlt noch 1 Person' : `Es fehlen noch ${missing} Personen`;
}

const SMALL = (text) => `<br><br><small style="color:#6B7280;">${text}</small>`;

/** Bestätigung der kostenlosen Reservation (Kurs sammelt noch). */
export function buildReservationEmail({ booking, course, courseUrl }) {
  const missing = Math.max(0, Number(course.min_participants || 0) - Number(booking.active_count || 0));
  return {
    subject: `Reservation bestätigt: ${course.title}`,
    html: boxEmailHtml(
      'Dein Platz ist reserviert 🎉',
      `Hallo ${firstName(booking.buyer_name)}<br><br>`
        + `Du hast kostenlos einen Platz reserviert für:<br>${whenWhere(course)}<br><br>`
        + '<strong>Du bezahlst jetzt noch nichts.</strong> '
        + (missing > 0
          ? 'Sobald genug Teilnehmende dabei sind, schicken wir dir einen persönlichen Bezahllink (TWINT oder Karte), der 48 Stunden gültig ist.'
            + `<br><br>${missingPeopleText(missing)} – teile den Kurs gerne mit Kolleginnen und Kollegen.`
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
    html: boxEmailHtml(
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
    html: boxEmailHtml(
      'Neue Reservation 🚀',
      `<strong>${escapeHtml(booking.buyer_name)}</strong> hat sich ${origin} ${statusText}:<br>${whenWhere(course)}<br><br>`
        + `Aktueller Stand: <strong>${Number(booking.active_count || 0)} von mindestens ${Number(course.min_participants)}</strong> Plätzen reserviert.`
        + (booking.tutor_payout_chf != null ? `<br>Deine erwartete Auszahlung für diese Buchung: <strong>${formatChf(booking.tutor_payout_chf)}</strong>.` : ''),
      'Teilnehmerliste ansehen',
      dashboardUrl,
    ),
  };
}

/** Der 48h-Bezahllink (variant «waitlist»: Platz von der Warteliste frei geworden). */
export function buildPaymentLinkEmail({ booking, course, payUrl, expiresAt, variant }) {
  const fromWaitlist = variant === 'waitlist';
  return {
    subject: fromWaitlist
      ? `Ein Platz ist frei – jetzt bezahlen: ${course.title}`
      : `Dein Kurs findet statt – jetzt bezahlen: ${course.title}`,
    html: boxEmailHtml(
      fromWaitlist ? 'Ein Platz ist für dich frei geworden! 🎉' : 'Dein Kurs findet statt! ✅',
      `Hallo ${firstName(booking.buyer_name)}<br><br>`
        + (fromWaitlist
          ? `Gute Nachrichten: Auf der Warteliste bist du nachgerückt. Der Kurs findet statt.<br>${whenWhere(course)}<br><br>`
          : `Gute Nachrichten: Genug Teilnehmende sind dabei, der Kurs findet statt.<br>${whenWhere(course)}<br><br>`)
        + `Bitte sichere dir deinen Platz jetzt mit <strong>TWINT oder Karte</strong>: <strong>${formatChf(booking.applied_total_chf)}</strong>.<br>`
        + `Der Link ist bis <strong>${escapeHtml(formatDeadline(expiresAt))}</strong> gültig. Danach geben wir den Platz frei.`
        + SMALL('Sagt die Kursleitung den Kurs ab, erhältst du den vollen Betrag automatisch auf dein ursprüngliches Zahlungsmittel zurück.'),
      'Jetzt mit TWINT oder Karte bezahlen',
      payUrl,
    ),
  };
}

/** Zahlungsbestätigung (Belege als PDF folgen in Sprint 3B). */
export function buildPaymentConfirmationEmail({ booking, course, courseUrl, access = null, receiptAttached = false }) {
  const online = course.location_mode === 'online';
  return {
    subject: `Zahlung erhalten – du bist dabei: ${course.title}`,
    html: boxEmailHtml(
      'Zahlung erhalten – du bist dabei! 🎉',
      `Hallo ${firstName(booking.buyer_name)}<br><br>`
        + `Wir haben deine Zahlung von <strong>${formatChf(booking.applied_total_chf)}</strong> erhalten. Dein Platz ist fix:<br>${whenWhere(course)}<br><br>`
        + (access ? `${accessBlock(course, access)}<br><br>` : (online ? 'Den Zugangslink zum Online-Kurs erhältst du 1–2 Tage vor Kursbeginn per E-Mail.<br><br>' : ''))
        + (receiptAttached ? 'Deine <strong>Quittung</strong> (Weiterbildungs- und Spesenbeleg) findest du als PDF im Anhang.<br><br>' : '')
        + (booking.company_name ? `Die Quittung lautet zusätzlich auf <strong>${escapeHtml(booking.company_name)}</strong>.<br><br>` : '')
        + SMALL('Nach dem Kurs erhältst du per E-Mail deine Teilnahmebestätigung. KursNavi (LifeSkills360 GmbH) wickelt die Zahlung technisch ab; Vertragspartner für den Kurs ist die Kursleitung.'),
      'Zur Kursseite',
      courseUrl,
    ),
  };
}

/** Absage durch die Kursleitung — mit oder ohne Rückerstattung. */
export function buildCancellationEmail({ booking, course, refunded, searchUrl, reason }) {
  const missedMinimum = reason === 'min_not_reached';
  const body = refunded
    ? `Den vollen Betrag von <strong>${formatChf(booking.applied_total_chf)}</strong> haben wir soeben auf dein ursprüngliches Zahlungsmittel (TWINT oder Karte) zurückerstattet. Je nach Bank dauert die Gutschrift einige Tage.`
    : 'Du hattest noch nichts bezahlt – es entstehen dir keinerlei Kosten. Ein bereits erhaltener Bezahllink ist nicht mehr gültig.';
  return {
    subject: `Kurs abgesagt: ${course.title}`,
    html: boxEmailHtml(
      'Der Kurs wurde leider abgesagt',
      `Hallo ${firstName(booking.buyer_name)}<br><br>`
        + (missedMinimum
          ? `Leider haben sich bis zum Stichtag nicht genug Teilnehmende angemeldet. Der Kurs findet darum nicht statt:<br>${whenWhere(course)}<br><br>`
          : `Leider muss die Kursleitung diesen Kurs absagen:<br>${whenWhere(course)}<br><br>`)
        + `${body}<br><br>Wir entschuldigen uns für die Umstände und hoffen, dich bald in einem anderen Kurs zu sehen.`,
      'Andere Kurse entdecken',
      searchUrl,
    ),
  };
}

/** Zugang: Meeting-Link (online) bzw. Adresse (vor Ort). Nur an bezahlte Personen. */
export function accessBlock(course, access) {
  if (course.location_mode === 'online') {
    return access?.meetingLink
      ? `<strong>Dein Zugang zum Online-Kurs:</strong><br><a href="${escapeHtml(access.meetingLink)}">${escapeHtml(access.meetingLink)}</a><br><small style="color:#6B7280;">Bitte nicht weitergeben – der Link ist nur für dich.</small>`
      : '<strong>Zugang:</strong> Den Link zum Online-Kurs schickt dir die Kursleitung direkt.';
  }
  const place = String(course.location_text || '').trim();
  return place ? `<strong>Kursort:</strong> ${escapeHtml(place)}` : '<strong>Kursort:</strong> Die genaue Adresse erhältst du von der Kursleitung.';
}

/** Warteliste → Platz frei in einem Kurs, der noch sammelt. */
export function buildWaitlistPromotedEmail({ booking, course, courseUrl }) {
  return {
    subject: `Ein Platz ist frei – du bist reserviert: ${course.title}`,
    html: boxEmailHtml(
      'Du bist von der Warteliste nachgerückt',
      `Hallo ${firstName(booking.buyer_name)}<br><br>`
        + `Ein Platz ist frei geworden – er ist jetzt kostenlos für dich reserviert:<br>${whenWhere(course)}<br><br>`
        + 'Sobald der Kurs sicher stattfindet, schicken wir dir deinen persönlichen Bezahllink (TWINT oder Karte, 48 Stunden gültig).',
      'Zur Kursseite',
      courseUrl,
    ),
  };
}

/** Erinnerung 1–2 Tage vor Kursbeginn, mit Zugang. */
export function buildReminderEmail({ booking, course, access, courseUrl }) {
  return {
    subject: `Bald geht's los: ${course.title}`,
    html: boxEmailHtml(
      'Dein Kurs beginnt bald ⏰',
      `Hallo ${firstName(booking.buyer_name)}<br><br>`
        + `Kurze Erinnerung an deinen Kurs:<br>${whenWhere(course)}<br><br>`
        + `${accessBlock(course, access)}<br><br>`
        + 'Wir wünschen dir viel Freude und neue Erkenntnisse!',
      'Zur Kursseite',
      courseUrl,
    ),
  };
}

/** Nachfass-Mail: Bewertung + Teilnahmebestätigung. */
export function buildFollowupEmail({ booking, course, reviewUrl, certificateUrl }) {
  return {
    subject: `Danke für deine Teilnahme: ${course.title}`,
    html: boxEmailHtml(
      'Danke, dass du dabei warst! 🙏',
      `Hallo ${firstName(booking.buyer_name)}<br><br>`
        + `Wir hoffen, «${escapeHtml(course.title)}» hat sich gelohnt.<br><br>`
        + `<strong>Deine Teilnahmebestätigung</strong> (PDF) kannst du hier herunterladen:<br><a href="${escapeHtml(certificateUrl)}">${escapeHtml(certificateUrl)}</a><br><br>`
        + 'Hilf anderen bei der Wahl und bewerte den Kurs in einer Minute – mit 1 bis 5 Sternen und einem kurzen Kommentar. Angezeigt wird nur dein Vorname.',
      'Kurs jetzt bewerten',
      reviewUrl,
    ),
  };
}

/** Kursleitung: Auszahlung ausgelöst. */
export function buildTutorPayoutEmail({ course, totalChf, paidCount, dashboardUrl }) {
  return {
    subject: `Auszahlung unterwegs: ${course.title}`,
    html: boxEmailHtml(
      'Deine Auszahlung ist unterwegs 💸',
      `Dein Kurs <strong>${escapeHtml(course.title)}</strong> ist abgeschlossen.<br><br>`
        + `Wir haben <strong>${formatChf(totalChf)}</strong> für ${paidCount} bezahlte ${paidCount === 1 ? 'Buchung' : 'Buchungen'} an dein Stripe-Auszahlungskonto überwiesen. `
        + 'Stripe schreibt den Betrag deinem Bankkonto in der Regel innert weniger Arbeitstage gut.'
        + SMALL('Steuern und Sozialversicherungen auf dein Honorar rechnest du selbst ab (siehe Merkblatt für Kursleitende).'),
      'Zum Dashboard',
      dashboardUrl,
    ),
  };
}

/** Kursleitung: Auszahlung wartet auf das Stripe-Konto. */
export function buildTutorConnectReminderEmail({ course, totalChf, dashboardUrl }) {
  return {
    subject: `Bitte Auszahlungskonto verbinden: ${course.title}`,
    html: boxEmailHtml(
      'Deine Auszahlung wartet auf dich',
      `Für deinen Kurs <strong>${escapeHtml(course.title)}</strong> liegen <strong>${formatChf(totalChf)}</strong> zur Auszahlung bereit.<br><br>`
        + 'Damit wir überweisen können, verbinde bitte im Dashboard unter «Deine Kurs-in-a-Box-Kurse» einmalig dein Stripe-Auszahlungskonto. '
        + 'Danach zahlen wir automatisch aus – spätestens am nächsten Tag.',
      'Auszahlungskonto verbinden',
      dashboardUrl,
    ),
  };
}

/** Kursleitung: Kurs mangels Teilnehmenden abgesagt. */
export function buildTutorMinNotReachedEmail({ course, reservedCount, dashboardUrl }) {
  return {
    subject: `Kurs nicht zustande gekommen: ${course.title}`,
    html: boxEmailHtml(
      'Dein Kurs findet leider nicht statt',
      `Bis zum Stichtag haben sich für <strong>${escapeHtml(course.title)}</strong> ${reservedCount} von mindestens ${Number(course.min_participants)} Personen angemeldet.<br><br>`
        + 'Wir haben den Kurs darum automatisch abgesagt und alle Reservierten informiert. Es wurde nichts bezahlt – für dich und die Teilnehmenden entstehen keine Kosten.<br><br>'
        + 'Tipp: Ein neuer Termin mit etwas mehr Vorlauf und dem Werbe-Paket (LinkedIn, WhatsApp, QR-Flyer) bringt oft mehr Anmeldungen.',
      'Neuen Kurs erstellen',
      dashboardUrl,
    ),
  };
}

/** Admin: Auszahlung braucht Aufmerksamkeit. */
export function buildAdminPayoutAlertEmail({ course, tutorName, totalChf, reason, note, adminUrl }) {
  const reasons = {
    blocked_no_connect: 'Kursleitung hat kein (fertig eingerichtetes) Stripe-Auszahlungskonto.',
    blocked_dispute: 'Mindestens eine Buchung hat einen offenen Streitfall.',
    failed: 'Der Stripe-Transfer ist fehlgeschlagen (wird morgen automatisch erneut versucht).',
  };
  return {
    subject: `[Kurs-in-a-Box] Auszahlung offen: ${course.title}`,
    html: boxEmailHtml(
      'Auszahlung braucht Aufmerksamkeit',
      `Kurs: <strong>${escapeHtml(course.title)}</strong> (${escapeHtml(course.id)})<br>`
        + `Kursleitung: ${escapeHtml(tutorName || '–')}<br>`
        + `Betrag: ${formatChf(totalChf)}<br><br>`
        + `Grund: ${escapeHtml(reasons[reason] || reason)}`
        + (note ? `<br><small style="color:#6B7280;">${escapeHtml(note)}</small>` : ''),
      'Zum Admin-Bereich',
      adminUrl,
    ),
  };
}

/**
 * Versand-Helfer: gibt true/false zurück, wirft nie.
 * @param {{ emails: { send: Function } } | null} resend
 */
export async function sendBoxEmail(resend, label, to, { subject, html, attachments }) {
  if (!resend || !to) return false;
  try {
    const { from, supportEmail } = getEmailConfig();
    await sendEmailOrThrow(resend, label, {
      from, to, replyTo: supportEmail, subject, html, ...(attachments?.length ? { attachments } : {}),
    });
    return true;
  } catch (error) {
    console.error(`[box-email] ${label} fehlgeschlagen`, error?.message || error);
    return false;
  }
}
