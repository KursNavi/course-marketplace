/**
 * Zentrale Teamevent-Anfrage von /teamevents-kreativ ("Concierge").
 *
 * Anders als eine Kursanfrage gehört sie zu keinem Kurs und keinem Anbieter:
 * KursNavi sucht selbst 2–3 passende Ateliers. Deshalb
 *   - Lead in public.leads mit lead_intent = 'team_event_concierge',
 *     course_id = NULL und provider_id = NULL (Migration
 *     20261212120000_lead_team_event_concierge.sql),
 *   - Mail mit ALLEN Angaben an info@kursnavi.ch (Antworten gehen direkt an
 *     die anfragende Person),
 *   - Bestätigung an die anfragende Person.
 *
 * Wie bei Kursanfragen landen Name und E-Mail nicht im Klartext in der
 * Datenbank (nur Hash), Attribution nur nach Cookie-Zustimmung.
 *
 * Fehlt die Migration, scheitert der Insert. Die Anfrage geht dann trotzdem
 * per Mail an KursNavi (mit Hinweis) — eine verlorene Gruppenanfrage wäre
 * schlimmer als ein fehlender Statistik-Datensatz.
 *
 * Wird aus api/send-lead.js aufgerufen (keine zusätzliche Serverless-Funktion).
 */

import { createHash, randomUUID } from 'crypto';
import { getEmailConfig, sendEmailOrThrow } from './email-config.js';
import { generateEmailHtml } from './email-template.js';
import { providerMessageIdFromSendResult } from './lead-email-delivery.js';
import { LEAD_ALERT_RECIPIENT } from './lead-admin-alert.js';
import {
  getTeamEventGroupSize,
  LEAD_INTENT_TEAM_EVENT_CONCIERGE,
  TEAM_EVENT_FIELD_LIMITS,
  TEAM_EVENT_LANDING_PATH,
  validateTeamEventConciergeForm,
} from '../../src/lib/teamEventLanding.js';

/** Gleiche Grenzen wie bei Kursanfragen. */
const EMAIL_RATE_LIMIT_MINUTES = 5;
const IP_RATE_LIMIT_PER_HOUR = 8;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function cleanText(value, maxLength = 255) {
  if (typeof value !== 'string') return null;
  const cleaned = Array.from(value, (character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127 ? ' ' : character;
  }).join('').replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, maxLength) : null;
}

/** Wie cleanText, behält aber Zeilenumbrüche (Nachrichtenfeld). */
function cleanMessage(value, maxLength) {
  if (typeof value !== 'string') return null;
  const cleaned = value
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => cleanText(line, maxLength) || '')
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return cleaned ? cleaned.slice(0, maxLength) : null;
}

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

export function hashClientIp(req, salt) {
  const forwarded = req?.headers?.['x-forwarded-for'];
  const raw = Array.isArray(forwarded) ? forwarded[0] : String(forwarded || '');
  const ip = raw.split(',')[0].trim() || String(req?.socket?.remoteAddress || '').trim();
  if (!ip) return null;
  return createHash('sha256').update(ip + salt).digest('hex');
}

/**
 * Prüft und normalisiert den Request-Body.
 *
 * @returns {{ok: true, value: object} | {ok: false, error: string}}
 */
export function normalizeConciergeRequest(body = {}) {
  const value = {
    name: cleanText(body.name, TEAM_EVENT_FIELD_LIMITS.name),
    email: cleanText(body.email, 320)?.toLowerCase() || null,
    region: cleanText(body.region, 80),
    groupSize: cleanText(body.groupSize, 20),
    topic: cleanText(body.topic, TEAM_EVENT_FIELD_LIMITS.topic),
    preferredDate: cleanText(body.preferredDate, TEAM_EVENT_FIELD_LIMITS.preferredDate),
    message: cleanMessage(body.message, TEAM_EVENT_FIELD_LIMITS.message),
    eventId: typeof body.eventId === 'string' && UUID_PATTERN.test(body.eventId) ? body.eventId : null,
  };
  const errors = validateTeamEventConciergeForm(value);
  const first = Object.values(errors)[0];
  if (first) return { ok: false, error: first.message };
  return { ok: true, value: { ...value, groupSizeOption: getTeamEventGroupSize(value.groupSize) } };
}

/** Lead-Zeile für public.leads — ohne Klartext-Kontaktdaten. */
export function buildConciergeLeadRow({ request, emailHash, ipHash, eventId, attributionFields = {} }) {
  return {
    course_id: null,
    provider_id: null,
    requester_email_hash: emailHash,
    ...(ipHash ? { requester_ip_hash: ipHash } : {}),
    event_id: eventId,
    lead_intent: LEAD_INTENT_TEAM_EVENT_CONCIERGE,
    group_size_estimate: request.groupSizeOption.estimate,
    course_topic_snapshot: request.topic,
    course_region_snapshot: request.region,
    status: 'pending',
    email_delivery_status: 'pending',
    ...attributionFields,
  };
}

/** Inhalt der Concierge-Mail an KursNavi. */
export function buildConciergeEmailBody({ request, leadId, attributionFields = {}, leadStored = true, baseUrl = '' }) {
  const source = [attributionFields.attribution_source, attributionFields.attribution_medium].filter(Boolean).join(' / ');
  return `
    <p><strong>Neue zentrale Teamevent-Anfrage</strong> von ${escapeHtml(`${baseUrl}${TEAM_EVENT_LANDING_PATH}`)}. Bitte innert 24 Stunden 2–3 passende Ateliers vorschlagen.</p>
    <table style="border-collapse:collapse; margin:16px 0;">
      ${row('Name', request.name)}
      ${row('E-Mail', request.email)}
      ${row('Kanton / Region', request.region)}
      ${row('Gruppengrösse', request.groupSizeOption.label)}
      ${row('Wunschthema', request.topic || 'nicht angegeben')}
      ${row('Ungefähres Datum', request.preferredDate || 'nicht angegeben')}
      ${row('Lead-ID', leadId)}
      ${row('Quelle', source)}
      ${row('Kampagne', attributionFields.attribution_campaign)}
      ${row('Einstiegsseite', attributionFields.attribution_landing_page)}
    </table>
    ${request.message ? `<div style="background:#F9FAFB; padding:12px 16px; border-radius:8px;"><p style="margin:0 0 6px; color:#6B7280; font-size:13px; font-weight:600;">Nachricht:</p><p style="margin:0;">${escapeHtml(request.message).replace(/\n/g, '<br>')}</p></div>` : ''}
    ${leadStored ? '' : '<p style="color:#B91C1C; font-size:14px; margin-top:16px;"><strong>Hinweis:</strong> Die Anfrage konnte nicht in der Datenbank gespeichert werden (Migration 20261212120000_lead_team_event_concierge.sql eingespielt?). Diese Mail ist die einzige Kopie.</p>'}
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
export async function handleTeamEventConcierge({ req, res, supabase, resend, normalizeAttribution, baseUrl }) {
  const body = req.body || {};

  // Honeypot — gleiche stille 200 wie bei Kursanfragen.
  if (body._company) return res.status(200).json({ success: true });

  const normalized = normalizeConciergeRequest(body);
  if (!normalized.ok) return res.status(400).json({ error: normalized.error });
  const request = normalized.value;

  const salt = process.env.LEAD_HASH_SALT;
  if (!salt) {
    console.error('team-event-concierge: LEAD_HASH_SALT env var is missing');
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
    .eq('lead_intent', LEAD_INTENT_TEAM_EVENT_CONCIERGE)
    .gte('created_at', since(EMAIL_RATE_LIMIT_MINUTES));
  if (rateError) {
    console.error('team-event-concierge: Rate-Limit-Abfrage fehlgeschlagen', rateError.message);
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

  const leadRow = buildConciergeLeadRow({ request, emailHash, ipHash, eventId, attributionFields });
  let { data: lead, error: leadError } = await supabase.from('leads').insert(leadRow).select('id').single();
  if (leadError && /requester_ip_hash/i.test(leadError.message || '')) {
    const { requester_ip_hash: _ignored, ...withoutIp } = leadRow;
    ({ data: lead, error: leadError } = await supabase.from('leads').insert(withoutIp).select('id').single());
  }
  const leadId = lead?.id || null;
  if (leadError || !leadId) {
    // Nur Meldung, keine Inhalte der Anfrage.
    console.error('team-event-concierge: Lead konnte nicht gespeichert werden:', leadError?.message || 'no id');
  }

  const emailConfig = getEmailConfig();
  try {
    const sendResult = await sendEmailOrThrow(resend, 'team-event-concierge', {
      from: emailConfig.from,
      to: LEAD_ALERT_RECIPIENT,
      replyTo: request.email,
      subject: `Teamevent-Anfrage: ${request.groupSizeOption.label}, ${request.region}${request.topic ? ` – ${request.topic}` : ''}`,
      html: generateEmailHtml(
        'Neue Teamevent-Anfrage',
        buildConciergeEmailBody({ request, leadId, attributionFields, leadStored: Boolean(leadId), baseUrl }),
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
    console.error('team-event-concierge: Mail an KursNavi fehlgeschlagen:', error?.message || 'unknown error');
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
    await sendEmailOrThrow(resend, 'team-event-concierge-confirmation', {
      from: emailConfig.from,
      to: request.email,
      replyTo: emailConfig.supportEmail,
      subject: 'Deine Teamevent-Anfrage bei KursNavi',
      html: generateEmailHtml('Danke für deine Teamevent-Anfrage', `
        <p>Hallo ${escapeHtml(request.name)}</p>
        <p>Wir haben deine Anfrage erhalten und suchen jetzt 2–3 passende Ateliers für deine Gruppe (${escapeHtml(request.groupSizeOption.label)}, ${escapeHtml(request.region)}). Du hörst in der Regel innert 24–48 Stunden von uns.</p>
        <p style="color:#6B7280; font-size:14px;">Fragen oder Ergänzungen? Antworte einfach auf diese E-Mail.</p>
      `, 'Workshops ansehen', `${baseUrl}${TEAM_EVENT_LANDING_PATH}`),
    });
    confirmationEmailSent = true;
    if (leadId) {
      await supabase.from('leads').update({ requester_confirmation_sent_at: new Date().toISOString() }).eq('id', leadId);
    }
  } catch (error) {
    console.error('team-event-concierge: Bestätigung fehlgeschlagen:', error?.message || 'unknown error');
  }

  return res.status(200).json({
    success: true,
    lead_id: leadId,
    event_id: eventId,
    confirmation_email_sent: confirmationEmailSent,
  });
}
