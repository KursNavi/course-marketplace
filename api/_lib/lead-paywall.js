/**
 * Lead-Paywall (Server): Kontingent prüfen, gesperrte Anfragen speichern,
 * Vorschau-Mail bauen, Freischaltung nach Stripe-Zahlung.
 *
 * Datenschutz-Grundsatz: Solange ein Lead `locked` ist, verlassen Name,
 * E-Mail, Telefon und die unzensierte Nachricht den Server nicht — weder per
 * Mail noch per API. Sie liegen AES-verschlüsselt in
 * public.lead_unlock_contacts (nur Service-Role, keine Browser-Policies).
 *
 * Zahlen (Kontingente, Preise) stehen in src/lib/leadPaywall.js.
 */
import { randomBytes } from 'crypto';
import { encryptLeadMessage, decryptLeadMessage } from './lead-message-crypto.js';
import { getEmailConfig, resolveUserEmail, sendEmailOrThrow } from './email-config.js';
import { generateEmailHtml } from './email-template.js';
import {
  buildCourseLinkHtml,
  buildFullLeadEmailBody,
  defaultLeadMessage,
  escapeHtml,
  intentLabelFor,
} from './lead-provider-email.js';
import { buildCanonicalCoursePath } from '../../src/lib/courseUrl.js';
import { getCategoryLocationPathForCourse } from '../../src/lib/categoryLocation.js';
import { withPrimaryCategories } from './course-categories.js';
import { leadParticipantsLabel, leadTimeframeLabel } from '../../src/lib/leadForm.js';
import {
  describeLeadQuota,
  formatChfAmount,
  isLeadQuotaExhausted,
  leadQuotaForTier,
  LEAD_DASHBOARD_LOCATION_TEXT,
  LEAD_DASHBOARD_PATH,
  LEAD_DECLINE_PAGE_PATH,
  LEAD_DECLINE_REASONS,
  LEAD_QUOTAS,
  LEAD_FREE_REPLY_MAX_LENGTH,
  LEAD_REPLY_PAGE_PATH,
  leadQuotaWindowStart,
  LEAD_UNLOCK_PAGE_PATH,
  normalizeLeadDeclineReason,
} from '../../src/lib/leadPaywall.js';

export const LEAD_UNLOCK_STATUS_LOCKED = 'locked';
export const LEAD_UNLOCK_STATUS_UNLOCKED = 'unlocked';
export const LEAD_UNLOCK_STATUS_DECLINED = 'declined';
export const LEAD_UNLOCK_CHECKOUT_TYPE = 'lead_unlock';
export const MASK_PLACEHOLDER = '[nach Freischaltung sichtbar]';

// ---------------------------------------------------------------------------
// Maskierung des Vorschau-Textes
// ---------------------------------------------------------------------------

const TLDS = 'ch|li|com|net|org|de|at|fr|it|eu|io|info|biz|swiss|zuerich|app|co|me|online|shop|site|website|studio|art|academy|school|coach';

const EMAIL_PATTERN = new RegExp(
  String.raw`[a-z0-9._%+\-]+\s*(?:@|[([{]\s*(?:at|ät)\s*[)\]}])\s*[a-z0-9\-]+(?:\s*(?:\.|[([{]\s*(?:dot|punkt)\s*[)\]}])\s*[a-z0-9\-]+)+`,
  'gi',
);
const URL_PATTERN = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;
const BARE_DOMAIN_PATTERN = new RegExp(
  String.raw`\b[a-z0-9](?:[a-z0-9\-]{0,61}[a-z0-9])?(?:\.[a-z0-9\-]+)*\.(?:${TLDS})\b(?:\/[^\s<>"']*)?`,
  'gi',
);
// +41 79 123 45 67 · 0041 79 123 45 67 · +41 (0)79 123 45 67 · +41791234567
const PHONE_CH_INTERNATIONAL = /(?:\+|\b00)\s*41\s*(?:\(\s*0\s*\)\s*)?[1-9]\d(?:[\s./-]*\d){7}\b/g;
// 079 123 45 67 · 044/123.45.67 · 0791234567
const PHONE_CH_NATIONAL = /(?<![\d.])0[1-9]\d(?:[\s./-]*\d){7}(?!\d)/g;
// Andere internationale Nummern (+49 …, +43 …)
const PHONE_OTHER_INTERNATIONAL = /\+\d{2,3}(?:[\s./()-]*\d){6,12}\b/g;

/**
 * Ersetzt E-Mail-Adressen, Telefonnummern (CH-Formate + internationale
 * Nummern mit "+") und Web-Adressen durch einen Platzhalter.
 */
export function maskContactData(text) {
  if (typeof text !== 'string' || !text) return '';
  return text
    .replace(EMAIL_PATTERN, MASK_PLACEHOLDER)
    .replace(URL_PATTERN, MASK_PLACEHOLDER)
    .replace(BARE_DOMAIN_PATTERN, MASK_PLACEHOLDER)
    .replace(PHONE_CH_INTERNATIONAL, MASK_PLACEHOLDER)
    .replace(PHONE_OTHER_INTERNATIONAL, MASK_PLACEHOLDER)
    .replace(PHONE_CH_NATIONAL, MASK_PLACEHOLDER);
}

// ---------------------------------------------------------------------------
// Token & verschlüsselte Kontaktdaten
// ---------------------------------------------------------------------------

/** 256 Bit Zufall, URL-tauglich (43 Zeichen). */
export function createUnlockToken() {
  return randomBytes(32).toString('base64url');
}

export function isPlausibleUnlockToken(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{40,64}$/.test(value);
}

export function encryptLeadContact({ name, email, phone, message }, env = process.env) {
  return encryptLeadMessage(JSON.stringify({
    name: name || null,
    email: email || null,
    phone: phone || null,
    message: message || null,
  }), env);
}

export function decryptLeadContact(ciphertext, env = process.env) {
  const parsed = JSON.parse(decryptLeadMessage(ciphertext, env));
  return {
    name: parsed?.name || null,
    email: parsed?.email || null,
    phone: parsed?.phone || null,
    message: parsed?.message || null,
  };
}

export function buildUnlockUrl(baseUrl, token) {
  return `${baseUrl}/api/lead-unlock?token=${encodeURIComponent(token)}`;
}

export function buildUnlockPageUrl(baseUrl, params = {}) {
  const search = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ''));
  const query = search.toString();
  return `${baseUrl}${LEAD_UNLOCK_PAGE_PATH}${query ? `?${query}` : ''}`;
}

/**
 * Link "Anfrage kostenlos absagen". Öffnet nur die Bestätigungsseite —
 * abgesagt wird erst per POST nach dem Klick auf den Bestätigungs-Button.
 */
export function buildDeclinePageUrl(baseUrl, token) {
  return `${baseUrl}${LEAD_DECLINE_PAGE_PATH}?token=${encodeURIComponent(token)}`;
}

/** Link "Kurze Rückfrage kostenlos beantworten" (Reaktionsseite, Antwort-Bereich offen). */
export function buildReplyPageUrl(baseUrl, token) {
  return `${baseUrl}${LEAD_REPLY_PAGE_PATH}?token=${encodeURIComponent(token)}`;
}

// ---------------------------------------------------------------------------
// Kontingent
// ---------------------------------------------------------------------------

/**
 * Zählt die im Kontingent zugestellten Anfragen eines Anbieters seit `since`.
 *
 * - nur dieser Anbieter (Concierge-Anfragen haben keinen Anbieter)
 * - nicht fehlgeschlagen
 * - unlock_status IS NULL: gesperrte und bezahlt freigeschaltete Anfragen
 *   zählen nicht zum inklusiven Kontingent
 */
export async function countIncludedLeads({ supabase, providerId, since }) {
  let query = supabase
    .from('leads')
    .select('id', { count: 'exact', head: true })
    .eq('provider_id', providerId)
    .neq('status', 'failed')
    .is('unlock_status', null);
  if (since) query = query.gte('created_at', since.toISOString());
  const { count, error } = await query;
  return { count: Number(count) || 0, error: error || null };
}

/**
 * @returns {Promise<{gated: boolean, tier: string, limit: number|null, period: string|null, used: number|null, since: Date|null, error?: string}>}
 *   Bei einem Fehler (z. B. Migration fehlt) ist gated=false: Das
 *   Anfrageformular darf an der Paywall nie scheitern.
 */
export async function evaluateLeadQuota({ supabase, providerId, tier, now = new Date() }) {
  const { limit, period } = leadQuotaForTier(tier);
  const base = { tier, limit, period, used: null, since: null };
  if (limit === null || !providerId) return { ...base, gated: false };

  const since = leadQuotaWindowStart(period, now);
  try {
    const { count, error } = await countIncludedLeads({ supabase, providerId, since });
    if (error) {
      return { ...base, since, gated: false, error: error.message || 'count_failed' };
    }
    return { ...base, since, used: count, gated: isLeadQuotaExhausted(tier, count) };
  } catch (err) {
    return { ...base, since, gated: false, error: err?.message || 'count_failed' };
  }
}

// ---------------------------------------------------------------------------
// Mails
// ---------------------------------------------------------------------------

const BUTTON_SECONDARY_STYLE = 'display:inline-block; padding:12px 22px; border:2px solid #FA6E28; color:#FA6E28; text-decoration:none; border-radius:8px; font-weight:bold; font-size:15px;';

/**
 * Vorschau-Mail an den Anbieter, wenn das Kontingent erschöpft ist.
 * Enthält KEINEN Namen, KEINE E-Mail und eine maskierte Nachricht.
 */
export function buildLeadPreviewEmail({
  courseTitle,
  courseLink,
  leadIntent,
  groupSize,
  region,
  message,
  tier,
  priceCents,
  unlockUrl,
  upgradeUrl,
  declineUrl = null,
  replyUrl = null,
  participantsLabel = null,
  timeframeLabel = null,
}) {
  const isTeamEvent = leadIntent === 'team_event';
  const typeLabel = isTeamEvent ? 'Firmen-Teamevent / Privatgruppe' : 'Einzelanfrage';
  const price = formatChfAmount(priceCents);
  const intentLabel = intentLabelFor(leadIntent);
  const previewText = maskContactData(message || defaultLeadMessage(intentLabel));
  const safePreview = escapeHtml(previewText).replace(/\n/g, '<br>');

  const row = (label, value) => (value
    ? `<tr><td style="padding:8px 0; color:#6B7280; width:140px; vertical-align:top;">${escapeHtml(label)}:</td><td style="padding:8px 0;"><strong>${value}</strong></td></tr>`
    : '');

  const bodyHtml = `
      <p>Für deinen Kurs ${courseLink} ist eine neue Anfrage eingegangen.</p>
      <p style="background:#FFF7ED; border:1px solid #FED7AA; padding:12px 16px; border-radius:8px; font-size:14px;">
        Dein kostenloses Kontingent (${escapeHtml(describeLeadQuota(tier))}) ist erreicht.
        Damit du trotzdem keine Anfrage verpasst, kannst du die Kontaktdaten dieser Person mit einem Klick freischalten.
      </p>
      <table style="width:100%; border-collapse:collapse; margin: 20px 0;">
        ${row('Kurs', escapeHtml(courseTitle))}
        ${row('Art der Anfrage', escapeHtml(typeLabel))}
        ${row('Gruppengrösse', groupSize ? `ca. ${Number(groupSize)} Personen` : null)}
        ${row('Anzahl Personen', participantsLabel ? escapeHtml(participantsLabel) : null)}
        ${row('Wunschzeitraum', timeframeLabel ? escapeHtml(timeframeLabel) : null)}
        ${row('Region / Kanton', region ? escapeHtml(region) : null)}
        ${row('Name / E-Mail', escapeHtml(MASK_PLACEHOLDER))}
      </table>
      <div style="background:#F9FAFB; border-left:3px solid #FA6E28; padding:16px; border-radius:0 8px 8px 0; margin:20px 0;">
        <p style="margin:0; color:#6B7280; font-size:13px; font-weight:600; margin-bottom:6px;">Nachricht der interessierten Person:</p>
        <p style="margin:0;">${safePreview}</p>
      </div>
      <p style="color:#6B7280; font-size:14px;">Nach der Zahlung erhältst du sofort automatisch die vollständige Anfrage mit Name, E-Mail-Adresse und unveränderter Nachricht. Kein Login nötig.</p>
      <p style="text-align:center; margin-top:24px;">
        <a href="${escapeHtml(upgradeUrl)}" style="${BUTTON_SECONDARY_STYLE}">Paket upgraden (Pro: bis zu ${LEAD_QUOTAS.pro.limit} Anfragen/Monat + Website-Link)</a>
      </p>
      ${replyUrl ? `
      <p style="text-align:center; margin-top:20px; color:#6B7280; font-size:13px;">
        Nur eine kurze Rückfrage?
        <a href="${escapeHtml(replyUrl)}" style="color:#6B7280; text-decoration:underline;">Kurze Rückfrage kostenlos beantworten (ohne Kontaktdaten)</a>
      </p>` : ''}
      ${declineUrl ? `
      <p style="text-align:center; margin-top:${replyUrl ? '8px' : '20px'}; color:#6B7280; font-size:13px;">
        Passt die Anfrage nicht?
        <a href="${escapeHtml(declineUrl)}" style="color:#6B7280; text-decoration:underline;">Anfrage kostenlos absagen</a><br>
        Die interessierte Person erhält dann automatisch eine freundliche Absage von KursNavi.
      </p>` : ''}
    `;

  return {
    subject: `Neue Anfrage (Vorschau): ${courseTitle}`,
    html: generateEmailHtml(
      'Neue Kursanfrage – Kontaktdaten gesperrt',
      bodyHtml,
      `Kontaktdaten jetzt freischalten (CHF ${price})`,
      escapeHtml(unlockUrl),
    ),
    previewText,
  };
}

/**
 * Warnung an KursNavi: Die Vorschau-Mail zu einem gesperrten Lead ging nicht
 * raus. Ohne Klartext-Kontaktdaten. Wirft nie.
 *
 * Im Normalfall gibt es keine eigene Admin-Mail: KursNavi bekommt die
 * Vorschau-Mail per BCC. Diese Warnung braucht es nur, wenn genau diese Mail
 * (und damit auch die BCC-Kopie) gescheitert ist.
 */
export async function sendLockedLeadAdminNotice({
  resend,
  leadId,
  course = {},
  provider = {},
  tier,
  priceCents,
  errorDetail = null,
}) {
  try {
    const emailConfig = getEmailConfig();
    const row = (label, value) => (value === null || value === undefined || value === ''
      ? ''
      : `<tr><td style="padding:6px 12px 6px 0; color:#6B7280; white-space:nowrap;">${escapeHtml(label)}:</td><td style="padding:6px 0;"><strong>${escapeHtml(value)}</strong></td></tr>`);

    const bodyHtml = `
      <p>Ein Anbieter hat sein Anfrage-Kontingent erreicht. Die Anfrage ist gespeichert, aber die Vorschau-Mail an den Anbieter konnte <strong>nicht versendet</strong> werden. Der Anbieter weiss also noch nichts von dieser Anfrage.</p>
      <table style="border-collapse:collapse; margin:16px 0;">
        ${row('Lead-ID', leadId)}
        ${row('Kurs', course.title ? `${course.title}${course.id ? ` (ID ${course.id})` : ''}` : course.id)}
        ${row('Kurs-Link', course.url)}
        ${row('Anbieter', provider.name)}
        ${row('Anbieter-ID', provider.id)}
        ${row('Paket', tier)}
        ${row('Preis Freischaltung', `CHF ${formatChfAmount(priceCents)}`)}
        ${row('Vorschau-Mail an Anbieter', 'FEHLGESCHLAGEN')}
        ${row('Fehlerdetail', errorDetail)}
      </table>
      <p style="color:#6B7280; font-size:14px;">Kontaktdaten der anfragenden Person sind bewusst nicht enthalten. Bitte den Anbieter manuell informieren.</p>
    `;

    await sendEmailOrThrow(resend, 'lead-locked-admin-notice', {
      from: emailConfig.from,
      to: emailConfig.adminEmail,
      subject: `Gesperrter Lead – Vorschau-Mail an Anbieter fehlgeschlagen: ${course.title || leadId}`,
      html: generateEmailHtml('Vorschau-Mail fehlgeschlagen', bodyHtml, 'Zum Dashboard'),
    });
    return true;
  } catch (err) {
    console.error('lead-paywall: Admin-Info zu gesperrtem Lead fehlgeschlagen:', err?.message || 'unknown error');
    return false;
  }
}

// ---------------------------------------------------------------------------
// Freischaltung
// ---------------------------------------------------------------------------

const LEAD_UNLOCK_SELECT = 'id, provider_id, course_id, lead_intent, group_size_estimate, course_region_snapshot, created_at, unlock_status, unlock_price_cents, unlock_token, unlocked_at, unlock_stripe_session_id, unlock_email_sent_at';

export async function findLeadByUnlockToken(supabase, token) {
  if (!isPlausibleUnlockToken(token)) return { lead: null, error: null };
  const { data, error } = await supabase
    .from('leads')
    .select(LEAD_UNLOCK_SELECT)
    .eq('unlock_token', token)
    .maybeSingle();
  return { lead: data || null, error: error || null };
}

/**
 * Schaltet einen Lead nach bezahlter Checkout-Session frei. Streng idempotent:
 * Der Wechsel locked → unlocked passiert in EINEM bedingten Update; doppelte
 * Stripe-Events oder ein paralleler Aufruf der Bestätigungsseite ändern nichts
 * mehr.
 *
 * @returns {Promise<{status: 'unlocked'|'already_unlocked'|'duplicate_payment'|'not_paid'|'invalid'|'error', lead?: object, reason?: string}>}
 */
export async function applyLeadUnlockPayment({ supabase, session, now = new Date() }) {
  const metadata = session?.metadata || {};
  if (metadata.type !== LEAD_UNLOCK_CHECKOUT_TYPE || !metadata.leadId) {
    return { status: 'invalid', reason: 'not_a_lead_unlock_session' };
  }
  if (session.payment_status !== 'paid') {
    return { status: 'not_paid' };
  }

  const { data: lead, error: loadError } = await supabase
    .from('leads')
    .select(LEAD_UNLOCK_SELECT)
    .eq('id', metadata.leadId)
    .maybeSingle();
  if (loadError) return { status: 'error', reason: loadError.message };
  if (!lead) return { status: 'invalid', reason: 'lead_not_found' };

  if (String(session.currency || '').toLowerCase() !== 'chf'
    || Number(session.amount_total) !== Number(lead.unlock_price_cents)) {
    return { status: 'invalid', reason: 'amount_mismatch', lead };
  }

  if (lead.unlock_status === LEAD_UNLOCK_STATUS_UNLOCKED) {
    return lead.unlock_stripe_session_id === session.id
      ? { status: 'already_unlocked', lead }
      : { status: 'duplicate_payment', lead };
  }
  if (lead.unlock_status === LEAD_UNLOCK_STATUS_DECLINED) {
    // Zahlung zu einem Checkout, der vor der Absage geöffnet wurde: wird erstattet.
    return { status: 'declined_paid', lead };
  }
  if (lead.unlock_status !== LEAD_UNLOCK_STATUS_LOCKED) {
    return { status: 'invalid', reason: 'lead_not_locked', lead };
  }

  const { data: updatedRows, error: updateError } = await supabase
    .from('leads')
    .update({
      unlock_status: LEAD_UNLOCK_STATUS_UNLOCKED,
      unlocked_at: now.toISOString(),
      unlock_stripe_session_id: session.id,
      unlock_stripe_payment_intent_id: typeof session.payment_intent === 'string'
        ? session.payment_intent
        : session.payment_intent?.id || null,
      unlock_amount_paid_cents: Number(session.amount_total) || null,
    })
    .eq('id', lead.id)
    .eq('unlock_status', LEAD_UNLOCK_STATUS_LOCKED)
    .select(LEAD_UNLOCK_SELECT);

  if (updateError) {
    // 23505: dieselbe Session wurde parallel schon eingetragen.
    if (updateError.code !== '23505') return { status: 'error', reason: updateError.message };
  }
  const updated = Array.isArray(updatedRows) ? updatedRows[0] : null;
  if (updated) return { status: 'unlocked', lead: updated };

  // Jemand anderes war schneller — Endzustand nachlesen.
  const { data: current } = await supabase
    .from('leads')
    .select(LEAD_UNLOCK_SELECT)
    .eq('id', lead.id)
    .maybeSingle();
  if (current?.unlock_status === LEAD_UNLOCK_STATUS_UNLOCKED) {
    return current.unlock_stripe_session_id === session.id
      ? { status: 'already_unlocked', lead: current }
      : { status: 'duplicate_payment', lead: current };
  }
  if (current?.unlock_status === LEAD_UNLOCK_STATUS_DECLINED) {
    return { status: 'declined_paid', lead: current };
  }
  return { status: 'error', reason: 'unlock_update_not_applied' };
}

/**
 * Zusatzangaben eines Leads (Anzahl Personen, Wunschzeitraum, Kurzantwort).
 * Bewusst eine eigene, fehlertolerante Abfrage: Fehlt die Migration
 * 20261214120000_lead_details_and_reply.sql noch, liefert sie {} — Freischaltung
 * und Absage laufen dann unverändert weiter.
 */
export async function loadLeadExtras(supabase, leadId) {
  try {
    const { data, error } = await supabase
      .from('leads')
      .select('participants_bucket, preferred_timeframe, replied_at')
      .eq('id', leadId)
      .maybeSingle();
    if (error || !data) return {};
    return {
      participants: data.participants_bucket || null,
      timeframe: data.preferred_timeframe || null,
      repliedAt: data.replied_at || null,
    };
  } catch {
    return {};
  }
}

/** Kontaktdaten eines freigeschalteten Leads. Für gesperrte Leads: null. */
export async function loadUnlockedContact(supabase, lead) {
  if (!lead || lead.unlock_status !== LEAD_UNLOCK_STATUS_UNLOCKED) return null;
  const { data, error } = await supabase
    .from('lead_unlock_contacts')
    .select('ciphertext')
    .eq('lead_id', lead.id)
    .maybeSingle();
  if (error || !data?.ciphertext) return null;
  try {
    return decryptLeadContact(data.ciphertext);
  } catch (err) {
    console.error('lead-paywall: Kontaktdaten nicht entschlüsselbar:', err?.message || 'unknown error');
    return null;
  }
}

async function loadCourse(supabase, courseId) {
  if (!courseId) return null;
  const { data } = await supabase
    .from('courses')
    .select('id, title, category_area, canton')
    .eq('id', courseId)
    .maybeSingle();
  return data ? withPrimaryCategories(supabase, data) : null;
}

/**
 * Sendet nach der Freischaltung die vollständige Anfrage-Mail an den Anbieter.
 *
 * Genau einmal: unlock_email_sent_at wird vor dem Versand per bedingtem
 * Update "beansprucht". Scheitert der Versand, wird die Markierung
 * zurückgesetzt und ein Fehler geworfen — Stripe stellt das Event dann erneut
 * zu.
 *
 * @returns {Promise<'sent'|'already_sent'>}
 */
export async function sendUnlockedLeadEmail({ supabase, resend, lead, baseUrl }) {
  const claimedAt = new Date().toISOString();
  const { data: claimedRows, error: claimError } = await supabase
    .from('leads')
    .update({ unlock_email_sent_at: claimedAt })
    .eq('id', lead.id)
    .eq('unlock_status', LEAD_UNLOCK_STATUS_UNLOCKED)
    .is('unlock_email_sent_at', null)
    .select('id');
  if (claimError) throw new Error(`unlock email claim failed: ${claimError.message}`);
  if (!Array.isArray(claimedRows) || claimedRows.length === 0) return 'already_sent';

  const release = async () => {
    await supabase.from('leads').update({ unlock_email_sent_at: null }).eq('id', lead.id);
  };

  try {
    const contact = await loadUnlockedContact(supabase, { ...lead, unlock_status: LEAD_UNLOCK_STATUS_UNLOCKED });
    if (!contact?.email) throw new Error('unlocked lead contact missing');

    const course = await loadCourse(supabase, lead.course_id);
    const courseTitle = course?.title || 'deinen Kurs';
    const courseUrl = course ? `${baseUrl}${buildCanonicalCoursePath(course)}` : `${baseUrl}/dashboard`;
    const courseLink = buildCourseLinkHtml(courseUrl, courseTitle);

    let recipient = null;
    if (lead.provider_id) {
      const { data: profile } = await supabase
        .from('profiles')
        .select('email, lead_email')
        .eq('id', lead.provider_id)
        .maybeSingle();
      const accountEmail = await resolveUserEmail(supabase, lead.provider_id, profile?.email);
      recipient = (typeof profile?.lead_email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(profile.lead_email.trim()))
        ? profile.lead_email.trim().toLowerCase()
        : accountEmail;
    }
    if (!recipient) throw new Error('provider email missing');

    const intentLabel = intentLabelFor(lead.lead_intent);
    const emailConfig = getEmailConfig();
    const extras = await loadLeadExtras(supabase, lead.id);
    const bodyHtml = buildFullLeadEmailBody({
      courseLink,
      intro: `Vielen Dank für die Freischaltung. Hier ist die vollständige Anfrage für deinen Kurs ${courseLink}. Du findest sie jederzeit auch ${escapeHtml(LEAD_DASHBOARD_LOCATION_TEXT)}.`,
      name: contact.name,
      email: contact.email,
      phone: contact.phone,
      intentLabel,
      groupSize: lead.group_size_estimate,
      participantsLabel: leadParticipantsLabel(extras.participants),
      timeframeLabel: leadTimeframeLabel(extras.timeframe),
      message: contact.message || defaultLeadMessage(intentLabel),
    });

    await sendEmailOrThrow(resend, 'lead-unlocked-to-provider', {
      from: emailConfig.from,
      to: recipient,
      replyTo: contact.email,
      bcc: emailConfig.adminEmail,
      subject: `Freigeschaltete Kursanfrage: ${courseTitle}`,
      html: generateEmailHtml('Kontaktdaten freigeschaltet', bodyHtml, 'Anfrage im Dashboard ansehen', `${baseUrl}${LEAD_DASHBOARD_PATH}`),
    });
    return 'sent';
  } catch (err) {
    await release();
    throw err;
  }
}

/**
 * Gemeinsamer Ablauf für den Stripe-Webhook (checkout.session.completed bzw.
 * checkout.session.async_payment_succeeded) einer Freischaltung.
 *
 * @returns {Promise<{httpStatus: number, body: object}>}
 *   500 nur dann, wenn Stripe das Event erneut zustellen soll.
 */
export async function processLeadUnlockCheckout({ supabase, resend, stripe, session, baseUrl }) {
  const result = await applyLeadUnlockPayment({ supabase, session });

  if (result.status === 'not_paid') {
    // z. B. asynchrone Zahlart: Freischaltung folgt mit async_payment_succeeded.
    return { httpStatus: 200, body: { received: true, note: 'Lead unlock awaiting payment' } };
  }
  if (result.status === 'error') {
    console.error('lead-unlock webhook: Freischaltung fehlgeschlagen:', result.reason);
    return { httpStatus: 500, body: { error: 'Lead unlock failed' } };
  }
  if (result.status === 'invalid') {
    console.error('lead-unlock webhook: ungültige Session', { sessionId: session?.id, reason: result.reason });
    return { httpStatus: 200, body: { received: true, note: `Lead unlock ignored: ${result.reason}` } };
  }
  if (result.status === 'duplicate_payment' || result.status === 'declined_paid') {
    // duplicate_payment: Der Lead war schon mit einer anderen Zahlung
    // freigeschaltet (z. B. zwei offene Checkout-Tabs).
    // declined_paid: Der Anbieter hat die Anfrage abgesagt, während noch ein
    // Checkout offen war — der Lead bleibt abgesagt.
    // In beiden Fällen wird die Zahlung automatisch zurückerstattet.
    const declined = result.status === 'declined_paid';
    const paymentIntent = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id;
    try {
      if (paymentIntent && stripe) await stripe.refunds.create({ payment_intent: paymentIntent });
    } catch (refundErr) {
      console.error(`lead-unlock webhook: Rückerstattung (${result.status}) fehlgeschlagen:`, refundErr?.message);
      return { httpStatus: 500, body: { error: declined ? 'Declined lead payment refund failed' : 'Duplicate lead unlock refund failed' } };
    }
    console.warn(`lead-unlock webhook: Zahlung erstattet (${result.status})`, { leadId: result.lead?.id, sessionId: session.id });
    return {
      httpStatus: 200,
      body: { received: true, note: declined ? 'Payment for declined lead refunded' : 'Duplicate lead unlock refunded' },
    };
  }

  // unlocked | already_unlocked → vollständige Mail genau einmal senden.
  try {
    const mail = await sendUnlockedLeadEmail({ supabase, resend, lead: result.lead, baseUrl });
    return {
      httpStatus: 200,
      body: { received: true, note: result.status === 'unlocked' ? 'Lead unlocked' : 'Lead already unlocked', email: mail },
    };
  } catch (mailErr) {
    console.error('lead-unlock webhook: Mail nach Freischaltung fehlgeschlagen:', mailErr?.message || 'unknown error');
    return { httpStatus: 500, body: { error: 'Lead unlock email failed' } };
  }
}

// ---------------------------------------------------------------------------
// Kostenlose Absage
// ---------------------------------------------------------------------------

const LEAD_DECLINE_SELECT = `${LEAD_UNLOCK_SELECT}, declined_at, decline_reason, decline_email_sent_at`;

/**
 * Ziel des "Weitere Workshops entdecken"-Links in der Absage-Mail: die
 * Thema/Kanton-Seite des Kurses, wenn es dort noch mindestens einen anderen
 * veröffentlichten Kurs gibt (sonst sähe die Person nur den abgesagten Kurs),
 * andernfalls die Kurssuche.
 */
export async function resolveDeclineDiscoverPath(supabase, course) {
  try {
    if (!course?.id || !course.canton) return '/search';
    const enriched = await withPrimaryCategories(supabase, course);
    const path = getCategoryLocationPathForCourse(enriched);
    if (!path) return '/search';
    let query = supabase
      .from('courses')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'published')
      .eq('canton', course.canton)
      .neq('id', course.id);
    if (course.category_area !== null && course.category_area !== undefined && course.category_area !== '') {
      query = query.eq('category_area', course.category_area);
    }
    const { count, error } = await query;
    if (error || !(Number(count) > 0)) return '/search';
    return path;
  } catch {
    return '/search';
  }
}

/**
 * Neutrale Absage-Mail an die anfragende Person — im Namen von KursNavi, ohne
 * Anbieternamen und ohne den (internen) Absagegrund.
 */
export function buildLeadDeclineRequesterEmail({ courseTitle, name, discoverUrl, searchUrl }) {
  const title = courseTitle || 'deinen Kurs';
  const greetingName = typeof name === 'string' ? name.trim().split(/\s+/)[0] : '';
  const greeting = greetingName ? `Hallo ${escapeHtml(greetingName)}` : 'Hallo';
  const showSearchHint = searchUrl && discoverUrl !== searchUrl;
  const bodyHtml = `
      <p>${greeting},</p>
      <p>Vielen Dank für deine Anfrage für <strong>${escapeHtml(title)}</strong>.</p>
      <p>Leider konnte der Anbieter deine Anfrage aktuell nicht annehmen (z. B. terminlich oder wegen Auslastung).</p>
      <p>Entdecke hier weitere passende Workshops in deiner Region:</p>
      ${showSearchHint ? `<p style="color:#6B7280; font-size:14px;">Oder durchsuche <a href="${escapeHtml(searchUrl)}" style="color:#FA6E28;">alle Kurse auf KursNavi</a>.</p>` : ''}
    `;
  return {
    subject: `Deine Kursanfrage: ${title}`,
    html: generateEmailHtml(
      'Update zu deiner Anfrage',
      bodyHtml,
      'Weitere Workshops entdecken',
      escapeHtml(discoverUrl),
    ),
  };
}

/**
 * Status-Info an KursNavi, dass ein Lead abgesagt wurde. Bewusst KEINE
 * BCC-Kopie der Absage-Mail: deren An-Zeile enthielte die E-Mail-Adresse der
 * anfragenden Person. Ohne Klartext-Kontaktdaten. Wirft nie.
 */
export async function sendLeadDeclinedAdminNotice({
  resend,
  lead = {},
  course = {},
  requesterMail,
  contactDeleted,
  errorDetail = null,
}) {
  try {
    const emailConfig = getEmailConfig();
    const row = (label, value) => (value === null || value === undefined || value === ''
      ? ''
      : `<tr><td style="padding:6px 12px 6px 0; color:#6B7280; white-space:nowrap;">${escapeHtml(label)}:</td><td style="padding:6px 0;"><strong>${escapeHtml(value)}</strong></td></tr>`);
    const mailLabel = {
      sent: 'versendet',
      failed: 'FEHLGESCHLAGEN',
      no_contact: 'nicht möglich (keine Kontaktdaten gespeichert)',
    }[requesterMail] || requesterMail;

    const bodyHtml = `
      <p>Ein Anbieter hat eine gesperrte Anfrage kostenlos abgesagt.</p>
      <table style="border-collapse:collapse; margin:16px 0;">
        ${row('Lead-ID', lead.id)}
        ${row('Kurs', course?.title ? `${course.title}${course.id ? ` (ID ${course.id})` : ''}` : lead.course_id)}
        ${row('Anbieter-ID', lead.provider_id)}
        ${row('Grund', LEAD_DECLINE_REASONS[lead.decline_reason] || 'nicht angegeben')}
        ${row('Absage-Mail an Interessent', mailLabel)}
        ${row('Kontaktdaten gelöscht', contactDeleted ? 'ja' : 'nein')}
        ${row('Fehlerdetail', errorDetail)}
      </table>
      <p style="color:#6B7280; font-size:14px;">Kontaktdaten der anfragenden Person sind bewusst nicht enthalten.</p>
    `;

    await sendEmailOrThrow(resend, 'lead-declined-admin-notice', {
      from: emailConfig.from,
      to: emailConfig.adminEmail,
      subject: `Lead abgesagt${requesterMail === 'failed' ? ' – Absage-Mail FEHLGESCHLAGEN' : ''}: ${course?.title || lead.id}`,
      html: generateEmailHtml('Anfrage abgesagt', bodyHtml, 'Zum Dashboard'),
    });
    return true;
  } catch (err) {
    console.error('lead-paywall: Admin-Info zur Absage fehlgeschlagen:', err?.message || 'unknown error');
    return false;
  }
}

async function loadLeadForDecline(supabase, leadId) {
  const { data, error } = await supabase
    .from('leads')
    .select(LEAD_DECLINE_SELECT)
    .eq('id', leadId)
    .maybeSingle();
  return { lead: data || null, error: error || null };
}

async function loadCourseForDecline(supabase, courseId) {
  if (!courseId) return null;
  const { data } = await supabase
    .from('courses')
    .select('id, title, category_area, canton')
    .eq('id', courseId)
    .maybeSingle();
  return data || null;
}

/**
 * Sagt einen gesperrten Lead kostenlos ab.
 *
 *  1. locked → declined in EINEM bedingten Update (Rennen mit einer
 *     parallelen Freischaltung gewinnt genau eine Seite).
 *  2. Absage-Mail an die anfragende Person genau einmal
 *     (decline_email_sent_at wird vor dem Versand beansprucht; scheitert der
 *     Versand, wird die Markierung zurückgesetzt — ein erneuter Klick holt
 *     ihn nach).
 *  3. Direkt nach dem Versand werden die verschlüsselten Kontaktdaten in
 *     lead_unlock_contacts gelöscht.
 *  4. Status-Info an KursNavi (ohne Kontaktdaten).
 *
 * @returns {Promise<{status: 'declined'|'already_declined'|'already_unlocked'|'invalid'|'error', lead?: object, requesterNotified?: boolean, contactDeleted?: boolean, reason?: string}>}
 */
export async function declineLockedLead({ supabase, resend, lead, reason, baseUrl, now = new Date() }) {
  if (!lead?.id) return { status: 'invalid', reason: 'lead_missing' };
  if (lead.unlock_status === LEAD_UNLOCK_STATUS_UNLOCKED) return { status: 'already_unlocked', lead };
  if (lead.unlock_status !== LEAD_UNLOCK_STATUS_LOCKED && lead.unlock_status !== LEAD_UNLOCK_STATUS_DECLINED) {
    return { status: 'invalid', reason: 'lead_not_locked', lead };
  }

  let declinedNow = false;
  if (lead.unlock_status === LEAD_UNLOCK_STATUS_LOCKED) {
    const { data: rows, error } = await supabase
      .from('leads')
      .update({
        unlock_status: LEAD_UNLOCK_STATUS_DECLINED,
        declined_at: now.toISOString(),
        decline_reason: normalizeLeadDeclineReason(reason),
      })
      .eq('id', lead.id)
      .eq('unlock_status', LEAD_UNLOCK_STATUS_LOCKED)
      .select('id');
    if (error) return { status: 'error', reason: error.message };
    declinedNow = Array.isArray(rows) && rows.length > 0;
  }

  const { lead: current, error: loadError } = await loadLeadForDecline(supabase, lead.id);
  if (loadError) return { status: 'error', reason: loadError.message };
  if (!current) return { status: 'invalid', reason: 'lead_not_found' };
  if (current.unlock_status === LEAD_UNLOCK_STATUS_UNLOCKED) return { status: 'already_unlocked', lead: current };
  if (current.unlock_status !== LEAD_UNLOCK_STATUS_DECLINED) return { status: 'error', reason: 'decline_update_not_applied' };

  const alreadyDone = { status: 'already_declined', lead: current, requesterNotified: true };
  if (current.decline_email_sent_at) return declinedNow ? { ...alreadyDone, status: 'declined' } : alreadyDone;

  // Versand beanspruchen (Genau-einmal, auch bei Doppelklick).
  const { data: claimedRows, error: claimError } = await supabase
    .from('leads')
    .update({ decline_email_sent_at: now.toISOString() })
    .eq('id', current.id)
    .eq('unlock_status', LEAD_UNLOCK_STATUS_DECLINED)
    .is('decline_email_sent_at', null)
    .select('id');
  if (claimError) return { status: 'error', reason: claimError.message };
  if (!Array.isArray(claimedRows) || claimedRows.length === 0) return alreadyDone;

  const release = async () => {
    await supabase.from('leads').update({ decline_email_sent_at: null }).eq('id', current.id);
  };

  const course = await loadCourseForDecline(supabase, current.course_id);

  const { data: contactRow, error: contactError } = await supabase
    .from('lead_unlock_contacts')
    .select('ciphertext')
    .eq('lead_id', current.id)
    .maybeSingle();
  if (contactError) {
    await release();
    return { status: 'error', reason: contactError.message };
  }

  let contact = null;
  if (contactRow?.ciphertext) {
    try {
      contact = decryptLeadContact(contactRow.ciphertext);
    } catch (err) {
      // z. B. Schlüssel fehlt in dieser Umgebung — nichts löschen, erneut versuchbar.
      await release();
      console.error('lead-paywall: Kontaktdaten für Absage nicht entschlüsselbar:', err?.message || 'unknown error');
      return { status: 'error', reason: 'contact_decrypt_failed' };
    }
  }

  if (!contact?.email) {
    // Nichts zu versenden (Kontaktdaten fehlen). Absage bleibt gültig.
    const { error: deleteError } = await supabase.from('lead_unlock_contacts').delete().eq('lead_id', current.id);
    await sendLeadDeclinedAdminNotice({ resend, lead: current, course, requesterMail: 'no_contact', contactDeleted: !deleteError });
    return { status: 'declined', lead: current, requesterNotified: false, contactDeleted: !deleteError };
  }

  const searchUrl = `${baseUrl}/search`;
  const discoverUrl = `${baseUrl}${await resolveDeclineDiscoverPath(supabase, course)}`;
  const mail = buildLeadDeclineRequesterEmail({
    courseTitle: course?.title,
    name: contact.name,
    discoverUrl,
    searchUrl,
  });

  try {
    const emailConfig = getEmailConfig();
    await sendEmailOrThrow(resend, 'lead-declined-to-requester', {
      from: emailConfig.from,
      to: contact.email,
      replyTo: emailConfig.supportEmail,
      subject: mail.subject,
      html: mail.html,
    });
  } catch (err) {
    await release();
    console.error('lead-paywall: Absage-Mail an anfragende Person fehlgeschlagen:', err?.message || 'unknown error');
    await sendLeadDeclinedAdminNotice({
      resend,
      lead: current,
      course,
      requesterMail: 'failed',
      contactDeleted: false,
      errorDetail: err?.message || null,
    });
    return { status: 'error', reason: 'decline_email_failed', lead: current };
  }

  // Direkt nach dem Versand: verschlüsselte Kontaktdaten löschen.
  const { error: deleteError } = await supabase.from('lead_unlock_contacts').delete().eq('lead_id', current.id);
  if (deleteError) {
    console.error('lead-paywall: Kontaktdaten nach Absage nicht gelöscht:', deleteError.message);
  }

  await sendLeadDeclinedAdminNotice({
    resend,
    lead: current,
    course,
    requesterMail: 'sent',
    contactDeleted: !deleteError,
    errorDetail: deleteError ? `Löschen fehlgeschlagen: ${deleteError.message}` : null,
  });

  return { status: 'declined', lead: current, requesterNotified: true, contactDeleted: !deleteError };
}

// ---------------------------------------------------------------------------
// Kostenlose Kurzantwort (ohne Kontaktdaten)
// ---------------------------------------------------------------------------

/**
 * Meldung bei blockierter Kurzantwort. Bewusst ohne Angabe, WAS erkannt
 * wurde — sonst liesse sich der Filter gezielt umschreiben.
 */
export function leadReplyBlockedMessage(priceCents) {
  return `Deine Antwort scheint Kontaktdaten oder Hinweise zur direkten Kontaktaufnahme zu enthalten. Bitte entferne diese – oder schalte die Anfrage direkt für CHF ${formatChfAmount(priceCents)} frei.`;
}

/** Kurzantwort an die anfragende Person — im Namen von KursNavi. */
export function buildLeadReplyRequesterEmail({ courseTitle, providerName, name, replyText, courseUrl }) {
  const title = courseTitle || 'deinen Kurs';
  const sender = providerName ? String(providerName).trim() : '';
  const greetingName = typeof name === 'string' ? name.trim().split(/\s+/)[0] : '';
  const greeting = greetingName ? `Hallo ${escapeHtml(greetingName)}` : 'Hallo';
  const safeReply = escapeHtml(replyText).replace(/\n/g, '<br>');
  const heading = sender
    ? `Antwort von <strong>${escapeHtml(sender)}</strong> auf deine Frage zu <strong>${escapeHtml(title)}</strong>:`
    : `Antwort des Anbieters auf deine Frage zu <strong>${escapeHtml(title)}</strong>:`;
  const bodyHtml = `
      <p>${greeting},</p>
      <p>${heading}</p>
      <div style="background:#F9FAFB; border-left:3px solid #FA6E28; padding:16px; border-radius:0 8px 8px 0; margin:20px 0;">
        <p style="margin:0;">${safeReply}</p>
      </div>
      <p style="color:#6B7280; font-size:14px;">Diese Kurzantwort wurde über KursNavi übermittelt. Möchtest du den Kurs buchen oder Details klären? Sende dem Anbieter eine konkrete Anfrage – dann meldet er sich direkt bei dir.</p>
    `;
  return {
    subject: sender
      ? `Antwort von ${sender} auf deine Frage zu ${title}`
      : `Antwort auf deine Frage zu ${title}`,
    html: generateEmailHtml('Antwort auf deine Anfrage', bodyHtml, 'Jetzt konkret anfragen', escapeHtml(courseUrl)),
  };
}

/** Status-Info an KursNavi: Kurzantwort verschickt. Ohne Daten der anfragenden Person. Wirft nie. */
export async function sendLeadReplyAdminNotice({ resend, lead = {}, course = {}, providerName, replyText, aiStatus }) {
  try {
    const emailConfig = getEmailConfig();
    const row = (label, value) => (value === null || value === undefined || value === ''
      ? ''
      : `<tr><td style="padding:6px 12px 6px 0; color:#6B7280; white-space:nowrap; vertical-align:top;">${escapeHtml(label)}:</td><td style="padding:6px 0;"><strong>${escapeHtml(value)}</strong></td></tr>`);
    const bodyHtml = `
      <p>Ein Anbieter hat eine gesperrte Anfrage kostenlos kurz beantwortet (ohne Kontaktdaten). Die Anfrage bleibt freischaltbar.</p>
      <table style="border-collapse:collapse; margin:16px 0;">
        ${row('Lead-ID', lead.id)}
        ${row('Kurs', course?.title ? `${course.title}${course.id ? ` (ID ${course.id})` : ''}` : lead.course_id)}
        ${row('Anbieter', providerName)}
        ${row('Anbieter-ID', lead.provider_id)}
        ${row('KI-Prüfung', aiStatus === 'clean' ? 'unauffällig' : `nicht verfügbar – nur Regelprüfung (${aiStatus})`)}
      </table>
      <div style="background:#F9FAFB; border-left:3px solid #FA6E28; padding:12px 16px; margin:12px 0;">
        <p style="margin:0;">${escapeHtml(replyText).replace(/\n/g, '<br>')}</p>
      </div>
      <p style="color:#6B7280; font-size:14px;">Kontaktdaten der anfragenden Person sind bewusst nicht enthalten.</p>
    `;
    await sendEmailOrThrow(resend, 'lead-reply-admin-notice', {
      from: emailConfig.from,
      to: emailConfig.adminEmail,
      subject: `Kurzantwort auf gesperrten Lead: ${course?.title || lead.id}`,
      html: generateEmailHtml('Kurzantwort verschickt', bodyHtml, 'Zum Dashboard'),
    });
    return true;
  } catch (err) {
    console.error('lead-paywall: Admin-Info zur Kurzantwort fehlgeschlagen:', err?.message || 'unknown error');
    return false;
  }
}

/**
 * Kostenlose Kurzantwort auf einen gesperrten Lead.
 *
 *  1. Nur bei unlock_status = locked und höchstens einmal (replied_at).
 *  2. Text 1–400 Zeichen; Prüfung auf Kontaktdaten (checkReply, zwei Stufen)
 *     VOR dem Beanspruchen — eine blockierte Antwort verbraucht nichts.
 *  3. replied_at per bedingtem Update beanspruchen (Doppelklick-sicher).
 *  4. Mail an die anfragende Person; scheitert sie, wird replied_at
 *     zurückgesetzt. Die Kontaktdaten bleiben gespeichert — der Lead bleibt
 *     freischaltbar.
 *  5. Status-Info an KursNavi (ohne Daten der anfragenden Person).
 *
 * @param {object} p
 * @param {(text: string) => Promise<{allowed: boolean, stage: string|null, reasons: string[], ai: string}>} p.checkReply
 * @returns {Promise<{status: 'replied'|'blocked'|'already_replied'|'not_locked'|'invalid_text'|'invalid'|'error', reason?: string, message?: string}>}
 */
export async function replyToLockedLead({ supabase, resend, lead, text, baseUrl, checkReply, now = new Date() }) {
  if (!lead?.id) return { status: 'invalid', reason: 'lead_missing' };
  if (lead.unlock_status !== LEAD_UNLOCK_STATUS_LOCKED) return { status: 'not_locked', lead };

  const replyText = typeof text === 'string' ? text.replace(/\r\n?/g, '\n').trim() : '';
  if (!replyText) return { status: 'invalid_text', reason: 'empty' };
  if (replyText.length > LEAD_FREE_REPLY_MAX_LENGTH) return { status: 'invalid_text', reason: 'too_long' };

  const extras = await loadLeadExtras(supabase, lead.id);
  if (extras.repliedAt) return { status: 'already_replied', lead };

  const check = await checkReply(replyText);
  if (!check?.allowed) {
    console.warn('lead-paywall: Kurzantwort blockiert', { leadId: lead.id, stage: check?.stage, reasons: check?.reasons });
    return { status: 'blocked', stage: check?.stage || 'rules', message: leadReplyBlockedMessage(lead.unlock_price_cents) };
  }

  const { data: claimedRows, error: claimError } = await supabase
    .from('leads')
    .update({ replied_at: now.toISOString() })
    .eq('id', lead.id)
    .eq('unlock_status', LEAD_UNLOCK_STATUS_LOCKED)
    .is('replied_at', null)
    .select('id');
  if (claimError) return { status: 'error', reason: claimError.message };
  if (!Array.isArray(claimedRows) || claimedRows.length === 0) {
    const { data: current } = await supabase.from('leads').select('unlock_status').eq('id', lead.id).maybeSingle();
    return current?.unlock_status === LEAD_UNLOCK_STATUS_LOCKED
      ? { status: 'already_replied', lead }
      : { status: 'not_locked', lead };
  }

  const release = async () => {
    await supabase.from('leads').update({ replied_at: null }).eq('id', lead.id);
  };

  let contact = null;
  try {
    const { data: contactRow, error: contactError } = await supabase
      .from('lead_unlock_contacts')
      .select('ciphertext')
      .eq('lead_id', lead.id)
      .maybeSingle();
    if (contactError) throw new Error(contactError.message);
    contact = contactRow?.ciphertext ? decryptLeadContact(contactRow.ciphertext) : null;
  } catch (err) {
    await release();
    console.error('lead-paywall: Kontaktdaten für Kurzantwort nicht lesbar:', err?.message || 'unknown error');
    return { status: 'error', reason: 'contact_unavailable' };
  }
  if (!contact?.email) {
    await release();
    return { status: 'error', reason: 'contact_missing' };
  }

  const course = await loadCourse(supabase, lead.course_id);
  const courseUrl = course ? `${baseUrl}${buildCanonicalCoursePath(course)}` : `${baseUrl}/search`;
  let providerName = null;
  if (lead.provider_id) {
    const { data: profile } = await supabase.from('profiles').select('full_name').eq('id', lead.provider_id).maybeSingle();
    providerName = typeof profile?.full_name === 'string' && profile.full_name.trim() ? profile.full_name.trim().slice(0, 160) : null;
  }

  const mail = buildLeadReplyRequesterEmail({
    courseTitle: course?.title,
    providerName,
    name: contact.name,
    replyText,
    courseUrl,
  });
  try {
    const emailConfig = getEmailConfig();
    await sendEmailOrThrow(resend, 'lead-reply-to-requester', {
      from: emailConfig.from,
      to: contact.email,
      replyTo: emailConfig.supportEmail,
      subject: mail.subject,
      html: mail.html,
    });
  } catch (err) {
    await release();
    console.error('lead-paywall: Kurzantwort an anfragende Person fehlgeschlagen:', err?.message || 'unknown error');
    return { status: 'error', reason: 'reply_email_failed' };
  }

  await sendLeadReplyAdminNotice({ resend, lead, course, providerName, replyText, aiStatus: check.ai });
  return { status: 'replied', lead };
}
