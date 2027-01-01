import React, { useEffect, useState } from 'react';
import { BadgeCheck, Banknote, Loader } from 'lucide-react';
import { callBoxTutorAction } from '../lib/boxCourseClient';
import { ADMIN_READ_ONLY_HINT } from '../lib/boxAdminData';

/**
 * Kurs-in-a-Box: 1-Klick «Stripe-Auszahlungskonto verbinden» (Connect Express).
 * Nach der Rückkehr von Stripe (?box_connect=…) oder bei angefangenem
 * Onboarding fragt die Karte den aktuellen Status beim Server nach.
 * readOnly (Admin-Impersonate): zeigt den gespeicherten Stand, fragt nichts
 * nach und sperrt den Knopf — verbinden kann nur die Kursleitung selbst.
 */
export default function BoxPayoutConnect({ tutor, fetchImpl, onNavigate, readOnly = false }) {
  const [complete, setComplete] = useState(Boolean(tutor?.stripe_onboarding_complete));
  const [started, setStarted] = useState(Boolean(tutor?.stripe_connect_account_id));
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    const returned = /[?&]box_connect=/.test(window.location.search);
    if (readOnly || !tutor?.stripe_connect_account_id || tutor?.stripe_onboarding_complete || !(returned || started)) return undefined;
    setChecking(true);
    callBoxTutorAction('connect-status', {}, fetchImpl).then(({ ok, data }) => {
      if (!active) return;
      setChecking(false);
      if (ok) {
        setComplete(Boolean(data.onboardingComplete));
        setStarted(Boolean(data.connected));
      }
    });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tutor?.stripe_connect_account_id, tutor?.stripe_onboarding_complete]);

  const connect = async () => {
    setBusy(true);
    setError('');
    const { ok, data } = await callBoxTutorAction('connect-onboarding', {}, fetchImpl);
    if (ok && data?.url) {
      (onNavigate || ((url) => window.location.assign(url)))(data.url);
      return;
    }
    setBusy(false);
    setError(data?.error || 'Die Verbindung zu Stripe hat nicht geklappt. Bitte später erneut versuchen.');
  };

  if (complete) {
    return (
      <div className="mt-3 flex items-center gap-2 rounded-xl bg-emerald-50 p-3 text-sm font-semibold text-emerald-800" data-testid="box-connect-status" data-complete="true">
        <BadgeCheck className="h-5 w-5 shrink-0" /> Auszahlungskonto verbunden
      </div>
    );
  }

  return (
    <div className="mt-3 rounded-xl border border-orange-100 bg-orange-50/60 p-3 text-sm" data-testid="box-connect-status" data-complete="false">
      <p className="flex gap-2 text-gray-800">
        <Banknote className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
        <span>
          {started
            ? 'Dein Auszahlungskonto ist noch nicht fertig eingerichtet. Schliesse die Angaben bei Stripe ab, damit wir dir nach dem Kurs auszahlen können.'
            : 'Damit wir dir dein Honorar 2 Tage nach dem Kurs auszahlen können, verbinde einmalig dein Bankkonto über unseren Zahlungspartner Stripe.'}
        </span>
      </p>
      <button
        type="button"
        onClick={connect}
        disabled={busy || checking || readOnly}
        title={readOnly ? ADMIN_READ_ONLY_HINT : undefined}
        className="mt-3 inline-flex items-center gap-2 rounded-full bg-primary px-4 py-2 font-bold text-white hover:bg-orange-600 disabled:cursor-not-allowed disabled:opacity-60"
        data-testid="box-connect-button"
      >
        {(busy || checking) && <Loader className="h-4 w-4 animate-spin" />}
        {started ? 'Einrichtung bei Stripe fortsetzen' : 'Stripe-Auszahlungskonto verbinden'}
      </button>
      {error && <p className="mt-2 text-sm text-red-700" role="alert">{error}</p>}
    </div>
  );
}
