/**
 * Feriencamp-Finder von /feriencamps (Anfragedienst analog Teamevent-Concierge).
 *
 * Die Anfrage gehört zu keinem Kurs und keinem Anbieter: KursNavi sucht
 * selbst 2–3 passende Camps. Deshalb
 *   - Lead in public.leads mit lead_intent = 'camp_finder' (1 Kind,
 *     Geschwister) bzw. 'camp_corporate_hr' (Firma / HR), course_id und
 *     provider_id = NULL, strukturierte Angaben in leads.request_details
 *     (Migration 20261230120000_feriencamps.sql),
 *   - Mail mit ALLEN Angaben an info@kursnavi.ch — Geschwister und Firma/HR
 *     im Betreff als [HIGH-VALUE] markiert,
 *   - Bestätigung an die anfragende Person.
 *
 * Wie bei Kurs- und Teamevent-Anfragen landen Name und E-Mail nicht im
 * Klartext in der Datenbank (nur Hash), Attribution nur nach Cookie-Zustimmung.
 * Fehlt die Migration, geht die Anfrage trotzdem per Mail an KursNavi.
 *
 * Wird aus api/send-lead.js aufgerufen (keine zusätzliche Serverless-Funktion).
 */

import { createHash, randomUUID } from 'crypto';
import { getEmailConfig, sendEmailOrThrow } from './email-config.js';
import { generateEmailHtml } from './email-template.js';
import { providerMessageIdFromSendResult } from './lead-email-delivery.js';
import { LEAD_ALERT_RECIPIENT } from './lead-admin-alert.js';
import { escapeHtml } from './lead-provider-email.js';
import { cleanText, hashClientIp } from './team-event-concierge.js';
import {
  CAMP_FINDER_FIELD_LIMITS,
  CAMP_INTERESTS,
  CAMP_LEAD_INTENTS,
  FERIENCAMPS_PATH,
  getCampFinderFormat,
  getCampFinderHoliday,
  getCampRequesterType,
  normalizeCampInterests,
  validateCampFinderForm,
} from '../../src/lib/feriencamps.js';

const EMAIL_RATE_LIMIT_MINUTES = 5;
const IP_RATE_LIMIT_PER_HOUR = 8;
const MIGRATION_FILE = '20261230120000_feriencamps.sql';

/** Nur /feriencamps bzw. /feriencamps/{kanton} — landet als Link in Mails. */
const SOURCE_PATH_PATTERN = /^\/feriencamps(?:\/[a-z-]{2,40})?$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function row(label, value) {
  if (value === undefined || value === null || value === '') return '';
  return `<tr><td style="padding:6px 12px 6px 0; color:#6B7280; vertical-align:top; white-space:nowrap;">${escapeHtml(label)}:</td><td style="padding:6px 0;"><strong>${escapeHtml(value)}</strong></td></tr>`;
}

function interestLabels(keys) {
  return keys.map((key) => CAMP_INTERESTS.find((option) => option.key === key)?.label).filter(Boolean);
}

/**
 * Prüft und normalisiert den Request-Body.
 *
 * @returns {{ok: true, value: object} | {ok: false, error: string}}
 */
export function normalizeCampFinderRequest(body = {}) {
  const value = {
    requesterType: cleanText(body.requesterType, 30),
    region: cleanText(body.region, 80),
    holiday: cleanText(body.holiday, 30),
    childAges: cleanText(body.childAges, CAMP_FINDER_FIELD_LIMITS.childAges),
    format: cleanText(body.format, 30),
    interests: normalizeCampInterests(body.interests),
    name: cleanText(body.name, CAMP_FINDER_FIELD_LIMITS.name),
    email: cleanText(body.email, 320)?.toLowerCase() || null,
    sourcePath: typeof body.sourcePath === 'string' && SOURCE_PATH_PATTERN.test(body.sourcePath)
      ? body.sourcePath
      : FERIENCAMPS_PATH,
    eventId: typeof body.eventId === 'string' && UUID_PATTERN.test(body.eventId) ? body.eventId : null,
  };
  const errors = validateCampFinderForm(value);
  const first = Object.values(errors)[0];
  if (first) return { ok: false, error: first.message };
  const requester = getCampRequesterType(value.requesterType);
  return {
    ok: true,
    value: {
      ...value,
      requester,
      holidayOption: getCampFinderHoliday(value.holiday),
      formatOption: getCampFinderFormat(value.format),
      interestLabels: interestLabels(value.interests),
    },
  };
}

/** Lead-Zeile für public.leads — ohne Klartext-Kontaktdaten. */
export function buildCampFinderLeadRow({ request, emailHash, ipHash, eventId, attributionFields = {} }) {
  return {
    course_id: null,
    provider_id: null,
    requester_email_hash: emailHash,
    ...(ipHash ? { requester_ip_hash: ipHash } : {}),
    event_id: eventId,
    lead_intent: request.requester.intent,
    course_topic_snapshot: request.interestLabels.join(', ') || null,
    course_region_snapshot: request.region,
    request_details: {
      requester_type: request.requester.key,
      region: request.region,
      holiday: request.holidayOption.key,
      child_ages: request.childAges,
      format: request.formatOption.key,
      interests: request.interests,
      source_path: request.sourcePath,
    },
    status: 'pending',
    email_delivery_status: 'pending',
    ...attributionFields,
  };
}

export function buildCampFinderSubject(request) {
  const prefix = request.requester.highValue ? '[HIGH-VALUE] ' : '';
  return `${prefix}Feriencamp-Anfrage: ${request.requester.label}, ${request.region}, ${request.holidayOption.label}`;
}

/** Inhalt der Mail an KursNavi. */
export function buildCampFinderEmailBody({ request, leadId, attributionFields = {}, leadStored = true, baseUrl = '' }) {
  const source = [attributionFields.attribution_source, attributionFields.attribution_medium].filter(Boolean).join(' / ');
  return `
    <p><strong>Neue Feriencamp-Anfrage</strong> von ${escapeHtml(`${baseUrl}${request.sourcePath}`)}. Bitte innert 24–48 Stunden 2–3 passende Camps vorschlagen.</p>
    ${request.requester.highValue ? '<p style="color:#B45309;"><strong>HIGH-VALUE:</strong> mehrere Kinder bzw. Firmenanfrage.</p>' : ''}
    <table style="border-collapse:collapse; margin:16px 0;">
      ${row('Wer fragt an', request.requester.label)}
      ${row('Name', request.name)}
      ${row('E-Mail', request.email)}
      ${row('Kanton / Region', request.region)}
      ${row('Ferienzeit', request.holidayOption.label)}
      ${row('Alter', request.childAges)}
      ${row('Format', request.formatOption.label)}
      ${row('Interessen', request.interestLabels.join(', ') || 'nicht angegeben')}
      ${row('Lead-ID', leadId)}
      ${row('Quelle', source)}
      ${row('Kampagne', attributionFields.attribution_campaign)}
      ${row('gclid', attributionFields.attribution_gclid)}
      ${row('Einstiegsseite', attributionFields.attribution_landing_page)}
    </table>
    ${leadStored ? '' : `<p style="color:#B91C1C; font-size:14px; margin-top:16px;"><strong>Hinweis:</strong> Die Anfrage konnte nicht in der Datenbank gespeichert werden (Migration ${MIGRATION_FILE} eingespielt?). Diese Mail ist die einzige Kopie.</p>`}
    <p style="color:#6B7280; font-size:14px; margin-top:16px;">Antworten auf diese Mail gehen direkt an die anfragende Person.</p>
  `;
}

/**
 * @param {object} params
 * @param {object} params.req
 * @param {object} params.res
 * @param {object} params.supabase  Service-Role-Client
 * @param {object} params.resend
 * @param {Function} params.normalizeAttribution  aus api/send-lead.js
 * @param {string} params.baseUrl
 */
export async function handleCampFinder({ req, res, supabase, resend, normalizeAttribution, baseUrl }) {
  const body = req.body || {};

  // Honeypot — gleiche stille 200 wie bei Kursanfragen.
  if (body._company) return res.status(200).json({ success: true });

  const normalized = normalizeCampFinderRequest(body);
  if (!normalized.ok) return res.status(400).json({ error: normalized.error });
  const request = normalized.value;

  const salt = process.env.LEAD_HASH_SALT;
  if (!salt) {
    console.error('camp-finder: LEAD_HASH_SALT env var is missing');
    return res.status(500).json({ error: 'Server-Konfigurationsfehler' });
  }

  const emailHash = createHash('sha256').update(request.email + salt).digest('hex');
  const ipHash = hashClientIp(req, salt);
  const eventId = request.eventId || randomUUID();
  const attributionFields = normalizeAttribution(body.attribution, body.analyticsConsent === true);
  const since = (minutes) => new Date(Date.now() - minutes * 60 * 1000).toISOString();

  // Rate-Limits wie bei Kursanfragen, fail-closed.
  const { count: recentCount, error: rateError } = await supabase
    .from('leads')
    .select('id', { count: 'exact', head: true })
    .eq('requester_email_hash', emailHash)
    .in('lead_intent', CAMP_LEAD_INTENTS)
    .gte('created_at', since(EMAIL_RATE_LIMIT_MINUTES));
  if (rateError) {
    console.error('camp-finder: Rate-Limit-Abfrage fehlgeschlagen', rateError.message);
    return res.status(429).json({ error: 'Anfragen sind gerade nicht möglich. Bitte versuche es in ein paar Minuten erneut.' });
  }
  if (recentCount > 0) {
    return res.status(429).json({ error: 'Deine Anfrage ist schon bei uns. Bitte warte einige Minuten vor dem nächsten Senden.' });
  }
  if (ipHash) {
    const { count: ipCount, error: ipError } = await supabase
      .from('leads')
      .select('id', { count: 'exact', head: true })
      .eq('requester_ip_hash', ipHash)
      .gte('created_at', since(60));
    if (!ipError && ipCount >= IP_RATE_LIMIT_PER_HOUR) {
      return res.status(429).json({ error: 'Zu viele Anfragen in kurzer Zeit. Bitte versuche es später erneut.' });
    }
  }

  let leadRow = buildCampFinderLeadRow({ request, emailHash, ipHash, eventId, attributionFields });
  let { data: lead, error: leadError } = await supabase.from('leads').insert(leadRow).select('id').single();
  // Ältere Datenbank ohne IP-Hash- bzw. Detailspalte: ohne diese Felder erneut versuchen.
  for (const column of ['requester_ip_hash', 'request_details']) {
    if (leadError && new RegExp(column, 'i').test(leadError.message || '') && column in leadRow) {
      const { [column]: _ignored, ...rest } = leadRow;
      leadRow = rest;
      ({ data: lead, error: leadError } = await supabase.from('leads').insert(leadRow).select('id').single());
    }
  }
  const leadId = lead?.id || null;
  if (leadError || !leadId) {
    console.error('camp-finder: Lead konnte nicht gespeichert werden:', leadError?.message || 'no id');
  }

  const emailConfig = getEmailConfig();
  try {
    const sendResult = await sendEmailOrThrow(resend, 'camp-finder', {
      from: emailConfig.from,
      to: LEAD_ALERT_RECIPIENT,
      replyTo: request.email,
      subject: buildCampFinderSubject(request),
      html: generateEmailHtml(
        'Neue Feriencamp-Anfrage',
        buildCampFinderEmailBody({ request, leadId, attributionFields, leadStored: Boolean(leadId), baseUrl }),
        'Zum Dashboard'
      ),
    });
    if (leadId) {
      await supabase.from('leads').update({
        status: 'sent',
        email_delivery_status: 'accepted',
        email_provider_message_id: providerMessageIdFromSendResult(sendResult),
        email_delivery_updated_at: new Date().toISOString(),
      }).eq('id', leadId);
    }
  } catch (error) {
    console.error('camp-finder: Mail an KursNavi fehlgeschlagen:', error?.message || 'unknown error');
    if (leadId) {
      await supabase.from('leads').update({
        status: 'failed',
        email_delivery_status: 'failed',
        email_delivery_updated_at: new Date().toISOString(),
        email_delivery_error_code: 'send_failed',
      }).eq('id', leadId);
    }
    return res.status(500).json({ error: `Anfrage konnte nicht gesendet werden. Bitte versuche es später erneut oder schreib an ${emailConfig.supportEmail}.` });
  }

  // Bestätigung an die anfragende Person — Fehler hier ändern die Antwort nicht.
  let confirmationEmailSent = false;
  try {
    await sendEmailOrThrow(resend, 'camp-finder-confirmation', {
      from: emailConfig.from,
      to: request.email,
      replyTo: emailConfig.supportEmail,
      subject: 'Deine Feriencamp-Anfrage bei KursNavi',
      html: generateEmailHtml('Danke für deine Feriencamp-Anfrage', `
        <p>Hallo ${escapeHtml(request.name)}</p>
        <p>Wir haben deine Anfrage erhalten (${escapeHtml(request.region)}, ${escapeHtml(request.holidayOption.label)}, Alter: ${escapeHtml(request.childAges)}).</p>
        <p>Wir melden uns in der Regel innert 24–48 Stunden mit 2–3 passenden Camp-Vorschlägen.</p>
        <p style="color:#6B7280; font-size:14px;">Fragen oder Ergänzungen? Antworte einfach auf diese E-Mail.</p>
      `, 'Feriencamps ansehen', `${baseUrl}${request.sourcePath}`),
    });
    confirmationEmailSent = true;
    if (leadId) {
      await supabase.from('leads').update({ requester_confirmation_sent_at: new Date().toISOString() }).eq('id', leadId);
    }
  } catch (error) {
    console.error('camp-finder: Bestätigung fehlgeschlagen:', error?.message || 'unknown error');
  }

  return res.status(200).json({
    success: true,
    lead_id: leadId,
    event_id: eventId,
    confirmation_email_sent: confirmationEmailSent,
  });
}
