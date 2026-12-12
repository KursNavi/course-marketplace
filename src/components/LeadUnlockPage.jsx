import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle, Loader, Lock, Mail, Phone, User } from 'lucide-react';
import { formatChfAmount } from '../lib/leadPaywall';

const MAX_PENDING_RETRIES = 5;

function readParams(search) {
  const params = new URLSearchParams(search);
  return {
    token: params.get('token') || '',
    sessionId: params.get('session_id') || '',
    status: params.get('status') || '',
  };
}

function goTo(path, view, setView) {
  window.history.pushState({ view }, document.title, path);
  if (typeof setView === 'function') setView(view);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function useNoIndex(title) {
  useEffect(() => {
    const previousTitle = document.title;
    const existing = Array.from(document.head.querySelectorAll('meta[name="robots"]'));
    const previous = existing.map((tag) => ({ tag, content: tag.getAttribute('content') }));
    existing.forEach((tag) => tag.remove());
    const robots = document.createElement('meta');
    robots.setAttribute('name', 'robots');
    robots.setAttribute('content', 'noindex,nofollow');
    document.head.appendChild(robots);
    document.title = `${title} | KursNavi`;
    return () => {
      robots.remove();
      previous.forEach(({ tag, content }) => {
        if (content === null) tag.removeAttribute('content');
        else tag.setAttribute('content', content);
        document.head.appendChild(tag);
      });
      document.title = previousTitle;
    };
  }, [title]);
}

function Shell({ icon, iconClass, title, children }) {
  return (
    <main className="min-h-[70vh] flex items-center justify-center px-4 py-12">
      <section className="bg-white p-8 rounded-2xl shadow-xl max-w-lg w-full border border-gray-100" aria-labelledby="lead-unlock-title">
        <div className={`w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-5 ${iconClass}`}>{icon}</div>
        <h1 id="lead-unlock-title" className="text-2xl font-bold text-dark mb-4 font-heading text-center">{title}</h1>
        {children}
      </section>
    </main>
  );
}

function ContactRow({ icon: Icon, label, children }) {
  return (
    <div className="flex items-start gap-3 py-2">
      <Icon className="w-5 h-5 mt-0.5 text-primary shrink-0" aria-hidden="true" />
      <div className="min-w-0">
        <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">{label}</p>
        <div className="text-gray-900 break-words">{children}</div>
      </div>
    </div>
  );
}

export default function LeadUnlockPage({ setView }) {
  const [{ token, sessionId, status }] = useState(() => readParams(window.location.search));
  const [state, setState] = useState(sessionId && token ? { phase: 'loading' } : { phase: 'static' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!sessionId || !token) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/lead-unlock', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token, sessionId }),
        });
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          setState({ phase: 'error', message: data.error || 'Die Freischaltung konnte nicht geladen werden.' });
          return;
        }
        if (data.paymentPending && attempt < MAX_PENDING_RETRIES) {
          setState({ phase: 'loading', lead: data.lead });
          setTimeout(() => !cancelled && setAttempt((n) => n + 1), 2000);
          return;
        }
        if (data.contact) {
          setState({ phase: 'unlocked', lead: data.lead, contact: data.contact });
          return;
        }
        setState({ phase: data.paymentPending ? 'pending' : 'unlocked-no-contact', lead: data.lead });
      } catch {
        if (!cancelled) setState({ phase: 'error', message: 'Verbindung fehlgeschlagen. Bitte lade die Seite neu.' });
      }
    })();
    return () => { cancelled = true; };
  }, [token, sessionId, attempt]);

  const title = state.phase === 'unlocked' ? 'Kontaktdaten freigeschaltet' : 'Anfrage freischalten';
  useNoIndex(title);

  const retryUrl = token ? `/api/lead-unlock?token=${encodeURIComponent(token)}` : null;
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
      <Shell icon={<Loader className="w-9 h-9 animate-spin" aria-hidden="true" />} iconClass="bg-orange-50 text-primary" title="Zahlung wird geprüft …">
        <p className="text-gray-600 text-center">Einen Moment bitte, wir schalten die Kontaktdaten frei.</p>
      </Shell>
    );
  }

  if (state.phase === 'unlocked') {
    const { lead, contact } = state;
    return (
      <Shell icon={<CheckCircle className="w-9 h-9" aria-hidden="true" />} iconClass="bg-green-100 text-green-600" title="Kontaktdaten freigeschaltet">
        <p className="text-gray-600 text-center mb-5">
          Vielen Dank! Hier sind die Kontaktdaten zur Anfrage{lead?.courseTitle ? <> für <strong>{lead.courseTitle}</strong></> : null}.
          Wir haben dir die vollständige Anfrage zusätzlich per E-Mail geschickt.
        </p>
        <div className="rounded-xl border border-gray-200 bg-gray-50 px-5 py-3 divide-y divide-gray-200">
          <ContactRow icon={User} label="Name">{contact.name || '–'}</ContactRow>
          <ContactRow icon={Mail} label="E-Mail">
            {contact.email ? <a className="text-primary font-semibold hover:underline" href={`mailto:${contact.email}`}>{contact.email}</a> : '–'}
          </ContactRow>
          {contact.phone && (
            <ContactRow icon={Phone} label="Telefon">
              <a className="text-primary font-semibold hover:underline" href={`tel:${contact.phone.replace(/[^\d+]/g, '')}`}>{contact.phone}</a>
            </ContactRow>
          )}
        </div>
        {contact.message && (
          <div className="mt-5 rounded-xl border-l-4 border-primary bg-orange-50 px-5 py-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-1">Nachricht</p>
            <p className="text-gray-800 whitespace-pre-line">{contact.message}</p>
          </div>
        )}
        {dashboardButton}
      </Shell>
    );
  }

  if (state.phase === 'error' || status === 'error') {
    return (
      <Shell icon={<AlertCircle className="w-9 h-9" aria-hidden="true" />} iconClass="bg-red-50 text-red-600" title="Das hat nicht geklappt">
        <p className="text-gray-600 text-center mb-4">{state.message || 'Die Freischaltung konnte gerade nicht gestartet werden. Es wurde nichts belastet.'}</p>
        {retryUrl && (
          <a href={retryUrl} className="block w-full text-center bg-primary text-white py-3 rounded-lg font-bold hover:bg-orange-600 transition">Erneut versuchen</a>
        )}
        <p className="text-sm text-gray-500 text-center mt-4">Bei Fragen: <a href="mailto:info@kursnavi.ch" className="text-primary font-semibold hover:underline">info@kursnavi.ch</a></p>
      </Shell>
    );
  }

  if (status === 'invalid' || (!token && !status)) {
    return (
      <Shell icon={<AlertCircle className="w-9 h-9" aria-hidden="true" />} iconClass="bg-gray-100 text-gray-500" title="Link ungültig">
        <p className="text-gray-600 text-center">Dieser Freischalt-Link ist ungültig oder abgelaufen. Deine Anfragen findest du jederzeit im Dashboard.</p>
        {dashboardButton}
      </Shell>
    );
  }

  if (status === 'cancelled') {
    return (
      <Shell icon={<Lock className="w-9 h-9" aria-hidden="true" />} iconClass="bg-orange-50 text-primary" title="Zahlung abgebrochen">
        <p className="text-gray-600 text-center mb-4">Es wurde nichts belastet. Die Anfrage bleibt gespeichert – du kannst sie jederzeit freischalten.</p>
        {retryUrl && (
          <a href={retryUrl} className="block w-full text-center bg-primary text-white py-3 rounded-lg font-bold hover:bg-orange-600 transition">Kontaktdaten jetzt freischalten</a>
        )}
        {dashboardButton}
      </Shell>
    );
  }

  if (state.phase === 'pending') {
    return (
      <Shell icon={<Loader className="w-9 h-9" aria-hidden="true" />} iconClass="bg-orange-50 text-primary" title="Zahlung in Bearbeitung">
        <p className="text-gray-600 text-center">Deine Zahlung ist noch nicht bestätigt. Sobald sie eingeht, schicken wir dir die vollständige Anfrage automatisch per E-Mail.</p>
        {dashboardButton}
      </Shell>
    );
  }

  // already / unlocked-no-contact / Seite ohne Zahlung
  return (
    <Shell icon={<CheckCircle className="w-9 h-9" aria-hidden="true" />} iconClass="bg-green-100 text-green-600" title="Bereits freigeschaltet">
      <p className="text-gray-600 text-center">
        Diese Anfrage ist bereits freigeschaltet{state.lead?.priceCents ? ` (CHF ${formatChfAmount(state.lead.priceCents)})` : ''}.
        Die Kontaktdaten findest du in deiner E-Mail und im Dashboard unter «Abonnement & Anfragen».
      </p>
      {dashboardButton}
    </Shell>
  );
}
