/**
 * Gemeinsame Bausteine des Kursservice für
 *   - api/create-capture-service-checkout.js (Bestellung, Gratis-Weg)
 *   - api/webhook.js (bezahlte Bestellung nach Stripe-Zahlung)
 *
 * Eingaben stammen vom Anbieter (Links, Notizen) und werden vor jeder
 * Verwendung in Mails HTML-escaped.
 */
import { generateEmailHtml } from './email-template.js';
import { sendEmailOrThrow } from './email-config.js';

export const MAX_CAPTURE_ENTRIES = 50;
const MAX_URL_LENGTH = 500;
const MAX_NOTES_LENGTH = 2000;

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Prüft und normalisiert die Einträge einer Bestellung.
 * @returns {{ok: true, courses: Array<{url: string, notes: string, type: 'new'|'update'}>} | {ok: false, error: string}}
 */
export function normalizeCaptureCourses(input) {
  if (!Array.isArray(input) || input.length === 0) {
    return { ok: false, error: 'Bitte mindestens einen Kurs angeben.' };
  }
  if (input.length > MAX_CAPTURE_ENTRIES) {
    return { ok: false, error: `Höchstens ${MAX_CAPTURE_ENTRIES} Einträge pro Bestellung.` };
  }
  const courses = [];
  for (const entry of input) {
    const url = String(entry?.url ?? '').trim();
    const notes = String(entry?.notes ?? '').trim();
    if (!url) return { ok: false, error: 'Bitte fülle alle URL-Felder aus.' };
    if (url.length > MAX_URL_LENGTH) return { ok: false, error: 'Eine URL ist zu lang.' };
    if (notes.length > MAX_NOTES_LENGTH) return { ok: false, error: 'Eine Notiz ist zu lang.' };
    courses.push({ url, notes, type: entry?.type === 'update' ? 'update' : 'new' });
  }
  return { ok: true, courses };
}

/** Escapte HTML-Liste der Einträge für Mails. */
export function captureCoursesHtml(courses) {
  const items = (Array.isArray(courses) ? courses : []).map((course, index) => {
    const label = course?.type === 'update' ? 'Aktualisierung' : 'Neuer Kurs';
    const notes = course?.notes ? `<br><em>${escapeHtml(course.notes).replace(/\n/g, '<br>')}</em>` : '';
    return `<li><strong>${index + 1}. ${label}:</strong> ${escapeHtml(course?.url)}${notes}</li>`;
  });
  return `<ul>${items.join('')}</ul>`;
}

/**
 * Bestätigung an den Anbieter und Auftrag an KursNavi. Mailfehler werden
 * protokolliert, brechen den bereits gespeicherten Auftrag aber nicht ab.
 * @returns {Promise<{customerMailed: boolean, adminMailed: boolean}>}
 */
export async function sendCaptureServiceEmails({
  resend, emailConfig, customerEmail, request, amountChf, labelPrefix,
}) {
  const result = { customerMailed: false, adminMailed: false };
  const courseCount = request?.total_courses ?? (request?.courses?.length || 0);
  const isFree = !(amountChf > 0);

  if (customerEmail) {
    try {
      await sendEmailOrThrow(resend, `${labelPrefix}-customer`, {
        from: emailConfig.from,
        to: customerEmail,
        subject: 'Kurserfassungs-Service bestätigt',
        html: generateEmailHtml(
          'Deine Bestellung ist eingegangen! 🎉',
          `<p>Vielen Dank für deine Bestellung des Kurserfassungs-Services.</p>
           <p>Wir erfassen bzw. aktualisieren <strong>${courseCount} Eintrag/Einträge</strong> für dich mit professioneller SEO-Optimierung, Bild-Bearbeitung und Qualitäts-Check.</p>
           ${isFree ? '<p>Die Bestellung ist durch die inklusiven Kursservice-Einheiten deines Pakets gedeckt.</p>' : ''}
           ${captureCoursesHtml(request?.courses)}
           <p>Unser Team wird sich innerhalb von 2-3 Werktagen bei dir melden.</p>`,
          'Zum Dashboard',
        ),
      });
      result.customerMailed = true;
    } catch (error) {
      console.error('Capture service customer email failed:', error);
    }
  }

  try {
    await sendEmailOrThrow(resend, `${labelPrefix}-admin`, {
      from: emailConfig.from,
      to: emailConfig.adminEmail,
      subject: `🎯 Neuer Erfassungsservice: ${courseCount} Einträge${isFree ? ' (inklusive)' : ''}`,
      html: generateEmailHtml(
        'Neuer Kurserfassungs-Service Auftrag',
        `<p><strong>Kunde:</strong> ${escapeHtml(customerEmail || request?.user_email || '-')}</p>
         <p><strong>Einträge:</strong> ${courseCount} (davon ${request?.free_courses ?? 0} inklusive, ${request?.paid_courses ?? 0} bezahlt)</p>
         <p><strong>Betrag:</strong> CHF ${Number(amountChf || 0).toFixed(2)}</p>
         <p><strong>Auftrag:</strong> ${escapeHtml(request?.id || '-')}</p>
         ${captureCoursesHtml(request?.courses)}`,
        'Admin Panel öffnen',
        'https://kursnavi.ch/admin',
      ),
    });
    result.adminMailed = true;
  } catch (error) {
    console.error('Capture service admin email failed:', error);
  }

  return result;
}
