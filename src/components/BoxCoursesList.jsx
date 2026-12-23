import React, { useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, ExternalLink, Share2, Users } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { BOX_COURSE_PUBLIC_COLUMNS, BOX_STATUS_LABELS, formatChf } from '../lib/kursInABox';
import { buildBoxCoursePath } from '../lib/boxCoursePublic';
import BoxShareKit from './BoxShareKit';
import BoxCourseParticipants from './BoxCourseParticipants';
import BoxPayoutConnect from './BoxPayoutConnect';

const SHAREABLE = new Set(['gathering', 'confirmed']);
const PUBLIC = new Set(['gathering', 'confirmed', 'completed']);
const WITH_PARTICIPANTS = new Set(['gathering', 'confirmed', 'completed', 'cancelled']);

/**
 * Kurs-in-a-Box: eigene Kurse im Dashboard (unter der Einstiegskarte), mit
 * Direktlink zur öffentlichen Kursseite, Werbe-Paket, Live-Teilnehmerliste
 * (inkl. 1-Klick-Absage) und dem Stripe-Auszahlungskonto.
 * Zeigt nichts, solange es keine Kurse gibt (oder die Tabellen fehlen).
 */
export default function BoxCoursesList({ userId, fetchImpl, onNavigate }) {
  const [tutor, setTutor] = useState(null);
  const [courses, setCourses] = useState([]);
  const [openId, setOpenId] = useState(null);
  const [participantsId, setParticipantsId] = useState(null);

  useEffect(() => {
    let active = true;
    if (!userId) return undefined;
    (async () => {
      const { data: tutorRow, error } = await supabase
        .from('tutor_profiles')
        .select('id, stripe_connect_account_id, stripe_onboarding_complete')
        .eq('user_id', userId)
        .maybeSingle();
      if (error || !tutorRow || !active) return;
      const { data } = await supabase
        .from('box_courses')
        .select(BOX_COURSE_PUBLIC_COLUMNS)
        .eq('tutor_id', tutorRow.id)
        .order('start_at', { ascending: true });
      if (!active) return;
      setTutor(tutorRow);
      setCourses(data || []);
    })();
    return () => { active = false; };
  }, [userId]);

  const markCancelled = (courseId) => {
    setCourses((prev) => prev.map((c) => (c.id === courseId ? { ...c, status: 'cancelled' } : c)));
  };

  if (courses.length === 0) return null;
  const hasPublished = courses.some((c) => c.status !== 'draft');

  return (
    <div data-testid="dashboard-box-courses" className="-mt-4 mb-8 rounded-2xl border border-gray-100 bg-white p-5">
      <p className="text-sm font-bold text-gray-700">Deine Kurs-in-a-Box-Kurse</p>
      {hasPublished && tutor && <BoxPayoutConnect tutor={tutor} fetchImpl={fetchImpl} onNavigate={onNavigate} />}
      <ul className="mt-2 divide-y divide-gray-100 text-sm">
        {courses.map((c) => (
          <li key={c.id} className="py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-dark">{c.title}</span>
              <span className="text-gray-500">
                {c.start_at ? new Date(c.start_at).toLocaleDateString('de-CH') : ''}
                {c.display_price_chf != null ? ` · ${formatChf(c.display_price_chf)}` : ''}
                {' · '}
                <span className={c.status === 'gathering' ? 'font-semibold text-orange-700' : (c.status === 'cancelled' ? 'font-semibold text-red-700' : '')} data-testid={`box-course-status-${c.slug}`}>{BOX_STATUS_LABELS[c.status] || c.status}</span>
              </span>
            </div>
            {(PUBLIC.has(c.status) || WITH_PARTICIPANTS.has(c.status)) && (
              <div className="mt-2 flex flex-wrap gap-2">
                {PUBLIC.has(c.status) && (
                  <a
                    href={buildBoxCoursePath(c.slug)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-full border border-gray-200 px-3 py-1 text-xs font-semibold text-gray-700 hover:border-primary hover:text-primary"
                    data-testid={`box-course-link-${c.slug}`}
                  >
                    Kursseite <span className="font-mono font-normal">/k/{c.slug}</span> <ExternalLink className="h-3 w-3" />
                  </a>
                )}
                {WITH_PARTICIPANTS.has(c.status) && (
                  <button
                    type="button"
                    onClick={() => setParticipantsId(participantsId === c.id ? null : c.id)}
                    aria-expanded={participantsId === c.id}
                    className="inline-flex items-center gap-1 rounded-full border border-gray-200 px-3 py-1 text-xs font-semibold text-gray-700 hover:border-primary hover:text-primary"
                    data-testid={`box-participants-toggle-${c.slug}`}
                  >
                    <Users className="h-3 w-3" /> Teilnehmende {participantsId === c.id ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                  </button>
                )}
                {SHAREABLE.has(c.status) && (
                  <button
                    type="button"
                    onClick={() => setOpenId(openId === c.id ? null : c.id)}
                    aria-expanded={openId === c.id}
                    className="inline-flex items-center gap-1 rounded-full bg-primaryLight px-3 py-1 text-xs font-semibold text-orange-800 hover:bg-orange-100"
                    data-testid={`box-share-toggle-${c.slug}`}
                  >
                    <Share2 className="h-3 w-3" /> Werbe-Paket {openId === c.id ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                  </button>
                )}
              </div>
            )}
            {participantsId === c.id && (
              <div className="mt-3"><BoxCourseParticipants course={c} fetchImpl={fetchImpl} onCancelled={markCancelled} /></div>
            )}
            {openId === c.id && <div className="mt-3"><BoxShareKit course={c} /></div>}
          </li>
        ))}
      </ul>
    </div>
  );
}
