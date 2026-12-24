import React, { useEffect, useMemo, useState } from 'react';
import {
  BadgeCheck, Briefcase, Calendar, CheckCircle, Clock, Linkedin, Loader, MapPin, Monitor, ShieldCheck, Star, Users,
} from 'lucide-react';
import { BASE_URL, CANONICAL_BASE_URL } from '../lib/siteConfig';
import { removeSession } from '../lib/safeStorage';
import { getBoxPaymentNotice, getBoxSlugFromPath, resolveBoxRef, submitBoxReservation } from '../lib/boxCourseClient';
import {
  BOX_REF_STORAGE_PREFIX,
  boxFormatLabel,
  boxLocationLabel,
  buildBoxCourseJsonLd,
  buildBoxCoursePath,
  buildBoxProgress,
  buildEmployerEmailTemplate,
  excerptText,
  boxSessionCount,
  formatBoxDateLong,
  formatBoxDuration,
  formatBoxSessions,
  formatBoxTimeRange,
} from '../lib/boxCoursePublic';
import BoxCopyButton from './BoxCopyButton';

function setHead({ title, description, canonical }) {
  document.title = title;
  const ensure = (selector, create) => {
    let el = document.querySelector(selector);
    if (!el) {
      el = create();
      document.head.appendChild(el);
    }
    return el;
  };
  ensure('meta[name="description"]', () => Object.assign(document.createElement('meta'), { name: 'description' })).content = description;
  ensure('link[rel="canonical"]', () => Object.assign(document.createElement('link'), { rel: 'canonical' })).href = canonical;
}

function Stars({ value, className = 'h-4 w-4' }) {
  const rounded = Math.round(Number(value) || 0);
  return (
    <span className="inline-flex" aria-label={`${value} von 5 Sternen`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Star key={n} className={`${className} ${n <= rounded ? 'fill-amber-400 text-amber-400' : 'text-gray-300'}`} />
      ))}
    </span>
  );
}

function ProgressBar({ progress }) {
  return (
    <div data-testid="box-progress">
      <p className={`text-sm font-bold ${progress.secured ? 'text-emerald-700' : 'text-dark'}`}>
        {progress.secured && <CheckCircle className="mr-1 inline h-4 w-4 align-[-2px]" />}
        {progress.headline}
      </p>
      <div
        className="relative mt-2 h-3 w-full overflow-hidden rounded-full bg-gray-200"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={progress.max}
        aria-valuenow={progress.reserved}
        aria-label="Reservierte Plätze"
      >
        <div
          className={`h-full rounded-full ${progress.secured ? 'bg-emerald-500' : 'bg-primary'}`}
          style={{ width: `${Math.max(progress.percentOfMax, progress.reserved > 0 ? 4 : 0)}%` }}
        />
        {!progress.secured && (
          <div className="absolute top-0 h-full w-0.5 bg-dark/60" style={{ left: `${progress.minMarkerPercent}%` }} title="Mindestanzahl" />
        )}
      </div>
      <p className="mt-1.5 text-xs text-gray-600">({progress.detail})</p>
    </div>
  );
}

const INPUT_CLASS = 'mt-1 w-full rounded-xl border border-gray-300 px-3 py-2.5 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30';

const SUBMIT_LABELS = {
  reserve: 'Kostenlos reservieren',
  pay: 'Weiter zur Zahlung (TWINT / Karte)',
  waitlist: 'Auf die Warteliste',
};

/**
 * Reservierungsformular. Sendet an /api/box/reserve; der Server rechnet den
 * Preis und entscheidet über Warteliste und Bezahllink.
 *  mode «reserve»: Kurs sammelt noch → kostenlos reservieren
 *  mode «pay»:     Kurs findet statt → nach dem Absenden direkt zur Zahlung
 *  mode «waitlist»: Kurs ist voll
 */
function ReservationForm({ sourceRef, mode, onReserve, onReserved, onNavigate }) {
  const waitlist = mode === 'waitlist';
  const [form, setForm] = useState({ name: '', email: '', phone: '', company: '', website: '' });
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const set = (field) => (e) => setForm((prev) => ({ ...prev, [field]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    if (sending) return;
    if (form.name.trim().length < 2 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(form.email.trim())) {
      setError('Bitte gib deinen Namen und eine gültige E-Mail-Adresse ein.');
      return;
    }
    setError('');
    setSending(true);
    const response = await onReserve({ ...form, name: form.name.trim(), email: form.email.trim() });
    setSending(false);
    if (response?.ok) {
      setResult(response);
      onReserved?.(response);
      // Kurs findet schon statt: ohne Umweg weiter zu Stripe (TWINT/Karte).
      if (mode === 'pay' && response.pay_url) (onNavigate || ((url) => window.location.assign(url)))(response.pay_url);
    }
    else setError(response?.message || 'Die Reservierung hat nicht geklappt. Bitte versuche es erneut.');
  };

  if (result) {
    return (
      <div className="mt-4 rounded-xl bg-emerald-50 p-4 text-sm text-emerald-900" role="status" data-testid="box-reservation-success" data-status={result.status}>
        <p className="flex gap-2 font-semibold"><CheckCircle className="mt-0.5 h-5 w-5 shrink-0" /><span>{result.message}</span></p>
        {result.pay_url && (
          <a
            href={result.pay_url}
            className="mt-4 flex w-full items-center justify-center rounded-full bg-primary px-6 py-3 text-base font-bold text-white hover:bg-orange-600"
            data-testid="box-pay-now"
          >
            Jetzt mit TWINT oder Karte buchen
          </a>
        )}
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="mt-4 space-y-3" data-testid="box-reservation-form" data-source-ref={sourceRef} noValidate>
      {waitlist && (
        <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900" data-testid="box-waitlist-hint">
          Der Kurs ist ausgebucht. Trag dich kostenlos auf die Warteliste ein – wird ein Platz frei, melden wir uns.
        </p>
      )}
      <div>
        <label htmlFor="box-res-name" className="block text-sm font-semibold text-gray-700">Vor- und Nachname</label>
        <input id="box-res-name" autoComplete="name" value={form.name} onChange={set('name')} className={INPUT_CLASS} />
      </div>
      <div>
        <label htmlFor="box-res-email" className="block text-sm font-semibold text-gray-700">E-Mail</label>
        <input id="box-res-email" type="email" autoComplete="email" value={form.email} onChange={set('email')} className={INPUT_CLASS} />
      </div>
      <div>
        <label htmlFor="box-res-phone" className="block text-sm font-semibold text-gray-700">Handynummer <span className="font-normal text-gray-500">(optional)</span></label>
        <input id="box-res-phone" type="tel" autoComplete="tel" value={form.phone} onChange={set('phone')} className={INPUT_CLASS} />
      </div>
      <div>
        <label htmlFor="box-res-company" className="block text-sm font-semibold text-gray-700">Firma <span className="font-normal text-gray-500">(optional, für die Spesenquittung)</span></label>
        <input id="box-res-company" autoComplete="organization" value={form.company} onChange={set('company')} className={INPUT_CLASS} />
      </div>
      {/* Honeypot gegen Bots — für Menschen unsichtbar */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label htmlFor="box-res-website">Website</label>
        <input id="box-res-website" tabIndex={-1} autoComplete="off" value={form.website} onChange={set('website')} />
      </div>
      <button type="submit" disabled={sending} className="w-full rounded-full bg-primary px-6 py-3 font-bold text-white hover:bg-orange-600 disabled:opacity-60">
        {sending ? 'Wird gesendet…' : SUBMIT_LABELS[mode]}
      </button>
      {error && <p className="rounded-xl bg-orange-50 p-3 text-sm text-orange-900" role="alert">{error}</p>}
    </form>
  );
}

const NOTICE_TONES = {
  success: 'bg-emerald-50 text-emerald-900 border-emerald-200',
  info: 'bg-blue-50 text-blue-950 border-blue-200',
  warn: 'bg-amber-50 text-amber-900 border-amber-200',
};

export default function BoxCoursePage({ slug: slugProp, fetchImpl, onReserve, onNavigate }) {
  const slug = useMemo(() => slugProp || getBoxSlugFromPath(), [slugProp]);
  const [ref] = useState(() => (slug ? resolveBoxRef(slug) : null));
  const [notice] = useState(() => getBoxPaymentNotice());
  const [state, setState] = useState(() => ({ status: slug ? 'loading' : 'not-found', data: null }));
  const [showForm, setShowForm] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const reserve = onReserve || ((form) => submitBoxReservation({ slug, ref, form }, fetchImpl || window.fetch.bind(window)));

  // Nach erfolgreicher Reservation: Fortschritt sofort lokal nachführen und
  // danach die frischen Zahlen vom Server holen (kein Cache mehr).
  const handleReserved = (result) => {
    if (['reserved', 'payment_sent'].includes(result?.status)) {
      setState((prev) => {
        if (!prev.data) return prev;
        // Bezahllink gibt es nur für bestätigte Kurse → dann stimmt «Durchführung gesichert».
        const confirmed = result.course_confirmed || result.status === 'payment_sent';
        const course = confirmed ? { ...prev.data.course, status: 'confirmed' } : prev.data.course;
        return { ...prev, data: { ...prev.data, course, progress: buildBoxProgress(course, prev.data.progress.reserved + 1) } };
      });
    }
    setReloadKey((k) => k + 1);
  };

  useEffect(() => {
    let active = true;
    if (!slug) return undefined;
    const params = new URLSearchParams({ slug });
    if (ref) params.set('ref', ref);
    (fetchImpl || window.fetch.bind(window))(`/api/box-course?${params.toString()}`)
      .then(async (response) => {
        if (!active) return;
        if (response.status === 404) {
          setState({ status: 'not-found', data: null });
          return;
        }
        const data = await response.json().catch(() => null);
        if (!response.ok || !data?.course) throw new Error('unavailable');
        // Code passt nicht (mehr) zu diesem Kurs → vergessen.
        if (ref && !data.via_ref) removeSession(`${BOX_REF_STORAGE_PREFIX}${slug}`);
        setState({ status: 'ready', data });
      })
      .catch(() => { if (active) setState({ status: 'error', data: null }); });
    return () => { active = false; };
  }, [slug, ref, fetchImpl, reloadKey]);

  const data = state.data;

  useEffect(() => {
    if (!data?.course) return;
    setHead({
      title: `${data.course.title} – Live-Praxiskurs | KursNavi`,
      description: excerptText(`${formatBoxDateLong(data.course.start_at)} · ${data.price.label}. ${data.course.description}`, 300),
      canonical: `${CANONICAL_BASE_URL}${buildBoxCoursePath(data.course.slug)}`,
    });
  }, [data]);

  // Strukturierte Daten (EducationEvent mit Endpreis CHF). Der Server setzt
  // denselben Block bereits ins HTML; hier ersetzen statt verdoppeln und beim
  // Verlassen der Seite wieder entfernen.
  useEffect(() => {
    const schema = data?.course ? buildBoxCourseJsonLd(data, { baseUrl: CANONICAL_BASE_URL }) : null;
    if (!schema) return undefined;
    document
      .querySelectorAll('script[type="application/ld+json"][data-prerender-jsonld], script[type="application/ld+json"][data-box-jsonld]')
      .forEach((node) => node.remove());
    const script = document.createElement('script');
    script.type = 'application/ld+json';
    script.setAttribute('data-box-jsonld', '');
    // textContent wird nicht als HTML gelesen — kein Escaping nötig.
    script.textContent = JSON.stringify(schema);
    document.head.appendChild(script);
    return () => { script.remove(); };
  }, [data]);

  if (state.status === 'loading') {
    return <div className="flex justify-center py-24"><Loader className="h-8 w-8 animate-spin text-primary" /></div>;
  }
  if (state.status === 'not-found') {
    return (
      <div className="mx-auto max-w-xl px-4 py-20 text-center" data-testid="box-course-not-found">
        {notice && (
          <p className={`mb-6 rounded-xl border p-3 text-sm font-semibold ${NOTICE_TONES[notice.tone]}`} role="status" data-testid="box-payment-notice" data-notice={notice.key}>
            {notice.text}
          </p>
        )}
        <h1 className="text-2xl font-bold text-dark">Kurs nicht gefunden</h1>
        <p className="mt-3 text-gray-600">Dieser Kurs ist nicht (mehr) verfügbar oder der Link ist unvollständig.</p>
        <a href="/search" className="mt-6 inline-flex rounded-full bg-primary px-6 py-3 font-bold text-white hover:bg-orange-600">Andere Kurse entdecken</a>
      </div>
    );
  }
  if (state.status === 'error') {
    return (
      <div className="mx-auto max-w-xl px-4 py-20 text-center" data-testid="box-course-error">
        <h1 className="text-2xl font-bold text-dark">Kurs konnte nicht geladen werden</h1>
        <p className="mt-3 text-gray-600">Bitte lade die Seite in einem Moment neu.</p>
      </div>
    );
  }

  const { course, tutor, reviews, progress, price } = data;
  const isOnline = course.location_mode === 'online';
  const bookable = course.status === 'gathering' || course.status === 'confirmed';
  const formMode = progress.full ? 'waitlist' : (course.status === 'confirmed' ? 'pay' : 'reserve');
  const pageUrl = `${BASE_URL}${buildBoxCoursePath(course.slug)}${data.via_ref && ref ? `?ref=${ref}` : ''}`;
  const employerTemplate = () => buildEmployerEmailTemplate(course, { priceLabel: price.label, url: pageUrl });
  const outcomes = (course.learning_outcomes || []).filter(Boolean);
  const initials = String(tutor?.display_name || '?').split(/\s+/).map((p) => p[0]).join('').slice(0, 2).toUpperCase();

  return (
    <div className="bg-beige pb-16" data-testid="box-course-page">
      <div className="mx-auto max-w-5xl px-4 pt-6 sm:pt-10">
        {notice && (
          <p className={`mb-4 rounded-xl border p-3 text-sm font-semibold ${NOTICE_TONES[notice.tone]}`} role="status" data-testid="box-payment-notice" data-notice={notice.key}>
            {notice.text}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
          <span className="inline-flex items-center gap-1 rounded-full bg-white px-3 py-1 text-gray-700 shadow-sm">
            {isOnline ? <Monitor className="h-3.5 w-3.5" /> : <MapPin className="h-3.5 w-3.5" />}
            {boxFormatLabel(course.location_mode)}
          </span>
          <span className="rounded-full bg-primaryLight px-3 py-1 text-orange-800">Live-Praxiskurs</span>
        </div>
        <h1 className="mt-3 text-3xl font-bold leading-tight text-dark sm:text-4xl" data-testid="box-course-title">{course.title}</h1>

        <ul className="mt-4 grid gap-2 text-sm text-gray-700 sm:grid-cols-2">
          <li className="flex items-start gap-2"><Calendar className="mt-0.5 h-4 w-4 shrink-0 text-primary" /><span data-testid="box-course-when">{boxSessionCount(course) > 1 ? 'Start: ' : ''}{formatBoxDateLong(course.start_at)}, {formatBoxTimeRange(course.start_at, course.duration_minutes)}</span></li>
          <li className="flex items-start gap-2"><Clock className="mt-0.5 h-4 w-4 shrink-0 text-primary" /><span data-testid="box-course-duration">{boxSessionCount(course) > 1 ? formatBoxSessions(course) : `Dauer: ${formatBoxDuration(course.duration_minutes)}`}</span></li>
          <li className="flex items-start gap-2">
            {isOnline ? <Monitor className="mt-0.5 h-4 w-4 shrink-0 text-primary" /> : <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-primary" />}
            <span>{boxLocationLabel(course)}{isOnline ? ' – den Zugangslink erhältst du nach der Zahlung' : ''}</span>
          </li>
          <li className="flex items-start gap-2"><Users className="mt-0.5 h-4 w-4 shrink-0 text-primary" /><span>Kleine Gruppe: {course.min_participants}–{course.max_participants} Personen</span></li>
        </ul>

        <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_360px]">
          {/* Preis, Fortschritt, Reservieren — auf dem Handy zuerst */}
          <aside className="lg:order-2">
            <div className="rounded-2xl bg-white p-5 shadow-sm lg:sticky lg:top-24" data-testid="box-price-card">
              <p className="text-4xl font-bold text-dark" data-testid="box-price">{price.label}</p>
              <p className={`mt-1 text-sm ${data.via_ref ? 'font-semibold text-emerald-700' : 'text-gray-600'}`} data-testid="box-price-note">{price.note}</p>

              <div className="mt-5"><ProgressBar progress={progress} /></div>

              {bookable ? (
                <>
                  {!showForm && (
                    <button
                      type="button"
                      onClick={() => setShowForm(true)}
                      className="mt-5 w-full rounded-full bg-primary px-6 py-3.5 text-lg font-bold text-white shadow-sm hover:bg-orange-600"
                      data-testid="box-reserve-button"
                    >
                      {{ waitlist: 'Auf die Warteliste setzen', pay: 'Jetzt mit TWINT oder Karte buchen', reserve: 'Platz kostenlos reservieren' }[formMode]}
                    </button>
                  )}
                  {showForm && <ReservationForm sourceRef={price.sourceRef} mode={formMode} onReserve={reserve} onReserved={handleReserved} onNavigate={onNavigate} />}
                  <p className="mt-3 flex gap-2 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900" data-testid="box-risk-promise">
                    <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0" />
                    {formMode === 'pay'
                      ? <span><strong>Durchführung gesichert:</strong> Du bezahlst direkt mit TWINT oder Karte. Sagt die Kursleitung ab, erhältst du den vollen Betrag automatisch zurück.</span>
                      : <span><strong>CHF 0 Risiko:</strong> Du reservierst kostenlos. Bezahlt wird mit TWINT oder Karte erst, sobald genug Teilnehmende dabei sind.</span>}
                  </p>
                </>
              ) : (
                <p className="mt-5 rounded-xl bg-gray-100 p-3 text-sm text-gray-700" data-testid="box-not-bookable">
                  {course.status === 'cancelled' ? 'Dieser Kurs wurde abgesagt.' : 'Für diesen Kurs sind keine Reservierungen mehr möglich.'}
                </p>
              )}
            </div>
          </aside>

          <main className="space-y-6 lg:order-1">
            {course.description && (
              <section className="rounded-2xl bg-white p-5 shadow-sm sm:p-6">
                <h2 className="text-lg font-bold text-dark">Darum geht es</h2>
                <p className="mt-2 whitespace-pre-line text-gray-700">{course.description}</p>
              </section>
            )}

            {outcomes.length > 0 && (
              <section className="rounded-2xl bg-white p-5 shadow-sm sm:p-6" data-testid="box-outcomes">
                <h2 className="text-lg font-bold text-dark">Das nimmst du mit</h2>
                <ul className="mt-3 space-y-2">
                  {outcomes.map((o) => (
                    <li key={o} className="flex gap-2 text-gray-700"><CheckCircle className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" /><span>{o}</span></li>
                  ))}
                </ul>
                <p className="mt-4 text-xs text-gray-500">Nach dem Kurs erhältst du eine Teilnahmebestätigung.</p>
              </section>
            )}

            {tutor && (
              <section className="rounded-2xl bg-white p-5 shadow-sm sm:p-6" data-testid="box-tutor">
                <h2 className="text-lg font-bold text-dark">Deine Kursleitung</h2>
                <div className="mt-4 flex items-start gap-4">
                  {tutor.photo_url ? (
                    <img src={tutor.photo_url} alt={`Foto von ${tutor.display_name}`} className="h-20 w-20 shrink-0 rounded-full object-cover" loading="lazy" />
                  ) : (
                    <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-full bg-primaryLight text-2xl font-bold text-primary" aria-hidden="true">{initials}</div>
                  )}
                  <div className="min-w-0">
                    <p className="text-lg font-bold text-dark">{tutor.display_name}</p>
                    {tutor.headline && <p className="text-sm text-gray-600">{tutor.headline}</p>}
                    <div className="mt-2 flex flex-wrap gap-2">
                      {tutor.verified && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold text-emerald-800" data-testid="box-verified-badge">
                          <BadgeCheck className="h-4 w-4" /> Geprüfter Praktiker
                        </span>
                      )}
                      {tutor.linkedin_url && (
                        <a href={tutor.linkedin_url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 rounded-full bg-[#0A66C2] px-3 py-1 text-xs font-bold text-white hover:opacity-90" data-testid="box-linkedin">
                          <Linkedin className="h-3.5 w-3.5" /> LinkedIn-Profil
                        </a>
                      )}
                    </div>
                  </div>
                </div>
                {tutor.bio && <p className="mt-4 whitespace-pre-line text-gray-700">{tutor.bio}</p>}

                <div className="mt-5 border-t border-gray-100 pt-4" data-testid="box-reviews">
                  {reviews.count > 0 ? (
                    <>
                      <p className="flex items-center gap-2 text-sm font-semibold text-dark">
                        <Stars value={reviews.average} /> {reviews.average.toLocaleString('de-CH')} von 5 · {reviews.count} {reviews.count === 1 ? 'Bewertung' : 'Bewertungen'} aus abgeschlossenen Kursen
                      </p>
                      <ul className="mt-3 space-y-3">
                        {reviews.latest.map((r, i) => (
                          <li key={`${r.created_at}-${i}`} className="rounded-xl bg-gray-50 p-3 text-sm text-gray-700">
                            <Stars value={r.rating} className="h-3.5 w-3.5" />
                            <p className="mt-1">«{r.comment}»</p>
                            {r.reviewer_first_name && <p className="mt-1 text-xs text-gray-500">– {r.reviewer_first_name}</p>}
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : (
                    <p className="text-sm text-gray-600">Noch keine Bewertungen – bewerten können nur Teilnehmende, die einen Kurs bezahlt und besucht haben.</p>
                  )}
                </div>
              </section>
            )}

            <section className="rounded-2xl border border-blue-100 bg-blue-50 p-5 sm:p-6" data-testid="box-employer-box">
              <p className="flex gap-2 font-semibold text-blue-950">
                <Briefcase className="mt-0.5 h-5 w-5 shrink-0" />
                <span>Tipp: Weiterbildung über die Firma abrechnen? Du erhältst automatisch eine saubere Spesenquittung als PDF.</span>
              </p>
              <BoxCopyButton
                text={employerTemplate}
                label="E-Mail-Vorlage für deinen Vorgesetzten kopieren"
                copiedLabel="Vorlage kopiert – jetzt ins E-Mail einfügen"
                className="mt-4 w-full sm:w-auto"
                testId="box-employer-copy"
              />
            </section>
          </main>
        </div>
      </div>
    </div>
  );
}
