/**
 * Daten für das erste HTML von /feriencamps und /feriencamps/{kanton} sowie
 * für die Sitemap.
 *
 * Kurs-Prerender und Sitemap laden bewusst nur die Felder für URLs und SEO.
 * Für die Camp-Erkennung braucht es zusätzlich Kinder-Kursart, Mindestalter
 * und Beschreibung. Die kommen hier aus einer eigenen, kleinen Abfrage — und
 * zwar fehlertolerant: Scheitert sie, liefert die Funktion `null` («unbekannt»)
 * statt den kritischen Kurs-Prerender oder die Sitemap abzubrechen.
 */

import { buildCanonicalCoursePath } from '../../src/lib/courseUrl.js';
import {
  CAMP_CANTONS,
  countCampsByCanton,
  filterCampCourses,
  isKidsCourse,
  MIN_INDEXABLE_CAMP_CANTON_COURSES,
  resolveCampCanton,
} from '../../src/lib/feriencamps.js';

const ID_CHUNK_SIZE = 200;
const EXTRA_COLUMNS = 'id, description, kinder_kursart, min_age, target_age_groups, instructor_name';

/**
 * Reichert öffentliche Kurse um die Camp-Felder an und gibt nur die
 * Feriencamps zurück.
 *
 * @param {object} params
 * @param {object} params.supabase   öffentlicher Client (anon) bzw. Sitemap-Client
 * @param {object[]} params.courses  öffentliche Kurse (mit id, title, canton, Kategorien)
 * @param {object} [params.logger=console]
 * @returns {Promise<object[]|null>}  null, wenn die Zusatzfelder nicht ladbar waren
 */
export async function loadCampCourses({ supabase, courses = [], logger = console }) {
  if (!supabase) return null;
  // Nur Kinderkurse anreichern (Kurstyp bzw. Kategorie) — das Kursformular
  // speichert eine Kinder-Kursart ohnehin nur bei Kinderkursen.
  const kidsCourses = courses.filter(isKidsCourse);
  const ids = kidsCourses.map((course) => course.id).filter((id) => id !== null && id !== undefined);
  if (ids.length === 0) return [];

  const extraById = new Map();
  try {
    for (let offset = 0; offset < ids.length; offset += ID_CHUNK_SIZE) {
      const { data, error } = await supabase
        .from('courses')
        .select(EXTRA_COLUMNS)
        .in('id', ids.slice(offset, offset + ID_CHUNK_SIZE));
      if (error) throw error;
      for (const row of data || []) extraById.set(row.id, row);
    }
  } catch (error) {
    logger?.warn?.(
      `  ! Feriencamps: Camp-Felder nicht ladbar (${error?.message || 'unbekannter Fehler'}) — ` +
        'erstes HTML ohne Camp-Liste, Kantonsseiten noindex.'
    );
    return null;
  }

  const enriched = kidsCourses.map((course) => ({ ...course, ...(extraById.get(course.id) || {}) }));
  return filterCampCourses(enriched);
}

export function toCampCourseLink(course) {
  return {
    path: buildCanonicalCoursePath(course),
    title: course.title,
    canton: resolveCampCanton(course.canton)?.label || course.canton || null,
    provider: course.instructor_name || null,
  };
}

/**
 * Alle Feriencamp-Routen für den Prerender: Hauptseite plus jede Kantonsseite.
 * Jede Kantonsseite bekommt eine Datei (sonst wäre sie über vercel.json ein
 * 404), indexierbar aber nur mit mindestens MIN_INDEXABLE_CAMP_CANTON_COURSES
 * Camps. Ist der Bestand unbekannt (campCourses = null), bleiben die
 * Kantonsseiten vorsichtshalber noindex — die Seite setzt den Wert nach dem
 * Laden ohnehin selbst.
 *
 * @param {object[]|null} campCourses
 */
export function buildFeriencampRouteData(campCourses) {
  const known = Array.isArray(campCourses);
  const counts = known ? countCampsByCanton(campCourses) : new Map();
  const indexable = CAMP_CANTONS.filter((canton) => (counts.get(canton.slug) || 0) >= MIN_INDEXABLE_CAMP_CANTON_COURSES);
  return {
    known,
    indexableCantons: indexable,
    main: { courseLinks: known ? campCourses.map(toCampCourseLink) : [] },
    cantons: CAMP_CANTONS.map((canton) => {
      const count = counts.get(canton.slug) || 0;
      return {
        canton,
        count,
        indexable: count >= MIN_INDEXABLE_CAMP_CANTON_COURSES,
        courseLinks: known ? filterCampCourses(campCourses, { cantonSlug: canton.slug }).map(toCampCourseLink) : [],
      };
    }),
  };
}
