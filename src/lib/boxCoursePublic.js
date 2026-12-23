/**
 * Kurs-in-a-Box: öffentliche Kursseite /k/<slug> und Werbe-Paket.
 *
 * Reine Funktionen ohne Browser-Abhängigkeit — werden sowohl im Browser
 * (BoxCoursePage, BoxShareKit) als auch auf dem Server (api/box-course.js:
 * Vorschaubilder, Flyer, Daten) verwendet. So steht überall derselbe
 * Endpreis, derselbe Fortschrittstext und dasselbe Datum.
 */

/** "CHF 214" bzw. "CHF 192.50" (Schweizer Tausendertrennung). */
export function formatChf(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 'CHF –';
  const hasCents = Math.round(num * 100) % 100 !== 0;
  return `CHF ${num.toLocaleString('de-CH', {
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: 2,
  })}`;
}

/** Status, in denen ein Kurs öffentlich sichtbar ist (wie die RLS-Policy). */
export const BOX_PUBLIC_STATUSES = Object.freeze(['gathering', 'confirmed', 'completed']);

/** Buchungsstatus, die einen Platz belegen. */
export const BOX_ACTIVE_BOOKING_STATUSES = Object.freeze(['reserved', 'payment_sent', 'paid']);

/** sessionStorage-Schlüssel für den persönlichen Empfehlungscode (pro Kurs). */
export const BOX_REF_STORAGE_PREFIX = 'kursnavi.boxRef.';

const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const REF_RE = /^[a-z0-9]{6,32}$/;

export function normalizeBoxSlug(value) {
  const slug = String(value ?? '').trim().toLowerCase();
  return slug.length > 0 && slug.length <= 120 && SLUG_RE.test(slug) ? slug : null;
}

export function normalizeBoxRef(value) {
  const ref = String(value ?? '').trim().toLowerCase();
  return REF_RE.test(ref) ? ref : null;
}

export function buildBoxCoursePath(slug) {
  return `/k/${slug}`;
}

export function buildBoxTrackingLink(baseUrl, slug, refCode) {
  const base = String(baseUrl || 'https://kursnavi.ch').replace(/\/+$/, '');
  const ref = normalizeBoxRef(refCode);
  return `${base}${buildBoxCoursePath(slug)}${ref ? `?ref=${ref}` : ''}`;
}

// ---------------------------------------------------------------------------
// Preis (Preisbekanntgabeverordnung: immer der Endpreis, kein Aufschlag später)
// ---------------------------------------------------------------------------

/**
 * Endpreis für Teilnehmende.
 *  - Marktplatz: display_price_chf (Kurspreis + Servicegebühr, gerundet).
 *  - Persönlicher Link der Kursleitung: tutor_price_chf, 0 % Servicegebühr.
 */
export function resolveBoxPrice(course, { viaRef = false } = {}) {
  const tutorPrice = Number(course?.tutor_price_chf);
  const feePct = Number(course?.buyer_service_fee_pct ?? 7);
  const displayPrice = course?.display_price_chf != null
    ? Number(course.display_price_chf)
    : (Number.isFinite(tutorPrice) ? Math.round(tutorPrice * (1 + feePct / 100)) : NaN);

  if (viaRef && Number.isFinite(tutorPrice)) {
    return {
      amount: tutorPrice,
      label: formatChf(tutorPrice),
      sourceRef: 'byos',
      serviceFeePct: 0,
      note: '0 % Servicegebühr über persönlichen Empfehlungslink',
    };
  }
  return {
    amount: displayPrice,
    label: formatChf(displayPrice),
    sourceRef: 'marketplace',
    serviceFeePct: feePct,
    note: `Endpreis inkl. ${formatPct(feePct)} % Servicegebühr`,
  };
}

function formatPct(value) {
  const num = Number(value);
  return Number.isInteger(num) ? String(num) : num.toLocaleString('de-CH');
}

// ---------------------------------------------------------------------------
// Fortschritt bis zur Mindestteilnehmerzahl
// ---------------------------------------------------------------------------

const plaetze = (n) => (n === 1 ? 'Platz' : 'Plätze');

export function buildBoxProgress(course, reservedCount) {
  const min = Math.max(1, Number(course?.min_participants) || 1);
  const max = Math.max(min, Number(course?.max_participants) || min);
  const reserved = Math.max(0, Math.floor(Number(reservedCount) || 0));
  const missing = Math.max(0, min - reserved);
  const free = Math.max(0, max - reserved);
  const secured = reserved >= min;

  return {
    reserved,
    min,
    max,
    missing,
    free,
    secured,
    full: free === 0,
    percentOfMax: Math.min(100, Math.round((reserved / max) * 100)),
    minMarkerPercent: Math.min(100, Math.round((min / max) * 100)),
    headline: secured
      ? 'Durchführung gesichert'
      : `Noch ${missing} ${plaetze(missing)} bis der Kurs sicher stattfindet`,
    detail: secured
      ? (free === 0 ? 'Ausgebucht' : `noch ${free} ${plaetze(free)} frei · max. ${max} Plätze`)
      : `${reserved} von ${min} reserviert · max. ${max} Plätze`,
  };
}

// ---------------------------------------------------------------------------
// Datum, Dauer, Ort
// ---------------------------------------------------------------------------

const ZONE = 'Europe/Zurich';

function toDate(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** «Samstag, 16. Januar 2027» */
export function formatBoxDateLong(startAt) {
  const date = toDate(startAt);
  if (!date) return '';
  return new Intl.DateTimeFormat('de-CH', {
    timeZone: ZONE, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  }).format(date);
}

/** «Sa., 16. Jan. 2027» */
export function formatBoxDateShort(startAt) {
  const date = toDate(startAt);
  if (!date) return '';
  return new Intl.DateTimeFormat('de-CH', {
    timeZone: ZONE, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
  }).format(date);
}

function formatTime(date) {
  return new Intl.DateTimeFormat('de-CH', { timeZone: ZONE, hour: '2-digit', minute: '2-digit' }).format(date);
}

/** «09:00–12:00 Uhr» */
export function formatBoxTimeRange(startAt, durationMinutes) {
  const start = toDate(startAt);
  if (!start) return '';
  const minutes = Number(durationMinutes);
  if (!Number.isFinite(minutes) || minutes <= 0) return `${formatTime(start)} Uhr`;
  const end = new Date(start.getTime() + minutes * 60 * 1000);
  return `${formatTime(start)}–${formatTime(end)} Uhr`;
}

/** «3 Std.», «1 Std. 30 Min.», «45 Min.» */
export function formatBoxDuration(durationMinutes) {
  const minutes = Math.round(Number(durationMinutes));
  if (!Number.isFinite(minutes) || minutes <= 0) return '';
  if (minutes < 60) return `${minutes} Min.`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} Std. ${rest} Min.` : `${hours} Std.`;
}

/** Format-Bezeichnung: nur «Online» oder «Vor Ort». */
export function boxFormatLabel(locationMode) {
  return locationMode === 'online' ? 'Online' : 'Vor Ort';
}

/** «Online (live)» bzw. «Vor Ort · Kramgasse 1, Bern» */
export function boxLocationLabel(course) {
  if (course?.location_mode === 'online') return 'Online (live)';
  const place = String(course?.location_text ?? '').trim();
  return place ? `Vor Ort · ${place}` : 'Vor Ort';
}

export function excerptText(text, maxLength = 160) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLength) return clean;
  const cut = clean.slice(0, maxLength - 1);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > maxLength * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[\s,.;:–-]+$/, '')}…`;
}

// ---------------------------------------------------------------------------
// Bewertungen
// ---------------------------------------------------------------------------

export function summarizeBoxReviews(rows) {
  const reviews = (Array.isArray(rows) ? rows : []).filter((r) => Number(r?.rating) >= 1 && Number(r?.rating) <= 5);
  if (reviews.length === 0) return { count: 0, average: null, latest: [] };
  const sum = reviews.reduce((acc, r) => acc + Number(r.rating), 0);
  const latest = [...reviews]
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
    .filter((r) => String(r.comment ?? '').trim())
    .slice(0, 3)
    .map((r) => ({
      rating: Number(r.rating),
      comment: String(r.comment).trim(),
      reviewer_first_name: String(r.reviewer_first_name ?? '').trim() || null,
      created_at: r.created_at || null,
    }));
  return { count: reviews.length, average: Math.round((sum / reviews.length) * 10) / 10, latest };
}

// ---------------------------------------------------------------------------
// Öffentliche Datenform (Whitelist — meeting_link_hidden und der
// Empfehlungscode verlassen den Server nie)
// ---------------------------------------------------------------------------

export function toPublicBoxCourse(course, tutor, { reservedCount = 0, reviews = [], viaRef = false } = {}) {
  const price = resolveBoxPrice(course, { viaRef });
  return {
    course: {
      id: course.id,
      slug: course.slug,
      title: course.title,
      description: course.description || '',
      learning_outcomes: Array.isArray(course.learning_outcomes) ? course.learning_outcomes : [],
      topic_area: course.topic_area || null,
      location_mode: course.location_mode,
      location_text: course.location_mode === 'online' ? null : (course.location_text || null),
      canton: course.canton || null,
      start_at: course.start_at,
      duration_minutes: course.duration_minutes,
      confirm_deadline: course.confirm_deadline,
      min_participants: course.min_participants,
      max_participants: course.max_participants,
      display_price_chf: course.display_price_chf,
      tutor_price_chf: course.tutor_price_chf,
      buyer_service_fee_pct: course.buyer_service_fee_pct,
      image_url: course.image_url || null,
      status: course.status,
    },
    tutor: tutor ? {
      id: tutor.id,
      display_name: tutor.display_name,
      headline: tutor.headline || null,
      bio: tutor.bio || null,
      linkedin_url: tutor.linkedin_url || null,
      city: tutor.city || null,
      photo_url: tutor.photo_url || null,
      verified: tutor.verification_status === 'verified',
    } : null,
    reviews: summarizeBoxReviews(reviews),
    progress: buildBoxProgress(course, reservedCount),
    price,
    via_ref: Boolean(viaRef && price.sourceRef === 'byos'),
  };
}

// ---------------------------------------------------------------------------
// Texte zum Teilen (Werbe-Paket) und für die Arbeitgeber-Vorlage
// ---------------------------------------------------------------------------

function whenLine(course) {
  const date = formatBoxDateLong(course.start_at);
  const time = formatBoxTimeRange(course.start_at, course.duration_minutes);
  return [date, time].filter(Boolean).join(', ');
}

function mainBenefit(course) {
  const outcomes = Array.isArray(course.learning_outcomes) ? course.learning_outcomes.filter(Boolean) : [];
  const description = excerptText(course.description, 220);
  return description || (outcomes[0] ? `Du lernst: ${outcomes[0]}` : '');
}

export function buildBoxLinkedInPost(course, link) {
  const outcomes = (Array.isArray(course.learning_outcomes) ? course.learning_outcomes : []).filter(Boolean).slice(0, 3);
  const price = resolveBoxPrice(course, { viaRef: true });
  const lines = [
    `🎓 Mein nächster Live-Praxiskurs: «${course.title}»`,
    '',
  ];
  const benefit = mainBenefit(course);
  if (benefit) lines.push(benefit, '');
  if (outcomes.length) {
    lines.push('Das nimmst du mit:');
    outcomes.forEach((o) => lines.push(`✅ ${o}`));
    lines.push('');
  }
  lines.push(
    `📅 ${whenLine(course)}`,
    `📍 ${boxLocationLabel(course)}`,
    `💬 ${price.label} – 0 % Plattform-Servicegebühr über meinen Link`,
    '',
    'Du reservierst kostenlos. Bezahlt wird erst, wenn genug Teilnehmende dabei sind.',
    '',
    `👉 ${link}`,
    '',
    '#Weiterbildung #Praxiskurs #KursNavi',
  );
  return lines.join('\n');
}

export function buildBoxWhatsAppMessage(course, link) {
  const price = resolveBoxPrice(course, { viaRef: true });
  const duration = formatBoxDuration(course.duration_minutes);
  const details = [boxFormatLabel(course.location_mode), duration].filter(Boolean).join(', ');
  return [
    `Hoi! 👋 Ich gebe am ${formatBoxDateShort(course.start_at)} einen Live-Kurs: «${course.title}» (${details}).`,
    `Über meinen Link zahlst du ${price.label} – ohne Servicegebühr. Reservieren ist kostenlos, bezahlt wird erst, wenn der Kurs sicher stattfindet.`,
    link,
    'Ich freue mich, wenn du dabei bist – oder den Link weiterleitest! 🙏',
  ].join('\n');
}

export function buildEmployerEmailTemplate(course, { priceLabel, url }) {
  const outcomes = (Array.isArray(course.learning_outcomes) ? course.learning_outcomes : []).filter(Boolean).slice(0, 4);
  const lines = [
    `Betreff: Weiterbildung «${course.title}» – Kostenübernahme`,
    '',
    'Hallo [Name]',
    '',
    `Ich möchte gerne am Live-Praxiskurs «${course.title}» teilnehmen. Das Gelernte kann ich direkt in meiner Arbeit einsetzen.`,
    '',
  ];
  if (outcomes.length) {
    lines.push('Inhalte:');
    outcomes.forEach((o) => lines.push(`- ${o}`));
    lines.push('');
  }
  lines.push(
    `Datum: ${whenLine(course)}`,
    `Dauer: ${formatBoxDuration(course.duration_minutes)}`,
    `Format: ${boxLocationLabel(course)}`,
    `Kosten: ${priceLabel} (Endpreis)`,
    '',
    'Nach der Zahlung erhalte ich automatisch eine Spesenquittung als PDF, die ich direkt einreichen kann.',
    '',
    `Kursdetails: ${url}`,
    '',
    'Wäre es möglich, die Kosten über die Firma abzurechnen?',
    '',
    'Vielen Dank und freundliche Grüsse',
    '[Dein Name]',
  );
  return lines.join('\n');
}
