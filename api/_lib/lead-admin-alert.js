/**
 * Interne Mails an KursNavi rund um Kursanfragen.
 *
 * sendTeamEventLeadNotice: Info bei jeder erfolgreich versandten
 * Teamevent-/Gruppenanfrage, damit KursNavi nachfassen kann.
 *
 * sendLeadDeliveryAlert: Warnung, wenn eine Kursanfrage den Anbieter nicht
 * erreicht. Zwei Auslöser:
 *  - api/send-lead.js: Resend nimmt die Anbieter-Mail gar nicht erst an.
 *  - api/resend-webhook.js: Resend meldet nachträglich bounced/failed/suppressed
 *    (z. B. weil die Anbieteradresse auf der Sperrliste steht).
 *
 * Ohne diese Warnung blieb ein solcher Lead nur als Status in der Datenbank
 * liegen und ging unbemerkt verloren. Die Funktion wirft nie: Ein Fehler beim
 * Warnen darf weder die Antwort an die anfragende Person noch die
 * Webhook-Quittung verändern.
 */
import { getEmailConfig, sendEmailOrThrow } from './email-config.js';
import { generateEmailHtml } from './email-template.js';

export const LEAD_ALERT_RECIPIENT = 'info@kursnavi.ch';

const REASON_LABELS = Object.freeze({
  send_failed: 'Versand an den Anbieter fehlgeschlagen (Resend hat die Mail nicht angenommen)',
  suppressed: 'Zustellung unterdrückt (Anbieteradresse steht bei Resend auf der Sperrliste)',
  bounced: 'Zustellung abgelehnt (Bounce)',
  failed: 'Zustellung fehlgeschlagen',
});

/** Delivery-Status, bei denen der Anbieter die Anfrage sicher nicht erhalten hat. */
export const LEAD_ALERT_DELIVERY_STATUSES = Object.freeze(['bounced', 'failed', 'suppressed']);

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function row(label, value) {
  if (value === undefined || value === null || value === '') return '';
  return `<tr><td style="padding:6px 12px 6px 0; color:#6B7280; vertical-align:top; white-space:nowrap;">${escapeHtml(label)}:</td><td style="padding:6px 0;"><strong>${escapeHtml(value)}</strong></td></tr>`;
}

/**
 * @param {object} params
 * @param {object} params.resend            Resend-Client
 * @param {string} params.reason            send_failed | suppressed | bounced | failed
 * @param {string} params.leadId
 * @param {object} [params.course]          { id, title, url }
 * @param {object} [params.provider]        { id, name, email }
 * @param {string} [params.errorDetail]     technische Fehlermeldung von Resend
 * @param {object} [params.requester]       { name, email, phone, message } — nur
 *   beim direkten Versandfehler bekannt; dann ging auch die BCC-Kopie nicht raus.
 * @returns {Promise<boolean>} true, wenn die Warnmail angenommen wurde
 */
export async function sendLeadDeliveryAlert({
  resend,
  reason,
  leadId,
  course = {},
  provider = {},
  errorDetail = null,
  requester = null,
}) {
  try {
    const emailConfig = getEmailConfig();
    const reasonLabel = REASON_LABELS[reason] || reason || 'unbekannt';

    const requesterBlock = requester
      ? `
        <p style="margin-top:24px;"><strong>Anfrage (bitte manuell an den Anbieter weiterleiten):</strong></p>
        <table style="border-collapse:collapse;">
          ${row('Name', requester.name)}
          ${row('E-Mail', requester.email)}
          ${row('Telefon', requester.phone)}
          ${row('Anliegen', requester.intentLabel)}
          ${row('Gruppengrösse', requester.groupSize ? `ca. ${requester.groupSize} Personen` : null)}
        </table>
        ${requester.message ? `<div style="background:#F9FAFB; padding:12px; border-radius:8px; margin-top:8px;">${escapeHtml(requester.message).replace(/\n/g, '<br>')}</div>` : ''}`
      : `<p style="margin-top:24px; color:#6B7280; font-size:14px;">Die vollständige Anfrage liegt als BCC-Kopie im Admin-Postfach (Betreff „Neue Kursanfrage: ${escapeHtml(course.title || '')}"). Bitte an den Anbieter über einen anderen Kanal weiterleiten und die Anbieteradresse prüfen.</p>`;

    const bodyHtml = `
      <p>Eine Kursanfrage hat den Anbieter <strong>nicht</strong> erreicht.</p>
      <table style="border-collapse:collapse; margin:16px 0;">
        ${row('Grund', reasonLabel)}
        ${row('Lead-ID', leadId)}
        ${row('Kurs', course.title ? `${course.title}${course.id ? ` (ID ${course.id})` : ''}` : course.id)}
        ${row('Kurs-Link', course.url)}
        ${row('Anbieter', provider.name)}
        ${row('Anbieter-ID', provider.id)}
        ${row('Anbieter-Adresse', provider.email)}
        ${row('Fehlerdetail', errorDetail)}
      </table>
      ${requesterBlock}
    `;

    await sendEmailOrThrow(resend, 'lead-delivery-alert', {
      from: emailConfig.from,
      to: LEAD_ALERT_RECIPIENT,
      subject: `Lead nicht zugestellt: ${course.title || leadId}`,
      html: course.url
        ? generateEmailHtml('Lead nicht zugestellt', bodyHtml, 'Kurs öffnen', course.url)
        : generateEmailHtml('Lead nicht zugestellt', bodyHtml, 'Zum Dashboard'),
    });
    return true;
  } catch (error) {
    // Bewusst nur IDs und Fehlermeldung, keine Inhalte der Anfrage.
    console.error('lead-admin-alert: Warnmail fehlgeschlagen', {
      leadId,
      reason,
      message: error?.message || 'unknown error',
    });
    return false;
  }
}

/**
 * Kurze Info an KursNavi bei einer erfolgreich versandten Teamevent-Anfrage.
 * Bewusst ohne Kontaktdaten der anfragenden Person — die stehen in der
 * BCC-Kopie der Anbieter-Mail im Admin-Postfach. Wirft nie.
 *
 * @param {object} params
 * @param {object} params.resend            Resend-Client
 * @param {string} params.leadId
 * @param {object} [params.course]          { id, title, url }
 * @param {object} [params.provider]        { id, name }
 * @param {number|null} [params.groupSize]
 * @returns {Promise<boolean>} true, wenn die Infomail angenommen wurde
 */
export async function sendTeamEventLeadNotice({
  resend,
  leadId,
  course = {},
  provider = {},
  groupSize = null,
}) {
  try {
    const emailConfig = getEmailConfig();
    const bodyHtml = `
      <p><strong>Teamevent-Anfrage zum Nachfassen.</strong> Die Anfrage wurde erfolgreich an den Anbieter versandt.</p>
      <table style="border-collapse:collapse; margin:16px 0;">
        ${row('Lead-ID', leadId)}
        ${row('Anliegen', 'Firmen-Teamevent / Privatgruppe (ab 5 Personen)')}
        ${row('Kurs', course.title ? `${course.title}${course.id ? ` (ID ${course.id})` : ''}` : course.id)}
        ${row('Kurs-Link', course.url)}
        ${row('Anbieter', provider.name)}
        ${row('Anbieter-ID', provider.id)}
        ${row('Gruppengrösse', groupSize ? `ca. ${groupSize} Personen` : 'nicht angegeben')}
      </table>
      <p style="color:#6B7280; font-size:14px;">Die vollständige Anfrage liegt als BCC-Kopie im Admin-Postfach (Betreff „Neue Kursanfrage: ${escapeHtml(course.title || '')}").</p>
    `;

    await sendEmailOrThrow(resend, 'lead-team-event-notice', {
      from: emailConfig.from,
      to: LEAD_ALERT_RECIPIENT,
      subject: `Teamevent-Anfrage zum Nachfassen: ${course.title || leadId}`,
      html: course.url
        ? generateEmailHtml('Neue Teamevent-Anfrage', bodyHtml, 'Kurs öffnen', course.url)
        : generateEmailHtml('Neue Teamevent-Anfrage', bodyHtml, 'Zum Dashboard'),
    });
    return true;
  } catch (error) {
    console.error('lead-admin-alert: Teamevent-Info fehlgeschlagen', {
      leadId,
      message: error?.message || 'unknown error',
    });
    return false;
  }
}
