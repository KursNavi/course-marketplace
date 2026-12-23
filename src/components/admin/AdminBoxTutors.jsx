import React, { useCallback, useEffect, useState } from 'react';
import { BadgeCheck, ExternalLink, FileText, Loader, RotateCcw, XCircle } from 'lucide-react';
import { supabase } from '../../lib/supabase';

const COLUMNS = 'id, user_id, display_name, headline, bio, linkedin_url, cv_file_path, city, verification_status, created_at';

const STATUS = {
  pending: { label: 'Wartet auf Prüfung', className: 'bg-amber-100 text-amber-800' },
  verified: { label: 'Geprüfter Praktiker', className: 'bg-emerald-100 text-emerald-800' },
  rejected: { label: 'Abgelehnt', className: 'bg-red-100 text-red-700' },
};

const FILTERS = [
  { value: 'pending', label: 'Zu prüfen' },
  { value: 'verified', label: 'Verifiziert' },
  { value: 'rejected', label: 'Abgelehnt' },
  { value: 'all', label: 'Alle' },
];

/**
 * Admin: Kurs-in-a-Box-Kursleitende prüfen. Admins dürfen
 * verification_status direkt ändern (RLS private.is_admin(); der Schutz-Trigger
 * greift nur für normale Nutzer). Lebensläufe liegen im privaten Speicher
 * «tutor-cvs» und werden per kurzlebigem Link geöffnet.
 */
export default function AdminBoxTutors({ showNotification }) {
  const [filter, setFilter] = useState('pending');
  const [tutors, setTutors] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    let query = supabase.from('tutor_profiles').select(COLUMNS).order('created_at', { ascending: false }).limit(200);
    if (filter !== 'all') query = query.eq('verification_status', filter);
    const { data, error: loadError } = await query;
    if (loadError) {
      setError('Kursleitende konnten nicht geladen werden (Kurs-in-a-Box-Tabellen in dieser Umgebung vorhanden?).');
      setTutors([]);
    } else {
      setTutors(data || []);
    }
    setLoading(false);
  }, [filter]);

  useEffect(() => { load(); }, [load]);

  const setStatus = async (tutor, status) => {
    setBusyId(tutor.id);
    const { data, error: updateError } = await supabase
      .from('tutor_profiles')
      .update({ verification_status: status })
      .eq('id', tutor.id)
      .select('id, verification_status')
      .single();
    setBusyId(null);
    if (updateError || data?.verification_status !== status) {
      showNotification?.('Status konnte nicht geändert werden.');
      return;
    }
    showNotification?.(status === 'verified' ? `${tutor.display_name} ist jetzt «Geprüfter Praktiker».` : 'Status geändert.');
    setTutors((prev) => (filter === 'all'
      ? prev.map((t) => (t.id === tutor.id ? { ...t, verification_status: status } : t))
      : prev.filter((t) => t.id !== tutor.id)));
  };

  const openCv = async (tutor) => {
    const { data, error: urlError } = await supabase.storage.from('tutor-cvs').createSignedUrl(tutor.cv_file_path, 120);
    if (urlError || !data?.signedUrl) {
      showNotification?.('Lebenslauf konnte nicht geöffnet werden.');
      return;
    }
    window.open(data.signedUrl, '_blank', 'noopener,noreferrer');
  };

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm" data-testid="admin-box-tutors">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-gray-900">Kurs-in-a-Box Tutoren</h2>
          <p className="text-sm text-gray-500">LinkedIn-Profil oder Lebenslauf prüfen und mit 1 Klick als «Geprüfter Praktiker» freigeben.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              onClick={() => setFilter(f.value)}
              className={`rounded-full px-4 py-1.5 text-sm font-semibold ${filter === f.value ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {loading && <div className="p-10 text-center"><Loader className="mx-auto h-7 w-7 animate-spin text-blue-600" /></div>}
      {!loading && error && <p className="mt-6 text-sm text-red-600">{error}</p>}
      {!loading && !error && tutors.length === 0 && <p className="mt-6 text-sm text-gray-500">Keine Einträge in dieser Ansicht.</p>}

      {!loading && tutors.length > 0 && (
        <ul className="mt-6 divide-y divide-gray-100">
          {tutors.map((t) => {
            const status = STATUS[t.verification_status] || STATUS.pending;
            const busy = busyId === t.id;
            return (
              <li key={t.id} className="flex flex-col gap-3 py-4 md:flex-row md:items-start md:justify-between" data-testid={`admin-box-tutor-${t.id}`}>
                <div className="min-w-0">
                  <p className="font-semibold text-gray-900">
                    {t.display_name}
                    <span className={`ml-2 rounded-full px-2 py-0.5 text-xs font-semibold ${status.className}`}>{status.label}</span>
                  </p>
                  {t.headline && <p className="text-sm text-gray-600">{t.headline}</p>}
                  {t.bio && <p className="mt-1 line-clamp-2 text-sm text-gray-500">{t.bio}</p>}
                  <p className="mt-1 text-xs text-gray-400">{t.city || 'Ort unbekannt'} · registriert {new Date(t.created_at).toLocaleDateString('de-CH')}</p>
                  <div className="mt-2 flex flex-wrap gap-3 text-sm">
                    {t.linkedin_url && (
                      <a href={t.linkedin_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-semibold text-blue-700 hover:underline">
                        LinkedIn öffnen <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                    {t.cv_file_path && (
                      <button type="button" onClick={() => openCv(t)} className="inline-flex items-center gap-1 font-semibold text-blue-700 hover:underline">
                        <FileText className="h-3.5 w-3.5" /> Lebenslauf öffnen
                      </button>
                    )}
                    {!t.linkedin_url && !t.cv_file_path && <span className="text-gray-400">Kein Nachweis eingereicht</span>}
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                  {t.verification_status !== 'verified' && (
                    <button type="button" disabled={busy} onClick={() => setStatus(t, 'verified')} className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-4 py-2 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-60" data-testid={`admin-box-verify-${t.id}`}>
                      {busy ? <Loader className="h-4 w-4 animate-spin" /> : <BadgeCheck className="h-4 w-4" />} Verifizieren
                    </button>
                  )}
                  {t.verification_status !== 'rejected' && (
                    <button type="button" disabled={busy} onClick={() => setStatus(t, 'rejected')} className="inline-flex items-center gap-1 rounded-full border border-red-200 px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60">
                      <XCircle className="h-4 w-4" /> Ablehnen
                    </button>
                  )}
                  {t.verification_status !== 'pending' && (
                    <button type="button" disabled={busy} onClick={() => setStatus(t, 'pending')} className="inline-flex items-center gap-1 rounded-full border border-gray-200 px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60">
                      <RotateCcw className="h-4 w-4" /> Zurück auf «zu prüfen»
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
