import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle, Loader, RotateCcw, Sparkles, Star, XCircle } from 'lucide-react';
import BoxCopyButton from '../BoxCopyButton';
import { callWishAdmin } from '../../lib/courseWishClient';
import {
  formatInterestCount,
  isTeamWish,
  wishBudgetLabel,
  wishGroupLabel,
  wishLocationLabel,
} from '../../lib/courseWish';
import { formatChf } from '../../lib/boxCoursePublic';

const STATUS = {
  pending: { label: 'Zu prüfen', className: 'bg-amber-100 text-amber-800' },
  approved: { label: 'Freigegeben (+1 sichtbar)', className: 'bg-emerald-100 text-emerald-800' },
  handed_over: { label: 'Übergabe-Link erstellt', className: 'bg-blue-100 text-blue-800' },
  fulfilled: { label: 'Erfüllt (Kurs online)', className: 'bg-gray-200 text-gray-700' },
  rejected: { label: 'Abgelehnt', className: 'bg-red-100 text-red-700' },
};

const FILTERS = [
  { value: 'open', label: 'Offen' },
  { value: 'pending', label: 'Zu prüfen' },
  { value: 'fulfilled', label: 'Erfüllt' },
  { value: 'rejected', label: 'Abgelehnt' },
  { value: 'all', label: 'Alle' },
];

const matchesFilter = (wish, filter) => {
  if (filter === 'all') return true;
  if (filter === 'open') return ['pending', 'approved', 'handed_over'].includes(wish.status);
  return wish.status === filter;
};

const formatDate = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('de-CH', { day: 'numeric', month: 'short', year: 'numeric' });
};

function HandoverPanel({ handover }) {
  const { url, message, draft, ai } = handover;
  return (
    <div className="mt-4 space-y-3 rounded-xl border border-blue-200 bg-blue-50 p-4" data-testid="admin-wish-handover">
      {!ai && (
        <p className="rounded-lg bg-amber-100 p-2 text-xs text-amber-900">Die KI war nicht erreichbar – es wurde ein einfacher Entwurf erstellt. Die Kursleitung kann alles anpassen.</p>
      )}
      <div>
        <p className="text-xs font-bold uppercase tracking-wide text-blue-900">Übergabe-Link (nur jetzt sichtbar – bei Bedarf neu erstellen)</p>
        <div className="mt-1 flex flex-col gap-2 sm:flex-row sm:items-center">
          <code className="block flex-1 break-all rounded bg-white px-3 py-2 text-xs text-gray-800" data-testid="admin-wish-link">{url}</code>
          <BoxCopyButton text={url} label="Link kopieren" testId="admin-wish-copy-link" />
        </div>
      </div>
      <div>
        <p className="text-xs font-bold uppercase tracking-wide text-blue-900">Anfrage-Nachricht (E-Mail / LinkedIn)</p>
        <textarea readOnly rows={8} className="mt-1 w-full rounded border border-blue-200 bg-white p-3 text-sm text-gray-800" value={message} data-testid="admin-wish-message" />
        <BoxCopyButton text={message} label="Nachricht kopieren" testId="admin-wish-copy-message" />
      </div>
      {draft && (
        <div className="rounded-lg bg-white p-3 text-sm text-gray-700">
          <p className="font-semibold text-dark">Entwurf: {draft.title}</p>
          <p className="mt-1 text-xs text-gray-500">
            {draft.session_count > 1 ? `${draft.session_count} Termine à ` : ''}{draft.duration_minutes} Min. · Kurspreis {formatChf(draft.tutor_price_chf)} · {draft.learning_outcomes?.length || 0} Lernziele
          </p>
        </div>
      )}
    </div>
  );
}

/**
 * Admin: Kurs-Wünsche prüfen, freigeben und per KI-Entwurf an eine
 * Kursleitung übergeben. Alles über den Server (/api/box/wish, nur Admins);
 * E-Mail-Adressen der Interessierten erscheinen hier bewusst nicht.
 */
export default function AdminCourseWishes({ showNotification }) {
  const [filter, setFilter] = useState('open');
  const [wishes, setWishes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(null);
  const [handovers, setHandovers] = useState({});

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    const result = await callWishAdmin('admin-list');
    if (!result.ok) {
      setError(result.data?.error || 'Kurs-Wünsche konnten nicht geladen werden (Migration in dieser Umgebung eingespielt?).');
      setWishes([]);
    } else {
      setWishes(Array.isArray(result.data?.wishes) ? result.data.wishes : []);
    }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const setStatus = async (wish, status) => {
    setBusy(`${wish.id}:${status}`);
    const result = await callWishAdmin('admin-status', { request_id: wish.id, status });
    setBusy(null);
    if (!result.ok) {
      showNotification?.(result.data?.error || 'Status konnte nicht geändert werden.');
      return;
    }
    showNotification?.(status === 'approved' ? 'Freigegeben – der Wunsch ist jetzt auf /kurs-wuenschen sichtbar.' : status === 'rejected' ? 'Abgelehnt und ausgeblendet.' : 'Status geändert.');
    setWishes((prev) => prev.map((w) => (w.id === wish.id ? { ...w, status } : w)));
  };

  const createHandover = async (wish, regenerateDraft = false) => {
    setBusy(`${wish.id}:handover`);
    const result = await callWishAdmin('admin-handover', { request_id: wish.id, regenerate_draft: regenerateDraft });
    setBusy(null);
    if (!result.ok) {
      showNotification?.(result.data?.error || 'Übergabe-Link konnte nicht erstellt werden.');
      return;
    }
    setHandovers((prev) => ({ ...prev, [wish.id]: result.data }));
    setWishes((prev) => prev.map((w) => (w.id === wish.id
      ? { ...w, status: 'handed_over', has_handover: true, handover_draft_json: result.data.draft, supporter_count: result.data.supporter_count ?? w.supporter_count }
      : w)));
  };

  const visible = wishes.filter((w) => matchesFilter(w, filter));

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm" data-testid="admin-course-wishes">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-dark">Kurs-Wünsche</h2>
          <p className="text-sm text-gray-500">Sortiert nach Status und Anzahl Interessierter. E-Mails der Interessierten bleiben privat.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {FILTERS.map((f) => (
            <button key={f.value} type="button" onClick={() => setFilter(f.value)} className={`rounded-full px-4 py-1.5 text-sm font-semibold ${filter === f.value ? 'bg-dark text-white' : 'bg-gray-100 text-gray-700'}`}>
              {f.label}
            </button>
          ))}
          <button type="button" onClick={load} className="rounded-full bg-gray-100 p-2 text-gray-600 hover:bg-gray-200" title="Neu laden" aria-label="Neu laden">
            <RotateCcw className="h-4 w-4" />
          </button>
        </div>
      </div>

      {loading ? (
        <div className="flex justify-center py-10"><Loader className="h-6 w-6 animate-spin text-primary" /></div>
      ) : error ? (
        <p className="mt-6 rounded-lg bg-red-50 p-4 text-sm text-red-700">{error}</p>
      ) : visible.length === 0 ? (
        <p className="mt-6 text-sm text-gray-500" data-testid="admin-wishes-empty">Keine Kurs-Wünsche in dieser Ansicht.</p>
      ) : (
        <ul className="mt-6 space-y-4">
          {visible.map((wish) => {
            const status = STATUS[wish.status] || STATUS.pending;
            const team = isTeamWish(wish);
            const open = !['fulfilled', 'rejected'].includes(wish.status);
            return (
              <li key={wish.id} className={`rounded-xl border p-4 ${team ? 'border-orange-300 bg-orange-50/40' : 'border-gray-200'}`} data-testid="admin-wish-row">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-lg font-bold text-dark">{wish.title_wish}</h3>
                      <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${status.className}`}>{status.label}</span>
                      {team && <span className="inline-flex items-center gap-1 rounded-full bg-orange-200 px-2.5 py-0.5 text-xs font-bold text-orange-900"><Star className="h-3 w-3" /> Möglicher Teamevent</span>}
                    </div>
                    {wish.details && <p className="mt-1 text-sm text-gray-700">«{wish.details}»</p>}
                    <p className="mt-2 text-sm text-gray-600">
                      {wishLocationLabel(wish)} · Budget {wishBudgetLabel(wish.budget_band)} · {wishGroupLabel(wish.group_size_bucket)} · {formatDate(wish.created_at)}
                    </p>
                  </div>
                  <p className="text-2xl font-bold text-primary" data-testid="admin-wish-count">{formatInterestCount(wish.supporter_count)}</p>
                </div>

                {open && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {['pending', 'rejected'].includes(wish.status) && (
                      <button type="button" disabled={Boolean(busy)} onClick={() => setStatus(wish, 'approved')} data-testid="admin-wish-approve" className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60">
                        <CheckCircle className="h-4 w-4" /> Freigeben
                      </button>
                    )}
                    <button type="button" disabled={Boolean(busy)} onClick={() => setStatus(wish, 'rejected')} data-testid="admin-wish-reject" className="inline-flex items-center gap-1.5 rounded-full border border-red-200 px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60">
                      <XCircle className="h-4 w-4" /> Ablehnen
                    </button>
                    <button type="button" disabled={Boolean(busy)} onClick={() => createHandover(wish)} data-testid="admin-wish-handover-btn" className="inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-2 text-sm font-bold text-white hover:bg-orange-600 disabled:opacity-60">
                      {busy === `${wish.id}:handover` ? <Loader className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                      {wish.has_handover ? 'Neuen Übergabe-Link erstellen' : 'KI-Entwurf & Übergabe-Link erstellen'}
                    </button>
                    {wish.has_handover && (
                      <button type="button" disabled={Boolean(busy)} onClick={() => createHandover(wish, true)} className="rounded-full px-3 py-2 text-sm font-semibold text-gray-600 hover:text-primary disabled:opacity-60">
                        KI-Entwurf neu erstellen
                      </button>
                    )}
                  </div>
                )}
                {wish.status === 'fulfilled' && wish.fulfilled_at && (
                  <p className="mt-2 text-sm text-gray-500">Übernommen am {formatDate(wish.fulfilled_at)} – alle Interessierten haben eine Vorab-Reservation erhalten.</p>
                )}
                {handovers[wish.id] && <HandoverPanel handover={handovers[wish.id]} />}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
