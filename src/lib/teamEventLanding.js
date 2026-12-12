/**
 * Teamevent-Landingpage /teamevents-kreativ.
 *
 * Eine Quelle für Seite (TeamEventLandingPage.jsx), Prerender
 * (scripts/prerender-static.mjs), Sitemap und Server (Concierge-Anfrage in
 * api/send-lead.js). Bewusst ohne React-Import, damit Node den Code direkt
 * laden kann.
 */

import { isTeamEventEligible } from './leadForm.js';
import { resolveSwissCanton } from './categoryLocation.js';
import { normalizeCategoryType } from './courseCategory.js';

export const TEAM_EVENT_LANDING_PATH = '/teamevents-kreativ';

export const TEAM_EVENT_LANDING_SEO = Object.freeze({
  title: 'Kreative Teamevents & Gruppen-Workshops in der Schweiz | KursNavi',
  heading: 'Kreative Teamevents & Gruppen-Workshops in der Schweiz',
  subheadline: 'Töpfern, Schmuck schmieden, Graffiti, Malen & Buchbinden in ausgewählten Schweizer Ateliers – unverbindlich anfragen, passende Offerten in der Regel innert 24–48 Stunden erhalten.',
  description: 'Kreative Teamevents und Gruppen-Workshops ab 5 Personen: Töpfern, Schmuck, Graffiti, Malen und Buchbinden in Schweizer Ateliers. Unverbindlich anfragen.',
});

/** lead_intent der zentralen Anfrage auf dieser Seite (ohne konkreten Kurs). */
export const LEAD_INTENT_TEAM_EVENT_CONCIERGE = 'team_event_concierge';

/** Kantonsfilter über der Kursliste. `slug` wie bei /courses/{thema}/{kanton}. */
export const TEAM_EVENT_CANTON_FILTERS = Object.freeze([
  { slug: '', label: 'Alle' },
  { slug: 'zuerich', label: 'Zürich' },
  { slug: 'basel-stadt', label: 'Basel-Stadt' },
  { slug: 'bern', label: 'Bern' },
  { slug: 'luzern', label: 'Luzern' },
  { slug: 'aargau', label: 'Aargau' },
  { slug: 'st-gallen', label: 'St. Gallen' },
  { slug: 'solothurn', label: 'Solothurn' },
]);

/** Auswahl "Kanton/Region" im Formular. */
export const TEAM_EVENT_REGION_OPTIONS = Object.freeze([
  ...TEAM_EVENT_CANTON_FILTERS.filter((option) => option.slug).map((option) => option.label),
  'Andere Region',
]);

/**
 * Auswahl "Ungefähre Gruppengrösse". `estimate` landet in
 * leads.group_size_estimate und ist bewusst die Untergrenze der Spanne —
 * ein erfundener Mittelwert wäre eine Angabe, die niemand gemacht hat.
 */
export const TEAM_EVENT_GROUP_SIZES = Object.freeze([
  { value: '5-10', label: '5–10 Personen', estimate: 5 },
  { value: '10-20', label: '10–20 Personen', estimate: 10 },
  { value: '20+', label: '20+ Personen', estimate: 20 },
]);

export const TEAM_EVENT_TOPIC_SUGGESTIONS = Object.freeze([
  'Töpfern', 'Schmuck schmieden', 'Graffiti', 'Malen', 'Buchbinden', 'Kochen',
]);

export const TEAM_EVENT_FIELD_LIMITS = Object.freeze({
  name: 160,
  topic: 120,
  preferredDate: 80,
  message: 2000,
});

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const TEAM_EVENT_FORM_MESSAGES = Object.freeze({
  name_missing: 'Bitte gib deinen Namen an.',
  email_missing: 'Bitte gib deine E-Mail-Adresse an, damit wir dir die Offerten schicken können.',
  email_invalid: 'Diese E-Mail-Adresse sieht unvollständig aus (Beispiel: name@firma.ch).',
  region_missing: 'Bitte wähle einen Kanton oder eine Region.',
  group_size_missing: 'Bitte wähle die ungefähre Gruppengrösse.',
});

export function getTeamEventGroupSize(value) {
  return TEAM_EVENT_GROUP_SIZES.find((option) => option.value === value) || null;
}

export function isTeamEventRegion(value) {
  return TEAM_EVENT_REGION_OPTIONS.includes(value);
}

/**
 * @returns {Record<string, {type: string, message: string}>} Fehler je Feld,
 *   in Formularreihenfolge; leer, wenn alles passt.
 */
export function validateTeamEventConciergeForm({ name, email, region, groupSize } = {}) {
  const errors = {};
  if (!String(name ?? '').trim()) {
    errors.name = { type: 'missing', message: TEAM_EVENT_FORM_MESSAGES.name_missing };
  }
  const trimmedEmail = String(email ?? '').trim();
  if (!trimmedEmail) {
    errors.email = { type: 'missing', message: TEAM_EVENT_FORM_MESSAGES.email_missing };
  } else if (!EMAIL_PATTERN.test(trimmedEmail)) {
    errors.email = { type: 'invalid', message: TEAM_EVENT_FORM_MESSAGES.email_invalid };
  }
  if (!isTeamEventRegion(region)) {
    errors.region = { type: 'missing', message: TEAM_EVENT_FORM_MESSAGES.region_missing };
  }
  if (!getTeamEventGroupSize(groupSize)) {
    errors.groupSize = { type: 'missing', message: TEAM_EVENT_FORM_MESSAGES.group_size_missing };
  }
  return errors;
}

// --- Welche Kurse zeigt die Seite? -----------------------------------------
//
// Dieselbe Regel wie das Teamevent-Häkchen im Kurs-Anfrageformular
// (isTeamEventEligible: Teamentwicklung sowie einmalige Workshops, keine
// Kinderkurse, keine Lehrgänge) — aber nur in den Bereichen Teamentwicklung,
// Kunst & Kreativität und Kochen. Nachhaltigkeit/DIY bleibt hier bewusst weg.

const LANDING_AREA_SLUGS = new Set([
  'teamentwicklung_zusammenarbeit',
  'kunst', 'kunst_kreativ', 'kunst_kreativitaet', 'kreativitaet',
  'kochen_backen', 'kochen_genuss',
]);
const LANDING_AREA_IDS = new Set(['34', '12']);

function normalizeAreaSlug(value) {
  if (value === undefined || value === null || value === '') return null;
  return String(value).trim().toLowerCase().replace(/-/g, '_');
}

function isInLandingArea(course) {
  const own = { category_area: course.category_area, area_id: null, category_type: course.category_type };
  const assigned = Array.isArray(course.all_categories) ? course.all_categories.filter(Boolean) : [];
  return [own, ...assigned].some((category) => {
    if (normalizeCategoryType(category.category_type) === 'kinder') return false;
    const area = normalizeAreaSlug(category.category_area);
    const areaId = category.area_id === undefined || category.area_id === null ? null : String(category.area_id);
    // Neuere Kurse speichern in category_area die numerische Taxonomie-ID.
    return LANDING_AREA_SLUGS.has(area) || LANDING_AREA_IDS.has(areaId) || LANDING_AREA_IDS.has(area);
  });
}

export function isTeamEventLandingCourse(course) {
  if (!course || (course.status && course.status !== 'published')) return false;
  return isTeamEventEligible(course) && isInLandingArea(course);
}

/**
 * Öffentliche Teamevent-Kurse, optional auf einen Kanton eingeschränkt.
 * Priorisierte Kurse zuerst, sonst alphabetisch — stabil zwischen Prerender
 * und hydratisierter Seite.
 */
export function filterTeamEventCourses(courses, cantonSlug = '') {
  const canton = cantonSlug ? resolveSwissCanton(cantonSlug) : null;
  const unique = new Map();
  for (const course of Array.isArray(courses) ? courses : []) {
    if (!isTeamEventLandingCourse(course)) continue;
    if (canton && resolveSwissCanton(course.canton)?.slug !== canton.slug) continue;
    const identity = course.id ?? course.title;
    if (!unique.has(identity)) unique.set(identity, course);
  }
  return [...unique.values()].sort((left, right) =>
    Number(Boolean(right.is_prio)) - Number(Boolean(left.is_prio))
    || String(left.title || '').localeCompare(String(right.title || ''), 'de')
  );
}

// --- Erstes HTML (Prerender) -----------------------------------------------

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Sichtbarer Inhalt für das erste HTML der Seite: H1, Einleitung und Links
 * auf die passenden Kurse. React ersetzt den Inhalt beim Start (createRoot),
 * Suchmaschinen sehen ihn ohne JavaScript.
 *
 * @param {Array<{path: string, title: string, canton?: string, provider?: string}>} courseLinks
 * @returns {string}
 */
export function buildTeamEventLandingStaticHtml(courseLinks = []) {
  const items = courseLinks.slice(0, 24).map((link) => {
    const meta = [link.provider, link.canton].filter(Boolean).map(escapeHtml).join(' · ');
    return `<li><a class="text-primary font-semibold hover:underline" href="${escapeHtml(link.path)}">${escapeHtml(link.title)}</a>${meta ? ` <span class="text-gray-500 text-sm">${meta}</span>` : ''}</li>`;
  }).join('');

  return `<main class="min-h-screen bg-beige"><section class="bg-dark text-white"><div class="max-w-6xl mx-auto px-4 py-12 md:py-16">`
    + `<h1 class="text-3xl md:text-5xl font-heading font-bold leading-tight">${escapeHtml(TEAM_EVENT_LANDING_SEO.heading)}</h1>`
    + `<p class="mt-4 text-lg text-gray-200 max-w-3xl">${escapeHtml(TEAM_EVENT_LANDING_SEO.subheadline)}</p>`
    + `</div></section>`
    + (items
      ? `<section class="max-w-6xl mx-auto px-4 py-10"><h2 class="text-2xl font-heading font-bold text-dark mb-4">Teamevents &amp; Gruppen-Workshops</h2><ul class="space-y-2">${items}</ul></section>`
      : '')
    + `</main>`;
}
