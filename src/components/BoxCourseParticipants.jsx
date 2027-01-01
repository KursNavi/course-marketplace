import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Loader, RefreshCw } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { callBoxTutorAction } from '../lib/boxCourseClient';
import { ADMIN_READ_ONLY_HINT, fetchAdminBoxData } from '../lib/boxAdminData';
import {
  BOX_BOOKING_STATUS_LABELS,
  BOX_BOOKING_TUTOR_COLUMNS,
  BOX_SOURCE_LABELS,
  formatChf,
  summarizeBoxParticipants,
} from '../lib/kursInABox';

const REFRESH_MS = 30000;
const VISIBLE_STATUSES = ['reserved', 'payment_sent', 'paid', 'waitlist', 'refunded', 'expired', 'cancelled'];
const CANCELLABLE = new Set(['gathering', 'confirmed']);

const STATUS_STYLES = {
  paid: 'bg-emerald-100 text-emerald-800',
  payment_sent: 'bg-blue-100 text-blue-800',
  reserved: 'bg-orange-100 text-orange-800',
  waitlist: 'bg-amber-100 text-amber-800',
  refunded: 'bg-gray-200 text-gray-700',
  expired: 'bg-gray-100 text-gray-600',
  cancelled: 'bg-gray-100 text-gray-600',
};

/**
 * Kurs-in-a-Box: Live-Teilnehmerliste eines Kurses (aktualisiert sich alle
 * 30 Sekunden) und 1-Klick-Absage mit Sicherheitsabfrage.
 * adminUserId: Admin sieht das Dashboard dieser Person (Impersonate) → Liste
 * kommt über die Admin-Schnittstelle, «Kurs absagen» ist gesperrt.
 */
export default function BoxCourseParticipants({ course, fetchImpl, onCancelled, startCancel = false, adminUserId = null }) {
  const [bookings, setBookings] = useState(null);
  const [loadError, setLoadError] = useState(false);
  // «Kurs absagen» in der Kursliste öffnet direkt die Sicherheitsabfrage.
  const [confirming, setConfirming] = useState(startCancel && !adminUserId);
  const [cancelling, setCancelling] = useState(false);
  const [cancelResult, setCancelResult] = useState(null);

  const load = useCallback(async () => {
    if (adminUserId) {
      try {
        const { bookings: all } = await fetchAdminBoxData(adminUserId, { fresh: true });
        setLoadError(false);
        setBookings(all.filter((b) => b.course_id === course.id && VISIBLE_STATUSES.includes(b.status)));
      } catch {
        setLoadError(true);
      }
      return;
    }
    const { data, error } = await supabase
      .from('box_bookings')
      .select(BOX_BOOKING_TUTOR_COLUMNS)
      .eq('course_id', course.id)
      .in('status', VISIBLE_STATUSES)
      .order('created_at', { ascending: true });
    if (error) {
      setLoadError(true);
      return;
    }
    setLoadError(false);
    setBookings(data || []);
  }, [course.id, adminUserId]);

  useEffect(() => {
    const first = window.setTimeout(load, 0);
    const timer = window.setInterval(load, REFRESH_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [load]);

  const summary = summarizeBoxParticipants(bookings);
  const paidCount = summary.paid;
  const activeCount = (bookings || []).filter((b) => ['reserved', 'payment_sent', 'paid', 'waitlist'].includes(b.status)).length;

  const cancelCourse = async () => {
    setCancelling(true);
    const { ok, status, data } = await callBoxTutorAction('cancel-course', { course_id: course.id }, fetchImpl);
    setCancelling(false);
    setConfirming(false);
    if (ok || status === 207) {
      setCancelResult({
        ok: ok && !(data.failed || []).length,
        text: (data.failed || []).length
          ? `Kurs abgesagt. ${data.refunded || 0} Rückerstattung(en) erledigt, ${(data.failed || []).length} fehlgeschlagen – bitte «Kurs absagen» erneut klicken oder den Support kontaktieren.`
          : `Kurs abgesagt. ${data.refunded || 0} Zahlung(en) zurückerstattet, ${data.cancelled || 0} Reservation(en) storniert. Alle Teilnehmenden wurden per E-Mail informiert.`,
      });
      onCancelled?.(course.id);
      load();
      return;
    }
    setCancelResult({ ok: false, text: data?.error || 'Die Absage hat nicht geklappt. Bitte später erneut versuchen.' });
  };

  const canCancel = CANCELLABLE.has(course.status) || (course.status === 'cancelled' && paidCount > 0);

  return (
    <div className="rounded-xl border border-gray-100 bg-gray-50 p-3" data-testid={`box-participants-${course.slug}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-semibold text-gray-700" data-testid="box-participants-summary">
          {summary.seats} von min. {course.min_participants} Plätzen belegt · {paidCount} bezahlt
          {summary.waitlist > 0 ? ` · ${summary.waitlist} auf Warteliste` : ''}
          {' · '}erwartete Auszahlung {formatChf(summary.payoutExpectedChf)}
        </p>
        <button type="button" onClick={load} className="inline-flex items-center gap-1 text-xs font-semibold text-gray-600 hover:text-primary" aria-label="Teilnehmerliste aktualisieren">
          <RefreshCw className="h-3 w-3" /> Aktualisieren
        </button>
      </div>

      {loadError && <p className="mt-2 text-sm text-red-700" role="alert">Die Teilnehmerliste konnte nicht geladen werden.</p>}
      {bookings === null && !loadError && <Loader className="mt-3 h-5 w-5 animate-spin text-primary" />}
      {bookings && bookings.length === 0 && <p className="mt-2 text-sm text-gray-600">Noch keine Reservationen.</p>}

      {bookings && bookings.length > 0 && (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[480px] text-left text-xs">
            <thead className="text-gray-500">
              <tr>
                <th className="py-1.5 pr-2 font-semibold">Name</th>
                <th className="py-1.5 pr-2 font-semibold">Status</th>
                <th className="py-1.5 pr-2 font-semibold">Herkunft</th>
                <th className="py-1.5 text-right font-semibold">Erwartete Auszahlung</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200">
              {bookings.map((b) => (
                <tr key={b.id} data-testid={`box-participant-${b.id}`}>
                  <td className="py-1.5 pr-2">
                    <span className="font-medium text-dark">{b.buyer_name}</span>
                    {b.company_name && <span className="block text-gray-500">{b.company_name}</span>}
                  </td>
                  <td className="py-1.5 pr-2">
                    <span className={`rounded-full px-2 py-0.5 font-semibold ${STATUS_STYLES[b.status] || ''}`}>{BOX_BOOKING_STATUS_LABELS[b.status] || b.status}</span>
                  </td>
                  <td className="py-1.5 pr-2 text-gray-700">{BOX_SOURCE_LABELS[b.source_ref] || b.source_ref}</td>
                  <td className={`py-1.5 text-right ${['refunded', 'cancelled', 'expired'].includes(b.status) ? 'text-gray-400 line-through' : 'text-dark'}`}>
                    {b.tutor_payout_chf != null ? formatChf(b.tutor_payout_chf) : '–'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {cancelResult && (
        <p className={`mt-3 rounded-lg p-2 text-sm ${cancelResult.ok ? 'bg-emerald-50 text-emerald-900' : 'bg-amber-50 text-amber-900'}`} role="status" data-testid="box-cancel-result">
          {cancelResult.text}
        </p>
      )}

      {canCancel && !confirming && (
        <button
          type="button"
          onClick={() => { setCancelResult(null); setConfirming(true); }}
          disabled={Boolean(adminUserId)}
          title={adminUserId ? ADMIN_READ_ONLY_HINT : undefined}
          className="mt-3 rounded-full border border-red-200 px-3 py-1 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
          data-testid={`box-cancel-${course.slug}`}
        >
          {course.status === 'cancelled' ? 'Offene Rückerstattungen erneut auslösen' : 'Kurs absagen'}
        </button>
      )}

      {confirming && (
        <div className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900" role="alertdialog" aria-label="Kurs wirklich absagen?" data-testid="box-cancel-confirm">
          <p className="flex gap-2 font-semibold"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> Kurs «{course.title}» wirklich absagen?</p>
          <p className="mt-1">
            {activeCount} {activeCount === 1 ? 'Person wird' : 'Personen werden'} per E-Mail informiert
            {paidCount > 0 ? `; ${paidCount} bezahlte ${paidCount === 1 ? 'Buchung wird' : 'Buchungen werden'} automatisch aufs ursprüngliche Zahlungsmittel (TWINT/Karte) zurückerstattet` : ''}.
            {' '}Das lässt sich nicht rückgängig machen.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={cancelCourse} disabled={cancelling} className="inline-flex items-center gap-1 rounded-full bg-red-600 px-4 py-1.5 font-bold text-white hover:bg-red-700 disabled:opacity-60" data-testid="box-cancel-yes">
              {cancelling && <Loader className="h-4 w-4 animate-spin" />} Ja, Kurs absagen
            </button>
            <button type="button" onClick={() => setConfirming(false)} disabled={cancelling} className="rounded-full border border-gray-300 bg-white px-4 py-1.5 font-semibold text-gray-700 hover:bg-gray-50">
              Nein, zurück
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
