/**
 * Kurs-in-a-Box: «Kurs wünschen»-Kreislauf (nur Server, Service-Rolle).
 *
 *  1. Wunsch anlegen (ohne Login): Status «pending», die wünschende Person
 *     ist automatisch die erste Interessierte. Honeypot + IP-/E-Mail-Limit.
 *  2. «Möchte ich auch! (+1)» für freigegebene Wünsche; eine E-Mail pro
 *     Wunsch nur einmal (Unique-Index in der Datenbank).
 *  3. Admin: freigeben / ablehnen, KI-Entwurf (Gemini, gleiche Anbindung wie
 *     der Kurs-Assistent) und Übergabe-Link /kurs-erstellen?wunsch=<token>.
 *  4. Übernahme: Wer über den Link einen Kurs veröffentlicht, ruft
 *     fulfillCourseWish() auf → box_fulfill_course_request() legt atomar
 *     kostenlose Vorab-Reservationen an. Es geht KEIN Bezahllink raus; die
 *     Interessierten erhalten Datum, Inhalt, Preis und einen 1-Klick-Storno-Link.
 *     Während der Bedenkzeit (BOX_WISH_GRACE_HOURS) bestätigt die Automatik
 *     den Kurs nicht (siehe isBoxWishGraceActive in box-booking.js).
 *  5. 1-Klick-Storno ohne Login: Reservation (nur unbezahlt) oder Wunsch-
 *     Unterstützung zurückziehen.
 *
 * Datenschutz: E-Mail-Adressen der Interessierten verlassen den Server nur
 * in Mails an die Person selbst und (beim neuen Wunsch) an info@kursnavi.ch.
 * Kursleitende sehen vorab nur Anzahl, Format/Kanton und Budget.
 *
 * Alle Funktionen bekommen ihre Abhängigkeiten als ctx
 * ({ supabase, resend, baseUrl, now, env, aiAdapter }) und sind so ohne
 * Netzwerk testbar.
 */

import { createHash } from 'node:crypto';
import {
  boxNowOf,
  buildBoxCourseUrl,
  computeBoxBookingAmounts,
  createPaymentToken,
  hashPaymentToken,
} from './box-booking.js';
import { escapeHtml, sendBoxEmail } from './box-booking-emails.js';
import { promoteBoxWaitlist } from './box-lifecycle.js';
import { generateEmailHtml } from './email-template.js';
import { BOX_TOPIC_VALUES, stripProtectedTitles } from './box-course-assist.js';
import { geminiCourseAssistAdapter, parseJsonText, readCourseAssistConfig } from './course-assist.js';
import {
  BOX_MAX_SESSIONS,
  boxLocationLabel,
  boxPriceGuide,
  clampBoxPriceToGuide,
  excerptText,
  formatBoxDateLong,
  formatBoxSchedule,
  formatBoxTimeRange,
  formatChf,
} from '../../src/lib/boxCoursePublic.js';
import {
  COURSE_WISH_PATH,
  WISH_BUDGET_BANDS,
  WISH_CANTON_CODES,
  WISH_GROUP_SIZES,
  WISH_LIMITS,
  buildHandoverMessage,
  buildHandoverUrl,
  formatInterestCount,
  isTeamWish,
  isWishTokenFormat,
  snapWishDuration,
  wishBudgetLabel,
  wishGroupLabel,
  wishLocationLabel,
} from '../../src/lib/courseWish.js';

export const WISH_ADMIN_EMAIL = 'info@kursnavi.ch';
/** Spam-Schutz: neue Wünsche pro IP und Stunde, +1 pro IP und Stunde, Wünsche pro E-Mail und Tag. */
export const WISH_LIMITS_PER_IP_HOUR = 5;
export const SUPPORT_LIMITS_PER_IP_HOUR = 20;
export const WISH_LIMITS_PER_EMAIL_DAY = 5;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const HOUR = 60 * 60 * 1000;

/** Unbezahlte Reservationen, die mit 1 Klick storniert werden dürfen. */
export const BOX_CANCELLABLE_STATUSES = Object.freeze(['reserved', 'payment_sent', 'waitlist']);
const OPEN_WISH_STATUSES = ['approved', 'handed_over'];
const STATUS_ORDER = { pending: 0, approved: 1, handed_over: 2, fulfilled: 3, rejected: 4 };

const REQUEST_COLUMNS = 'id, title_wish, details, location_mode, canton, budget_band, group_size_bucket, status, handover_draft_json, handover_created_at, fulfilled_course_id, fulfilled_at, created_at';

// ---------------------------------------------------------------------------
// Hilfen
// ---------------------------------------------------------------------------

const clean = (value, max) => String(value ?? '').replace(/\u00DF/g, 'ss').replace(/\s+/g, ' ').trim().slice(0, max);
const cleanMultiline = (value, max) => String(value ?? '').replace(/\u00DF/g, 'ss').replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
const firstName = (name) => escapeHtml(String(name || '').trim().split(/\s+/)[0] || '');
const isoAgo = (ctx, ms) => new Date(boxNowOf(ctx).getTime() - ms).toISOString();

/** Gesalzener Hash der Absender-IP (gleiche Technik wie send-lead.js). */
export function hashWishIp(req, salt = process.env.LEAD_HASH_SALT || 'kursnavi-box-wish') {
  const forwarded = req?.headers?.['x-forwarded-for'];
  const raw = Array.isArray(forwarded) ? forwarded[0] : String(forwarded || '');
  const ip = raw.split(',')[0].trim() || String(req?.socket?.remoteAddress || '').trim();
  if (!ip) return null;
  return createHash('sha256').update(ip + salt).digest('hex');
}

/** Storno-/Übergabe-Codes: 43 Zeichen base64url (Node) oder 64 Hex-Zeichen (Datenbank). */
export function isCancelTokenFormat(token) {
  return isWishTokenFormat(token) || (typeof token === 'string' && /^[0-9a-f]{64}$/.test(token));
}

export const buildCancelUrl = (baseUrl, token) => `${baseUrl}/api/box/cancel-reservation?token=${encodeURIComponent(token)}`;

const wishEmailHtml = (title, bodyHtml, ctaText, ctaLink) => generateEmailHtml(title, bodyHtml, ctaText, ctaLink, { tableButton: true });
const SMALL = (text) => `<br><br><small style="color:#6B7280;">${text}</small>`;

function wishSummaryHtml(wish) {
  return `<strong>${escapeHtml(wish.title_wish)}</strong><br>`
    + `${escapeHtml(wishLocationLabel(wish))} · Budget ${escapeHtml(wishBudgetLabel(wish.budget_band))} · ${escapeHtml(wishGroupLabel(wish.group_size_bucket))}`;
}

// ---------------------------------------------------------------------------
// Eingaben
// ---------------------------------------------------------------------------

function validatePerson(body) {
  const name = clean(body.name, WISH_LIMITS.nameMax + 1);
  const email = String(body.email ?? '').trim().toLowerCase();
  if (name.length < WISH_LIMITS.nameMin || name.length > WISH_LIMITS.nameMax) return { error: 'Bitte gib deinen Vornamen ein.' };
  if (email.length > 254 || !EMAIL_RE.test(email)) return { error: 'Bitte gib eine gültige E-Mail-Adresse ein.' };
  return { name, email };
}

export function validateWishInput(body = {}) {
  const title = clean(body.title_wish, WISH_LIMITS.titleMax + 1);
  if (title.length < WISH_LIMITS.titleMin) return { error: 'Bitte beschreibe kurz, was du lernen möchtest.' };
  if (title.length > WISH_LIMITS.titleMax) return { error: `Bitte fasse das Thema in höchstens ${WISH_LIMITS.titleMax} Zeichen.` };
  const details = cleanMultiline(body.details, WISH_LIMITS.detailsMax + 1);
  if (details.length > WISH_LIMITS.detailsMax) return { error: `Die Details dürfen höchstens ${WISH_LIMITS.detailsMax} Zeichen lang sein.` };
  const locationMode = body.location_mode === 'in_person' ? 'in_person' : body.location_mode === 'online' ? 'online' : null;
  if (!locationMode) return { error: 'Bitte wähle Online live oder Vor Ort.' };
  const canton = locationMode === 'in_person' ? String(body.canton ?? '').trim().toUpperCase() : '';
  if (locationMode === 'in_person' && !WISH_CANTON_CODES.includes(canton)) return { error: 'Bitte wähle den Kanton.' };
  if (!WISH_BUDGET_BANDS.some((b) => b.value === body.budget_band)) return { error: 'Bitte wähle dein ungefähres Budget.' };
  if (!WISH_GROUP_SIZES.some((g) => g.value === body.group_size_bucket)) return { error: 'Bitte wähle, für wie viele Personen.' };
  const person = validatePerson(body);
  if (person.error) return person;
  return {
    value: {
      title_wish: title,
      details: details || null,
      location_mode: locationMode,
      canton: canton || null,
      budget_band: body.budget_band,
      group_size_bucket: body.group_size_bucket,
      name: person.name,
      email: person.email,
    },
  };
}

export function validateSupportInput(body = {}) {
  const requestId = String(body.request_id ?? '');
  if (!UUID_RE.test(requestId)) return { error: 'Dieser Kurs-Wunsch wurde nicht gefunden.' };
  const person = validatePerson(body);
  if (person.error) return person;
  return { value: { request_id: requestId, name: person.name, email: person.email } };
}

async function countSince(supabase, table, column, value, sinceIso, extra = (q) => q) {
  const { count, error } = await extra(supabase
    .from(table)
    .select('id', { count: 'exact', head: true })
    .eq(column, value)
    .gte('created_at', sinceIso));
  if (error) throw error;
  return count || 0;
}

async function countActiveSupporters(supabase, requestId) {
  const { count, error } = await supabase
    .from('box_course_request_supporters')
    .select('id', { count: 'exact', head: true })
    .eq('request_id', requestId)
    .eq('status', 'active');
  if (error) throw error;
  return count || 0;
}

// ---------------------------------------------------------------------------
// E-Mails
// ---------------------------------------------------------------------------

export function buildWishConfirmationEmail({ name, wish, cancelUrl, wishesUrl }) {
  return {
    subject: `Dein Kurs-Wunsch ist angekommen: ${wish.title_wish}`,
    html: wishEmailHtml(
      'Danke für deinen Kurs-Wunsch!',
      `Hallo ${firstName(name)}<br><br>`
        + `Wir haben deinen Wunsch erhalten:<br>${wishSummaryHtml(wish)}<br><br>`
        + 'Wir prüfen ihn kurz und suchen eine passende Kursleitung. <strong>Kostenlos und unverbindlich:</strong> '
        + 'Sobald jemand den Kurs anbietet, merken wir dir automatisch einen Platz vor und schicken dir Datum, Inhalt und Preis. '
        + 'Bezahlt wird nie automatisch – passt etwas nicht, sagst du mit 1 Klick ab.'
        + `<br><br>Du möchtest den Wunsch zurückziehen? <a href="${escapeHtml(cancelUrl)}">Hier mit 1 Klick zurückziehen</a>.`
        + SMALL('Deine E-Mail-Adresse bleibt privat. Kursleitende sehen vorab nur, wie viele Personen sich den Kurs wünschen.'),
      'Offene Kurs-Wünsche ansehen',
      wishesUrl,
    ),
  };
}

export function buildWishSupportEmail({ name, wish, cancelUrl, wishesUrl, supporterCount }) {
  return {
    subject: `Du bist dabei: ${wish.title_wish}`,
    html: wishEmailHtml(
      'Du bist dabei! (+1)',
      `Hallo ${firstName(name)}<br><br>`
        + `Danke für deine Stimme! Damit ${Number(supporterCount) === 1 ? 'wünscht sich' : 'wünschen sich'} jetzt ${escapeHtml(formatInterestCount(supporterCount))} diesen Kurs:<br>${wishSummaryHtml(wish)}<br><br>`
        + 'Sobald jemand den Kurs anbietet, merken wir dir kostenlos und unverbindlich einen Platz vor und schicken dir Datum, Inhalt und Preis. '
        + 'Bezahlt wird nie automatisch.'
        + `<br><br>Doch kein Interesse mehr? <a href="${escapeHtml(cancelUrl)}">Hier mit 1 Klick zurückziehen</a>.`
        + SMALL('Deine E-Mail-Adresse bleibt privat.'),
      'Offene Kurs-Wünsche ansehen',
      wishesUrl,
    ),
  };
}

export function buildWishAdminEmail({ wish, name, email, adminUrl }) {
  const team = isTeamWish(wish);
  return {
    subject: `${team ? '⭐ Möglicher Teamevent (5+): ' : 'Neuer Kurs-Wunsch: '}${wish.title_wish}`,
    html: wishEmailHtml(
      team ? 'Neuer Kurs-Wunsch – möglicher Teamevent!' : 'Neuer Kurs-Wunsch',
      (team
        ? '<div style="background:#FFF7ED;border:2px solid #FA6E28;border-radius:8px;padding:12px;margin-bottom:16px;"><strong>Gruppe / Team (5+):</strong> Hier könnte ein Teamevent entstehen. Bitte rasch prüfen.</div>'
        : '')
        + `${wishSummaryHtml(wish)}<br><br>`
        + (wish.details ? `<em>«${escapeHtml(wish.details)}»</em><br><br>` : '')
        + `Von: ${escapeHtml(name)} (${escapeHtml(email)})<br><br>`
        + 'Bitte im Admin-Bereich unter «Kurs-Wünsche» freigeben oder ablehnen.'
        + SMALL('Interne Mail. Die E-Mail-Adresse nie an Kursleitende weitergeben.'),
      'Zum Admin-Bereich',
      adminUrl,
    ),
  };
}

function courseWhenHtml(course) {
  const when = Number(course.session_count) > 1
    ? formatBoxSchedule(course)
    : [formatBoxDateLong(course.start_at), formatBoxTimeRange(course.start_at, course.duration_minutes)].filter(Boolean).join(', ');
  return `<strong>${escapeHtml(course.title)}</strong><br>${escapeHtml(when)}<br>${escapeHtml(boxLocationLabel(course))}`;
}

export function buildWishFulfilledEmail({ name, course, status, courseUrl, cancelUrl }) {
  const outcomes = (Array.isArray(course.learning_outcomes) ? course.learning_outcomes : []).filter(Boolean).slice(0, 4);
  const content = outcomes.length
    ? `<br><br><strong>Das lernst du:</strong><ul style="margin:6px 0 0;padding-left:20px;">${outcomes.map((o) => `<li>${escapeHtml(o)}</li>`).join('')}</ul>`
    : (course.description ? `<br><br>${escapeHtml(excerptText(course.description, 300))}` : '');
  const waitlist = status === 'waitlist';
  return {
    subject: `Dein Wunschkurs ist da: ${course.title}`,
    html: wishEmailHtml(
      'Dein Wunschkurs ist da! 🎉',
      `Hallo ${firstName(name)}<br><br>`
        + `Eine Kursleitung bietet jetzt genau den Kurs an, den du dir gewünscht hast:<br>${courseWhenHtml(course)}`
        + `<br>Preis: <strong>${escapeHtml(formatChf(course.display_price_chf))}</strong> pro Person`
        + content
        + '<br><br>'
        + (waitlist
          ? '<strong>Der Kurs ist bereits voll – wir haben dich kostenlos auf die Warteliste gesetzt.</strong> Wird ein Platz frei, melden wir uns per E-Mail. '
          : '<strong>Wir haben dir unverbindlich einen Platz vorgemerkt!</strong> ')
        + 'Wenn alles passt, musst du nichts tun – sobald genug Teilnehmende dabei sind, erhältst du den TWINT-Bezahllink. '
        + `<br><br>Passt Termin, Inhalt oder Preis nicht? <a href="${escapeHtml(cancelUrl)}">Hier mit 1 Klick kostenlos stornieren</a>.`
        + SMALL('Es wird nichts automatisch abgebucht. Ohne deine Zahlung entstehen dir keinerlei Kosten.'),
      'Kurs ansehen',
      courseUrl,
    ),
  };
}

export function buildCancelConfirmationEmail({ name, title, kind }) {
  const isBooking = kind === 'booking';
  return {
    subject: isBooking ? `Storniert: ${title}` : `Wunsch zurückgezogen: ${title}`,
    html: wishEmailHtml(
      isBooking ? 'Deine Reservation ist storniert' : 'Dein Wunsch ist zurückgezogen',
      `Hallo ${firstName(name)}<br><br>`
        + (isBooking
          ? `Deine kostenlose Reservation für <strong>${escapeHtml(title)}</strong> ist storniert. Es entstehen dir keinerlei Kosten.`
          : `Du unterstützt den Kurs-Wunsch <strong>${escapeHtml(title)}</strong> nicht mehr. Wir merken dir dafür keinen Platz vor.`),
      'Weitere Kurse entdecken',
      'https://kursnavi.ch/search',
    ),
  };
}

// ---------------------------------------------------------------------------
// 1. Wunsch anlegen
// ---------------------------------------------------------------------------

export async function createCourseWish(ctx, rawBody, { ipHash = null } = {}) {
  const { supabase, resend, baseUrl } = ctx;
  const parsed = validateWishInput(rawBody);
  if (parsed.error) return { status: 400, body: { error: parsed.error } };
  const input = parsed.value;

  try {
    if (ipHash && await countSince(supabase, 'box_course_requests', 'requester_ip_hash', ipHash, isoAgo(ctx, HOUR)) >= WISH_LIMITS_PER_IP_HOUR) {
      return { status: 429, body: { error: 'Du hast gerade schon mehrere Wünsche geschickt. Bitte versuche es in einer Stunde wieder.' } };
    }
    if (await countSince(supabase, 'box_course_request_supporters', 'supporter_email', input.email, isoAgo(ctx, 24 * HOUR), (q) => q.eq('is_creator', true)) >= WISH_LIMITS_PER_EMAIL_DAY) {
      return { status: 429, body: { error: 'Mit dieser E-Mail-Adresse sind heute schon mehrere Wünsche eingegangen. Bitte versuche es morgen wieder.' } };
    }
  } catch (error) {
    // Fail-closed wie beim Anfrageformular: ohne Zählung kein Eintrag.
    console.error('[box-wish] Spam-Limit nicht prüfbar', error?.message || error);
    return { status: 503, body: { error: 'Kurs-Wünsche sind gerade nicht möglich. Bitte versuche es in ein paar Minuten erneut.' } };
  }

  const wishRow = {
    title_wish: input.title_wish,
    details: input.details,
    location_mode: input.location_mode,
    canton: input.canton,
    budget_band: input.budget_band,
    group_size_bucket: input.group_size_bucket,
    status: 'pending',
    requester_ip_hash: ipHash,
  };
  const { data: wish, error } = await supabase.from('box_course_requests').insert(wishRow).select(REQUEST_COLUMNS).single();
  if (error || !wish) throw error || new Error('box_course_requests: leere Antwort');

  const { token, hash } = createPaymentToken();
  const { error: supporterError } = await supabase.from('box_course_request_supporters').insert({
    request_id: wish.id,
    supporter_name: input.name,
    supporter_email: input.email,
    is_creator: true,
    cancel_token_hash: hash,
    status: 'active',
    requester_ip_hash: ipHash,
  });
  if (supporterError) {
    // Wunsch ohne Interessierte wäre wertlos → wieder entfernen.
    await supabase.from('box_course_requests').delete().eq('id', wish.id);
    throw supporterError;
  }

  const wishesUrl = `${baseUrl}${COURSE_WISH_PATH}`;
  await sendBoxEmail(resend, 'box-wish-confirmation', input.email, buildWishConfirmationEmail({
    name: input.name, wish, cancelUrl: buildCancelUrl(baseUrl, token), wishesUrl,
  }));
  await sendBoxEmail(resend, 'box-wish-admin', WISH_ADMIN_EMAIL, buildWishAdminEmail({
    wish, name: input.name, email: input.email, adminUrl: `${baseUrl}/control-room-2025`,
  }));

  return {
    status: 201,
    body: {
      ok: true,
      message: 'Danke! Dein Kurs-Wunsch ist angekommen. Wir haben dir eine Bestätigung per E-Mail geschickt und suchen jetzt eine passende Kursleitung.',
    },
  };
}

// ---------------------------------------------------------------------------
// 2. «Möchte ich auch! (+1)»
// ---------------------------------------------------------------------------

export async function supportCourseWish(ctx, rawBody, { ipHash = null } = {}) {
  const { supabase, resend, baseUrl } = ctx;
  const parsed = validateSupportInput(rawBody);
  if (parsed.error) return { status: 400, body: { error: parsed.error } };
  const input = parsed.value;

  const { data: wish, error: loadError } = await supabase
    .from('box_course_requests').select(REQUEST_COLUMNS).eq('id', input.request_id).maybeSingle();
  if (loadError) throw loadError;
  if (!wish || !OPEN_WISH_STATUSES.includes(wish.status)) {
    return { status: 404, body: { error: 'Dieser Kurs-Wunsch ist nicht mehr offen.' } };
  }

  try {
    if (ipHash && await countSince(supabase, 'box_course_request_supporters', 'requester_ip_hash', ipHash, isoAgo(ctx, HOUR)) >= SUPPORT_LIMITS_PER_IP_HOUR) {
      return { status: 429, body: { error: 'Bitte versuche es in einer Stunde wieder.' } };
    }
  } catch (error) {
    console.error('[box-wish] +1-Limit nicht prüfbar', error?.message || error);
    return { status: 503, body: { error: 'Das hat gerade nicht geklappt. Bitte versuche es in ein paar Minuten erneut.' } };
  }

  const { token, hash } = createPaymentToken();
  const { error } = await supabase.from('box_course_request_supporters').insert({
    request_id: wish.id,
    supporter_name: input.name,
    supporter_email: input.email,
    is_creator: false,
    cancel_token_hash: hash,
    status: 'active',
    requester_ip_hash: ipHash,
  });
  if (error) {
    if (error.code === '23505') {
      return { status: 409, body: { error: 'Mit dieser E-Mail-Adresse bist du bei diesem Wunsch bereits dabei.', code: 'already_supported' } };
    }
    throw error;
  }

  const supporterCount = await countActiveSupporters(supabase, wish.id).catch(() => null);
  await sendBoxEmail(resend, 'box-wish-support', input.email, buildWishSupportEmail({
    name: input.name, wish, cancelUrl: buildCancelUrl(baseUrl, token), wishesUrl: `${baseUrl}${COURSE_WISH_PATH}`,
    supporterCount: supporterCount ?? 1,
  }));

  return {
    status: 201,
    body: {
      ok: true,
      supporter_count: supporterCount,
      message: 'Danke, du bist dabei! Sobald jemand den Kurs anbietet, merken wir dir kostenlos einen Platz vor.',
    },
  };
}

// ---------------------------------------------------------------------------
// Öffentliche Liste (nur die Ansicht ohne E-Mails)
// ---------------------------------------------------------------------------

export const PUBLIC_WISH_COLUMNS = 'id, title_wish, details, location_mode, canton, budget_band, group_size_bucket, supporter_count, created_at';

export async function listPublicCourseWishes(supabase) {
  const { data, error } = await supabase
    .from('public_box_course_requests')
    .select(PUBLIC_WISH_COLUMNS)
    .order('supporter_count', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(60);
  if (error) throw error;
  // Sicherheitsnetz: nur die erlaubten Felder weitergeben.
  return (data || []).map((row) => Object.fromEntries(PUBLIC_WISH_COLUMNS.split(', ').map((key) => [key, row[key] ?? null])));
}

// ---------------------------------------------------------------------------
// 3. Admin
// ---------------------------------------------------------------------------

export async function adminListCourseWishes(supabase) {
  const { data: wishes, error } = await supabase
    .from('box_course_requests').select(REQUEST_COLUMNS).order('created_at', { ascending: false }).limit(200);
  if (error) throw error;
  const ids = (wishes || []).map((w) => w.id);
  const counts = {};
  if (ids.length) {
    const { data: supporters, error: supportersError } = await supabase
      .from('box_course_request_supporters').select('request_id, status').in('request_id', ids);
    if (supportersError) throw supportersError;
    for (const s of supporters || []) {
      if (s.status === 'cancelled') continue;
      counts[s.request_id] = (counts[s.request_id] || 0) + 1;
    }
  }
  return (wishes || [])
    .map((w) => ({ ...w, supporter_count: counts[w.id] || 0, has_handover: Boolean(w.handover_created_at) }))
    .sort((a, b) => (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9)
      || b.supporter_count - a.supporter_count
      || String(b.created_at).localeCompare(String(a.created_at)));
}

export async function adminSetCourseWishStatus(supabase, requestId, status) {
  if (!UUID_RE.test(String(requestId))) return { status: 400, body: { error: 'Ungültiger Wunsch.' } };
  if (!['approved', 'rejected', 'pending'].includes(status)) return { status: 400, body: { error: 'Ungültiger Status.' } };
  const { data, error } = await supabase
    .from('box_course_requests')
    .update({ status })
    .eq('id', requestId)
    .in('status', ['pending', 'approved', 'handed_over', 'rejected'])
    .select('id, status');
  if (error) throw error;
  if (!data?.length) return { status: 409, body: { error: 'Erfüllte Wünsche können nicht mehr geändert werden.' } };
  return { status: 200, body: { ok: true, status } };
}

// --- KI-Entwurf --------------------------------------------------------------

const DRAFT_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    description: { type: 'string' },
    learning_outcomes: { type: 'array', items: { type: 'string' } },
    topic_area: { type: 'string', enum: [...BOX_TOPIC_VALUES] },
    duration_minutes: { type: 'integer' },
    session_count: { type: 'integer' },
    tutor_price_chf: { type: 'integer' },
    target_audience: { type: 'string' },
  },
  required: ['title', 'description', 'learning_outcomes', 'topic_area', 'duration_minutes', 'session_count', 'tutor_price_chf'],
};

const DRAFT_SYSTEM_PROMPT = [
  'Du erstellst auf KursNavi.ch aus einem Kurs-Wunsch von Interessierten einen fertigen Entwurf für einen kompakten Live-Praxiskurs, den eine unabhängige Kursleitung in der Schweiz nur noch übernehmen muss.',
  'Schreibe auf Deutsch in Schweizer Rechtschreibung (immer "ss", nie das scharfe S / Eszett), freundlich, konkret, praxisnah und ohne Übertreibungen.',
  'Erfinde KEINE Fakten über die Kursleitung. Keine Kontaktdaten, keine Links, keine Daten oder Uhrzeiten.',
  'Verwende NIE geschützte Bezeichnungen wie "Diplom", "eidg.", "Fachausweis", "CAS", "DAS", "MAS", "ECTS" oder "Zertifikat".',
  'Felder:',
  '- title: prägnanter Kurstitel, höchstens 70 Zeichen, ohne Anführungszeichen und Emojis.',
  '- description: 2–3 kurze Absätze (zusammen höchstens 900 Zeichen): worum es geht, für wen, was man konkret mitnimmt.',
  '- learning_outcomes: 3–5 Lernziele, je ein kurzer Satz, beginnend mit einem Verb.',
  '- topic_area: passender Themenbereich aus der Liste.',
  '- duration_minutes: sinnvolle Dauer EINES Termins: 60, 90, 120, 180, 240, 360 oder 480.',
  '- session_count: Anzahl Termine (1 für einen Workshop, höchstens 8).',
  '- tutor_price_chf: fairer Kurspreis pro Person in CHF für alle Termine zusammen, innerhalb des Budgets der Interessierten (falls angegeben).',
  '- target_audience: kurze Zielgruppe in wenigen Worten.',
].join('\n');

export function buildWishDraftPrompt(wish) {
  const band = WISH_BUDGET_BANDS.find((b) => b.value === wish.budget_band);
  return {
    system: DRAFT_SYSTEM_PROMPT,
    user: [
      'Kurs-Wunsch:',
      `Thema: ${wish.title_wish}`,
      wish.details ? `Details der Interessierten: ${wish.details}` : null,
      `Format: ${wishLocationLabel(wish)}`,
      `Budget pro Person: ${band?.label || 'Flexibel'}`,
      `Gruppengrösse: ${wishGroupLabel(wish.group_size_bucket)}`,
    ].filter(Boolean).join('\n'),
  };
}

/** Preis in den Richtwert legen und, wo möglich, ins Budget (Endpreis inkl. 7 % Servicegebühr). */
export function priceForWish(price, wish, { duration_minutes: duration, session_count: sessions }) {
  const guide = boxPriceGuide({ duration_minutes: duration, session_count: sessions });
  let value = clampBoxPriceToGuide(price, guide);
  const band = WISH_BUDGET_BANDS.find((b) => b.value === wish.budget_band);
  if (band?.max && value * 1.07 > band.max) value = Math.max(20, Math.floor(band.max / 1.07 / 10) * 10);
  if (band?.min && value * 1.07 < band.min) value = Math.ceil(band.min / 1.07 / 10) * 10;
  return value;
}

const clip = (value, max) => {
  const text = stripProtectedTitles(String(value ?? '').replace(/\u00DF/g, 'ss').trim());
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trim();
};

export function normalizeWishDraft(raw, wish, generatedBy = 'ai') {
  const value = raw && typeof raw === 'object' ? raw : {};
  const duration = snapWishDuration(value.duration_minutes);
  const sessionsRaw = Math.round(Number(value.session_count));
  const sessions = Number.isFinite(sessionsRaw) ? Math.min(Math.max(sessionsRaw, 1), Math.min(8, BOX_MAX_SESSIONS)) : 1;
  const outcomes = (Array.isArray(value.learning_outcomes) ? value.learning_outcomes : [])
    .map((item) => clip(String(item ?? '').replace(/[\r\n]+/g, ' ').replace(/^[-•*\s]+/, ''), 160))
    .filter(Boolean)
    .slice(0, 6);
  return {
    title: clip(String(value.title || wish.title_wish).replace(/^["'«»„“]+|["'«»„“]+$/g, ''), 70) || clip(wish.title_wish, 70),
    description: clip(value.description, 1500),
    learning_outcomes: outcomes,
    topic_area: BOX_TOPIC_VALUES.includes(value.topic_area) ? value.topic_area : 'sonstiges',
    duration_minutes: duration,
    session_count: sessions,
    tutor_price_chf: priceForWish(value.tutor_price_chf, wish, { duration_minutes: duration, session_count: sessions }),
    target_audience: clip(value.target_audience, 160),
    generated_by: generatedBy,
  };
}

/** Einfacher Entwurf ohne KI (KI nicht eingerichtet oder nicht erreichbar). */
export function templateWishDraft(wish) {
  return normalizeWishDraft({
    title: wish.title_wish,
    description: [
      `In diesem praxisnahen Live-Kurs geht es um «${wish.title_wish}».`,
      wish.details ? `Das wünschen sich die Interessierten: ${wish.details}` : null,
      'Du lernst Schritt für Schritt an konkreten Beispielen und nimmst direkt umsetzbares Wissen mit.',
    ].filter(Boolean).join('\n\n'),
    learning_outcomes: [],
    topic_area: 'sonstiges',
    duration_minutes: 180,
    session_count: 1,
    tutor_price_chf: null,
  }, wish, 'template');
}

export async function generateWishDraft(wish, { env = process.env, adapter = null, timeoutMs = 22_000 } = {}) {
  const config = adapter ? { model: 'test', apiKey: 'test' } : readCourseAssistConfig(env);
  if (!config) return { draft: templateWishDraft(wish), ai: false, reason: 'not_configured' };
  const call = adapter || geminiCourseAssistAdapter;
  const { system, user } = buildWishDraftPrompt(wish);
  const controller = new AbortController();
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error('timeout')); }, timeoutMs);
    });
    const raw = await Promise.race([
      call({ system, user, model: config.model, apiKey: config.apiKey, signal: controller.signal, schema: DRAFT_SCHEMA, maxOutputTokens: 2048 }),
      timeout,
    ]);
    const value = typeof raw === 'string' ? parseJsonText(raw) : raw;
    if (!value || typeof value !== 'object' || !String(value.title || '').trim()) {
      return { draft: templateWishDraft(wish), ai: false, reason: 'invalid_answer' };
    }
    return { draft: normalizeWishDraft(value, wish, 'ai'), ai: true };
  } catch (error) {
    console.warn('[box-wish] KI-Entwurf fehlgeschlagen', error?.code || error?.message || error);
    return { draft: templateWishDraft(wish), ai: false, reason: error?.message === 'timeout' ? 'timeout' : 'failed' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * KI-Entwurf speichern und neuen Übergabe-Link erzeugen. Der Link erscheint
 * nur in dieser Antwort (gespeichert wird nur der Hash); ein neuer Link macht
 * den alten ungültig.
 */
export async function adminCreateHandover(ctx, requestId, { regenerateDraft = false } = {}) {
  const { supabase, baseUrl } = ctx;
  if (!UUID_RE.test(String(requestId))) return { status: 400, body: { error: 'Ungültiger Wunsch.' } };
  const { data: wish, error } = await supabase.from('box_course_requests').select(REQUEST_COLUMNS).eq('id', requestId).maybeSingle();
  if (error) throw error;
  if (!wish) return { status: 404, body: { error: 'Wunsch nicht gefunden.' } };
  if (['fulfilled', 'rejected'].includes(wish.status)) {
    return { status: 409, body: { error: 'Für erfüllte oder abgelehnte Wünsche gibt es keinen Übergabe-Link.' } };
  }

  let draft = wish.handover_draft_json;
  let ai = draft?.generated_by === 'ai';
  let aiReason = null;
  if (!draft || regenerateDraft) {
    const result = await generateWishDraft(wish, { env: ctx.env || process.env, adapter: ctx.aiAdapter || null });
    draft = { ...result.draft, generated_at: boxNowOf(ctx).toISOString() };
    ai = result.ai;
    aiReason = result.reason || null;
  }

  const { token, hash } = createPaymentToken();
  const { error: updateError } = await supabase.from('box_course_requests').update({
    handover_token_hash: hash,
    handover_draft_json: draft,
    handover_created_at: boxNowOf(ctx).toISOString(),
    status: 'handed_over',
  }).eq('id', wish.id).in('status', ['pending', 'approved', 'handed_over']);
  if (updateError) throw updateError;

  const supporterCount = await countActiveSupporters(supabase, wish.id);
  const url = buildHandoverUrl(baseUrl, token);
  return {
    status: 200,
    body: {
      ok: true,
      url,
      message: buildHandoverMessage({ wish, supporterCount, url }),
      draft,
      ai,
      ai_reason: aiReason,
      supporter_count: supporterCount,
    },
  };
}

// ---------------------------------------------------------------------------
// 4. Übergabe-Link: Vorschau und Übernahme
// ---------------------------------------------------------------------------

async function loadWishByHandoverToken(supabase, token) {
  if (!isWishTokenFormat(token)) return null;
  const { data, error } = await supabase
    .from('box_course_requests').select(REQUEST_COLUMNS).eq('handover_token_hash', hashPaymentToken(token)).maybeSingle();
  if (error) throw error;
  return data || null;
}

/** Was die Kursleitung vorab sieht: nur Anzahl, Format/Kanton, Budget – nie E-Mails. */
export async function loadHandoverPreview(supabase, token) {
  const wish = await loadWishByHandoverToken(supabase, token);
  if (!wish || ['pending', 'rejected'].includes(wish.status)) {
    return { status: 404, body: { error: 'Dieser Übergabe-Link ist ungültig oder nicht mehr aktiv.' } };
  }
  if (wish.status === 'fulfilled') {
    return { status: 410, body: { error: 'Dieser Kurs-Wunsch wurde bereits übernommen.', code: 'already_fulfilled' } };
  }
  const supporterCount = await countActiveSupporters(supabase, wish.id);
  return {
    status: 200,
    body: {
      wish: {
        title_wish: wish.title_wish,
        details: wish.details,
        location_mode: wish.location_mode,
        canton: wish.canton,
        budget_band: wish.budget_band,
        group_size_bucket: wish.group_size_bucket,
        supporter_count: supporterCount,
      },
      draft: wish.handover_draft_json || templateWishDraft(wish),
    },
  };
}

const FULFIL_COURSE_COLUMNS = 'id, tutor_id, slug, title, description, learning_outcomes, location_mode, location_text, canton, start_at, duration_minutes, session_count, schedule_note, min_participants, max_participants, tutor_price_chf, buyer_service_fee_pct, display_price_chf, tutor_fee_pct, byos_fee_pct, byos_ref_code, confirm_deadline, status';

const FULFIL_ERRORS = {
  box_request_already_fulfilled: [409, 'Dieser Kurs-Wunsch wurde bereits von jemand anderem übernommen.'],
  box_request_not_open: [409, 'Dieser Kurs-Wunsch ist nicht mehr offen.'],
  box_request_not_found: [404, 'Dieser Kurs-Wunsch wurde nicht gefunden.'],
  box_course_not_bookable: [409, 'Der Kurs muss veröffentlicht sein und in der Zukunft liegen.'],
  box_course_price_changed: [409, 'Der Preis wurde gerade geändert. Bitte versuche es erneut.'],
};

/**
 * Übernahme nach dem Veröffentlichen: Vorab-Reservationen atomar anlegen
 * und alle Interessierten sofort informieren. Bewusst KEIN Bezahllink.
 * Mehrfach aufrufbar: Ein zweiter Aufruf legt nichts doppelt an.
 */
export async function fulfillCourseWish(ctx, { user, token, courseId }) {
  const { supabase, resend, baseUrl } = ctx;
  if (!UUID_RE.test(String(courseId || ''))) return { status: 400, body: { error: 'Ungültiger Kurs.' } };
  const wish = await loadWishByHandoverToken(supabase, token);
  if (!wish) return { status: 404, body: { error: 'Dieser Übergabe-Link ist ungültig.' } };

  const { data: course, error: courseError } = await supabase.from('box_courses').select(FULFIL_COURSE_COLUMNS).eq('id', courseId).maybeSingle();
  if (courseError) throw courseError;
  if (!course) return { status: 404, body: { error: 'Kurs nicht gefunden.' } };
  const { data: tutor } = await supabase.from('tutor_profiles').select('id, user_id').eq('id', course.tutor_id).maybeSingle();
  if (!tutor || tutor.user_id !== user.id) {
    return { status: 403, body: { error: 'Nur die eigene Kursleitung kann einen Wunsch mit diesem Kurs erfüllen.' } };
  }
  if (wish.status === 'fulfilled' && wish.fulfilled_course_id === course.id) {
    return { status: 200, body: { ok: true, already: true, reserved: 0, waitlist: 0, existing: 0, notified: 0 } };
  }

  const amounts = computeBoxBookingAmounts(course, 'marketplace');
  const { data, error } = await supabase.rpc('box_fulfill_course_request', {
    p_request_id: wish.id,
    p_course_id: course.id,
    p_expected_tutor_price_chf: course.tutor_price_chf,
    p_applied_total_chf: amounts.applied_total_chf,
    p_tutor_payout_chf: amounts.tutor_payout_chf,
    p_platform_fee_chf: amounts.platform_fee_chf,
    p_buyer_fee_chf: amounts.buyer_fee_chf,
  });
  if (error) {
    const known = Object.keys(FULFIL_ERRORS).find((key) => String(error.message || '').includes(key));
    if (known) return { status: FULFIL_ERRORS[known][0], body: { error: FULFIL_ERRORS[known][1], code: known } };
    throw error;
  }

  const rows = Array.isArray(data) ? data : [];
  const result = { ok: true, reserved: 0, waitlist: 0, existing: 0, notified: 0 };
  const courseUrl = buildBoxCourseUrl(baseUrl, course.slug);
  for (const row of rows) {
    if (row.out_status === 'existing') { result.existing += 1; continue; }
    if (row.out_status === 'waitlist') result.waitlist += 1;
    else result.reserved += 1;
    if (!row.out_cancel_token) continue;
    const sent = await sendBoxEmail(resend, 'box-wish-fulfilled', row.out_buyer_email, buildWishFulfilledEmail({
      name: row.out_buyer_name,
      course,
      status: row.out_status,
      courseUrl,
      cancelUrl: buildCancelUrl(baseUrl, row.out_cancel_token),
    }));
    if (sent) result.notified += 1;
  }
  return { status: 200, body: result };
}

// ---------------------------------------------------------------------------
// 5. 1-Klick-Storno ohne Login
// ---------------------------------------------------------------------------

const CANCEL_BOOKING_COLUMNS = 'id, course_id, buyer_name, buyer_email, status';

async function loadCancelTarget(supabase, token) {
  if (!isCancelTokenFormat(token)) return null;
  const hash = hashPaymentToken(token);
  const { data: booking, error } = await supabase.from('box_bookings').select(CANCEL_BOOKING_COLUMNS).eq('cancel_token_hash', hash).maybeSingle();
  if (error) throw error;

  let supporter = null;
  let target = booking;
  if (!target) {
    const { data, error: supporterError } = await supabase
      .from('box_course_request_supporters')
      .select('id, request_id, supporter_name, supporter_email, status, booking_id')
      .eq('cancel_token_hash', hash)
      .maybeSingle();
    if (supporterError) throw supporterError;
    supporter = data || null;
    if (!supporter) return null;
    // Wunsch schon übernommen: der alte Link storniert die Vorab-Reservation.
    if (supporter.status === 'converted' && supporter.booking_id) {
      const { data: linked, error: linkedError } = await supabase.from('box_bookings').select(CANCEL_BOOKING_COLUMNS).eq('id', supporter.booking_id).maybeSingle();
      if (linkedError) throw linkedError;
      target = linked || null;
    }
  }

  if (target) {
    const { data: course, error: courseError } = await supabase.from('box_courses').select(FULFIL_COURSE_COLUMNS).eq('id', target.course_id).maybeSingle();
    if (courseError) throw courseError;
    return { kind: 'booking', booking: target, course, title: course?.title || 'Kurs' };
  }
  const { data: wish, error: wishError } = await supabase.from('box_course_requests').select('id, title_wish, status').eq('id', supporter.request_id).maybeSingle();
  if (wishError) throw wishError;
  return { kind: 'supporter', supporter, wish, title: wish?.title_wish || 'Kurs-Wunsch' };
}

/** GET: was würde storniert? (ändert nichts – Mail-Scanner öffnen Links automatisch). */
export async function previewCancellation(ctx, token) {
  const target = await loadCancelTarget(ctx.supabase, token);
  if (!target) return { state: 'invalid' };
  if (target.kind === 'booking') {
    const { status } = target.booking;
    if (status === 'cancelled' || status === 'expired') return { state: 'done', kind: 'booking', title: target.title };
    if (!BOX_CANCELLABLE_STATUSES.includes(status)) return { state: 'not_allowed', kind: 'booking', title: target.title, bookingStatus: status };
    return { state: 'confirm', kind: 'booking', title: target.title, course: target.course, bookingStatus: status };
  }
  if (target.supporter.status === 'cancelled') return { state: 'done', kind: 'supporter', title: target.title };
  if (target.supporter.status !== 'active') return { state: 'not_allowed', kind: 'supporter', title: target.title };
  return { state: 'confirm', kind: 'supporter', title: target.title };
}

/** POST: stornieren (nur unbezahlt). Freier Platz geht sofort an die Warteliste. */
export async function performCancellation(ctx, token) {
  const { supabase, resend } = ctx;
  const target = await loadCancelTarget(supabase, token);
  if (!target) return { state: 'invalid' };
  const nowIso = boxNowOf(ctx).toISOString();

  if (target.kind === 'supporter') {
    const { data, error } = await supabase
      .from('box_course_request_supporters')
      .update({ status: 'cancelled', cancelled_at: nowIso })
      .eq('id', target.supporter.id)
      .eq('status', 'active')
      .select('id');
    if (error) throw error;
    if (!data?.length) return { state: target.supporter.status === 'cancelled' ? 'done' : 'not_allowed', kind: 'supporter', title: target.title };
    await sendBoxEmail(resend, 'box-wish-withdrawn', target.supporter.supporter_email, buildCancelConfirmationEmail({
      name: target.supporter.supporter_name, title: target.title, kind: 'supporter',
    }));
    return { state: 'cancelled', kind: 'supporter', title: target.title };
  }

  const { booking, course } = target;
  if (booking.status === 'cancelled' || booking.status === 'expired') return { state: 'done', kind: 'booking', title: target.title };
  if (!BOX_CANCELLABLE_STATUSES.includes(booking.status)) {
    return { state: 'not_allowed', kind: 'booking', title: target.title, bookingStatus: booking.status };
  }
  const { data: updated, error } = await supabase
    .from('box_bookings')
    .update({ status: 'cancelled', cancelled_at: nowIso })
    .eq('id', booking.id)
    .in('status', BOX_CANCELLABLE_STATUSES)
    .select('id');
  if (error) throw error;
  if (!updated?.length) return { state: 'not_allowed', kind: 'booking', title: target.title };

  await supabase.from('box_course_request_supporters')
    .update({ status: 'cancelled', cancelled_at: nowIso })
    .eq('booking_id', booking.id)
    .then(() => null, () => null);

  // Platz frei → Warteliste nachrücken lassen (Fehler hier stoppen die Stornierung nicht).
  if (course && booking.status !== 'waitlist') {
    try {
      await promoteBoxWaitlist(ctx, course);
    } catch (promoteError) {
      console.error('[box-cancel] Warteliste nicht nachgerückt', course.id, promoteError?.message || promoteError);
    }
  }

  await sendBoxEmail(resend, 'box-self-cancel', booking.buyer_email, buildCancelConfirmationEmail({
    name: booking.buyer_name, title: target.title, kind: 'booking',
  }));
  return { state: 'cancelled', kind: 'booking', title: target.title, slug: course?.slug || null };
}
