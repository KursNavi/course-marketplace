import React, { useEffect, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp, ExternalLink, Loader, Pencil, Share2, Trash2, Users, XCircle } from 'lucide-react';
import { supabase } from '../lib/supabase';
import {
  BOX_COURSE_PUBLIC_COLUMNS,
  BOX_STATUS_LABELS,
  KURS_IN_A_BOX_PATHS,
  canDeleteBoxCourse,
  canEditBoxCourse,
  formatChf,
} from '../lib/kursInABox';
import { buildBoxCoursePath } from '../lib/boxCoursePublic';
import BoxShareKit from './BoxShareKit';
import BoxCourseParticipants from './BoxCourseParticipants';
import BoxPayoutConnect from './BoxPayoutConnect';

const SHAREABLE = new Set(['gathering', 'confirmed']);
const PUBLIC = new Set(['gathering', 'confirmed', 'completed']);
const WITH_PARTICIPANTS = new Set(['gathering', 'confirmed', 'completed', 'cancelled']);
// Abgesagte und durchgeführte Kurse wandern ins aufklappbare Archiv; Belege und
// Teilnehmerliste bleiben dort vollständig erreichbar.
const ARCHIVED = new Set(['cancelled', 'completed']);

const chip = 'inline-flex items-center gap-1 rounded-full border border-gray-200 px-3 py-1 text-xs font-semibold text-gray-700 hover:border-primary hover:text-primary';

function openEditor(courseId) {
  window.scrollTo(0, 0);
  window.history.pushState({ view: 'box-wizard' }, '', `${KURS_IN_A_BOX_PATHS.wizard}?edit=${encodeURIComponent(courseId)}`);
}

/**
 * Kurs-in-a-Box: eigene Kurse im Dashboard (unter der Einstiegskarte), mit
 * Direktlink zur öffentlichen Kursseite, Bearbeiten, Löschen (nur ohne
 * Buchungen), Werbe-Paket, Live-Teilnehmerliste (inkl. 1-Klick-Absage) und
 * dem Stripe-Auszahlungskonto.
 * Zeigt nichts, solange es keine Kurse gibt (oder die Tabellen fehlen).
 */
export default function BoxCoursesList({ userId, fetchImpl, onNavigate }) {
  const [tutor, setTutor] = useState(null);
  const [courses, setCourses] = useState([]);
  const [bookingsByCourse, setBookingsByCourse] = useState({});
  const [openId, setOpenId] = useState(null);
  const [participantsId, setParticipantsId] = useState(null);
  const [cancelId, setCancelId] = useState(null);
  const [deleteId, setDeleteId] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  // Gerade eben abgesagte Kurse bleiben sichtbar (mit Absage-Ergebnis), bis
  // das Dashboard neu geladen wird.
  const [justCancelled, setJustCancelled] = useState(() => new Set());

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
      const list = data || [];
      // Buchungsstand je Kurs: entscheidet, ob «Löschen» erlaubt ist und ob
      // Preis/Termin beim Bearbeiten gesperrt sind. Unbekannt → kein Löschen.
      let grouped = null;
      if (list.length) {
        const { data: bookings, error: bookingsError } = await supabase
          .from('box_bookings')
          .select('course_id, status, paid_at, refunded_at')
          .in('course_id', list.map((c) => c.id));
        if (!bookingsError) {
          grouped = {};
          for (const c of list) grouped[c.id] = [];
          for (const b of bookings || []) (grouped[b.course_id] ||= []).push(b);
        }
      }
      if (!active) return;
      setTutor(tutorRow);
      setCourses(list);
      setBookingsByCourse(grouped || {});
    })();
    return () => { active = false; };
  }, [userId]);

  const markCancelled = (courseId) => {
    setJustCancelled((prev) => new Set(prev).add(courseId));
    setCourses((prev) => prev.map((c) => (c.id === courseId ? { ...c, status: 'cancelled' } : c)));
  };

  const deleteCourse = async (course) => {
    setDeleting(true);
    setDeleteError('');
    const { error } = await supabase.rpc('delete_my_box_course', { p_course_id: course.id });
    setDeleting(false);
    if (error) {
      setDeleteError(/has_bookings/.test(error.message || '')
        ? 'Dieser Kurs hat inzwischen Buchungen und kann nicht mehr gelöscht werden. Du kannst ihn stattdessen absagen.'
        : 'Der Kurs konnte nicht gelöscht werden. Bitte versuche es später erneut.');
      return;
    }
    setDeleteId(null);
    setCourses((prev) => prev.filter((c) => c.id !== course.id));
  };

  if (courses.length === 0) return null;
  const hasPublished = courses.some((c) => c.status !== 'draft');
  const isArchived = (c) => ARCHIVED.has(c.status) && !justCancelled.has(c.id);
  const activeCourses = courses.filter((c) => !isArchived(c));
  const archivedCourses = courses.filter(isArchived);

  const renderCourse = (c) => {
    const bookings = bookingsByCourse[c.id];
    const deletable = canDeleteBoxCourse(c, bookings);
    const cancellable = SHAREABLE.has(c.status) && !deletable;
    return (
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
        <div className="mt-2 flex flex-wrap gap-2">
          {PUBLIC.has(c.status) && (
            <a
              href={buildBoxCoursePath(c.slug)}
              target="_blank"
              rel="noopener noreferrer"
              className={chip}
              data-testid={`box-course-link-${c.slug}`}
            >
              Kursseite <span className="font-mono font-normal">/k/{c.slug}</span> <ExternalLink className="h-3 w-3" />
            </a>
          )}
          {canEditBoxCourse(c) && (
            <button type="button" onClick={() => openEditor(c.id)} className={chip} data-testid={`box-edit-${c.slug}`}>
              <Pencil className="h-3 w-3" /> Bearbeiten
            </button>
          )}
          {WITH_PARTICIPANTS.has(c.status) && (
            <button
              type="button"
              onClick={() => { setCancelId(null); setParticipantsId(participantsId === c.id ? null : c.id); }}
              aria-expanded={participantsId === c.id}
              className={chip}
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
          {cancellable && (
            <button
              type="button"
              onClick={() => { setParticipantsId(c.id); setCancelId(c.id); }}
              className="inline-flex items-center gap-1 rounded-full border border-red-200 px-3 py-1 text-xs font-semibold text-red-700 hover:bg-red-50"
              data-testid={`box-cancel-open-${c.slug}`}
            >
              <XCircle className="h-3 w-3" /> Kurs absagen
            </button>
          )}
          {deletable && (
            <button
              type="button"
              onClick={() => { setDeleteError(''); setDeleteId(c.id); }}
              className="inline-flex items-center gap-1 rounded-full border border-red-200 px-3 py-1 text-xs font-semibold text-red-700 hover:bg-red-50"
              data-testid={`box-delete-${c.slug}`}
            >
              <Trash2 className="h-3 w-3" /> Löschen
            </button>
          )}
        </div>
        {deleteId === c.id && (
          <div className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900" role="alertdialog" aria-label="Kurs endgültig löschen?" data-testid="box-delete-confirm">
            <p className="flex gap-2 font-semibold"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> Kurs endgültig löschen?</p>
            <p className="mt-1">«{c.title}» und die Kursseite verschwinden sofort. Das lässt sich nicht rückgängig machen.</p>
            {deleteError && <p className="mt-2 font-semibold" role="alert">{deleteError}</p>}
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" onClick={() => deleteCourse(c)} disabled={deleting} className="inline-flex items-center gap-1 rounded-full bg-red-600 px-4 py-1.5 font-bold text-white hover:bg-red-700 disabled:opacity-60" data-testid="box-delete-yes">
                {deleting && <Loader className="h-4 w-4 animate-spin" />} Ja, endgültig löschen
              </button>
              <button type="button" onClick={() => setDeleteId(null)} disabled={deleting} className="rounded-full border border-gray-300 bg-white px-4 py-1.5 font-semibold text-gray-700 hover:bg-gray-50">
                Abbrechen
              </button>
            </div>
          </div>
        )}
        {participantsId === c.id && (
          <div className="mt-3">
            <BoxCourseParticipants
              key={`${c.id}-${cancelId === c.id ? 'cancel' : 'list'}`}
              course={c}
              fetchImpl={fetchImpl}
              onCancelled={markCancelled}
              startCancel={cancelId === c.id}
            />
          </div>
        )}
        {openId === c.id && <div className="mt-3"><BoxShareKit course={c} /></div>}
      </li>
    );
  };

  return (
    <div data-testid="dashboard-box-courses" className="-mt-4 mb-8 rounded-2xl border border-gray-100 bg-white p-5">
      <p className="text-sm font-bold text-gray-700">Deine Kurs-in-a-Box-Kurse</p>
      {hasPublished && tutor && <BoxPayoutConnect tutor={tutor} fetchImpl={fetchImpl} onNavigate={onNavigate} />}
      {activeCourses.length > 0 && (
        <ul className="mt-2 divide-y divide-gray-100 text-sm" data-testid="box-courses-active">
          {activeCourses.map(renderCourse)}
        </ul>
      )}
      {archivedCourses.length > 0 && (
        <details className="mt-3 rounded-xl border border-gray-100 bg-gray-50 px-4 py-2" data-testid="box-courses-archive">
          <summary className="cursor-pointer py-1 text-sm font-semibold text-gray-600">
            Archiv (abgeschlossene &amp; abgesagte Kurse) · {archivedCourses.length}
          </summary>
          <ul className="mt-1 divide-y divide-gray-100 text-sm">
            {archivedCourses.map(renderCourse)}
          </ul>
        </details>
      )}
    </div>
  );
}
