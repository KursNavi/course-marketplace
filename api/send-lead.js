import { createClient } from '@supabase/supabase-js';
import { Resend } from 'resend';
import { createHash, randomUUID } from 'crypto';
import { getEmailConfig, resolveUserEmail, sendEmailOrThrow } from './_lib/email-config.js';
import { encryptLeadMessage, normalizeLeadMessage } from './_lib/lead-message-crypto.js';
import { providerMessageIdFromSendResult } from './_lib/lead-email-delivery.js';
import { getBaseUrl } from './_lib/base-url.js';
import { buildCanonicalCoursePath } from '../src/lib/courseUrl.js';
import { withPrimaryCategories } from './_lib/course-categories.js';
import { generateEmailHtml } from './_lib/email-template.js';
import { sendLeadDeliveryAlert, sendTeamEventLeadNotice } from './_lib/lead-admin-alert.js';
import {
  buildCourseLinkHtml,
  buildFullLeadEmailBody,
  defaultLeadMessage,
  escapeHtml,
  intentLabelFor,
} from './_lib/lead-provider-email.js';
import {
  buildLeadPreviewEmail,
  buildDeclinePageUrl,
  buildReplyPageUrl,
  buildUnlockUrl,
  createUnlockToken,
  encryptLeadContact,
  evaluateLeadQuota,
  LEAD_UNLOCK_STATUS_LOCKED,
  sendLockedLeadAdminNotice,
} from './_lib/lead-paywall.js';
import { effectiveLeadTier, leadUnlockPriceCents } from '../src/lib/leadPaywall.js';
import { handleTeamEventConcierge } from './_lib/team-event-concierge.js';
import { handleCampFinder } from './_lib/camp-finder.js';
import {
  leadParticipantsLabel,
  leadTimeframeLabel,
  normalizeLeadParticipants,
  normalizeLeadTimeframe,
} from '../src/lib/leadForm.js';
import { LEAD_INTENT_TEAM_EVENT_CONCIERGE } from '../src/lib/teamEventLanding.js';
import { CAMP_LEAD_INTENTS } from '../src/lib/feriencamps.js';

/** Aufbewahrungsfrist des Anfragetextes. Der Lead-Datensatz selbst bleibt. */
const MESSAGE_RETENTION_DAYS = 60;

/** Eine Anfrage pro Adresse und Kurs in diesem Fenster. */
const EMAIL_RATE_LIMIT_MINUTES = 5;

/**
 * Anfragen pro Absender-IP und Stunde, kursuebergreifend.
 * Grosszuegig genug fuer eine Person, die mehrere Kurse vergleicht — und eng
 * genug, dass Massenversand an Anbieter nicht funktioniert.
 */
const IP_RATE_LIMIT_PER_HOUR = 8;

/**
 * Salted Hash der Absender-IP — dieselbe Technik wie beim E-Mail-Hash:
 * begrenzt missbrauchbar, aber ausreichend, um Wiederholungen zu erkennen.
 * Die rohe IP wird nirgends gespeichert.
 */
function hashClientIp(req, salt) {
  const forwarded = req?.headers?.['x-forwarded-for'];
  const raw = Array.isArray(forwarded) ? forwarded[0] : String(forwarded || '');
  // Vercel haengt bei mehreren Proxies mehrere Adressen an; die erste ist der Client.
  const ip = raw.split(',')[0].trim() || String(req?.socket?.remoteAddress || '').trim();
  if (!ip) return null;
  return createHash('sha256').update(ip + salt).digest('hex');
}

const VALID_TIERS = ['basic', 'pro', 'premium', 'enterprise'];
// Ältere Werte bleiben gültig. Das Formular sendet heute team_event bzw.
// single_inquiry (Häkchen "Firmen-Teamevent / Privatgruppe").
const LEGACY_INTENTS = new Set(['availability', 'price_details', 'advice']);
const VALID_INTENTS = new Set([...LEGACY_INTENTS, 'team_event', 'single_inquiry']);

const GROUP_SIZE_MAX = 1000;

function normalizeGroupSize(value, intent) {
  if (intent !== 'team_event') return null;
  const size = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  return Number.isInteger(size) && size >= 1 && size <= GROUP_SIZE_MAX ? size : null;
}

/**
 * Spalten bzw. Werte, die erst mit einer neueren Migration existieren. Solange
 * die Migration nicht eingespielt ist, wird der Lead ohne sie gespeichert —
 * das Anfrageformular darf an einer fehlenden Migration nie scheitern.
 */
const PENDING_MIGRATION_FALLBACKS = [
  {
    // 20260930120000_add_lead_ip_hash.sql
    matches: (row, message) => 'requester_ip_hash' in row && /requester_ip_hash/i.test(message),
    strip: ({ requester_ip_hash: _ignored, ...row }) => row,
    warning: 'Spalte requester_ip_hash fehlt — Lead wird ohne IP-Hash gespeichert. Migration 20260930_add_lead_ip_hash.sql einspielen.',
  },
  {
    // 20261211120000_lead_team_event_intent.sql
    matches: (row, message) => /group_size_estimate|leads_lead_intent_check/i.test(message)
      && ('group_size_estimate' in row || (row.lead_intent && !LEGACY_INTENTS.has(row.lead_intent))),
    strip: ({ group_size_estimate: _ignored, ...row }) => ({
      ...row,
      lead_intent: LEGACY_INTENTS.has(row.lead_intent) ? row.lead_intent : null,
    }),
    warning: 'lead_intent team_event/single_inquiry oder group_size_estimate noch nicht freigeschaltet — Lead wird ohne diese Angaben gespeichert. Migration 20261211120000_lead_team_event_intent.sql einspielen.',
  },
  {
    // 20261214120000_lead_details_and_reply.sql
    matches: (row, message) => ('participants_bucket' in row || 'preferred_timeframe' in row)
      && /participants_bucket|preferred_timeframe/i.test(message),
    strip: ({ participants_bucket: _p, preferred_timeframe: _t, ...row }) => row,
    warning: 'Spalten participants_bucket/preferred_timeframe fehlen — Lead wird ohne diese Angaben gespeichert (die Mail zeigt sie trotzdem). Migration 20261214120000_lead_details_and_reply.sql einspielen.',
  },
];

function cleanText(value, maxLength = 255) {
  if (typeof value !== 'string') return null;
  const cleaned = Array.from(value, (character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127 ? ' ' : character;
  }).join('').replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, maxLength) : null;
}

function normalizeIntent(value) {
  const intent = cleanText(value, 40);
  return VALID_INTENTS.has(intent) ? intent : null;
}

function normalizeRecipientEmail(value) {
  const normalized = cleanText(value, 320)?.toLowerCase();
  return normalized && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) ? normalized : null;
}

function normalizeAttribution(value, consentGranted) {
  if (!consentGranted || !value || typeof value !== 'object') return {};

  return {
    attribution_source: cleanText(value.source, 120),
    attribution_medium: cleanText(value.medium, 120),
    attribution_campaign: cleanText(value.campaign, 180),
    attribution_term: cleanText(value.term, 180),
    attribution_content: cleanText(value.content, 180),
    attribution_landing_page: cleanText(value.landingPage, 500),
    attribution_referrer: cleanText(value.referrer, 500),
    attribution_device: cleanText(value.device, 40),
    attribution_gclid: cleanText(value.gclid, 200),
    attribution_gbraid: cleanText(value.gbraid, 200),
    attribution_wbraid: cleanText(value.wbraid, 200),
  };
}

/**
 * Normalisiert das Paket für den Snapshot am Lead.
 *
 * Gibt null zurück, wenn der Wert unbekannt ist. null bedeutet in der
 * Penalty-Logik "zählt nicht" — besser als ein geratenes 'basic', das den
 * Anbieter fälschlich abstufen würde.
 */
function normalizeTier(tier) {
  const normalized = String(tier || '').trim().toLowerCase();
  return VALID_TIERS.includes(normalized) ? normalized : null;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // Zentrale Teamevent-Anfrage von /teamevents-kreativ: kein Kurs, kein
  // Anbieter — eigener Ablauf (Mail an KursNavi statt an einen Anbieter).
  if (req.body?.intent === LEAD_INTENT_TEAM_EVENT_CONCIERGE) {
    try {
      return await handleTeamEventConcierge({
        req,
        res,
        supabase: createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY),
        resend: new Resend(process.env.RESEND_API_KEY),
        normalizeAttribution,
        baseUrl: getBaseUrl(req),
      });
    } catch (err) {
      console.error('send-lead (team_event_concierge) error:', err?.message || err);
      return res.status(500).json({ error: 'Anfrage konnte nicht gesendet werden. Bitte versuche es später erneut.' });
    }
  }

  // Feriencamp-Finder von /feriencamps: ebenfalls ohne Kurs und Anbieter.
  if (CAMP_LEAD_INTENTS.includes(req.body?.intent)) {
    try {
      return await handleCampFinder({
        req,
        res,
        supabase: createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY),
        resend: new Resend(process.env.RESEND_API_KEY),
        normalizeAttribution,
        baseUrl: getBaseUrl(req),
      });
    } catch (err) {
      console.error('send-lead (camp_finder) error:', err?.message || err);
      return res.status(500).json({ error: 'Anfrage konnte nicht gesendet werden. Bitte versuche es später erneut.' });
    }
  }

  const {
    courseId,
    name,
    email,
    message = '',
    phone = '',
    intent,
    groupSize,
    participants,
    timeframe,
    eventId,
    analyticsConsent = false,
    attribution,
    _company,
  } = req.body || {};

  // Honeypot: ein im Formular verstecktes Feld, das nur Bots ausfuellen.
  // Stille 200 — der Bot soll nicht lernen, dass er erkannt wurde.
  // Gleiches Verfahren wie in api/contact.js.
  if (_company) {
    return res.status(200).json({ success: true });
  }

  if (!courseId || !cleanText(name, 160)) {
    return res.status(400).json({ error: 'Fehlende Felder: courseId, name, email' });
  }

  // Die Formatpruefung gab es bisher nur fuer die Anbieteradresse. Ohne sie
  // legte ein direkter POST mit "abc" als Adresse einen Lead an; der Versand
  // scheiterte danach bei Resend, und der Aufrufer bekam einen 500er statt
  // einer klaren Rueckmeldung. Der Lead blieb als 'failed' liegen und
  // verfaelschte die Leadstatistik.
  const normalizedEmail = normalizeRecipientEmail(email);
  if (!normalizedEmail) {
    return res.status(400).json({ error: 'Bitte gib eine gültige E-Mail-Adresse an.' });
  }

  try {
    const supabase = createClient(
      process.env.SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    );
    const resend = new Resend(process.env.RESEND_API_KEY);
    const emailConfig = getEmailConfig();

    // 1. Kurs laden
    const { data: course, error: courseError } = await supabase
      .from('courses')
      .select('id, title, user_id, booking_type, category_area, canton, price, free_reason')
      .eq('id', courseId)
      .single();

    if (courseError && courseError.code !== 'PGRST116') {
      console.error('send-lead: Kursabfrage fehlgeschlagen', courseError);
      return res.status(500).json({ error: 'Kurs konnte nicht geladen werden' });
    }
    if (!course) {
      return res.status(404).json({ error: 'Kurs nicht gefunden' });
    }

    if (course.booking_type !== 'lead') {
      return res.status(400).json({ error: 'Dieser Kurs unterstützt keine Anfragen' });
    }

    // 2. Anbieter-E-Mail und aktuelles Paket holen
    // package_tier wird für den Snapshot am Lead gebraucht (provider_tier_at_lead).
    let teacherEmail = null;
    let leadEmail = null;
    let providerTier = null;
    let providerName = null;
    let quotaTier = 'basic';
    if (course.user_id) {
      const { data: teacherProfile } = await supabase
        .from('profiles')
        .select('email, lead_email, package_tier, package_expires_at, full_name')
        .eq('id', course.user_id)
        .single();
      teacherEmail = await resolveUserEmail(supabase, course.user_id, teacherProfile?.email);
      leadEmail = normalizeRecipientEmail(teacherProfile?.lead_email) || teacherEmail;
      providerTier = normalizeTier(teacherProfile?.package_tier);
      providerName = cleanText(teacherProfile?.full_name, 160);
      quotaTier = effectiveLeadTier(teacherProfile?.package_tier, teacherProfile?.package_expires_at);
    }

    if (!leadEmail) {
      console.error('send-lead: Keine Anbieter-E-Mail gefunden für Kurs', courseId);
      return res.status(500).json({ error: 'Anbieter-E-Mail nicht gefunden' });
    }

    // 3. Audit-Trail: Lead-Record anlegen (status=pending)
    const salt = process.env.LEAD_HASH_SALT;
    if (!salt) {
      console.error('send-lead: LEAD_HASH_SALT env var is missing');
      return res.status(500).json({ error: 'Server-Konfigurationsfehler' });
    }

    const normalizedName = cleanText(name, 160);
    const normalizedPhone = cleanText(phone, 80);
    const normalizedIntent = normalizeIntent(intent);
    const normalizedGroupSize = normalizeGroupSize(groupSize, normalizedIntent);
    // Optionale 1-Klick-Angaben; alles ausserhalb der festen Listen wird verworfen.
    const normalizedParticipants = normalizeLeadParticipants(participants);
    const normalizedTimeframe = normalizeLeadTimeframe(timeframe);
    const leadDetailLabels = {
      participantsLabel: leadParticipantsLabel(normalizedParticipants),
      timeframeLabel: leadTimeframeLabel(normalizedTimeframe),
    };
    const normalizedEventId = typeof eventId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(eventId)
      ? eventId
      : randomUUID();
    const attributionFields = normalizeAttribution(attribution, analyticsConsent === true);

    const emailHash = createHash('sha256')
      .update(normalizedEmail + salt)
      .digest('hex');
    const ipHash = hashClientIp(req, salt);

    // 3b. Rate-Limiting, zwei Stufen.
    //
    // Stufe 1 (bisher): eine Anfrage pro Adresse und Kurs alle 5 Minuten.
    // Diese Stufe allein war wirkungslos — mit wechselnder Absenderadresse
    // liess sich ein Anbieter unbegrenzt mit Fake-Anfragen zuspammen.
    //
    // Stufe 2 (neu): Anfragen pro Absender-IP und Stunde, kursuebergreifend.
    // Bewusst an der IP und NICHT am Kurs: Ein Limit pro Kurs liesse sich
    // umgekehrt missbrauchen, um die Anfragen eines Mitbewerbers gezielt zu
    // blockieren.
    //
    // Beide Stufen sind fail-closed. Bisher galt `if (!rlError && ...)` —
    // fiel die Zaehlabfrage aus, war gar kein Limit mehr aktiv.
    const seit = (minuten) => new Date(Date.now() - minuten * 60 * 1000).toISOString();

    const { count: recentCount, error: rlError } = await supabase
      .from('leads')
      .select('id', { count: 'exact', head: true })
      .eq('requester_email_hash', emailHash)
      .eq('course_id', courseId)
      .gte('created_at', seit(EMAIL_RATE_LIMIT_MINUTES));

    if (rlError) {
      console.error('send-lead: Rate-Limit-Abfrage fehlgeschlagen, Anfrage abgewiesen', rlError);
      return res.status(429).json({ error: 'Anfragen sind gerade nicht möglich. Bitte versuche es in ein paar Minuten erneut.' });
    }
    if (recentCount > 0) {
      return res.status(429).json({ error: 'Bitte warte einige Minuten vor dem nächsten Senden.' });
    }

    if (ipHash) {
      const { count: ipCount, error: ipError } = await supabase
        .from('leads')
        .select('id', { count: 'exact', head: true })
        .eq('requester_ip_hash', ipHash)
        .gte('created_at', seit(60));

      if (ipError) {
        // Solange die Migration 20260930_add_lead_ip_hash.sql nicht eingespielt
        // ist, kennt die Tabelle die Spalte nicht. Dann darf diese Stufe die
        // Anfrage NICHT abweisen — sonst faellt das Anfrageformular komplett
        // aus. Stufe 1 bleibt in jedem Fall aktiv.
        console.warn('send-lead: IP-Limit uebersprungen (Spalte requester_ip_hash fehlt?):', ipError.message);
      } else if (ipCount >= IP_RATE_LIMIT_PER_HOUR) {
        console.warn('send-lead: IP-Stundenlimit erreicht');
        return res.status(429).json({ error: 'Zu viele Anfragen in kurzer Zeit. Bitte versuche es später erneut.' });
      }
    }

    // 3c. Lead-Paywall: Ist das inklusive Anfrage-Kontingent des Anbieters
    // erschöpft, wird die Anfrage gesperrt gespeichert. Der Anbieter bekommt
    // dann nur eine Vorschau ohne Kontaktdaten und kann per 1-Klick
    // freischalten. Jeder Fehler hier (z. B. Migration fehlt, Schlüssel
    // fehlt) führt zum bisherigen Ablauf — eine Anfrage darf nie verloren
    // gehen, nur weil die Paywall nicht greifen kann.
    const normalizedMessage = normalizeLeadMessage(message);
    const quota = await evaluateLeadQuota({ supabase, providerId: course.user_id, tier: quotaTier });
    if (quota.error) {
      console.warn('send-lead: Kontingent nicht prüfbar, Anfrage wird regulär zugestellt:', quota.error);
    }
    let paywall = null;
    if (quota.gated) {
      try {
        paywall = {
          token: createUnlockToken(),
          priceCents: leadUnlockPriceCents({ leadIntent: normalizedIntent, coursePrice: course.price, freeReason: course.free_reason }),
          contactCiphertext: encryptLeadContact({
            name: normalizedName,
            email: normalizedEmail,
            phone: normalizedPhone,
            message: normalizedMessage,
          }),
        };
      } catch (paywallErr) {
        console.error('send-lead: Kontaktdaten nicht verschlüsselbar, Anfrage wird regulär zugestellt:', paywallErr?.message || 'unknown error');
        paywall = null;
      }
    }

    const leadRow = {
      course_id: courseId,
      provider_id: course.user_id,
      requester_email_hash: emailHash,
      event_id: normalizedEventId,
      lead_intent: normalizedIntent,
      course_topic_snapshot: cleanText(course.category_area, 160),
      course_region_snapshot: cleanText(course.canton, 120),
      status: 'pending',
      email_delivery_status: 'pending',
      // Snapshot: In welcher Paketphase ist diese Anfrage eingegangen? Später
      // ist das nicht mehr rekonstruierbar, und die Basic-Ranking-Penalty
      // hängt daran.
      provider_tier_at_lead: providerTier,
      ...(normalizedGroupSize ? { group_size_estimate: normalizedGroupSize } : {}),
      ...(normalizedParticipants ? { participants_bucket: normalizedParticipants } : {}),
      ...(normalizedTimeframe ? { preferred_timeframe: normalizedTimeframe } : {}),
      ...(paywall ? {
        unlock_status: LEAD_UNLOCK_STATUS_LOCKED,
        unlock_price_cents: paywall.priceCents,
        unlock_token: paywall.token,
      } : {}),
      ...attributionFields,
    };

    // Neuere Spalten/Werte (IP-Hash, Teamevent) werden nur geschrieben, wenn
    // die zugehörige Migration eingespielt ist. Sonst würde der Insert
    // fehlschlagen — und damit das ganze Anfrageformular. Jede Rückfallstufe
    // greift höchstens einmal.
    let insertRow = ipHash ? { ...leadRow, requester_ip_hash: ipHash } : leadRow;
    let { data: lead, error: leadError } = await supabase
      .from('leads')
      .insert(insertRow)
      .select('id')
      .single();

    const appliedFallbacks = new Set();
    while (leadError) {
      const message = leadError.message || '';
      const fallback = PENDING_MIGRATION_FALLBACKS.find((candidate) =>
        !appliedFallbacks.has(candidate) && candidate.matches(insertRow, message)
      );
      if (!fallback) break;
      appliedFallbacks.add(fallback);
      console.warn(`send-lead: ${fallback.warning}`);
      insertRow = fallback.strip(insertRow);
      ({ data: lead, error: leadError } = await supabase
        .from('leads')
        .insert(insertRow)
        .select('id')
        .single());
    }

    // Der Lead-Datensatz ist obligatorisch: Er ist der Nachweis der Anfrage und
    // die Grundlage der Leadstatistik. Bisher wurde ein Fehler hier nur
    // protokolliert und die E-Mail trotzdem versendet — dabei entstand eine
    // versandte, aber nirgends erfasste Anfrage. Jetzt wird abgebrochen, BEVOR
    // die E-Mail rausgeht.
    if (leadError || !lead?.id) {
      console.error('send-lead: Lead-Record konnte nicht erstellt werden', leadError);
      return res.status(500).json({ error: 'Anfrage konnte nicht erfasst werden. Bitte versuche es später erneut.' });
    }

    // 3d. Gesperrter Lead: Kontaktdaten verschlüsselt in der privaten Tabelle
    // ablegen. Ohne sie wäre die spätere Freischaltung wertlos — scheitert
    // das Speichern, wird die Sperre aufgehoben und regulär zugestellt.
    if (paywall) {
      const { error: contactError } = await supabase
        .from('lead_unlock_contacts')
        .insert({ lead_id: lead.id, ciphertext: paywall.contactCiphertext });
      if (contactError) {
        console.error('send-lead: Kontaktdaten des gesperrten Leads nicht speicherbar, Anfrage wird regulär zugestellt:', contactError.message);
        await supabase
          .from('leads')
          .update({ unlock_status: null, unlock_price_cents: null, unlock_token: null })
          .eq('id', lead.id);
        paywall = null;
      }
    }

    // 3e. Anfragetext verschlüsselt und befristet ablegen.
    // Fehler hier dürfen den Versand NICHT verhindern — der Text ist nur die
    // Grundlage der späteren KI-Bewertung, nicht der Anfrage selbst. Der Lead
    // bleibt bestehen und wird vom Retention-Lauf als 'expired_unscored'
    // markiert, sobald klar ist, dass kein Text mehr kommt.
    if (normalizedMessage) {
      try {
        const expiresAt = new Date(Date.now() + MESSAGE_RETENTION_DAYS * 24 * 60 * 60 * 1000);
        const { error: payloadError } = await supabase
          .from('lead_message_payloads')
          .insert({
            lead_id: lead.id,
            ciphertext: encryptLeadMessage(normalizedMessage),
            expires_at: expiresAt.toISOString()
          });
        if (payloadError) throw payloadError;
      } catch (payloadErr) {
        // Bewusst nur Code und Meldung, niemals der Anfragetext.
        console.error('send-lead: Anfragetext konnte nicht gespeichert werden:', payloadErr?.message || 'unknown error');
        await supabase
          .from('leads')
          .update({ quality_error_code: 'payload_write_failed' })
          .eq('id', lead.id);
      }
    }

    // 4. E-Mail an Anbieter senden — vollständig oder (gesperrt) als Vorschau
    const intentLabel = intentLabelFor(normalizedIntent);
    const providerMessage = normalizedMessage || defaultLeadMessage(intentLabel);
    const baseUrl = getBaseUrl(req);

    // Der Kursname war in beiden Mails blau hervorgehoben, aber nicht
    // anklickbar — Anbieter wie Anfragende mussten den Kurs selbst suchen.
    // Die Kurs-URL wird mit demselben Pfad-Bauer erzeugt, den auch Sitemap und
    // Kursdetailseite nutzen. Die App liest die Kurs-ID aus dem letzten
    // Segment; die vorderen Segmente sind reine SEO-Kosmetik und muessen nicht
    // exakt kanonisch sein, damit der Link trifft. Die Kategorie wird trotzdem
    // aufgelöst, sonst steht bei numerischem category_area `kurs` im Link.
    const courseUrl = `${baseUrl}${buildCanonicalCoursePath(await withPrimaryCategories(supabase, course))}`;
    const courseLink = buildCourseLinkHtml(courseUrl, course.title);

    let providerMail;
    if (paywall) {
      // Gesperrt: KEIN Name, KEINE E-Mail, KEIN Reply-To. Die Nachricht wird
      // maskiert (E-Mail, Telefon, URLs). Die BCC-Kopie an KursNavi zeigt
      // genau diese Vorschau — sie ersetzt die frühere separate Admin-Info.
      const preview = buildLeadPreviewEmail({
        courseTitle: course.title,
        courseLink,
        leadIntent: normalizedIntent,
        groupSize: normalizedGroupSize,
        ...leadDetailLabels,
        region: cleanText(course.canton, 120),
        message: normalizedMessage,
        tier: quotaTier,
        priceCents: paywall.priceCents,
        unlockUrl: buildUnlockUrl(baseUrl, paywall.token),
        upgradeUrl: `${baseUrl}/teacher-hub`,
        declineUrl: buildDeclinePageUrl(baseUrl, paywall.token),
        replyUrl: buildReplyPageUrl(baseUrl, paywall.token),
      });
      providerMail = {
        tag: 'lead-preview-to-provider',
        payload: {
          from: emailConfig.from,
          to: leadEmail,
          bcc: emailConfig.adminEmail,
          subject: preview.subject,
          html: preview.html,
        },
      };
    } else {
      const bodyHtml = buildFullLeadEmailBody({
        courseLink,
        name: normalizedName,
        email: normalizedEmail,
        phone: normalizedPhone,
        intentLabel,
        groupSize: normalizedGroupSize,
        ...leadDetailLabels,
        message: providerMessage,
      });
      providerMail = {
        tag: 'lead-to-provider',
        payload: {
          from: emailConfig.from,
          to: leadEmail,
          replyTo: normalizedEmail,
          bcc: emailConfig.adminEmail,
          subject: `Neue Kursanfrage: ${course.title}`,
          html: generateEmailHtml('Neue Kursanfrage', bodyHtml, 'Zum Dashboard'),
        },
      };
    }

    let emailAccepted = false;
    try {
      const sendResult = await sendEmailOrThrow(resend, providerMail.tag, providerMail.payload);
      emailAccepted = true;

      // "accepted" bedeutet: Resend hat die Nachricht angenommen. Eine echte
      // Zustellung wird später über den Resend-Webhook auf "delivered" gesetzt.
      const sentUpdate = {
          status: 'sent',
          email_delivery_status: 'accepted',
          email_provider_message_id: providerMessageIdFromSendResult(sendResult),
          email_delivery_updated_at: new Date().toISOString(),
          email_delivery_error_code: null,
      };
      let sentUpdateError = null;
      // A transient database error must not turn a successfully sent email into
      // a false `failed` lead. Retry once and surface a persistent failure for
      // investigation instead of silently corrupting delivery metrics.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const { error: updateError } = await supabase
          .from('leads')
          .update(sentUpdate)
          .eq('id', lead.id);
        if (!updateError) {
          sentUpdateError = null;
          break;
        }
        sentUpdateError = updateError;
      }
      if (sentUpdateError) {
        console.error('send-lead: Versand erfolgreich, Leadstatus konnte nicht gespeichert werden:', sentUpdateError.message);
        throw new Error('Lead status persistence failed');
      }

      let confirmationEmailSent = false;
      try {
        const confirmationBody = `
          <p>Deine Anfrage für ${courseLink} wurde an den Anbieter weitergeleitet.</p>
          <p style="background:#F9FAFB; padding:16px; border-radius:8px;">
            Referenz: <strong>${escapeHtml(lead.id)}</strong>
          </p>
          <p style="color:#6B7280; font-size:14px;">Falls du keine Antwort erhältst, antworte auf diese E-Mail oder kontaktiere ${escapeHtml(emailConfig.supportEmail)}. Wir helfen dir gern mit passenden Alternativen.</p>
        `;
        await sendEmailOrThrow(resend, 'lead-confirmation-requester', {
          from: emailConfig.from,
          to: normalizedEmail,
          replyTo: emailConfig.supportEmail,
          subject: `Deine Kursanfrage: ${course.title}`,
          html: generateEmailHtml('Anfrage erfolgreich übermittelt', confirmationBody, 'Weitere Kurse entdecken', `${baseUrl}/search`)
        });
        confirmationEmailSent = true;
        await supabase.from('leads').update({ requester_confirmation_sent_at: new Date().toISOString() }).eq('id', lead.id);
      } catch (confirmationError) {
        console.error('send-lead: Bestätigung an anfragende Person fehlgeschlagen:', confirmationError?.message || 'unknown error');
      }

      // Teamevents sind für KursNavi besonders wertvoll: kurze Info zum
      // Nachfassen. Wirft nie und ändert die Antwort an die Person nicht.
      if (normalizedIntent === 'team_event') {
        await sendTeamEventLeadNotice({
          resend,
          leadId: lead.id,
          course: { id: course.id, title: course.title, url: courseUrl },
          provider: { id: course.user_id, name: providerName },
          groupSize: normalizedGroupSize,
        });
      }

      return res.status(200).json({
        success: true,
        lead_id: lead.id,
        event_id: normalizedEventId,
        delivery_status: 'accepted',
        confirmation_email_sent: confirmationEmailSent,
      });
    } catch (emailErr) {
      // Audit-Trail: der Versanddienst hat die Nachricht nicht angenommen.
      // Once Resend accepted the message, do not overwrite the durable lead
      // with `failed` merely because the follow-up status update failed.
      if (!emailAccepted) {
        await supabase.from('leads').update({
          status: 'failed',
          email_delivery_status: 'failed',
          email_delivery_updated_at: new Date().toISOString(),
          email_delivery_error_code: 'send_failed',
        }).eq('id', lead.id);

        if (paywall) {
          // Gesperrter Lead: auch an KursNavi keine Klartext-Kontaktdaten.
          // Der Lead ist gespeichert und lässt sich über die Lead-ID finden.
          // Nur hier eine eigene Admin-Mail — die BCC-Kopie der Vorschau
          // ist ja ebenfalls nicht rausgegangen.
          await sendLockedLeadAdminNotice({
            resend,
            leadId: lead.id,
            course: { id: course.id, title: course.title, url: courseUrl },
            provider: { id: course.user_id, name: providerName },
            tier: quotaTier,
            priceCents: paywall.priceCents,
            errorDetail: cleanText(emailErr?.message, 300),
          });
          throw emailErr;
        }

        // Damit die Anfrage nicht unbemerkt verloren geht: KursNavi bekommt
        // die vollständige Anfrage zum manuellen Weiterleiten. Die BCC-Kopie
        // ging in diesem Fall ebenfalls nicht raus.
        await sendLeadDeliveryAlert({
          resend,
          reason: 'send_failed',
          leadId: lead.id,
          course: { id: course.id, title: course.title, url: courseUrl },
          provider: { id: course.user_id, name: providerName, email: leadEmail },
          errorDetail: cleanText(emailErr?.message, 300),
          requester: {
            name: normalizedName,
            email: normalizedEmail,
            phone: normalizedPhone,
            intentLabel,
            groupSize: normalizedGroupSize,
            message: normalizedMessage,
          },
        });
      }
      throw emailErr;
    }
  } catch (err) {
    console.error('send-lead error:', err);
    return res.status(500).json({ error: 'E-Mail konnte nicht gesendet werden' });
  }
}
