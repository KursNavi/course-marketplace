/**
 * Themen-Übersichtsseiten /courses/{thema} mit eigenem, selbstreferenzierendem
 * Canonical.
 *
 * Bisher zeigte /courses/kunst die ungefilterte Kurssuche und verwies per
 * Canonical auf /search — Google indexierte damit nicht die stärksten
 * Themen-Seiten selbst. Jetzt:
 *   - Prerender schreibt /courses/{thema} mit Self-Canonical, Title und
 *     Description aus dieser Datei.
 *   - Die App öffnet dort die Suche mit genau dem passenden Bereich
 *     vorausgewählt und behält die Adresse, solange kein weiterer Filter
 *     gesetzt ist.
 *   - Jede Suche, deren Filter genau diesem Bereich entspricht (auch
 *     /search?type=…&area=…), nennt /courses/{thema} als Canonical.
 *
 * Bewusst ohne React-Import (Prerender und Sitemap laden die Datei in Node).
 */

export const TOPIC_HUB_PAGES = Object.freeze({
  kunst: Object.freeze({
    slug: 'kunst',
    path: '/courses/kunst',
    searchType: 'privat_hobby',
    searchArea: 'kunst_kreativ',
    title: 'Kreativ- & Kunstkurse in der Schweiz | KursNavi',
    description: 'Malen, Zeichnen, Töpfern, Fotografie, Schmuck und Handarbeit: Kreativ- und Kunst-Workshops in der ganzen Schweiz vergleichen und unverbindlich anfragen.',
  }),
  kreativitaet: Object.freeze({
    slug: 'kreativitaet',
    path: '/courses/kreativitaet',
    searchType: 'kinder_jugend',
    searchArea: 'kreativitaet',
    title: 'Kreativkurse für Kinder & Jugendliche in der Schweiz | KursNavi',
    description: 'Gestalten, Zeichnen und Werken für junge Kreative: Kreativkurse für Kinder und Jugendliche in der ganzen Schweiz vergleichen und unverbindlich anfragen.',
  }),
});

/** Konfiguration zur Adresse /courses/{thema} oder null. */
export function getTopicHubPageByPath(pathname) {
  const path = String(pathname || '').replace(/\/+$/, '');
  return Object.values(TOPIC_HUB_PAGES).find((page) => page.path === path) || null;
}

function isEmpty(value) {
  if (Array.isArray(value)) return value.length === 0;
  return value === undefined || value === null || value === '' || value === false || value === 'All';
}

/**
 * Entspricht der Suchzustand genau einer Themen-Übersichtsseite (Bereich
 * gesetzt, sonst kein einziger Filter)? Dann ist deren Adresse das Canonical.
 *
 * @param {object} state - searchType, searchArea und alle übrigen Filter
 * @returns {object|null}
 */
export function getTopicHubPageForSearchState({ searchType, searchArea, ...otherFilters } = {}) {
  if (!searchType || !searchArea) return null;
  if (!Object.values(otherFilters).every(isEmpty)) return null;
  return Object.values(TOPIC_HUB_PAGES).find((page) =>
    page.searchType === searchType && page.searchArea === searchArea
  ) || null;
}
