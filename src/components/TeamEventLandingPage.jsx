import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRight, CheckCircle2, Clock, MapPin, Send, Sparkles, Users } from 'lucide-react';
import { buildCoursePath, CANONICAL_BASE_URL } from '../lib/siteConfig';
import { getPriceLabel } from '../lib/formatPrice';
import { createAnalyticsEventId, getLeadAttribution, trackTeamEventConciergeSubmitted } from '../lib/analytics';
import {
  filterTeamEventCourses,
  LEAD_INTENT_TEAM_EVENT_CONCIERGE,
  TEAM_EVENT_CANTON_FILTERS,
  TEAM_EVENT_FIELD_LIMITS,
  TEAM_EVENT_GROUP_SIZES,
  TEAM_EVENT_LANDING_PATH,
  TEAM_EVENT_LANDING_SEO,
  TEAM_EVENT_REGION_OPTIONS,
  TEAM_EVENT_TOPIC_SUGGESTIONS,
  validateTeamEventConciergeForm,
} from '../lib/teamEventLanding';

const COURSES_PER_PAGE = 12;

const FIELD_IDS = Object.freeze({
  name: 'te-name',
  email: 'te-email',
  region: 'te-region',
  groupSize: 'te-group-size-0',
});

/** Setzt ein Head-Tag und liefert eine Funktion, die den Vorzustand wiederherstellt. */
function setHeadTag(selector, create, attribute, value) {
  let tag = document.head.querySelector(selector);
  const created = !tag;
  const previous = tag?.getAttribute(attribute) ?? null;
  if (!tag) {
    tag = create();
    document.head.appendChild(tag);
  }
  tag.setAttribute(attribute, value);
  return () => {
    if (created) tag.remove();
    else if (previous !== null) tag.setAttribute(attribute, previous);
  };
}

function useTeamEventHead() {
  useEffect(() => {
    const previousTitle = document.title;
    const canonicalUrl = `${CANONICAL_BASE_URL}${TEAM_EVENT_LANDING_PATH}`;
    const meta = (key, value, attr = 'name') => setHeadTag(
      `meta[${attr}="${key}"]`,
      () => { const tag = document.createElement('meta'); tag.setAttribute(attr, key); return tag; },
      'content',
      value
    );

    document.title = TEAM_EVENT_LANDING_SEO.title;
    const restore = [
      setHeadTag('link[rel="canonical"]', () => { const tag = document.createElement('link'); tag.rel = 'canonical'; return tag; }, 'href', canonicalUrl),
      meta('description', TEAM_EVENT_LANDING_SEO.description),
      meta('robots', 'index,follow'),
      meta('og:title', TEAM_EVENT_LANDING_SEO.title, 'property'),
      meta('og:description', TEAM_EVENT_LANDING_SEO.description, 'property'),
      meta('og:url', canonicalUrl, 'property'),
      meta('og:type', 'website', 'property'),
    ];
    return () => {
      document.title = previousTitle;
      restore.forEach((undo) => undo());
    };
  }, []);
}

function FieldError({ id, error }) {
  if (!error) return null;
  return <p id={id} className="mt-1 text-sm text-red-600">{error.message}</p>;
}

function ConciergeForm() {
  const [status, setStatus] = useState('idle');
  const [fieldErrors, setFieldErrors] = useState({});
  const [submitError, setSubmitError] = useState(null);
  const [eventId] = useState(() => createAnalyticsEventId('lead'));

  const clearError = (field) => {
    if (fieldErrors[field]) setFieldErrors(({ [field]: _removed, ...rest }) => rest);
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (status === 'submitting') return;
    const form = event.currentTarget;
    const fd = new FormData(form);
    const values = {
      name: String(fd.get('name') || '').trim(),
      email: String(fd.get('email') || '').trim(),
      region: String(fd.get('region') || ''),
      groupSize: String(fd.get('groupSize') || ''),
    };

    const errors = validateTeamEventConciergeForm(values);
    setFieldErrors(errors);
    setSubmitError(null);
    const invalidFields = Object.keys(errors);
    if (invalidFields.length > 0) {
      form.querySelector(`#${FIELD_IDS[invalidFields[0]]}`)?.focus();
      return;
    }

    setStatus('submitting');
    let responseStatus = 0;
    try {
      const response = await fetch('/api/send-lead', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          intent: LEAD_INTENT_TEAM_EVENT_CONCIERGE,
          ...values,
          topic: String(fd.get('topic') || '').trim(),
          preferredDate: String(fd.get('preferredDate') || '').trim(),
          message: String(fd.get('message') || '').trim(),
          eventId,
          _company: fd.get('_company') || '',
          ...getLeadAttribution(),
        }),
      });
      responseStatus = response.status;
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Anfrage konnte nicht gesendet werden.');
      setStatus('success');
      trackTeamEventConciergeSubmitted(data.event_id || eventId);
    } catch (error) {
      setStatus('idle');
      setSubmitError(responseStatus
        ? (error.message || 'Anfrage konnte nicht gesendet werden. Bitte versuche es erneut.')
        : 'Keine Verbindung. Bitte prüfe deine Internetverbindung und versuche es erneut.');
    }
  };

  if (status === 'success') {
    return (
      <div className="bg-white text-dark rounded-2xl shadow-xl p-6 md:p-8" role="status" data-testid="team-event-success">
        <CheckCircle2 className="w-10 h-10 text-green-600 mb-3" />
        <h2 className="text-2xl font-heading font-bold mb-2">Danke, deine Anfrage ist bei uns!</h2>
        <p className="text-gray-600 leading-relaxed">
          Wir suchen jetzt 2–3 passende Ateliers für deine Gruppe und melden uns in der Regel innert 24–48 Stunden per E-Mail mit konkreten Offerten.
        </p>
      </div>
    );
  }

  const inputClass = (field) => `w-full p-3 text-base bg-gray-50 rounded-lg border focus:bg-white focus:border-primary outline-none transition ${fieldErrors[field] ? 'border-red-500' : 'border-gray-200'}`;
  const describedBy = (field) => (fieldErrors[field] ? `${FIELD_IDS[field]}-error` : undefined);

  return (
    <form
      id="teamevent-anfrage"
      onSubmit={handleSubmit}
      noValidate
      className="bg-white text-dark rounded-2xl shadow-xl p-6 md:p-8 scroll-mt-24"
      data-testid="team-event-form"
    >
      <h2 className="text-2xl font-heading font-bold mb-1">Teamevent unverbindlich anfragen</h2>
      <p className="text-sm text-gray-600 mb-5">Kostenlos – wir schlagen dir 2–3 passende Ateliers vor.</p>

      <input type="text" name="_company" style={{ display: 'none' }} tabIndex="-1" autoComplete="off" aria-hidden="true" />

      <div className="space-y-4">
        <div>
          <label htmlFor={FIELD_IDS.name} className="block text-sm font-semibold mb-1">Name *</label>
          <input id={FIELD_IDS.name} name="name" type="text" autoComplete="name" maxLength={TEAM_EVENT_FIELD_LIMITS.name} aria-invalid={fieldErrors.name ? 'true' : undefined} aria-describedby={describedBy('name')} onInput={() => clearError('name')} className={inputClass('name')} />
          <FieldError id={`${FIELD_IDS.name}-error`} error={fieldErrors.name} />
        </div>

        <div>
          <label htmlFor={FIELD_IDS.email} className="block text-sm font-semibold mb-1">E-Mail *</label>
          <input id={FIELD_IDS.email} name="email" type="email" inputMode="email" autoComplete="email" autoCapitalize="none" spellCheck="false" placeholder="name@firma.ch" aria-invalid={fieldErrors.email ? 'true' : undefined} aria-describedby={describedBy('email')} onInput={() => clearError('email')} className={inputClass('email')} />
          <FieldError id={`${FIELD_IDS.email}-error`} error={fieldErrors.email} />
        </div>

        <div>
          <label htmlFor={FIELD_IDS.region} className="block text-sm font-semibold mb-1">Kanton / Region *</label>
          <select id={FIELD_IDS.region} name="region" defaultValue="" aria-invalid={fieldErrors.region ? 'true' : undefined} aria-describedby={describedBy('region')} onChange={() => clearError('region')} className={inputClass('region')}>
            <option value="" disabled>Bitte wählen</option>
            {TEAM_EVENT_REGION_OPTIONS.map((region) => <option key={region} value={region}>{region}</option>)}
          </select>
          <FieldError id={`${FIELD_IDS.region}-error`} error={fieldErrors.region} />
        </div>

        <fieldset aria-describedby={describedBy('groupSize')}>
          <legend className="block text-sm font-semibold mb-1">Ungefähre Gruppengrösse *</legend>
          <div className="grid grid-cols-3 gap-2">
            {TEAM_EVENT_GROUP_SIZES.map((option, index) => (
              <label key={option.value} className="cursor-pointer">
                <input id={`te-group-size-${index}`} type="radio" name="groupSize" value={option.value} className="peer sr-only" onChange={() => clearError('groupSize')} />
                <span className={`block text-center text-sm font-semibold rounded-lg border px-2 py-2.5 transition peer-checked:border-primary peer-checked:bg-primaryLight peer-checked:text-primary peer-focus-visible:ring-2 peer-focus-visible:ring-primary ${fieldErrors.groupSize ? 'border-red-500' : 'border-gray-200'}`}>
                  {option.label}
                </span>
              </label>
            ))}
          </div>
          <FieldError id={`${FIELD_IDS.groupSize}-error`} error={fieldErrors.groupSize} />
        </fieldset>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="te-topic" className="block text-sm font-semibold mb-1">Wunschthema <span className="font-normal text-gray-500">(optional)</span></label>
            <input id="te-topic" name="topic" type="text" list="te-topic-suggestions" maxLength={TEAM_EVENT_FIELD_LIMITS.topic} placeholder="z. B. Töpfern" className={inputClass('topic')} />
            <datalist id="te-topic-suggestions">
              {TEAM_EVENT_TOPIC_SUGGESTIONS.map((topic) => <option key={topic} value={topic} />)}
            </datalist>
          </div>
          <div>
            <label htmlFor="te-date" className="block text-sm font-semibold mb-1">Ungefähres Datum <span className="font-normal text-gray-500">(optional)</span></label>
            <input id="te-date" name="preferredDate" type="text" maxLength={TEAM_EVENT_FIELD_LIMITS.preferredDate} placeholder="z. B. Ende März" className={inputClass('preferredDate')} />
          </div>
        </div>

        <div>
          <label htmlFor="te-message" className="block text-sm font-semibold mb-1">Nachricht <span className="font-normal text-gray-500">(optional)</span></label>
          <textarea id="te-message" name="message" rows={3} maxLength={TEAM_EVENT_FIELD_LIMITS.message} placeholder="Anlass, Budget, Sprache, besondere Wünsche …" className={inputClass('message')} />
        </div>
      </div>

      {submitError && <p className="mt-4 text-sm text-red-600" role="alert">{submitError}</p>}

      <button type="submit" disabled={status === 'submitting'} className="mt-5 w-full inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-full bg-primary font-bold text-white hover:bg-orange-600 transition-colors disabled:opacity-60">
        {status === 'submitting' ? 'Wird gesendet …' : <>Teamevent unverbindlich anfragen <Send className="w-4 h-4" /></>}
      </button>
      <p className="mt-3 text-xs text-gray-500">
        Wir verwenden deine Angaben nur für diese Anfrage. Mehr dazu in der <a href="/datenschutz" className="underline hover:text-primary">Datenschutzerklärung</a>.
      </p>
    </form>
  );
}

export default function TeamEventLandingPage({ courses = [], loading = false, setView, setSelectedCourse }) {
  useTeamEventHead();
  const [cantonSlug, setCantonSlug] = useState('');
  const [visibleCount, setVisibleCount] = useState(COURSES_PER_PAGE);

  const matchingCourses = useMemo(() => filterTeamEventCourses(courses, cantonSlug), [courses, cantonSlug]);
  const visibleCourses = matchingCourses.slice(0, visibleCount);

  const selectCanton = (slug) => {
    setCantonSlug(slug);
    setVisibleCount(COURSES_PER_PAGE);
  };

  const openCourse = (event, course) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    setSelectedCourse?.(course);
    setView?.('detail');
    window.history.pushState({ view: 'detail' }, '', buildCoursePath(course));
    window.scrollTo(0, 0);
  };

  const scrollToForm = (event) => {
    event.preventDefault();
    document.getElementById('teamevent-anfrage')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    document.getElementById(FIELD_IDS.name)?.focus({ preventScroll: true });
  };

  return (
    <main className="min-h-screen bg-beige" data-testid="team-event-landing">
      <section className="bg-dark text-white">
        <div className="max-w-6xl mx-auto px-4 py-12 md:py-16 grid gap-10 lg:grid-cols-[1fr_440px] lg:items-start">
          <div>
            <p className="text-sm font-semibold tracking-wide uppercase text-orange-200 mb-3">Firmen-Teamevents &amp; Privatgruppen ab 5 Personen</p>
            <h1 className="text-3xl md:text-5xl font-heading font-bold leading-tight">{TEAM_EVENT_LANDING_SEO.heading}</h1>
            <p className="mt-4 text-lg text-gray-200 max-w-2xl">{TEAM_EVENT_LANDING_SEO.subheadline}</p>
            <ul className="mt-8 space-y-3 text-gray-100">
              <li className="flex items-start gap-3"><Users className="w-5 h-5 text-orange-200 shrink-0 mt-0.5" />Für Firmen, Vereine und Privatgruppen ab 5 Personen</li>
              <li className="flex items-start gap-3"><Sparkles className="w-5 h-5 text-orange-200 shrink-0 mt-0.5" />Ausgewählte Ateliers und Werkstätten in der ganzen Schweiz</li>
              <li className="flex items-start gap-3"><Clock className="w-5 h-5 text-orange-200 shrink-0 mt-0.5" />Passende Offerten in der Regel innert 24–48 Stunden</li>
              <li className="flex items-start gap-3"><CheckCircle2 className="w-5 h-5 text-orange-200 shrink-0 mt-0.5" />Unverbindlich und kostenlos</li>
            </ul>
          </div>
          <ConciergeForm />
        </div>
      </section>

      <section className="max-w-6xl mx-auto px-4 py-10 md:py-14" aria-labelledby="te-courses-heading">
        <div className="max-w-3xl mb-6">
          <h2 id="te-courses-heading" className="text-2xl font-heading font-bold text-dark mb-2">Teamevents &amp; Gruppen-Workshops entdecken</h2>
          <p className="text-gray-600 leading-relaxed">Diese Workshops eignen sich für Gruppen. Frage direkt beim Atelier an – oder nutze das Formular oben, und wir stellen dir passende Vorschläge zusammen.</p>
        </div>

        <div className="flex flex-wrap gap-2 mb-6" role="group" aria-label="Nach Kanton filtern">
          {TEAM_EVENT_CANTON_FILTERS.map((filter) => {
            const active = filter.slug === cantonSlug;
            return (
              <button
                key={filter.slug || 'alle'}
                type="button"
                aria-pressed={active}
                onClick={() => selectCanton(filter.slug)}
                className={`px-4 py-2 rounded-full text-sm font-semibold border transition-colors ${active ? 'bg-dark text-white border-dark' : 'bg-white text-dark border-gray-200 hover:border-primary hover:text-primary'}`}
              >
                {filter.label}
              </button>
            );
          })}
        </div>

        {loading && courses.length === 0 ? (
          <p className="text-gray-500" role="status">Workshops werden geladen …</p>
        ) : matchingCourses.length === 0 ? (
          <div className="bg-white border border-gray-100 rounded-2xl p-7 max-w-2xl" data-testid="team-event-empty">
            <h3 className="font-heading font-bold text-dark text-lg">In dieser Region ist gerade kein Gruppen-Workshop online.</h3>
            <p className="text-gray-600 mt-2">Wir kennen trotzdem passende Ateliers – schick uns deine Anfrage, wir melden uns mit Vorschlägen.</p>
            <a href="#teamevent-anfrage" onClick={scrollToForm} className="inline-flex items-center gap-2 mt-4 text-primary font-bold hover:underline">
              Zur Anfrage <ArrowRight className="w-4 h-4" />
            </a>
          </div>
        ) : (
          <>
            <p className="text-sm text-gray-500 mb-4">{matchingCourses.length} {matchingCourses.length === 1 ? 'Workshop' : 'Workshops'}</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5" data-testid="team-event-courses">
              {visibleCourses.map((course) => (
                <a key={course.id} href={buildCoursePath(course)} onClick={(event) => openCourse(event, course)} className="group bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden hover:shadow-lg hover:-translate-y-0.5 transition-all">
                  <div className="h-36 bg-gray-100 overflow-hidden">
                    {course.image_url ? (
                      <img src={course.image_url} alt={course.title || 'Workshop'} className="h-full w-full object-cover group-hover:scale-105 transition-transform duration-300" loading="lazy" decoding="async" />
                    ) : (
                      <div className="h-full flex items-center justify-center text-3xl" aria-hidden="true">🎨</div>
                    )}
                  </div>
                  <div className="p-4">
                    <p className="text-xs text-primary font-semibold mb-1">{course.instructor_name || 'Atelier'}</p>
                    <h3 className="font-heading font-bold text-dark leading-snug line-clamp-2">{course.title}</h3>
                    <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-xs text-gray-500">
                      {course.canton && <span className="inline-flex items-center gap-1"><MapPin className="w-3.5 h-3.5" />{course.canton}</span>}
                      {getPriceLabel(course) && <span>{getPriceLabel(course)}</span>}
                    </div>
                  </div>
                </a>
              ))}
            </div>
            {visibleCount < matchingCourses.length && (
              <div className="mt-8 text-center">
                <button type="button" onClick={() => setVisibleCount((count) => count + COURSES_PER_PAGE)} className="px-6 py-3 rounded-full border border-gray-300 bg-white font-semibold hover:border-primary hover:text-primary transition-colors">
                  Weitere Workshops laden
                </button>
              </div>
            )}
          </>
        )}
      </section>

      <section className="bg-white border-t border-gray-100">
        <div className="max-w-6xl mx-auto px-4 py-10 md:py-14">
          <h2 className="text-2xl font-heading font-bold text-dark mb-6">So funktioniert&apos;s</h2>
          <ol className="grid gap-6 md:grid-cols-3">
            <li className="bg-beige rounded-2xl p-6">
              <p className="text-primary font-bold mb-2">1. Anfrage senden</p>
              <p className="text-gray-600">Gruppengrösse, Region und – wenn du schon eine Idee hast – Thema und Datum angeben.</p>
            </li>
            <li className="bg-beige rounded-2xl p-6">
              <p className="text-primary font-bold mb-2">2. Vorschläge erhalten</p>
              <p className="text-gray-600">Wir stellen dir 2–3 passende Ateliers mit Offerten zusammen, in der Regel innert 24–48 Stunden.</p>
            </li>
            <li className="bg-beige rounded-2xl p-6">
              <p className="text-primary font-bold mb-2">3. Direkt buchen</p>
              <p className="text-gray-600">Du entscheidest in Ruhe und klärst die Details direkt mit dem Atelier deiner Wahl.</p>
            </li>
          </ol>
          <a href="#teamevent-anfrage" onClick={scrollToForm} className="inline-flex items-center gap-2 mt-8 px-6 py-3 rounded-full bg-primary font-bold text-white hover:bg-orange-600 transition-colors">
            Teamevent unverbindlich anfragen <ArrowRight className="w-4 h-4" />
          </a>
        </div>
      </section>
    </main>
  );
}
