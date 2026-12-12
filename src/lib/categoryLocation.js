import { buildSyntheticCategories, getPrimaryCategorySlug } from './courseCategory.js';
import { getCanonicalCourseTopicSlug, slugify } from './courseUrl.js';
import { formatPriceCHF } from './formatPrice.js';

export const MIN_INDEXABLE_CATEGORY_LOCATION_COURSES = 2;

const SWISS_CANTONS = [
  'Aargau', 'Appenzell AI', 'Appenzell AR', 'Basel-Landschaft', 'Basel-Stadt',
  'Bern', 'Fribourg', 'Genève', 'Glarus', 'Graubünden', 'Jura', 'Luzern',
  'Neuchâtel', 'Nidwalden', 'Obwalden', 'Schaffhausen', 'Schwyz', 'Solothurn',
  'St. Gallen', 'Thurgau', 'Ticino', 'Uri', 'Valais', 'Vaud', 'Zug', 'Zürich',
];

const CANTON_CODES = {
  AG: 'Aargau', AI: 'Appenzell AI', AR: 'Appenzell AR', BL: 'Basel-Landschaft',
  BS: 'Basel-Stadt', BE: 'Bern', FR: 'Fribourg', GE: 'Genève', GL: 'Glarus',
  GR: 'Graubünden', JU: 'Jura', LU: 'Luzern', NE: 'Neuchâtel', NW: 'Nidwalden',
  OW: 'Obwalden', SH: 'Schaffhausen', SZ: 'Schwyz', SO: 'Solothurn',
  SG: 'St. Gallen', TG: 'Thurgau', TI: 'Ticino', UR: 'Uri', VS: 'Valais',
  VD: 'Vaud', ZG: 'Zug', ZH: 'Zürich',
};

function categoryCode(name) {
  return Object.entries(CANTON_CODES).find(([, canton]) => canton === name)?.[0] || '';
}

const CANTON_CODE_FOR_NAME = Object.fromEntries(
  SWISS_CANTONS.map((name) => [name, categoryCode(name)])
);

const CANTON_BY_SLUG = new Map(
  SWISS_CANTONS.flatMap((name) => [
    [slugify(name), name],
    [slugify(CANTON_CODE_FOR_NAME[name]), name],
  ])
);

function isSemanticSlug(value) {
  if (value === null || value === undefined) return false;
  const text = String(value).trim();
  return Boolean(text) && !/^\d+$/.test(text);
}

function topicEntryFromCategory(category) {
  const areaSlug = category?.category_area;
  const areaLabel = category?.category_area_label;
  const source = isSemanticSlug(areaSlug) ? areaSlug : areaLabel;
  if (isSemanticSlug(source)) {
    const slug = slugify(source);
    if (slug && !/^\d+$/.test(slug)) {
      return { slug, label: areaLabel || String(source).replace(/[_-]+/g, ' ').trim() };
    }
  }

  // Legacy/synthetic categories can have no area value. Keep their canonical
  // semantic topic as a fallback, matching the course detail URL builder.
  return null;
}

export function getCourseTopicEntries(course) {
  const bySlug = new Map();
  for (const category of buildSyntheticCategories(course)) {
    const entry = topicEntryFromCategory(category);
    if (entry && !bySlug.has(entry.slug)) bySlug.set(entry.slug, entry);
  }

  if (bySlug.size === 0) {
    const topic = getPrimaryCategorySlug(course);
    if (isSemanticSlug(topic)) {
      const slug = slugify(topic);
      if (slug && !/^\d+$/.test(slug)) {
        bySlug.set(slug, { slug, label: String(topic).replace(/[_-]+/g, ' ').trim() });
      }
    }
  }

  return [...bySlug.values()];
}

export function resolveSwissCanton(value) {
  if (value === null || value === undefined) return null;
  const slug = slugify(value);
  const label = CANTON_BY_SLUG.get(slug);
  return label ? { slug: slugify(label), label } : null;
}

export function filterCoursesForCategoryLocation(courses, topicSlug, locationSlug) {
  const topic = slugify(topicSlug);
  const canton = resolveSwissCanton(locationSlug);
  if (!topic || !canton) return [];

  const unique = new Map();
  for (const course of Array.isArray(courses) ? courses : []) {
    if (!course || (course.status && course.status !== 'published')) continue;
    if (resolveSwissCanton(course.canton)?.slug !== canton.slug) continue;
    if (!getCourseTopicEntries(course).some((entry) => entry.slug === topic)) continue;
    const identity = course.id ?? `${topic}:${canton.slug}:${course.title || ''}`;
    if (!unique.has(identity)) unique.set(identity, course);
  }
  return [...unique.values()];
}

/**
 * Eigene, lokale Texte für die stärksten Kreativ-Themen.
 *
 * Es entstehen KEINE neuen URLs: Zielseite bleibt /courses/{thema}/{kanton}
 * (bereits prerendert und in der Sitemap). Nur Title, H1, Einleitung und
 * Linktext werden lokal und suchnah formuliert. Die beiden Themen sind
 * getrennte Bereiche (Kunst & Kreativität = Privat & Hobby, Kreativität =
 * Kinder & Jugend) und bekommen deshalb bewusst unterschiedliche Begriffe —
 * sonst würden sich die beiden Seiten pro Kanton gegenseitig Konkurrenz machen.
 */
const TOPIC_LOCAL_COPY = {
  kunst: {
    heading: (location) => `Kreativ- & Kunst-Workshops in ${location}`,
    linkLabel: 'Kreativ- & Kunst-Workshops',
    intro: ({ location, totalCourses, providers }) =>
      `Malen, Zeichnen, Töpfern, Fotografie, Schmuck oder Handarbeit: Entdecke ${totalCourses} Kreativkurse und Workshops${providers > 1 ? ` von ${providers} Anbietern` : ''} in ${location}. Vergleiche Termine und Preise und frage unverbindlich beim passenden Anbieter an.`,
    description: ({ location, totalCourses }) =>
      `${totalCourses} Kreativ- und Kunst-Workshops in ${location}: Malen, Töpfern, Fotografie, Schmuck und mehr. Kurse vergleichen und unverbindlich anfragen auf KursNavi.`,
  },
  kreativitaet: {
    heading: (location) => `Kreativkurse für Kinder & Jugendliche in ${location}`,
    linkLabel: 'Kreativkurse für Kinder & Jugendliche',
    intro: ({ location, totalCourses, providers }) =>
      `Gestalten, Zeichnen und Werken für junge Kreative: ${totalCourses} Kreativkurse für Kinder und Jugendliche${providers > 1 ? ` von ${providers} Anbietern` : ''} in ${location}. Vergleiche Angebote und frage unverbindlich beim passenden Anbieter an.`,
    description: ({ location, totalCourses }) =>
      `${totalCourses} Kreativkurse für Kinder und Jugendliche in ${location}: Gestalten, Zeichnen, Werken. Angebote vergleichen und unverbindlich anfragen auf KursNavi.`,
  },
};

/** Lokale Texte eines Themas oder null (dann gelten die allgemeinen Texte). */
export function getCategoryLocationCopy(topicSlug) {
  return TOPIC_LOCAL_COPY[slugify(topicSlug)] || null;
}

/** H1 einer Thema/Kanton-Seite. */
export function buildCategoryLocationHeading({ topicSlug, topicLabel, locationLabel }) {
  const copy = getCategoryLocationCopy(topicSlug);
  return copy ? copy.heading(locationLabel) : `${topicLabel} in ${locationLabel}`;
}

/** Einleitungstext einer Thema/Kanton-Seite mit Treffern. */
export function buildCategoryLocationIntro({ topicSlug, topicLabel, locationLabel, stats }) {
  const totalCourses = Number(stats?.totalCourses) || 0;
  const providers = Number(stats?.providers) || 0;
  const copy = getCategoryLocationCopy(topicSlug);
  if (copy) return copy.intro({ location: locationLabel, totalCourses, providers });
  return `Entdecke ${totalCourses} ${topicLabel}-Kurse von ${providers || 'regionalen'} Anbietern in ${locationLabel}. Vergleiche Preise und Termine und frage unverbindlich beim passenden Anbieter an.`;
}

export function buildCategoryLocationSeo({ topicSlug, topicLabel, locationLabel, stats }) {
  const totalCourses = Number(stats?.totalCourses) || 0;
  const bookableCourses = Number(stats?.bookableCourses) || 0;
  const avgPrice = Number(stats?.avgPrice) || 0;
  const copy = getCategoryLocationCopy(topicSlug);

  if (copy && totalCourses > 0) {
    return {
      title: `${copy.heading(locationLabel)} – ${totalCourses} ${totalCourses === 1 ? 'Kurs' : 'Kurse'} | KursNavi`,
      description: copy.description({ location: locationLabel, totalCourses }).slice(0, 160),
    };
  }

  const title = `${topicLabel} in ${locationLabel} - ${totalCourses} Kurse vergleichen | KursNavi`;

  if (totalCourses === 0) {
    return {
      title,
      description: `Finde ${topicLabel}-Kurse in ${locationLabel}. Vergleiche Anbieter, Preise und Termine auf KursNavi.`,
    };
  }

  const bookingPhrase = bookableCourses >= totalCourses
    ? 'Buche passende Angebote direkt online.'
    : bookableCourses > 0
      ? 'Einige Angebote kannst du direkt online buchen, bei anderen fragst du unverbindlich an.'
      : 'Frage unverbindlich beim passenden Anbieter an.';
  const plural = totalCourses === 1 ? 'Kurs' : 'Kurse';
  const description = `${totalCourses} ${topicLabel}-${plural} in ${locationLabel} ab CHF ${formatPriceCHF(avgPrice)}. Vergleiche ${bookableCourses > 0 ? 'Anbieter und verfügbare Angebote' : 'Anbieter, Preise und Termine'} auf KursNavi. ${bookingPhrase}`;

  return { title, description: description.slice(0, 160) };
}

export function buildCategoryLocationRoutes(courses) {
  const groups = new Map();
  for (const course of Array.isArray(courses) ? courses : []) {
    if (!course || (course.status && course.status !== 'published')) continue;
    const canton = resolveSwissCanton(course.canton);
    if (!canton) continue;

    for (const topic of getCourseTopicEntries(course)) {
      const key = `${topic.slug}/${canton.slug}`;
      const group = groups.get(key) || {
        topicSlug: topic.slug,
        locationSlug: canton.slug,
        topicLabels: new Map(),
        courses: new Map(),
      };
      group.topicLabels.set(topic.label, (group.topicLabels.get(topic.label) || 0) + 1);
      const identity = course.id ?? `${topic.slug}/${canton.slug}/${course.title || ''}`;
      if (!group.courses.has(identity)) group.courses.set(identity, course);
      groups.set(key, group);
    }
  }

  const routes = [];
  for (const group of groups.values()) {
    const pageCourses = [...group.courses.values()];
    if (pageCourses.length < MIN_INDEXABLE_CATEGORY_LOCATION_COURSES) continue;

    const topicLabel = [...group.topicLabels.entries()]
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0], 'de'))[0]?.[0]
      || group.topicSlug.replace(/-/g, ' ');
    const bookableCourses = pageCourses.filter((course) =>
      course.booking_type === 'platform' || course.booking_type === 'platform_flex'
    ).length;
    const stats = {
      totalCourses: pageCourses.length,
      avgPrice: Math.round(
        pageCourses.reduce((sum, course) => sum + (Number(course.price) || 0), 0) / pageCourses.length
      ),
      bookableCourses,
    };
    const locationLabel = resolveSwissCanton(group.locationSlug).label;
    const seo = buildCategoryLocationSeo({
      topicSlug: group.topicSlug,
      topicLabel,
      locationLabel,
      stats,
    });

    routes.push({
      path: `/courses/${group.topicSlug}/${group.locationSlug}`,
      kind: 'category-location',
      topicSlug: group.topicSlug,
      topicLabel,
      locationSlug: group.locationSlug,
      locationLabel,
      totalCourses: stats.totalCourses,
      ...seo,
      ogTitle: buildCategoryLocationHeading({ topicSlug: group.topicSlug, topicLabel, locationLabel }),
      ogDescription: seo.description,
      ogType: 'website',
    });
  }

  return routes.sort((left, right) => left.path.localeCompare(right.path));
}

/**
 * Menge aller indexierbaren Thema/Kanton-Pfade — exakt dieselbe Regel wie
 * Sitemap und Prerender (buildCategoryLocationRoutes). Wer intern auf eine
 * Thema/Kanton-Seite verlinkt, prüft hier, damit Google keine noindex- oder
 * leeren Seiten über interne Links findet.
 *
 * @param {object[]} courses
 * @returns {Set<string>}
 */
export function getIndexableCategoryLocationPaths(courses) {
  return new Set(buildCategoryLocationRoutes(courses).map((route) => route.path));
}

/**
 * Pfad der Thema/Kanton-Seite, zu der ein Kurs gehört (Hauptthema + Kanton),
 * oder null, wenn der Kurs keinen Schweizer Kanton hat. Ob die Seite
 * indexierbar ist, entscheidet getIndexableCategoryLocationPaths().
 */
export function getCategoryLocationPathForCourse(course) {
  const canton = resolveSwissCanton(course?.canton);
  if (!canton) return null;
  // Bevorzugt dasselbe Thema wie die kanonische Kurs-URL.
  const canonicalTopic = getCanonicalCourseTopicSlug(course);
  const entries = getCourseTopicEntries(course);
  const topic = entries.find((entry) => entry.slug === canonicalTopic) || entries[0];
  return topic ? `/courses/${topic.slug}/${canton.slug}` : null;
}

/**
 * Interne Links auf alle indexierbaren Kantonsseiten eines Themas, nach
 * Kursanzahl sortiert (für Startseite, Bereichsseite und Geschwister-Links).
 *
 * @param {object[]} courses
 * @param {string} topicSlug
 * @returns {Array<{path: string, locationLabel: string, totalCourses: number, label: string}>}
 */
export function buildCategoryLocationLinks(courses, topicSlug) {
  const topic = slugify(topicSlug);
  const copy = getCategoryLocationCopy(topic);
  return buildCategoryLocationRoutes(courses)
    .filter((route) => route.topicSlug === topic)
    .sort((left, right) => right.totalCourses - left.totalCourses || left.locationLabel.localeCompare(right.locationLabel, 'de'))
    .map((route) => ({
      path: route.path,
      locationLabel: route.locationLabel,
      totalCourses: route.totalCourses,
      label: copy ? `${copy.linkLabel} in ${route.locationLabel}` : `${route.topicLabel} in ${route.locationLabel}`,
    }));
}
