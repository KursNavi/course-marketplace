/**
 * Die vollständige Anfrage-Mail an den Anbieter (Name, E-Mail, Nachricht).
 *
 * Wird an zwei Stellen gebraucht und muss identisch aussehen:
 *  - api/send-lead.js:   Anfrage innerhalb des Kontingents
 *  - api/webhook.js:     nach bezahlter Freischaltung einer gesperrten Anfrage
 */
import { COLORS } from './email-template.js';

// single_inquiry ist der Normalfall und bekommt bewusst kein Label.
export const INTENT_LABELS = Object.freeze({
  availability: 'Termine und Verfügbarkeit',
  price_details: 'Preis und Details',
  advice: 'Beratung zum Kurs',
  team_event: 'Firmen-Teamevent / Privatgruppe (ab 5 Personen)',
});

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function intentLabelFor(intent) {
  return intent ? INTENT_LABELS[intent] || null : null;
}

/** Ersatztext, wenn die Person keine eigene Nachricht geschrieben hat. */
export function defaultLeadMessage(intentLabel) {
  return intentLabel
    ? `Ich interessiere mich für: ${intentLabel}.`
    : 'Ich interessiere mich für diesen Kurs und freue mich über weitere Informationen.';
}

export function buildCourseLinkHtml(courseUrl, courseTitle) {
  return `<a href="${escapeHtml(courseUrl)}" style="color:#2563EB; font-weight:bold; text-decoration:underline;">${escapeHtml(courseTitle)}</a>`;
}

/**
 * @param {object} p
 * @param {string} p.courseLink  fertiges <a>-Element (buildCourseLinkHtml)
 * @param {string} p.name
 * @param {string} p.email
 * @param {string} [p.phone]
 * @param {string} [p.intentLabel]
 * @param {number} [p.groupSize]
 * @param {string} [p.participantsLabel]  z. B. "3–4 Personen" (leadParticipantsLabel)
 * @param {string} [p.timeframeLabel]     z. B. "Nächster Monat" (leadTimeframeLabel)
 * @param {string} p.message     Originaltext (wird hier escaped)
 * @param {string} [p.intro]     ersetzt den Einleitungssatz
 */
export function buildFullLeadEmailBody({ courseLink, name, email, phone, intentLabel, groupSize, participantsLabel, timeframeLabel, message, intro }) {
  const safeName = escapeHtml(name);
  const safeEmail = escapeHtml(email);
  const safePhone = phone ? escapeHtml(phone) : null;
  const safeIntent = intentLabel ? escapeHtml(intentLabel) : null;
  const safeGroupSize = groupSize ? `ca. ${groupSize} Personen` : null;
  const safeMessage = escapeHtml(message).replace(/\n/g, '<br>');

  return `
      <p>${intro || `Du hast eine neue Anfrage für deinen Kurs ${courseLink} erhalten.`}</p>
      <table style="width:100%; border-collapse:collapse; margin: 20px 0;">
        <tr><td style="padding:8px 0; color:#6B7280; width:100px;">Name:</td><td style="padding:8px 0;"><strong>${safeName}</strong></td></tr>
        <tr><td style="padding:8px 0; color:#6B7280;">E-Mail:</td><td style="padding:8px 0;"><strong>${safeEmail}</strong></td></tr>
        ${safePhone ? `<tr><td style="padding:8px 0; color:#6B7280;">Telefon:</td><td style="padding:8px 0;"><strong>${safePhone}</strong></td></tr>` : ''}
        ${safeIntent ? `<tr><td style="padding:8px 0; color:#6B7280;">Anliegen:</td><td style="padding:8px 0;"><strong>${safeIntent}</strong></td></tr>` : ''}
        ${safeGroupSize ? `<tr><td style="padding:8px 0; color:#6B7280;">Gruppengrösse:</td><td style="padding:8px 0;"><strong>${safeGroupSize}</strong></td></tr>` : ''}
        ${participantsLabel ? `<tr><td style="padding:8px 0; color:#6B7280;">Anzahl Personen:</td><td style="padding:8px 0;"><strong>${escapeHtml(participantsLabel)}</strong></td></tr>` : ''}
        ${timeframeLabel ? `<tr><td style="padding:8px 0; color:#6B7280;">Wunschzeitraum:</td><td style="padding:8px 0;"><strong>${escapeHtml(timeframeLabel)}</strong></td></tr>` : ''}
      </table>
      <div style="background:#F9FAFB; border-left:3px solid ${COLORS.primary}; padding:16px; border-radius:0 8px 8px 0; margin:20px 0;">
        <p style="margin:0; color:#6B7280; font-size:13px; font-weight:600; margin-bottom:6px;">Nachricht:</p>
        <p style="margin:0;">${safeMessage}</p>
      </div>
      <p style="color:#6B7280; font-size:14px;">Bitte antworte direkt auf diese E-Mail, um mit der interessierten Person Kontakt aufzunehmen.</p>
    `;
}
