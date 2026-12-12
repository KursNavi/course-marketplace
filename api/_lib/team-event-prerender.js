/**
 * Kurslinks für das erste HTML von /teamevents-kreativ.
 *
 * Der Kurs-Prerender lädt bewusst nur die Felder für URLs und SEO. Für die
 * Teamevent-Auswahl braucht es zusätzlich die Kursart (privat_kursart u. a.).
 * Die kommen hier aus einer eigenen, kleinen Abfrage — und zwar fehlertolerant:
 * Scheitert sie, entsteht die Seite ohne Kursliste im ersten HTML (die Seite
 * lädt die Kurse nach dem Start ohnehin selbst). Der kritische Kurs-Prerender
 * bleibt unverändert.
 */

import { buildCanonicalCoursePath } from '../../src/lib/courseUrl.js';
import { filterTeamEventCourses } from '../../src/lib/teamEventLanding.js';

const ID_CHUNK_SIZE = 200;
const EXTRA_COLUMNS = 'id, privat_kursart, kinder_kursart, beruf_saeulen';

/**
 * @param {object} params
 * @param {object} params.supabase   öffentlicher Client (anon)
 * @param {object[]} params.courses  öffentliche Kurse aus fetchPublicCourses()
 * @param {object} [params.logger=console]
 * @returns {Promise<Array<{path: string, title: string, canton: string|null, provider: string|null}>>}
 */
export async function loadTeamEventLandingCourseLinks({ supabase, courses = [], logger = console }) {
  if (!supabase || courses.length === 0) return [];

  const extraById = new Map();
  try {
    const ids = courses.map((course) => course.id).filter((id) => id !== null && id !== undefined);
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
      `  ! Teamevent-Landingpage: Kursarten nicht ladbar (${error?.message || 'unbekannter Fehler'}) — ` +
        'erstes HTML ohne Kursliste.'
    );
    return [];
  }

  const enriched = courses.map((course) => ({ ...course, ...(extraById.get(course.id) || {}) }));
  return filterTeamEventCourses(enriched).map((course) => ({
    path: buildCanonicalCoursePath(course),
    title: course.title,
    canton: course.canton || null,
    provider: course.instructor_name || null,
  }));
}
