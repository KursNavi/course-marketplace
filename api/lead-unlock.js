/**
 * 1-Klick-Freischaltung gesperrter Anfragen (Lead-Paywall).
 *
 *  GET  /api/lead-unlock?token=…          Link aus der Vorschau-Mail: startet die
 *                                          Stripe-Checkout-Session (kein Login nötig)
 *  POST /api/lead-unlock {token, sessionId} Bestätigungsseite nach dem Stripe-Redirect
 *                                          (ohne sessionId: nur Kurzinfo zum Lead)
 *  POST /api/lead-unlock {action: 'decline', token, reason?}
 *                                          Anfrage kostenlos absagen. Bewusst nur
 *                                          per POST von der Bestätigungsseite
 *                                          /anfrage-absagen — ein GET (Mail-Scanner,
 *                                          Link-Prefetch) sagt nie etwas ab.
 *  POST /api/lead-unlock {action: 'reply', token, text}
 *                                          Kostenlose Kurzantwort ohne Kontaktdaten
 *                                          (höchstens 1×, zweistufige Prüfung)
 *  GET  /api/lead-unlock?action=list       Dashboard (Bearer-Token des Anbieters;
 *                                          Admins optional &providerId=… für
 *                                          die Impersonation «Anschauen»)
 *
 * Kontaktdaten werden ausschliesslich für freigeschaltete Leads ausgeliefert.
 */
import { createClient } from '@supabase/supabase-js';
import { Resend } from 'resend';
import { getStripeClient, logStripeError } from './_lib/stripe.js';
import { getBaseUrl } from './_lib/base-url.js';
import { resolveUserEmail } from './_lib/email-config.js';
import {
  applyLeadUnlockPayment,
  buildDeclinePageUrl,
  buildReplyPageUrl,
  buildUnlockPageUrl,
  buildUnlockUrl,
  declineLockedLead,
  decryptLeadContact,
  findLeadByUnlockToken,
  isPlausibleUnlockToken,
  LEAD_UNLOCK_CHECKOUT_TYPE,
  LEAD_UNLOCK_STATUS_DECLINED,
  LEAD_UNLOCK_STATUS_LOCKED,
  LEAD_UNLOCK_STATUS_UNLOCKED,
  loadLeadExtras,
  loadUnlockedContact,
  maskContactData,
  countIncludedLeads,
  replyToLockedLead,
  sendUnlockedLeadEmail,
} from './_lib/lead-paywall.js';
import { checkLeadReply } from './_lib/lead-reply-check.js';
import { isValidUUID } from './_lib/admin-auth.js';
import {
  effectiveLeadTier,
  leadQuotaForTier,
  leadQuotaWindowStart,
} from '../src/lib/leadPaywall.js';

function supabaseClient() {
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
}

function redirect(res, location) {
  res.statusCode = 303;
  res.setHeader('Location', location);
  res.setHeader('Cache-Control', 'no-store');
  return res.end();
}

function publicLeadSummary(lead, course) {
  return {
    id: lead.id,
    createdAt: lead.created_at,
    courseTitle: course?.title || null,
    leadIntent: lead.lead_intent || null,
    groupSize: lead.group_size_estimate || null,
    region: lead.course_region_snapshot || null,
    status: lead.unlock_status,
    priceCents: lead.unlock_price_cents,
  };
}

async function loadCourseTitle(supabase, courseId) {
  if (!courseId) return null;
  const { data } = await supabase.from('courses').select('id, title').eq('id', courseId).maybeSingle();
  return data || null;
}

// --- GET ?token= → Stripe Checkout ------------------------------------------
async function startCheckout(req, res) {
  const baseUrl = getBaseUrl(req);
  const token = String(req.query?.token || '');
  if (!isPlausibleUnlockToken(token)) {
    return redirect(res, buildUnlockPageUrl(baseUrl, { status: 'invalid' }));
  }

  const supabase = supabaseClient();
  const { lead, error } = await findLeadByUnlockToken(supabase, token);
  if (error) {
    console.error('lead-unlock: Lead-Abfrage fehlgeschlagen:', error.message);
    return redirect(res, buildUnlockPageUrl(baseUrl, { status: 'error' }));
  }
  if (!lead) return redirect(res, buildUnlockPageUrl(baseUrl, { status: 'invalid' }));
  if (lead.unlock_status === LEAD_UNLOCK_STATUS_UNLOCKED) {
    return redirect(res, buildUnlockPageUrl(baseUrl, { token, status: 'already' }));
  }
  if (lead.unlock_status === LEAD_UNLOCK_STATUS_DECLINED) {
    return redirect(res, buildUnlockPageUrl(baseUrl, { status: 'declined' }));
  }
  if (lead.unlock_status !== LEAD_UNLOCK_STATUS_LOCKED || !(lead.unlock_price_cents > 0)) {
    return redirect(res, buildUnlockPageUrl(baseUrl, { status: 'invalid' }));
  }

  const course = await loadCourseTitle(supabase, lead.course_id);
  let customer = null;
  let customerEmail = null;
  if (lead.provider_id) {
    const { data: profile } = await supabase
      .from('profiles')
      .select('email, stripe_customer_id')
      .eq('id', lead.provider_id)
      .maybeSingle();
    customer = profile?.stripe_customer_id || null;
    if (!customer) customerEmail = await resolveUserEmail(supabase, lead.provider_id, profile?.email);
  }

  try {
    const stripe = getStripeClient();
    const description = 'Einmalige Freischaltung der Kontaktdaten einer Kursanfrage auf KursNavi';
    // Zahlarten wie im bestehenden Setup: keine payment_method_types, damit
    // Stripe die im Dashboard aktivierten Zahlarten (Karte, TWINT, …) anbietet.
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [{
        price_data: {
          currency: 'chf',
          product_data: {
            name: `Kontaktdaten freischalten: ${course?.title || 'Kursanfrage'}`.slice(0, 250),
            description,
          },
          unit_amount: lead.unlock_price_cents,
        },
        quantity: 1,
      }],
      ...(customer ? { customer } : customerEmail ? { customer_email: customerEmail } : {}),
      client_reference_id: lead.id,
      metadata: {
        type: LEAD_UNLOCK_CHECKOUT_TYPE,
        leadId: lead.id,
        providerId: lead.provider_id || '',
      },
      payment_intent_data: {
        description,
        metadata: { type: LEAD_UNLOCK_CHECKOUT_TYPE, leadId: lead.id },
      },
      success_url: `${buildUnlockPageUrl(baseUrl, { token })}&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: buildUnlockPageUrl(baseUrl, { token, status: 'cancelled' }),
    });
    return redirect(res, session.url);
  } catch (err) {
    logStripeError('lead-unlock: Checkout konnte nicht erstellt werden', err);
    return redirect(res, buildUnlockPageUrl(baseUrl, { token, status: 'error' }));
  }
}

// --- POST {token, sessionId} → Bestätigungsseite -----------------------------
async function confirmUnlock(req, res) {
  const { token, sessionId } = req.body || {};
  if (!isPlausibleUnlockToken(token)) {
    return res.status(404).json({ error: 'Dieser Freischalt-Link ist ungültig.' });
  }

  const supabase = supabaseClient();
  const { lead, error } = await findLeadByUnlockToken(supabase, token);
  if (error) {
    console.error('lead-unlock: Lead-Abfrage fehlgeschlagen:', error.message);
    return res.status(500).json({ error: 'Die Anfrage konnte nicht geladen werden. Bitte versuche es später erneut.' });
  }
  if (!lead) return res.status(404).json({ error: 'Dieser Freischalt-Link ist ungültig.' });

  const course = await loadCourseTitle(supabase, lead.course_id);
  let current = lead;

  const validSessionId = typeof sessionId === 'string' && /^cs_[A-Za-z0-9_]{10,255}$/.test(sessionId);
  if (validSessionId) {
    let session;
    try {
      session = await getStripeClient().checkout.sessions.retrieve(sessionId);
    } catch (err) {
      logStripeError('lead-unlock: Session nicht abrufbar', err);
      return res.status(502).json({ error: 'Die Zahlung konnte gerade nicht geprüft werden. Bitte lade die Seite in einem Moment neu.' });
    }
    if (session?.metadata?.leadId !== lead.id) {
      return res.status(403).json({ error: 'Diese Zahlung gehört nicht zu dieser Anfrage.' });
    }

    // Idempotent: falls der Webhook noch nicht da war, wird hier freigeschaltet.
    const result = await applyLeadUnlockPayment({ supabase, session });
    if (result.status === 'not_paid') {
      return res.status(200).json({ lead: publicLeadSummary(lead, course), paymentPending: true });
    }
    if (result.status === 'declined_paid') {
      // Abgesagt, während der Checkout offen war: Der Webhook erstattet die Zahlung.
      return res.status(200).json({ lead: publicLeadSummary(result.lead, course), declinedRefund: true });
    }
    if (['unlocked', 'already_unlocked', 'duplicate_payment'].includes(result.status)) {
      current = result.lead;
      if (result.status !== 'duplicate_payment') {
        // Genau-einmal-Versand ist in sendUnlockedLeadEmail abgesichert; ein
        // Fehler hier wird vom Webhook-Retry nachgeholt.
        try {
          await sendUnlockedLeadEmail({ supabase, resend: new Resend(process.env.RESEND_API_KEY), lead: current, baseUrl: getBaseUrl(req) });
        } catch (mailErr) {
          console.error('lead-unlock: Mail nach Freischaltung (Bestätigungsseite) fehlgeschlagen:', mailErr?.message || 'unknown error');
        }
      }
    } else if (result.status === 'error') {
      return res.status(500).json({ error: 'Die Freischaltung konnte nicht abgeschlossen werden. Bitte lade die Seite neu.' });
    }
  }

  const summary = publicLeadSummary(current, course);
  summary.repliedAt = (await loadLeadExtras(supabase, current.id)).repliedAt || null;
  // Kontaktdaten nur mit passender, bezahlter Session — der Link aus der
  // Vorschau-Mail allein reicht dafür nicht.
  const sessionMatches = validSessionId && current.unlock_stripe_session_id === sessionId;
  if (current.unlock_status === LEAD_UNLOCK_STATUS_UNLOCKED && sessionMatches) {
    const contact = await loadUnlockedContact(supabase, current);
    return res.status(200).json({ lead: summary, contact });
  }
  return res.status(200).json({ lead: summary });
}

// --- POST {action: 'decline', token, reason} → kostenlos absagen -------------
const DECLINE_ERROR_INVALID = 'Dieser Absage-Link ist ungültig.';

async function declineLead(req, res) {
  const { token, reason } = req.body || {};
  if (!isPlausibleUnlockToken(token)) return res.status(404).json({ error: DECLINE_ERROR_INVALID });

  const supabase = supabaseClient();
  const { lead, error } = await findLeadByUnlockToken(supabase, token);
  if (error) {
    console.error('lead-unlock: Lead-Abfrage (Absage) fehlgeschlagen:', error.message);
    return res.status(500).json({ error: 'Die Anfrage konnte nicht geladen werden. Bitte versuche es später erneut.' });
  }
  if (!lead) return res.status(404).json({ error: DECLINE_ERROR_INVALID });

  const result = await declineLockedLead({
    supabase,
    resend: new Resend(process.env.RESEND_API_KEY),
    lead,
    reason,
    baseUrl: getBaseUrl(req),
  });
  const course = await loadCourseTitle(supabase, lead.course_id);
  const summary = result.lead ? publicLeadSummary(result.lead, course) : publicLeadSummary(lead, course);

  if (result.status === 'declined' || result.status === 'already_declined') {
    return res.status(200).json({
      lead: summary,
      declined: true,
      alreadyDeclined: result.status === 'already_declined',
      requesterNotified: result.requesterNotified !== false,
    });
  }
  if (result.status === 'already_unlocked') {
    return res.status(409).json({ lead: summary, error: 'Diese Anfrage ist bereits freigeschaltet und kann nicht mehr abgesagt werden.' });
  }
  if (result.status === 'invalid') return res.status(404).json({ error: DECLINE_ERROR_INVALID });
  console.error('lead-unlock: Absage fehlgeschlagen:', result.reason);
  return res.status(500).json({
    error: result.reason === 'decline_email_failed'
      ? 'Die Absage ist gespeichert, aber die Nachricht an die interessierte Person konnte noch nicht versendet werden. Bitte versuche es in einem Moment erneut.'
      : 'Die Absage konnte nicht gespeichert werden. Bitte versuche es später erneut.',
  });
}

// --- POST {action: 'reply', token, text} → kostenlose Kurzantwort -------------
async function replyToLead(req, res) {
  const { token, text } = req.body || {};
  if (!isPlausibleUnlockToken(token)) return res.status(404).json({ error: 'Dieser Antwort-Link ist ungültig.' });

  const supabase = supabaseClient();
  const { lead, error } = await findLeadByUnlockToken(supabase, token);
  if (error) {
    console.error('lead-unlock: Lead-Abfrage (Kurzantwort) fehlgeschlagen:', error.message);
    return res.status(500).json({ error: 'Die Anfrage konnte nicht geladen werden. Bitte versuche es später erneut.' });
  }
  if (!lead) return res.status(404).json({ error: 'Dieser Antwort-Link ist ungültig.' });

  const result = await replyToLockedLead({
    supabase,
    resend: new Resend(process.env.RESEND_API_KEY),
    lead,
    text,
    baseUrl: getBaseUrl(req),
    checkReply: (replyText) => checkLeadReply(replyText),
  });

  switch (result.status) {
    case 'replied':
      return res.status(200).json({ replied: true });
    case 'blocked':
      return res.status(422).json({ blocked: true, error: result.message, priceCents: lead.unlock_price_cents });
    case 'already_replied':
      return res.status(409).json({ alreadyReplied: true, error: 'Du hast auf diese Anfrage bereits kostenlos geantwortet. Für weiteren Austausch kannst du die Kontaktdaten freischalten.' });
    case 'not_locked':
      return res.status(409).json({ error: 'Diese Anfrage ist nicht mehr gesperrt (bereits freigeschaltet oder abgesagt).' });
    case 'invalid_text':
      return res.status(400).json({ error: result.reason === 'too_long' ? 'Die Kurzantwort darf höchstens 400 Zeichen lang sein.' : 'Bitte gib eine kurze Antwort ein.' });
    case 'invalid':
      return res.status(404).json({ error: 'Dieser Antwort-Link ist ungültig.' });
    default:
      console.error('lead-unlock: Kurzantwort fehlgeschlagen:', result.reason);
      return res.status(500).json({ error: 'Die Antwort konnte gerade nicht versendet werden. Bitte versuche es in einem Moment erneut.' });
  }
}

// --- GET ?action=list → Dashboard --------------------------------------------
async function listForProvider(req, res) {
  const authHeader = req.headers?.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing or invalid authorization header' });
  }
  const supabase = supabaseClient();
  const { data: { user } = {}, error: authError } = await supabase.auth.getUser(authHeader.slice(7));
  if (authError || !user) return res.status(401).json({ error: 'Ungültiges oder abgelaufenes Token' });

  // Admin-Impersonation («Anschauen»): Ein Admin darf die Liste eines
  // anderen Anbieters sehen — genau so, wie dieser sie sieht. Alle anderen
  // bekommen ausschliesslich ihre eigenen Anfragen.
  const requestedProviderId = String(req.query?.providerId || '');
  let providerId = user.id;
  if (requestedProviderId && requestedProviderId !== user.id) {
    if (!isValidUUID(requestedProviderId)) return res.status(400).json({ error: 'Ungültige Anbieter-ID' });
    const { data: caller } = await supabase.from('profiles').select('role').eq('id', user.id).maybeSingle();
    if (caller?.role !== 'admin') return res.status(403).json({ error: 'Forbidden' });
    providerId = requestedProviderId;
    console.info(`lead-unlock: Admin ${user.id} sieht «Deine Anfragen» von Anbieter ${providerId} (Impersonation)`);
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('package_tier, package_expires_at')
    .eq('id', providerId)
    .maybeSingle();
  const tier = effectiveLeadTier(profile?.package_tier, profile?.package_expires_at);
  const { limit, period } = leadQuotaForTier(tier);
  let used = null;
  if (limit !== null) {
    const { count, error } = await countIncludedLeads({
      supabase,
      providerId,
      since: leadQuotaWindowStart(period),
    });
    if (!error) used = count;
  }

  const { data: leads, error: leadsError } = await supabase
    .from('leads')
    .select('id, created_at, course_id, lead_intent, group_size_estimate, course_region_snapshot, unlock_status, unlock_price_cents, unlock_token, unlocked_at')
    .eq('provider_id', providerId)
    .not('unlock_status', 'is', null)
    .order('created_at', { ascending: false })
    .limit(50);
  if (leadsError) {
    // z. B. Migration noch nicht eingespielt: Dashboard zeigt nur das Kontingent.
    return res.status(200).json({ quota: { tier, limit, period, used }, leads: [] });
  }

  const rows = leads || [];
  const courseIds = [...new Set(rows.map((lead) => lead.course_id).filter(Boolean))];
  const leadIds = rows.map((lead) => lead.id);
  const [{ data: courses }, { data: contacts }] = await Promise.all([
    courseIds.length
      ? supabase.from('courses').select('id, title').in('id', courseIds)
      : Promise.resolve({ data: [] }),
    leadIds.length
      ? supabase.from('lead_unlock_contacts').select('lead_id, ciphertext').in('lead_id', leadIds)
      : Promise.resolve({ data: [] }),
  ]);
  const courseById = new Map((courses || []).map((course) => [String(course.id), course]));
  // Eigene, fehlertolerante Abfrage (Spalte replied_at kommt mit einer späteren Migration).
  const repliedAtByLead = new Map();
  if (leadIds.length) {
    const { data: replyRows, error: replyError } = await supabase.from('leads').select('id, replied_at').in('id', leadIds);
    if (!replyError) (replyRows || []).forEach((row) => row.replied_at && repliedAtByLead.set(row.id, row.replied_at));
  }
  const cipherByLead = new Map((contacts || []).map((row) => [row.lead_id, row.ciphertext]));
  const baseUrl = getBaseUrl(req);

  const items = rows.map((lead) => {
    const item = { ...publicLeadSummary(lead, courseById.get(String(lead.course_id))), unlockedAt: lead.unlocked_at || null };
    let contact = null;
    try {
      const ciphertext = cipherByLead.get(lead.id);
      contact = ciphertext ? decryptLeadContact(ciphertext) : null;
    } catch {
      contact = null;
    }
    if (lead.unlock_status === LEAD_UNLOCK_STATUS_UNLOCKED) {
      item.contact = contact;
    } else if (lead.unlock_status === LEAD_UNLOCK_STATUS_DECLINED) {
      // Abgesagt: keine Vorschau, keine Links mehr.
    } else {
      // Gesperrt: nur die maskierte Nachricht, nie Name/E-Mail/Telefon.
      item.preview = contact?.message ? maskContactData(contact.message) : null;
      item.unlockUrl = lead.unlock_token ? buildUnlockUrl(baseUrl, lead.unlock_token) : null;
      item.declineUrl = lead.unlock_token ? buildDeclinePageUrl(baseUrl, lead.unlock_token) : null;
      item.replyUrl = lead.unlock_token ? buildReplyPageUrl(baseUrl, lead.unlock_token) : null;
      item.repliedAt = repliedAtByLead.get(lead.id) || null;
    }
    return item;
  });

  return res.status(200).json({ quota: { tier, limit, period, used }, leads: items });
}

export default async function handler(req, res) {
  try {
    if (req.method === 'GET' && req.query?.action === 'list') return await listForProvider(req, res);
    if (req.method === 'GET') return await startCheckout(req, res);
    if (req.method === 'POST' && req.body?.action === 'decline') return await declineLead(req, res);
    if (req.method === 'POST' && req.body?.action === 'reply') return await replyToLead(req, res);
    if (req.method === 'POST') return await confirmUnlock(req, res);
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('lead-unlock error:', err?.message || err);
    if (req.method === 'GET' && req.query?.action !== 'list') {
      return redirect(res, buildUnlockPageUrl(getBaseUrl(req), { status: 'error' }));
    }
    return res.status(500).json({ error: 'Es ist ein Fehler aufgetreten. Bitte versuche es später erneut.' });
  }
}
