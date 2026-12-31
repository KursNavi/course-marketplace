/**
 * Kurs-in-a-Box: Anzahl eigener Live-Kurse für die Kachel «Live-Kurse» auf der
 * Dashboard-Übersicht. Lädt nur Status-Spalten (keine Buchungen).
 */
import { useEffect, useState } from 'react';
import { supabase } from './supabase';

// Wie im Dashboard: abgesagte und durchgeführte Kurse gelten als Archiv.
const ACTIVE_STATUSES = new Set(['draft', 'gathering', 'confirmed']);

/** «1 aktiver Kurs», «3 aktive Kurse» */
export function formatActiveBoxCourses(n) {
  return n === 1 ? '1 aktiver Kurs' : `${n} aktive Kurse`;
}

/**
 * @returns {{ loaded: boolean, total: number, active: number }}
 *   total = alle eigenen Kurse (inkl. Archiv), active = noch nicht vorbei/abgesagt.
 */
export function useMyBoxCourseCount(userId, enabled = true) {
  const [state, setState] = useState({ loaded: false, total: 0, active: 0 });
  const off = !enabled || !userId;

  useEffect(() => {
    let active = true;
    if (off) return undefined;
    (async () => {
      const done = (total, activeCount) => { if (active) setState({ loaded: true, total, active: activeCount }); };
      const { data: tutor, error } = await supabase
        .from('tutor_profiles')
        .select('id')
        .eq('user_id', userId)
        .maybeSingle();
      if (error || !tutor) return done(0, 0);
      const { data: rows, error: coursesError } = await supabase
        .from('box_courses')
        .select('id, status')
        .eq('tutor_id', tutor.id);
      if (coursesError) return done(0, 0);
      const list = rows || [];
      return done(list.length, list.filter((c) => ACTIVE_STATUSES.has(c.status)).length);
    })();
    return () => { active = false; };
  }, [userId, off]);

  return off ? { loaded: true, total: 0, active: 0 } : state;
}
