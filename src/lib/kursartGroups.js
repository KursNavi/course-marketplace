/**
 * Vereinfachte Kursart-Auswahl (Kursformular + Suchfilter).
 *
 * Die Datenbank kennt weiterhin die feinen Werte (privat_kursart,
 * kinder_kursart, beruf_saeulen — mit CHECK-Constraints, siehe
 * supabase/migrations/20260503_add_privat_kinder_kursart.sql). Hier werden sie
 * nur für die Anzeige zu wenigen, klaren Gruppen zusammengefasst:
 *
 *  - `key` ist der Wert, den ein NEU gewählter Kurs speichert. Er ist bewusst
 *    ein bestehender DB-Wert — es gibt keine Migration und keine neuen Werte.
 *  - `values` sind alle DB-Werte, die zur Gruppe gehören. Suchfilter fragen sie
 *    per ODER ab; ein bestehender Kurs mit z. B. `retreat_intensiv` zeigt im
 *    Formular "Mehrtägig / Wochenkurs" als aktiv und behält beim Speichern
 *    seinen ursprünglichen Wert, solange niemand die Gruppe umstellt.
 *  - `aliases` sind zusätzliche Kurzformen für alte oder geteilte URLs
 *    (z. B. ?kursart=retreat), damit sie nicht ins Leere laufen.
 */

export const PRIVAT_KURSART_GROUPS = Object.freeze([
  Object.freeze({
    key: 'workshop_event',
    label: 'Eintages-Workshop / Einzeltermin',
    shortLabel: 'Workshop / Einzeltermin',
    values: Object.freeze(['workshop_event']),
    aliases: Object.freeze(['workshop', 'event', 'einzeltermin']),
  }),
  Object.freeze({
    key: 'wochenkurs',
    label: 'Mehrtägig / Wochenkurs',
    shortLabel: 'Mehrtägig / Wochenkurs',
    values: Object.freeze(['wochenkurs', 'einfuehrungskurs', 'retreat_intensiv']),
    aliases: Object.freeze(['einfuehrung', 'retreat', 'intensiv', 'mehrtaegig']),
  }),
]);

export const KINDER_KURSART_GROUPS = Object.freeze([
  Object.freeze({
    key: 'events_workshops',
    label: 'Einzeltermin / Workshop / Event',
    shortLabel: 'Einzeltermin / Event',
    values: Object.freeze(['events_workshops', 'kindergeburtstag']),
    aliases: Object.freeze(['event', 'events', 'workshop', 'geburtstag']),
  }),
  Object.freeze({
    key: 'freizeitkurs',
    label: 'Mehrtägig / Laufender Kurs',
    shortLabel: 'Laufender Kurs',
    values: Object.freeze(['freizeitkurs']),
    aliases: Object.freeze(['laufend', 'mehrtaegig']),
  }),
  Object.freeze({
    key: 'feriencamp',
    label: 'Feriencamp / Ferienkurs',
    shortLabel: 'Feriencamp / Ferienkurs',
    values: Object.freeze(['feriencamp', 'ferienkurs']),
    aliases: Object.freeze(['ferien']),
  }),
]);

/** Beruf & Karriere: Mehrfachauswahl (beruf_saeulen ist ein Array). */
export const BERUF_KURSART_GROUPS = Object.freeze([
  Object.freeze({
    key: 'workshop',
    label: 'Workshop / Eintägig',
    shortLabel: 'Workshop / Eintägig',
    values: Object.freeze(['workshop']),
    aliases: Object.freeze(['eintaegig', 'seminar']),
  }),
  Object.freeze({
    key: 'fachkurs',
    label: 'Mehrtägig / Fachkurs',
    shortLabel: 'Mehrtägig / Fachkurs',
    values: Object.freeze(['fachkurs']),
    aliases: Object.freeze(['mehrtaegig']),
  }),
  Object.freeze({
    key: 'zertifikatslehrgang',
    label: 'Zertifikat / Ausbildung',
    shortLabel: 'Zertifikat / Ausbildung',
    values: Object.freeze(['zertifikatslehrgang', 'ausbildung']),
    aliases: Object.freeze(['zertifikat', 'diplom', 'lehrgang']),
  }),
]);

const LEGACY_SEGMENT = {
  privat_hobby: 'privat',
  kinder_jugend: 'kinder',
  beruflich: 'professionell',
};

export function normalizeKursartSegment(segment) {
  const value = String(segment || '').trim().toLowerCase();
  return LEGACY_SEGMENT[value] || value;
}

export function getKursartGroups(segment) {
  const normalized = normalizeKursartSegment(segment);
  if (normalized === 'privat') return PRIVAT_KURSART_GROUPS;
  if (normalized === 'kinder') return KINDER_KURSART_GROUPS;
  if (normalized === 'professionell') return BERUF_KURSART_GROUPS;
  return [];
}

function normalizeValue(value) {
  return String(value ?? '').trim().toLowerCase();
}

/**
 * Gruppe zu einem DB-Wert, Gruppenschlüssel oder Alias. Ohne `segment` wird in
 * allen Segmenten gesucht — DB-Werte und Gruppenschlüssel haben Vorrang vor
 * Aliasen, damit z. B. `workshop` in Beruf & Karriere nicht als Privat-Alias
 * endet.
 */
export function findKursartGroup(value, segment = null) {
  const needle = normalizeValue(value);
  if (!needle) return null;
  const groupSets = segment
    ? [getKursartGroups(segment)]
    : [PRIVAT_KURSART_GROUPS, KINDER_KURSART_GROUPS, BERUF_KURSART_GROUPS];
  for (const groups of groupSets) {
    const direct = groups.find((group) => group.key === needle || group.values.includes(needle));
    if (direct) return direct;
  }
  for (const groups of groupSets) {
    const alias = groups.find((group) => group.aliases.includes(needle));
    if (alias) return alias;
  }
  return null;
}

/**
 * Alle DB-Werte, nach denen ein Filterwert sucht (ODER-Logik). Ein unbekannter
 * Wert sucht weiterhin nur nach sich selbst — nichts geht verloren, nichts
 * wirft einen Fehler.
 */
export function getKursartFilterValues(value, segment = null) {
  const needle = normalizeValue(value);
  if (!needle) return [];
  const group = findKursartGroup(needle, segment);
  return group ? [...group.values] : [needle];
}

/** Passt ein einzelner DB-Wert (privat_kursart / kinder_kursart) zum Filter? */
export function kursartMatchesFilter(courseValue, filterValue, segment = null) {
  if (!filterValue) return true;
  const values = getKursartFilterValues(filterValue, segment);
  return values.includes(normalizeValue(courseValue));
}

/** Passt ein beruf_saeulen-Array zum Filter (ODER über die Gruppenwerte)? */
export function saeulenMatchFilter(courseSaeulen, filterValue) {
  if (!filterValue) return true;
  if (!Array.isArray(courseSaeulen)) return false;
  const values = getKursartFilterValues(filterValue, 'professionell');
  return courseSaeulen.some((saeule) => values.includes(normalizeValue(saeule)));
}

/** Ist eine Gruppe für den aktuell gespeicherten Einzelwert aktiv? */
export function isKursartGroupActive(group, currentValue) {
  if (!group || !currentValue) return false;
  return group.values.includes(normalizeValue(currentValue));
}

/**
 * Einzelauswahl (Privat, Kinder): Klick auf eine Gruppe. Gehört der aktuelle
 * Wert schon zur Gruppe, bleibt er unverändert (kein stilles Überschreiben von
 * z. B. `retreat_intensiv`). Sonst wird der Gruppenschlüssel gespeichert.
 */
export function selectKursartGroup(group, currentValue) {
  if (!group) return currentValue || '';
  return isKursartGroupActive(group, currentValue) ? currentValue : group.key;
}

/**
 * Mehrfachauswahl (Beruf): Gruppe an/aus. An fügt den Gruppenschlüssel hinzu,
 * aus entfernt alle Werte der Gruppe. Andere Gruppen bleiben unangetastet.
 */
export function toggleSaeulenGroup(group, currentSaeulen) {
  const current = Array.isArray(currentSaeulen) ? currentSaeulen : [];
  if (!group) return current;
  const active = current.some((saeule) => group.values.includes(normalizeValue(saeule)));
  if (active) return current.filter((saeule) => !group.values.includes(normalizeValue(saeule)));
  return [...current, group.key];
}

/** Anzeige-Label für einen (auch alten) Filterwert, z. B. im Filter-Chip. */
export function getKursartFilterLabel(value, segment = null) {
  const group = findKursartGroup(value, segment);
  return group ? group.shortLabel : String(value || '');
}
