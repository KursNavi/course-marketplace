/**
 * Feriencamp-Radar: kostenloser Saison-Alert für Eltern (/feriencamps).
 *
 *   POST /api/camp-radar                           Anmeldung (Kanton, Alter, E-Mail)
 *   GET  /api/camp-radar/unsubscribe?token=…       1-Klick-Abmeldung aus der Mail
 *   POST /api/camp-radar/unsubscribe?token=…       dasselbe als List-Unsubscribe-Post
 *
 * (vercel.json schreibt /api/camp-radar/unsubscribe auf ?action=unsubscribe um.)
 *
 * Datenschutz: Die Tabelle public.camp_radar_subscriptions hat RLS ohne
 * jede Policy — Browser können weder lesen noch schreiben. Geschrieben wird
 * nur hier mit der Service-Role. Die E-Mail-Adresse muss im Klartext liegen
 * (sonst kann der Radar nichts senden); die IP nur als gesalzener Hash für das
 * Rate-Limit. Abmelden setzt status = 'unsubscribed'.
 *
 * Schutz gegen Missbrauch: Honeypot, höchstens RADAR_IP_LIMIT_PER_HOUR
 * Anmeldungen pro IP und Stunde, und dieselbe Adresse bekommt für denselben
 * Kanton höchstens alle RADAR_RESEND_MINUTES eine Bestätigungsmail.
 */

import { createClient } from '@supabase/supabase-js';
import { Resend } from 'resend';
import { getEmailConfig, sendEmailOrThrow } from './_lib/email-config.js';
import { generateEmailHtml } from './_lib/email-template.js';
import { getBaseUrl } from './_lib/base-url.js';
import { LEAD_ALERT_RECIPIENT } from './_lib/lead-admin-alert.js';
import { escapeHtml } from './_lib/lead-provider-email.js';
import { cleanText, hashClientIp } from './_lib/team-event-concierge.js';
import {
  CAMP_AGE_GROUPS,
  CAMP_HOLIDAYS,
  FERIENCAMPS_PATH,
  getCampCantonBySlug,
  getCampCantonPath,
  validateCampRadarForm,
} from '../src/lib/feriencamps.js';

export const RADAR_TABLE = 'camp_radar_subscriptions';
const RADAR_IP_LIMIT_PER_HOUR = 5;
const RADAR_RESEND_MINUTES = 10;
const TOKEN_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SOURCE_PATH_PATTERN = /^\/feriencamps(?:\/[a-z-]{2,40})?$/;

export function buildUnsubscribeUrl(baseUrl, token) {
  return `${baseUrl}/api/camp-radar/unsubscribe?token=${encodeURIComponent(token)}`;
}

/** @returns {{ok: true, value: object} | {ok: false, error: string}} */
export function normalizeRadarRequest(body = {}) {
  const holiday = cleanText(body.holidayPreference, 20);
  const value = {
    canton: cleanText(body.canton, 40)?.toLowerCase() || null,
    ageGroup: cleanText(body.ageGroup, 10),
    email: cleanText(body.email, 320)?.toLowerCase() || null,
    holidayPreference: CAMP_HOLIDAYS.some((option) => option.key === holiday) ? holiday : null,
    sourcePath: typeof body.sourcePath === 'string' && SOURCE_PATH_PATTERN.test(body.sourcePath) ? body.sourcePath : FERIENCAMPS_PATH,
  };
  const first = Object.values(validateCampRadarForm(value))[0];
  if (first) return { ok: false, error: first.message };
  return { ok: true, value };
}

function sendHtml(res, status, title, message, baseUrl) {
  const html = `<!doctype html>
<html lang="de">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex,nofollow" />
    <title>${escapeHtml(title)} | KursNavi</title>
  </head>
  <body style="margin:0;font-family:Helvetica,Arial,sans-serif;background:#FAF8F5;color:#1F2937;">
    <main style="max-width:560px;margin:48px auto;padding:32px 24px;background:#fff;border-radius:16px;">
      <h1 style="margin:0 0 12px;font-size:24px;">${escapeHtml(title)}</h1>
      <p style="margin:0 0 24px;line-height:1.6;color:#4B5563;">${escapeHtml(message)}</p>
      <a href="${escapeHtml(`${baseUrl}${FERIENCAMPS_PATH}`)}" style="display:inline-block;padding:12px 20px;border-radius:999px;background:#F97316;color:#fff;font-weight:bold;text-decoration:none;">Zu den Feriencamps</a>
    </main>
  </body>
</html>`;
  res.setHeader?.('Content-Type', 'text/html; charset=utf-8');
  res.setHeader?.('Cache-Control', 'no-store');
  res.setHeader?.('X-Robots-Tag', 'noindex');
  return res.status(status).send(html);
}

export async function handleUnsubscribe({ req, res, supabase, baseUrl }) {
  const token = String(req.query?.token || '').trim();
  if (!TOKEN_PATTERN.test(token)) {
    return sendHtml(res, 400, 'Link ungültig', 'Dieser Abmeldelink ist unvollständig. Bitte öffne den Link direkt aus der E-Mail.', baseUrl);
  }
  const { data, error } = await supabase
    .from(RADAR_TABLE)
    .update({ status: 'unsubscribed', unsubscribed_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq('unsubscribe_token', token)
    .select('id');
  if (error) {
    console.error('camp-radar: Abmeldung fehlgeschlagen:', error.message);
    return sendHtml(res, 500, 'Abmeldung gerade nicht möglich', 'Bitte versuche es später erneut oder schreib uns an info@kursnavi.ch.', baseUrl);
  }
  if (!data || data.length === 0) {
    return sendHtml(res, 404, 'Link nicht gefunden', 'Zu diesem Link gibt es keine Anmeldung (mehr). Du erhältst keine Feriencamp-Radar-Mails.', baseUrl);
  }
  return sendHtml(res, 200, 'Du bist abgemeldet', 'Du erhältst ab sofort keine Feriencamp-Radar-Mails mehr. Du kannst den Radar jederzeit wieder aktivieren.', baseUrl);
}

export async function handleSubscribe({ req, res, supabase, resend, baseUrl }) {
  const body = req.body || {};
  if (body._company) return res.status(200).json({ success: true });

  const normalized = normalizeRadarRequest(body);
  if (!normalized.ok) return res.status(400).json({ error: normalized.error });
  const request = normalized.value;
  const canton = getCampCantonBySlug(request.canton);
  const ageGroup = CAMP_AGE_GROUPS.find((group) => group.key === request.ageGroup);

  const salt = process.env.LEAD_HASH_SALT;
  if (!salt) {
    console.error('camp-radar: LEAD_HASH_SALT env var is missing');
    return res.status(500).json({ error: 'Server-Konfigurationsfehler' });
  }
  const ipHash = hashClientIp(req, salt);
  const now = new Date();
  const since = (minutes) => new Date(now.getTime() - minutes * 60 * 1000).toISOString();

  // Rate-Limit pro IP, fail-closed.
  if (ipHash) {
    const { count, error } = await supabase
      .from(RADAR_TABLE)
      .select('id', { count: 'exact', head: true })
      .eq('ip_hash', ipHash)
      .gte('updated_at', since(60));
    if (error) {
      console.error('camp-radar: Rate-Limit-Abfrage fehlgeschlagen:', error.message);
      return res.status(503).json({ error: 'Der Radar ist gerade nicht verfügbar. Bitte versuche es später erneut.' });
    }
    if (count >= RADAR_IP_LIMIT_PER_HOUR) {
      return res.status(429).json({ error: 'Zu viele Anmeldungen in kurzer Zeit. Bitte versuche es später erneut.' });
    }
  }

  // Gerade erst angemeldet? Dann still bestätigen, ohne zweite Mail.
  const { data: existing } = await supabase
    .from(RADAR_TABLE)
    .select('id, status, updated_at')
    .eq('email', request.email)
    .eq('canton', canton.slug)
    .maybeSingle();
  if (existing?.status === 'active'
    && new Date(existing.updated_at).getTime() >= now.getTime() - RADAR_RESEND_MINUTES * 60 * 1000) {
    return res.status(200).json({ success: true, already_active: true });
  }

  const { data: subscription, error: upsertError } = await supabase
    .from(RADAR_TABLE)
    .upsert({
      email: request.email,
      canton: canton.slug,
      child_age_group: ageGroup.key,
      holiday_preference: request.holidayPreference,
      status: 'active',
      source_path: request.sourcePath,
      consent_at: now.toISOString(),
      unsubscribed_at: null,
      updated_at: now.toISOString(),
      ...(ipHash ? { ip_hash: ipHash } : {}),
    }, { onConflict: 'email,canton' })
    .select('id, unsubscribe_token')
    .single();
  if (upsertError || !subscription?.unsubscribe_token) {
    console.error('camp-radar: Anmeldung konnte nicht gespeichert werden:', upsertError?.message || 'no token');
    return res.status(500).json({ error: 'Der Radar konnte nicht aktiviert werden. Bitte versuche es später erneut.' });
  }

  const emailConfig = getEmailConfig();
  const unsubscribeUrl = buildUnsubscribeUrl(baseUrl, subscription.unsubscribe_token);
  try {
    await sendEmailOrThrow(resend, 'camp-radar-confirmation', {
      from: emailConfig.from,
      to: request.email,
      replyTo: emailConfig.supportEmail,
      subject: `Feriencamp-Radar für ${canton.label} ist aktiv`,
      headers: {
        'List-Unsubscribe': `<${unsubscribeUrl}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
      html: generateEmailHtml('Dein Feriencamp-Radar ist aktiv', `
        <p>Hallo</p>
        <p>Ab jetzt senden wir dir jeweils 6 Wochen vor den Sport-, Frühlings-, Sommer- und Herbstferien die besten freien Feriencamps im Kanton <strong>${escapeHtml(canton.label)}</strong> für Kinder von <strong>${escapeHtml(ageGroup.label)}</strong>.</p>
        <p style="color:#6B7280; font-size:14px;">Du hast dich nicht selbst angemeldet oder möchtest keine Mails mehr? <a href="${escapeHtml(unsubscribeUrl)}">Mit 1 Klick abmelden</a>.</p>
      `, 'Feriencamps ansehen', `${baseUrl}${getCampCantonPath(canton.slug)}`),
    });
  } catch (error) {
    console.error('camp-radar: Bestätigung fehlgeschlagen:', error?.message || 'unknown error');
  }

  // Kurze Admin-Notiz — ohne E-Mail-Adresse, Fehler ändern die Antwort nicht.
  try {
    const { count: activeInCanton } = await supabase
      .from(RADAR_TABLE)
      .select('id', { count: 'exact', head: true })
      .eq('canton', canton.slug)
      .eq('status', 'active');
    await sendEmailOrThrow(resend, 'camp-radar-admin-note', {
      from: emailConfig.from,
      to: LEAD_ALERT_RECIPIENT,
      subject: `Feriencamp-Radar: neue Anmeldung ${canton.label} (${ageGroup.label})`,
      html: generateEmailHtml('Neue Feriencamp-Radar-Anmeldung', `
        <p>Kanton: <strong>${escapeHtml(canton.label)}</strong><br>Alter: <strong>${escapeHtml(ageGroup.label)}</strong><br>Seite: ${escapeHtml(request.sourcePath)}</p>
        <p>Aktive Radar-Abos im Kanton ${escapeHtml(canton.label)}: <strong>${Number.isFinite(activeInCanton) ? activeInCanton : 'unbekannt'}</strong></p>
      `, 'Zu den Feriencamps', `${baseUrl}${FERIENCAMPS_PATH}`),
    });
  } catch (error) {
    console.error('camp-radar: Admin-Notiz fehlgeschlagen:', error?.message || 'unknown error');
  }

  return res.status(200).json({ success: true });
}

export default async function handler(req, res) {
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const baseUrl = getBaseUrl(req);
  try {
    if (req.query?.action === 'unsubscribe') {
      if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
      return await handleUnsubscribe({ req, res, supabase, baseUrl });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    return await handleSubscribe({ req, res, supabase, resend: new Resend(process.env.RESEND_API_KEY), baseUrl });
  } catch (error) {
    console.error('camp-radar error:', error?.message || error);
    return res.status(500).json({ error: 'Der Radar ist gerade nicht verfügbar. Bitte versuche es später erneut.' });
  }
}
