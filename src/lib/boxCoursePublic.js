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

// ---------------------------------------------------------------------------
// Kursreihen: mehrere Termine (session_count) mit Rhythmus (schedule_note).
// duration_minutes ist immer die Dauer EINES Termins.
// ---------------------------------------------------------------------------

export const BOX_MAX_SESSIONS = 20;

/** Anzahl Termine, 1–20 (fehlt der Wert: 1 = einmaliger Workshop). */
export function boxSessionCount(course) {
  const n = Math.round(Number(course?.session_count));
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(BOX_MAX_SESSIONS, n);
}

/** Rhythmus in Worten — nur bei mehreren Terminen. */
export function boxScheduleNote(course) {
  if (boxSessionCount(course) <= 1) return '';
  return String(course?.schedule_note ?? '').replace(/\s+/g, ' ').trim();
}

/** Gesamtdauer aller Termine in Minuten. */
export function boxTotalMinutes(course) {
  const minutes = Number(course?.duration_minutes);
  return (Number.isFinite(minutes) && minutes > 0 ? minutes : 0) * boxSessionCount(course);
}

/** «8 Termine à 2 Std. (Jeden Donnerstag, 18:00–20:00 Uhr)» — leer bei 1 Termin. */
export function formatBoxSessions(course) {
  const sessions = boxSessionCount(course);
  if (sessions <= 1) return '';
  const duration = formatBoxDuration(course?.duration_minutes);
  const note = boxScheduleNote(course);
  return `${sessions} Termine${duration ? ` à ${duration}` : ''}${note ? ` (${note})` : ''}`;
}

/** «14. Januar 2027» */
export function formatBoxDatePlain(startAt) {
  const date = toDate(startAt);
  if (!date) return '';
  return new Intl.DateTimeFormat('de-CH', { timeZone: ZONE, day: 'numeric', month: 'long', year: 'numeric' }).format(date);
}

/**
 * Datum und Dauer in einer Zeile:
 *  - 1 Termin: «14. Januar 2027, 18:00–21:00 Uhr · 3 Std.»
 *  - Reihe:    «Start: 14. Januar 2027 · 8 Termine à 2 Std. (Jeden Donnerstag, 18:00–20:00 Uhr)»
 */
export function formatBoxSchedule(course) {
  const date = formatBoxDatePlain(course?.start_at);
  if (boxSessionCount(course) > 1) {
    return [date ? `Start: ${date}` : '', formatBoxSessions(course)].filter(Boolean).join(' · ');
  }
  const time = formatBoxTimeRange(course?.start_at, course?.duration_minutes);
  return [[date, time].filter(Boolean).join(', '), formatBoxDuration(course?.duration_minutes)].filter(Boolean).join(' · ');
}

/**
 * Ungefähres Ende des letzten Termins. Ohne feste Einzeltermine rechnen wir
 * mit einem Termin pro Woche — bei dichterem Rhythmus kommt die Nachfass-Mail
 * so höchstens etwas später, nie vor dem letzten Termin einer Wochenreihe.
 */
export function boxCourseEndEstimate(course) {
  const start = toDate(course?.start_at);
  if (!start) return null;
  const minutes = Number(course?.duration_minutes);
  const weeks = boxSessionCount(course) - 1;
  return new Date(start.getTime() + weeks * 7 * 24 * 60 * 60 * 1000 + (Number.isFinite(minutes) && minutes > 0 ? minutes : 0) * 60 * 1000);
}

// ---------------------------------------------------------------------------
// Faire Schweizer Preis-Richtwerte nach Gesamtstunden
// ---------------------------------------------------------------------------

const round10 = (value) => Math.round(value / 10) * 10;

/**
 * Richtwert pro Person, abhängig von der Gesamtdauer (Dauer × Anzahl Termine):
 *  - bis 2 Std.:      Kurz-Workshop,       CHF 60–130
 *  - bis 4 Std.:      Halbtags-Workshop,   CHF 160–250
 *  - bis 8 Std.:      Ganztages-Workshop,  CHF 290–450
 *  - mehr als 8 Std.: Kursreihe / Mehrtägig, CHF 45–70 pro Stunde (auf 10 gerundet)
 */
export function boxPriceGuide(course) {
  const total = boxTotalMinutes(course);
  const hours = total > 0 ? total / 60 : 3;
  if (hours <= 2) return { key: 'short', label: 'Kurz-Workshop', hours, min: 60, max: 130 };
  if (hours <= 4) return { key: 'half_day', label: 'Halbtags-Workshop', hours, min: 160, max: 250 };
  if (hours <= 8) return { key: 'full_day', label: 'Ganztages-Workshop', hours, min: 290, max: 450 };
  return { key: 'series', label: 'Kursreihe / Mehrtägig', hours, min: round10(hours * 45), max: round10(hours * 70) };
}

/** Preis in den Richtwert-Rahmen legen, in 10er-Schritten (ungültig: Mitte). */
export function clampBoxPriceToGuide(value, guide) {
  const num = Number(value);
  if (value === null || value === undefined || String(value).trim() === '' || !Number.isFinite(num)) {
    return round10((guide.min + guide.max) / 2);
  }
  return Math.min(guide.max, Math.max(guide.min, round10(num)));
}

/** «16 Std.» bzw. «2.5 Std.» für den Richtwert-Hinweis. */
export function formatBoxHours(hours) {
  const rounded = Math.round(Number(hours) * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toLocaleString('de-CH')} Std.`;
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
      session_count: boxSessionCount(course),
      schedule_note: boxScheduleNote(course) || null,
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
  if (boxSessionCount(course) > 1) return formatBoxSchedule(course);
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
  const multi = boxSessionCount(course) > 1;
  const duration = multi ? formatBoxSessions(course) : formatBoxDuration(course.duration_minutes);
  const details = [boxFormatLabel(course.location_mode), duration].filter(Boolean).join(', ');
  const intro = multi
    ? `Hoi! 👋 Ab ${formatBoxDateShort(course.start_at)} gebe ich eine Live-Kursreihe: «${course.title}» (${details}).`
    : `Hoi! 👋 Ich gebe am ${formatBoxDateShort(course.start_at)} einen Live-Kurs: «${course.title}» (${details}).`;
  return [
    intro,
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
    ...(boxSessionCount(course) > 1
      ? [`Termine: ${formatBoxSchedule(course)}`]
      : [`Datum: ${whenLine(course)}`, `Dauer: ${formatBoxDuration(course.duration_minutes)}`]),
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

// ---------------------------------------------------------------------------
// Sprint 4: Kurskarten für Suche, Startseite und /live-praxiskurse
// ---------------------------------------------------------------------------

/**
 * Status, in denen ein Kurs in Listen (Suche, Startseite, Übersicht, Sitemap)
 * erscheint. Bewusst enger als BOX_PUBLIC_STATUSES: durchgeführte Kurse
 * bleiben über ihren Link erreichbar, werden aber nicht mehr beworben.
 */
export const BOX_LISTED_STATUSES = Object.freeze(['gathering', 'confirmed']);

export const BOX_OVERVIEW_PATH = '/live-praxiskurse';

/** Abzeichen auf jeder Kurs-in-a-Box-Karte. */
export const BOX_CARD_BADGE = 'Unabhängiger Praktiker · Direkt buchbar (TWINT)';

/** Läuft der Kurs noch und darf beworben werden? */
export function isBoxCourseListable(course, now = new Date()) {
  if (!course || !BOX_LISTED_STATUSES.includes(course.status)) return false;
  const start = toDate(course.start_at);
  return Boolean(start) && start.getTime() > now.getTime();
}

/**
 * Themen → Bereich der bestehenden Suche (Beruf / Privat). «sprachen» und
 * «sonstiges» passen zu beiden; Kinder & Jugend hat (noch) keine Themen.
 */
const BOX_TOPIC_SEGMENTS = Object.freeze({
  ki_praxis: ['beruflich'],
  excel_office: ['beruflich'],
  digital_marketing: ['beruflich'],
  finanzen_recht: ['beruflich', 'privat_hobby'],
  sprachen: ['beruflich', 'privat_hobby'],
  fotografie: ['privat_hobby'],
  kreativ_handwerk: ['privat_hobby'],
  gesundheit_bewegung: ['privat_hobby'],
  sonstiges: ['beruflich', 'privat_hobby'],
});

export function boxTopicSegments(topicArea) {
  return BOX_TOPIC_SEGMENTS[topicArea] || ['beruflich', 'privat_hobby'];
}

/**
 * Öffentliche Kartenform (Whitelist). Preis immer der Marktplatz-Endpreis,
 * weil Listen nie über einen persönlichen Empfehlungslink aufgerufen werden.
 */
export function toBoxCourseCard(course, tutor, { reservedCount = 0 } = {}) {
  const price = resolveBoxPrice(course);
  const progress = buildBoxProgress(course, reservedCount);
  return {
    id: course.id,
    slug: course.slug,
    path: buildBoxCoursePath(course.slug),
    title: course.title,
    excerpt: excerptText(course.description, 160),
    topic_area: course.topic_area || null,
    location_mode: course.location_mode,
    location_label: boxLocationLabel(course),
    canton: course.location_mode === 'online' ? null : (course.canton || null),
    start_at: course.start_at,
    duration_minutes: course.duration_minutes,
    session_count: boxSessionCount(course),
    schedule_note: boxScheduleNote(course) || null,
    image_url: course.image_url || null,
    status: course.status,
    price_chf: price.amount,
    price_label: price.label,
    progress: {
      secured: progress.secured,
      full: progress.full,
      headline: progress.headline,
      detail: progress.detail,
    },
    tutor: tutor ? {
      display_name: tutor.display_name,
      photo_url: tutor.photo_url || null,
      verified: tutor.verification_status === 'verified',
    } : null,
  };
}

function normalizeSearchText(value) {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
}

/**
 * Karten passend zur laufenden Suche. Ändert nichts an den bestehenden
 * Treffern — die Karten erscheinen in einem eigenen Block.
 *
 * @param {object[]} cards
 * @param {object} filters
 * @param {string} [filters.query] Freitext (alle Wörter müssen vorkommen)
 * @param {string} [filters.type] 'beruflich' | 'privat_hobby' | 'kinder_jugend'
 * @param {string} [filters.area] gewählte Kategorie (ohne Freitext → keine Karten)
 * @param {string[]} [filters.deliveryTypes] 'presence' | 'online_live' | 'self_study'
 * @param {string[]} [filters.cantonCodes] gewählte Kantone als Kürzel (ZH, BE …)
 * @param {boolean} [filters.onlineOnly] nur «Online» als Ort gewählt
 */
export function filterBoxCardsForSearch(cards, filters = {}) {
  const list = Array.isArray(cards) ? cards : [];
  const words = normalizeSearchText(filters.query).split(/\s+/).filter((w) => w.length > 1);
  if (filters.area && words.length === 0) return [];
  if (filters.type === 'kinder_jugend') return [];
  const delivery = Array.isArray(filters.deliveryTypes) ? filters.deliveryTypes : [];
  const cantons = Array.isArray(filters.cantonCodes) ? filters.cantonCodes : [];

  return list.filter((card) => {
    if (filters.type && !boxTopicSegments(card.topic_area).includes(filters.type)) return false;
    const online = card.location_mode === 'online';
    if (delivery.length > 0 && !delivery.includes(online ? 'online_live' : 'presence')) return false;
    if (filters.onlineOnly && !online) return false;
    // Wie die bestehende Suche: Online-Kurse passen zu jedem Kanton.
    if (cantons.length > 0 && !online && !cantons.includes(card.canton)) return false;
    if (words.length > 0) {
      const haystack = normalizeSearchText([card.title, card.excerpt, card.tutor?.display_name].join(' '));
      if (!words.every((w) => haystack.includes(w))) return false;
    }
    return true;
  });
}

// ---------------------------------------------------------------------------
// Strukturierte Daten (JSON-LD) für /k/<slug>
// ---------------------------------------------------------------------------

const toIsoOrNull = (value) => {
  const date = toDate(value);
  return date ? date.toISOString() : null;
};

/**
 * schema.org EducationEvent (ein Event-Untertyp, den Google als Veranstaltung
 * auswertet) mit Endpreis in CHF. Gleiche Daten für Server-HTML und Browser.
 */
export function buildBoxCourseJsonLd(data, { baseUrl = 'https://kursnavi.ch' } = {}) {
  const course = data?.course;
  if (!course?.slug) return null;
  const base = String(baseUrl).replace(/\/+$/, '');
  const url = `${base}${buildBoxCoursePath(course.slug)}`;
  const start = toDate(course.start_at);
  const minutes = Number(course.duration_minutes);
  // Bei Kursreihen sind die Einzeltermine nicht als Datum erfasst: kein endDate.
  const end = start && boxSessionCount(course) === 1 && Number.isFinite(minutes) && minutes > 0
    ? new Date(start.getTime() + minutes * 60 * 1000)
    : null;
  const online = course.location_mode === 'online';
  const progress = data.progress || {};
  const cancelled = course.status === 'cancelled';
  const price = resolveBoxPrice(course);

  const location = online
    ? { '@type': 'VirtualLocation', url }
    : {
      '@type': 'Place',
      name: String(course.location_text || 'Vor Ort').trim(),
      address: {
        '@type': 'PostalAddress',
        ...(course.location_text ? { streetAddress: String(course.location_text).trim() } : {}),
        ...(course.canton ? { addressRegion: course.canton } : {}),
        addressCountry: 'CH',
      },
    };

  const schema = {
    '@context': 'https://schema.org',
    '@type': 'EducationEvent',
    name: course.title,
    description: excerptText(course.description || course.title, 500),
    url,
    startDate: toIsoOrNull(start),
    ...(end ? { endDate: end.toISOString() } : {}),
    eventStatus: cancelled ? 'https://schema.org/EventCancelled' : 'https://schema.org/EventScheduled',
    eventAttendanceMode: online
      ? 'https://schema.org/OnlineEventAttendanceMode'
      : 'https://schema.org/OfflineEventAttendanceMode',
    location,
    inLanguage: 'de-CH',
    isAccessibleForFree: false,
    organizer: { '@type': 'Organization', name: 'KursNavi', url: base },
    offers: {
      '@type': 'Offer',
      url,
      price: Number.isFinite(price.amount) ? price.amount.toFixed(2) : undefined,
      priceCurrency: 'CHF',
      availability: progress.full ? 'https://schema.org/SoldOut' : 'https://schema.org/InStock',
    },
  };
  if (course.max_participants) schema.maximumAttendeeCapacity = Number(course.max_participants);
  if (course.image_url) schema.image = [course.image_url];
  if (data.tutor?.display_name) {
    schema.performer = { '@type': 'Person', name: data.tutor.display_name };
  }
  // undefined-Felder entfernen (JSON.stringify würde sie ohnehin weglassen).
  return JSON.parse(JSON.stringify(schema));
}
