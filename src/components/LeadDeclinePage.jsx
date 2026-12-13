import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle, Loader, XCircle } from 'lucide-react';
import { LEAD_DECLINE_REASONS } from '../lib/leadPaywall';
import { goTo, useNoIndex } from '../lib/leadPageHelpers';
import { Shell } from './LeadUnlockPage';

/**
 * /anfrage-absagen?token=…  — Bestätigungsseite "Anfrage kostenlos absagen".
 *
 * Das Öffnen dieser Seite ändert nichts (Mail-Scanner, Link-Vorschau,
 * Prefetch). Abgesagt wird erst, wenn der Anbieter auf den Button klickt —
 * dann per POST an /api/lead-unlock.
 */
export default function LeadDeclinePage({ setView }) {
  const [token] = useState(() => new URLSearchParams(window.location.search).get('token') || '');
  const [state, setState] = useState(token ? { phase: 'loading' } : { phase: 'invalid' });
  const [reason, setReason] = useState('');

  useEffect(() => {
    if (!token) return undefined;
    let cancelled = false;
    (async () => {
      try {
        // Nur Kurzinfo (Kurs, Status) — ohne sessionId liefert die API keine Kontaktdaten.
        const res = await fetch('/api/lead-unlock', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
        });
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (res.status === 404) return setState({ phase: 'invalid' });
        if (!res.ok) return setState({ phase: 'error', message: data.error || 'Die Anfrage konnte nicht geladen werden.' });
        const status = data.lead?.status;
        if (status === 'declined') return setState({ phase: 'already-declined', lead: data.lead });
        if (status === 'unlocked') return setState({ phase: 'already-unlocked', lead: data.lead });
        if (status !== 'locked') return setState({ phase: 'invalid' });
        return setState({ phase: 'ready', lead: data.lead });
      } catch {
        if (!cancelled) setState({ phase: 'error', message: 'Verbindung fehlgeschlagen. Bitte lade die Seite neu.' });
      }
    })();
    return () => { cancelled = true; };
  }, [token]);

  const submit = async (event) => {
    event.preventDefault();
    const lead = state.lead;
    setState({ phase: 'submitting', lead });
    try {
      const res = await fetch('/api/lead-unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'decline', token, reason: reason || null }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.declined) {
        return setState({ phase: data.alreadyDeclined ? 'already-declined' : 'declined', lead: data.lead || lead });
      }
      if (res.status === 409) return setState({ phase: 'already-unlocked', lead: data.lead || lead });
      if (res.status === 404) return setState({ phase: 'invalid' });
      return setState({ phase: 'ready', lead, error: data.error || 'Die Absage konnte nicht gespeichert werden.' });
    } catch {
      return setState({ phase: 'ready', lead, error: 'Verbindung fehlgeschlagen. Bitte versuche es erneut.' });
    }
  };

  const title = state.phase === 'declined' ? 'Anfrage abgesagt' : 'Anfrage kostenlos absagen';
  useNoIndex(title);

  const courseTitle = state.lead?.courseTitle;
  const dashboardButton = (
    <button
      type="button"
      onClick={() => goTo('/dashboard', 'dashboard', setView)}
      className="w-full mt-4 bg-primary text-white py-3 rounded-lg font-bold hover:bg-orange-600 transition"
    >
      Zum Dashboard
    </button>
  );

  if (state.phase === 'loading') {
    return (
      <Shell icon={<Loader className="w-9 h-9 animate-spin" aria-hidden="true" />} iconClass="bg-orange-50 text-primary" title="Anfrage wird geladen …">
        <p className="text-gray-600 text-center">Einen Moment bitte.</p>
      </Shell>
    );
  }

  if (state.phase === 'declined' || state.phase === 'already-declined') {
    return (
      <Shell icon={<CheckCircle className="w-9 h-9" aria-hidden="true" />} iconClass="bg-green-100 text-green-600" title="Anfrage abgesagt">
        <p className="text-gray-600 text-center">
          {state.phase === 'declined' ? 'Danke für deine Rückmeldung! ' : 'Diese Anfrage ist bereits abgesagt. '}
          Die interessierte Person{courseTitle ? <> für <strong>{courseTitle}</strong></> : null} erhält von KursNavi eine freundliche Absage
          mit Vorschlägen für andere Kurse. Ihre Kontaktdaten haben wir gelöscht. Dir entstehen keine Kosten.
        </p>
        {dashboardButton}
      </Shell>
    );
  }

  if (state.phase === 'already-unlocked') {
    return (
      <Shell icon={<CheckCircle className="w-9 h-9" aria-hidden="true" />} iconClass="bg-green-100 text-green-600" title="Bereits freigeschaltet">
        <p className="text-gray-600 text-center">
          Diese Anfrage hast du bereits freigeschaltet. Bitte antworte der interessierten Person direkt – die Kontaktdaten findest du in deiner E-Mail und im Dashboard.
        </p>
        {dashboardButton}
      </Shell>
    );
  }

  if (state.phase === 'invalid') {
    return (
      <Shell icon={<AlertCircle className="w-9 h-9" aria-hidden="true" />} iconClass="bg-gray-100 text-gray-500" title="Link ungültig">
        <p className="text-gray-600 text-center">Dieser Absage-Link ist ungültig oder abgelaufen. Deine Anfragen findest du jederzeit im Dashboard.</p>
        {dashboardButton}
      </Shell>
    );
  }

  if (state.phase === 'error') {
    return (
      <Shell icon={<AlertCircle className="w-9 h-9" aria-hidden="true" />} iconClass="bg-red-50 text-red-600" title="Das hat nicht geklappt">
        <p className="text-gray-600 text-center mb-4">{state.message}</p>
        <p className="text-sm text-gray-500 text-center">Bei Fragen: <a href="mailto:info@kursnavi.ch" className="text-primary font-semibold hover:underline">info@kursnavi.ch</a></p>
      </Shell>
    );
  }

  // ready / submitting
  const submitting = state.phase === 'submitting';
  return (
    <Shell icon={<XCircle className="w-9 h-9" aria-hidden="true" />} iconClass="bg-orange-50 text-primary" title="Anfrage kostenlos absagen">
      <p className="text-gray-600 text-center mb-5">
        Du möchtest die Anfrage{courseTitle ? <> für <strong>{courseTitle}</strong></> : null} nicht annehmen?
        Kein Problem: Die interessierte Person erhält von KursNavi automatisch eine freundliche, neutrale Absage
        mit Vorschlägen für andere Kurse. Für dich ist das kostenlos.
      </p>
      <form onSubmit={submit}>
        <fieldset className="mb-5" disabled={submitting}>
          <legend className="text-sm font-semibold text-gray-700 mb-2">Grund (optional, wird nicht weitergegeben)</legend>
          <div className="space-y-2">
            {Object.entries(LEAD_DECLINE_REASONS).map(([value, label]) => (
              <label key={value} className="flex items-center gap-3 rounded-lg border border-gray-200 px-4 py-2 cursor-pointer hover:bg-gray-50">
                <input
                  type="radio"
                  name="decline-reason"
                  value={value}
                  checked={reason === value}
                  onChange={() => setReason(value)}
                  className="accent-primary"
                />
                <span className="text-gray-800">{label}</span>
              </label>
            ))}
          </div>
        </fieldset>
        {state.error && <p className="text-sm text-red-600 mb-3" role="alert">{state.error}</p>}
        <button
          type="submit"
          disabled={submitting}
          className="w-full bg-primary text-white py-3 rounded-lg font-bold hover:bg-orange-600 transition disabled:opacity-60"
        >
          {submitting ? 'Wird abgesagt …' : 'Anfrage jetzt kostenlos absagen'}
        </button>
      </form>
      <p className="text-xs text-gray-500 text-center mt-4">
        Nach der Absage kann die Anfrage nicht mehr freigeschaltet werden.
      </p>
    </Shell>
  );
}
