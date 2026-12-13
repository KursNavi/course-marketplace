import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle, ChevronDown, Loader, MessageSquare, XCircle } from 'lucide-react';
import {
  formatChfAmount,
  LEAD_DECLINE_REASONS,
  LEAD_FREE_REPLY_MAX_LENGTH,
  LEAD_FREE_REPLY_NOTICE,
  LEAD_REPLY_PAGE_PATH,
} from '../lib/leadPaywall';
import { goTo, useNoIndex } from '../lib/leadPageHelpers';
import { Shell } from './LeadUnlockPage';

function formatDate(value) {
  if (!value) return '';
  return new Date(value).toLocaleDateString('de-CH');
}

function Section({ id, icon: Icon, title, open, onToggle, children }) {
  return (
    <section className="rounded-xl border border-gray-200">
      <button
        type="button"
        id={`${id}-toggle`}
        aria-expanded={open}
        aria-controls={id}
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left font-semibold text-dark"
      >
        <span className="flex items-center gap-2"><Icon className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />{title}</span>
        <ChevronDown className={`h-4 w-4 shrink-0 text-gray-400 transition ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {open && <div id={id} className="border-t border-gray-100 px-4 py-4">{children}</div>}
    </section>
  );
}

/**
 * Reaktionsseite für gesperrte Anfragen:
 *   /anfrage-absagen?token=…      (Bereich "Absagen" offen)
 *   /anfrage-beantworten?token=…  (Bereich "Kurzantwort" offen)
 *
 * Optionen: Kontaktdaten freischalten · kurze Rückfrage kostenlos beantworten
 * (ohne Kontaktdaten, höchstens 1×) · kostenlos absagen.
 *
 * Das Öffnen der Seite ändert nichts (Mail-Scanner, Link-Vorschau,
 * Prefetch). Antworten und Absagen passieren erst nach Klick per POST.
 */
export default function LeadRespondPage({ setView }) {
  const [token] = useState(() => new URLSearchParams(window.location.search).get('token') || '');
  const [replyMode] = useState(() => window.location.pathname === LEAD_REPLY_PAGE_PATH);
  const [state, setState] = useState(token ? { phase: 'loading' } : { phase: 'invalid' });
  const [reason, setReason] = useState('');
  const [replyOpen, setReplyOpen] = useState(replyMode);
  const [declineOpen, setDeclineOpen] = useState(!replyMode);
  const [replyText, setReplyText] = useState('');
  const [reply, setReply] = useState({ status: 'idle', error: null });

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
        if (data.lead?.repliedAt) setReply({ status: 'done-before', error: null });
        return setState({ phase: 'ready', lead: data.lead });
      } catch {
        if (!cancelled) setState({ phase: 'error', message: 'Verbindung fehlgeschlagen. Bitte lade die Seite neu.' });
      }
    })();
    return () => { cancelled = true; };
  }, [token]);

  const submitDecline = async (event) => {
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

  const submitReply = async (event) => {
    event.preventDefault();
    const text = replyText.trim();
    if (!text) {
      setReply({ status: 'idle', error: 'Bitte gib eine kurze Antwort ein.' });
      return;
    }
    setReply({ status: 'sending', error: null });
    try {
      const res = await fetch('/api/lead-unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reply', token, text }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.replied) return setReply({ status: 'sent', error: null });
      if (res.status === 409 && data.alreadyReplied) return setReply({ status: 'done-before', error: null });
      return setReply({ status: 'idle', error: data.error || 'Die Antwort konnte nicht versendet werden.' });
    } catch {
      return setReply({ status: 'idle', error: 'Verbindung fehlgeschlagen. Bitte versuche es erneut.' });
    }
  };

  const title = state.phase === 'declined' ? 'Anfrage abgesagt' : 'Auf die Anfrage reagieren';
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
        <p className="text-gray-600 text-center">Dieser Link ist ungültig oder abgelaufen. Deine Anfragen findest du jederzeit im Dashboard.</p>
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
  const priceLabel = state.lead?.priceCents ? `CHF ${formatChfAmount(state.lead.priceCents)}` : null;
  const unlockHref = `/api/lead-unlock?token=${encodeURIComponent(token)}`;
  const remaining = LEAD_FREE_REPLY_MAX_LENGTH - replyText.length;

  return (
    <Shell icon={<MessageSquare className="w-9 h-9" aria-hidden="true" />} iconClass="bg-orange-50 text-primary" title="Auf die Anfrage reagieren">
      <p className="text-gray-600 text-center mb-5">
        Neue Anfrage{courseTitle ? <> für <strong>{courseTitle}</strong></> : null}. Wie möchtest du reagieren?
      </p>

      <a
        href={unlockHref}
        className="mb-3 block w-full rounded-lg bg-primary py-3 text-center font-bold text-white transition hover:bg-orange-600"
      >
        Kontaktdaten freischalten{priceLabel ? ` (${priceLabel})` : ''}
      </a>

      <div className="space-y-3">
        <Section
          id="lead-reply"
          icon={MessageSquare}
          title="Kurze Rückfrage kostenlos beantworten (ohne Kontaktdaten)"
          open={replyOpen}
          onToggle={() => setReplyOpen((open) => !open)}
        >
          {reply.status === 'sent' && (
            <p className="text-sm text-green-700" role="status">
              Deine Antwort wurde an die interessierte Person gesendet. Die Anfrage kannst du weiterhin freischalten.
            </p>
          )}
          {reply.status === 'done-before' && (
            <p className="text-sm text-gray-600" role="status">
              Du hast auf diese Anfrage bereits kostenlos geantwortet{state.lead?.repliedAt ? ` (am ${formatDate(state.lead.repliedAt)})` : ''}.
              Für weiteren Austausch kannst du die Kontaktdaten freischalten.
            </p>
          )}
          {(reply.status === 'idle' || reply.status === 'sending') && (
            <form onSubmit={submitReply} noValidate>
              <p id="lead-reply-notice" className="mb-3 rounded-lg border border-orange-200 bg-orange-50 p-3 text-xs text-gray-700">
                {LEAD_FREE_REPLY_NOTICE}
              </p>
              <label htmlFor="lead-reply-text" className="mb-1 block text-sm font-semibold text-gray-700">Deine Kurzantwort</label>
              <textarea
                id="lead-reply-text"
                rows={4}
                maxLength={LEAD_FREE_REPLY_MAX_LENGTH}
                value={replyText}
                onChange={(event) => {
                  setReplyText(event.target.value.slice(0, LEAD_FREE_REPLY_MAX_LENGTH));
                  if (reply.error) setReply({ status: 'idle', error: null });
                }}
                aria-describedby="lead-reply-notice lead-reply-count"
                aria-invalid={reply.error ? 'true' : undefined}
                disabled={reply.status === 'sending'}
                placeholder="z. B. Ja, der Kurs eignet sich auch für Anfänger. Material ist inbegriffen."
                className={`w-full rounded-lg border p-3 text-base outline-none transition focus:border-primary ${reply.error ? 'border-red-500' : 'border-gray-300'}`}
              />
              <p id="lead-reply-count" className="mt-1 text-right text-xs text-gray-500">{remaining} Zeichen übrig</p>
              {reply.error && (
                <p role="alert" className="mt-2 flex items-start gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-700">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{reply.error}</span>
                </p>
              )}
              <button
                type="submit"
                disabled={reply.status === 'sending'}
                className="mt-3 w-full rounded-lg border-2 border-primary py-2.5 font-bold text-primary transition hover:bg-orange-50 disabled:opacity-60"
              >
                {reply.status === 'sending' ? 'Wird geprüft und gesendet …' : 'Kurzantwort kostenlos senden'}
              </button>
              <p className="mt-2 text-xs text-gray-500">Höchstens eine Kurzantwort pro Anfrage. Die Anfrage bleibt danach freischaltbar.</p>
            </form>
          )}
        </Section>

        <Section
          id="lead-decline"
          icon={XCircle}
          title="Anfrage kostenlos absagen"
          open={declineOpen}
          onToggle={() => setDeclineOpen((open) => !open)}
        >
          <p className="mb-4 text-sm text-gray-600">
            Die interessierte Person erhält von KursNavi automatisch eine freundliche, neutrale Absage mit Vorschlägen für andere Kurse. Für dich ist das kostenlos.
          </p>
          <form onSubmit={submitDecline}>
            <fieldset className="mb-4" disabled={submitting}>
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
              className="w-full rounded-lg bg-gray-700 py-2.5 font-bold text-white transition hover:bg-gray-800 disabled:opacity-60"
            >
              {submitting ? 'Wird abgesagt …' : 'Anfrage jetzt kostenlos absagen'}
            </button>
            <p className="text-xs text-gray-500 text-center mt-3">Nach der Absage kann die Anfrage nicht mehr freigeschaltet werden.</p>
          </form>
        </Section>
      </div>
    </Shell>
  );
}
