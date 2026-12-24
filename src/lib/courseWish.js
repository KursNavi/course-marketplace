/**
 * «Kurs wünschen»: gemeinsame Regeln, Bezeichnungen und Texte für die Seite
 * /kurs-wuenschen, die Suche, den Admin-Bereich, den Kurs-Assistenten und
 * den Server (api/_lib/box-wish.js).
 *
 * Bewusst ohne Browser-Abhängigkeit (läuft auch im Build-Skript und auf dem
 * Server).
 */

export const COURSE_WISH_PATH = '/kurs-wuenschen';

/** Bis zu so vielen Treffern zeigt die Suche die grosse Wunsch-Karte. */
export const WISH_PROMPT_MAX_RESULTS = 3;

/** Bedenkzeit nach der Übernahme: so lange gehen noch keine Bezahllinks raus. */
export const BOX_WISH_GRACE_HOURS = 48;

export const WISH_LOCATION_MODES = Object.freeze([
  { value: 'online', label: 'Online live' },
  { value: 'in_person', label: 'Vor Ort' },
]);

export const WISH_BUDGET_BANDS = Object.freeze([
  { value: 'under_100', label: 'Bis CHF 100', min: 0, max: 100 },
  { value: '100_250', label: 'CHF 100–250', min: 100, max: 250 },
  { value: '250_500', label: 'CHF 250–500', min: 250, max: 500 },
  { value: 'flexible', label: 'Flexibel', min: null, max: null },
]);

export const WISH_GROUP_SIZES = Object.freeze([
  { value: '1', label: 'Nur ich (1)' },
  { value: '2_3', label: '2–3 Personen' },
  { value: '5_plus', label: 'Team / Gruppe (5+)' },
]);

export const WISH_CANTON_CODES = Object.freeze([
  'AG', 'AI', 'AR', 'BE', 'BL', 'BS', 'FR', 'GE', 'GL', 'GR', 'JU', 'LU', 'NE',
  'NW', 'OW', 'SG', 'SH', 'SO', 'SZ', 'TG', 'TI', 'UR', 'VD', 'VS', 'ZG', 'ZH',
]);

export const WISH_LIMITS = Object.freeze({ titleMin: 3, titleMax: 120, detailsMax: 600, nameMin: 2, nameMax: 80 });

const valueOf = (list, value) => list.find((item) => item.value === value) || null;

export const wishBudgetLabel = (value) => valueOf(WISH_BUDGET_BANDS, value)?.label || 'Flexibel';
export const wishGroupLabel = (value) => valueOf(WISH_GROUP_SIZES, value)?.label || 'Nur ich (1)';
export const isTeamWish = (wish) => wish?.group_size_bucket === '5_plus';

/** «Online live» bzw. «Vor Ort · ZH» (ohne Kanton: «Vor Ort»). */
export function wishLocationLabel(wish) {
  if (wish?.location_mode !== 'in_person') return 'Online live';
  return wish?.canton ? `Vor Ort · ${wish.canton}` : 'Vor Ort';
}

/** «1 interessierte Person» / «3 Interessierte». */
export function formatInterestCount(count) {
  const n = Math.max(0, Number(count) || 0);
  return n === 1 ? '1 interessierte Person' : `${n} Interessierte`;
}

/** Link zum Wunschformular, mit Suchbegriff vorausgefüllt. */
export function buildCourseWishPath(query) {
  const q = String(query ?? '').replace(/\s+/g, ' ').trim().slice(0, WISH_LIMITS.titleMax);
  return q ? `${COURSE_WISH_PATH}?q=${encodeURIComponent(q)}` : COURSE_WISH_PATH;
}

/** Grosse Karte bei 0–3 Treffern, sonst nur der dezente Balken am Listenende. */
export function wishPromptVariant(resultCount) {
  return Number(resultCount) <= WISH_PROMPT_MAX_RESULTS ? 'card' : 'bar';
}

// ---------------------------------------------------------------------------
// Übergabe-Link
// ---------------------------------------------------------------------------

/** Übergabe- und Storno-Codes: 32 Zufallsbytes base64url (43 Zeichen). */
export function isWishTokenFormat(token) {
  return typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token);
}

export function buildHandoverUrl(baseUrl, token) {
  return `${String(baseUrl || 'https://kursnavi.ch').replace(/\/+$/, '')}/kurs-erstellen?wunsch=${encodeURIComponent(token)}`;
}

/** Fertige, freundliche Anfrage an mögliche Kursleitende (E-Mail / LinkedIn). */
export function buildHandoverMessage({ wish, supporterCount, url }) {
  const n = Math.max(1, Number(supporterCount) || 0);
  const team = isTeamWish(wish) ? ' – auch als Teamevent für eine Gruppe ab 5 Personen' : '';
  return [
    'Guten Tag',
    '',
    `Auf KursNavi ${n === 1 ? 'wünscht sich' : 'wünschen sich'} gerade ${formatInterestCount(n)} genau diesen Kurs `
      + `(${wish?.title_wish || 'Kurs'}, ${wishLocationLabel(wish)}, Budget ${wishBudgetLabel(wish?.budget_band)})${team}.`,
    `Hier ist der fertige Entwurf – Sie müssen nur noch Datum & Preis bestätigen: ${url}`,
    '',
    'Die Interessierten erhalten nach der Veröffentlichung automatisch eine kostenlose Vorab-Reservation. Für Sie gibt es keine Fixkosten.',
    '',
    'Freundliche Grüsse',
    'KursNavi.ch',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Entwurf → Kurs-Assistent
// ---------------------------------------------------------------------------

const ALLOWED_DURATIONS = [60, 90, 120, 180, 240, 360, 480];

/** Nächstgelegene Dauer aus der Auswahl im Assistenten. */
export function snapWishDuration(minutes) {
  const m = Number(minutes);
  if (!Number.isFinite(m) || m <= 0) return 180;
  return ALLOWED_DURATIONS.reduce((best, option) => (Math.abs(option - m) < Math.abs(best - m) ? option : best), 180);
}

/**
 * Felder für den Assistenten (/kurs-erstellen) aus Entwurf und Wunsch.
 * Datum, Gruppengrösse und Meeting-Link wählt die Kursleitung selbst.
 */
export function wishDraftToCourseFields(draft = {}, wish = {}) {
  const outcomes = Array.isArray(draft.learning_outcomes)
    ? draft.learning_outcomes.map((item) => String(item ?? '').trim()).filter(Boolean).slice(0, 6)
    : [];
  const price = Number(draft.tutor_price_chf);
  const sessions = Math.round(Number(draft.session_count));
  const inPerson = wish.location_mode === 'in_person';
  return {
    title: String(draft.title || wish.title_wish || '').trim().slice(0, 120),
    description: String(draft.description || '').trim().slice(0, 5000),
    learning_outcomes: outcomes,
    topic_area: draft.topic_area || 'sonstiges',
    duration_minutes: snapWishDuration(draft.duration_minutes),
    session_count: Number.isFinite(sessions) && sessions >= 1 ? Math.min(sessions, 20) : 1,
    location_mode: inPerson ? 'own_space' : 'online',
    canton: inPerson && WISH_CANTON_CODES.includes(wish.canton) ? wish.canton : '',
    ...(Number.isFinite(price) && price > 0 ? { tutor_price_chf: Math.round(price) } : {}),
  };
}

// ---------------------------------------------------------------------------
// Texte
// ---------------------------------------------------------------------------

export const WISH_SUBMIT_HINT = 'Kostenlos & unverbindlich: Dein Platz wird automatisch vorgemerkt, sobald jemand den Kurs anbietet. '
  + 'Passt Termin, Inhalt oder Preis nicht, kannst du jederzeit mit 1 Klick absagen. Deine E-Mail bleibt privat.';

export const WISH_PRIVACY_NOTE = 'Kursleitende sehen vorab nur die Anzahl Interessierter, Format/Region und das Budget – nie deine E-Mail. '
  + 'Erst wenn ein Kurs angeboten wird und du deinen vorgemerkten Platz behältst, erhält die Kursleitung wie bei jeder Reservation deinen Namen und deine E-Mail.';

export const COURSE_WISH_SEO = Object.freeze({
  path: COURSE_WISH_PATH,
  title: 'Kurs wünschen – wir finden eine Kursleitung für dich | KursNavi',
  description: 'Keinen passenden Kurs gefunden? Wünsch dir deinen Kurs in 30 Sekunden – kostenlos und unverbindlich. Wir finden eine Kursleitung in der Schweiz oder online.',
  robots: 'index, follow',
  heading: 'Wünsch dir deinen Kurs',
  intro: 'Keinen passenden Kurs gefunden? Sag uns in 30 Sekunden, was du lernen möchtest – wir finden eine Kursleitung für dich. Kostenlos und unverbindlich.',
});

export function buildCourseWishCanonical(baseUrl = 'https://kursnavi.ch') {
  return `${String(baseUrl).replace(/\/+$/, '')}${COURSE_WISH_PATH}`;
}

/** Statischer Text für das erste HTML (Prerender) – identisch mit der Seite. */
export function buildCourseWishStaticHtml() {
  const esc = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<main><h1>${esc(COURSE_WISH_SEO.heading)}</h1><p>${esc(COURSE_WISH_SEO.intro)}</p><p>${esc(WISH_SUBMIT_HINT)}</p></main>`;
}
