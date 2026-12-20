import React, { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { BOX_COURSE_PUBLIC_COLUMNS, BOX_STATUS_LABELS, formatChf } from '../lib/kursInABox';

/**
 * Kurs-in-a-Box: eigene Kurse im Dashboard (unter der Einstiegskarte).
 * Zeigt nichts, solange es keine Kurse gibt (oder die Tabellen fehlen).
 */
export default function BoxCoursesList({ userId }) {
  const [courses, setCourses] = useState([]);

  useEffect(() => {
    let active = true;
    if (!userId) return undefined;
    (async () => {
      const { data: tutor, error } = await supabase
        .from('tutor_profiles')
        .select('id')
        .eq('user_id', userId)
        .maybeSingle();
      if (error || !tutor || !active) return;
      const { data } = await supabase
        .from('box_courses')
        .select(BOX_COURSE_PUBLIC_COLUMNS)
        .eq('tutor_id', tutor.id)
        .order('start_at', { ascending: true });
      if (active) setCourses(data || []);
    })();
    return () => { active = false; };
  }, [userId]);

  if (courses.length === 0) return null;

  return (
    <div data-testid="dashboard-box-courses" className="-mt-4 mb-8 rounded-2xl border border-gray-100 bg-white p-5">
      <p className="text-sm font-bold text-gray-700">Deine Kurs-in-a-Box-Kurse</p>
      <ul className="mt-2 divide-y divide-gray-100 text-sm">
        {courses.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
            <span className="font-medium text-dark">{c.title}</span>
            <span className="text-gray-500">
              {c.start_at ? new Date(c.start_at).toLocaleDateString('de-CH') : ''}
              {c.display_price_chf != null ? ` · ${formatChf(c.display_price_chf)}` : ''}
              {' · '}
              <span className={c.status === 'gathering' ? 'font-semibold text-orange-700' : ''}>{BOX_STATUS_LABELS[c.status] || c.status}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
