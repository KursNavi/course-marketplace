import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Award, Bell, Briefcase, CalendarDays, CheckCircle2, Clock, MapPin, Moon, Send, Sun, Users } from 'lucide-react';
import { buildCoursePath, CANONICAL_BASE_URL } from '../lib/siteConfig';
import { getPriceLabel } from '../lib/formatPrice';
import { createAnalyticsEventId, getLeadAttribution, trackCampFinderSubmitted, trackCampRadarSubscribed } from '../lib/analytics';
import {
  buildCampCantonSeo,
  buildFeriencampsFaqJsonLd,
  CAMP_AGE_GROUPS,
  CAMP_CANTONS,
  CAMP_FINDER_FIELD_LIMITS,
  CAMP_FINDER_FORMATS,
  CAMP_FINDER_HOLIDAYS,
  CAMP_FORMATS,
  CAMP_HOLIDAYS,
  CAMP_INTERESTS,
  CAMP_RADAR_TEXT,
  CAMP_RADAR_TITLE,
  CAMP_REGION_OPTIONS,
  CAMP_REQUESTER_TYPES,
  countCampsByCanton,
  FERIENCAMPS_FAQS,
  filterCampCourses,
  getCampAgeLabel,
  getCampCantonBySlug,
  getCampCantonPath,
  getCampDateLabel,
  getCampFormat,
  getCampFormatLabel,
  isCampPartner,
  MIN_INDEXABLE_CAMP_CANTON_COURSES,
  resolveCampCanton,
  validateCampFinderForm,
  validateCampRadarForm,
} from '../lib/feriencamps';

const COURSES_PER_PAGE = 12;
const FINDER_ID = 'camp-finder';
const RADAR_ID = 'camp-radar';

const FINDER_FIELD_IDS = Object.freeze({
  requesterType: 'cf-requester-0',
  region: 'cf-region',
  holiday: 'cf-holiday-0',
  childAges: 'cf-child-ages',
  format: 'cf-format-0',
  name: 'cf-name',
  email: 'cf-email',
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

const createMeta = (attr, key) => () => { const tag = document.createElement('meta'); tag.setAttribute(attr, key); return tag; };

function useFeriencampsHead(canton) {
  useEffect(() => {
    const seo = buildCampCantonSeo(canton);
    const previousTitle = document.title;
    const canonicalUrl = `${CANONICAL_BASE_URL}${getCampCantonPath(canton?.slug)}`;
    const meta = (key, value, attr = 'name') => setHeadTag(`meta[${attr}="${key}"]`, createMeta(attr, key), 'content', value);

    document.title = seo.title;
    // Vom Build injizierte JSON-LD-Blöcke durch den identischen Laufzeit-Block ersetzen.
    document.querySelectorAll('script[type="application/ld+json"][data-prerender-jsonld]').forEach((tag) => tag.remove());
    const faqScript = document.createElement('script');
    faqScript.type = 'application/ld+json';
    faqScript.setAttribute('data-schema', 'feriencamps-faq');
    faqScript.text = JSON.stringify(buildFeriencampsFaqJsonLd());
    document.head.appendChild(faqScript);

    const restore = [
      setHeadTag('link[rel="canonical"]', () => { const tag = document.createElement('link'); tag.rel = 'canonical'; return tag; }, 'href', canonicalUrl),
      meta('description', seo.description),
      meta('og:title', seo.title, 'property'),
      meta('og:description', seo.description, 'property'),
      meta('og:url', canonicalUrl, 'property'),
      meta('og:type', 'website', 'property'),
    ];
    return () => {
      document.title = previousTitle;
      faqScript.remove();
      restore.forEach((undo) => undo());
    };
  }, [canton]);
}

/** robots erst setzen, wenn die Kurse geladen sind — vorher gilt der Wert aus dem ersten HTML. */
function useRobots(value) {
  useEffect(() => {
    if (!value) return undefined;
    return setHeadTag('meta[name="robots"]', createMeta('name', 'robots'), 'content', value);
  }, [value]);
}

function navigateTo(event, path) {
  if (event && (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return;
  event?.preventDefault();
  window.history.pushState({}, '', path);
  window.dispatchEvent(new Event('locationchange'));
}

function scrollToSection(id, focusId) {
  document.getElementById(id)?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  if (focusId) document.getElementById(focusId)?.focus({ preventScroll: true });
}

function FieldError({ id, error }) {
  if (!error) return null;
  return <p id={id} className="mt-1 text-sm text-red-600">{error.message}</p>;
}

const inputBase = 'w-full p-3 text-base bg-gray-50 rounded-lg border focus:bg-white focus:border-primary outline-none transition';
const pillClass = (hasError) => `block text-center text-sm font-semibold rounded-lg border px-2 py-2.5 transition peer-checked:border-primary peer-checked:bg-primaryLight peer-checked:text-primary peer-focus-visible:ring-2 peer-focus-visible:ring-primary ${hasError ? 'border-red-500' : 'border-gray-200'}`;

function PillGroup({ name, legend, options, value, onChange, error, idPrefix, columns = 'grid-cols-2 sm:grid-cols-3' }) {
  return (
    <fieldset aria-describedby={error ? `${idPrefix}-error` : undefined}>
      <legend className="block text-sm font-semibold mb-1">{legend}</legend>
      <div className={`grid ${columns} gap-2`}>
        {options.map((option, index) => (
          <label key={option.key} className="cursor-pointer">
            <input id={`${idPrefix}-${index}`} type="radio" name={name} value={option.key} checked={value === option.key} onChange={() => onChange(option.key)} className="peer sr-only" />
            <span className={pillClass(Boolean(error))}>{option.label}</span>
          </label>
        ))}
      </div>
      <FieldError id={`${idPrefix}-error`} error={error} />
    </fieldset>
  );
}

function CampFinderForm({ requesterType, setRequesterType, defaultRegion, sourcePath }) {
  const [status, setStatus] = useState('idle');
  const [fieldErrors, setFieldErrors] = useState({});
  const [submitError, setSubmitError] = useState(null);
  const [holiday, setHoliday] = useState('');
  const [format, setFormat] = useState('');
  const [interests, setInterests] = useState([]);
  const [eventId] = useState(() => createAnalyticsEventId('lead'));

  const clearError = (field) => {
    if (fieldErrors[field]) setFieldErrors(({ [field]: _removed, ...rest }) => rest);
  };
  const toggleInterest = (key) => setInterests((current) => (current.includes(key) ? current.filter((item) => item !== key) : [...current, key]));

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (status === 'submitting') return;
    const form = event.currentTarget;
    const fd = new FormData(form);
    const values = {
      requesterType,
      region: String(fd.get('region') || ''),
      holiday,
      childAges: String(fd.get('childAges') || '').trim(),
      format,
      name: String(fd.get('name') || '').trim(),
      email: String(fd.get('email') || '').trim(),
    };
    const errors = validateCampFinderForm(values);
    setFieldErrors(errors);
    setSubmitError(null);
    const invalid = Object.keys(errors);
    if (invalid.length > 0) {
      form.querySelector(`#${FINDER_FIELD_IDS[invalid[0]]}`)?.focus();
      return;
    }

    setStatus('submitting');
    let responseStatus = 0;
    const intent = CAMP_REQUESTER_TYPES.find((option) => option.key === requesterType)?.intent;
    try {
      const response = await fetch('/api/send-lead', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          intent,
          ...values,
          interests,
          sourcePath,
          eventId,
          _company: fd.get('_company') || '',
          ...getLeadAttribution(),
        }),
      });
      responseStatus = response.status;
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Anfrage konnte nicht gesendet werden.');
      setStatus('success');
      trackCampFinderSubmitted(data.event_id || eventId, intent);
    } catch (error) {
      setStatus('idle');
      setSubmitError(responseStatus
        ? (error.message || 'Anfrage konnte nicht gesendet werden. Bitte versuche es erneut.')
        : 'Keine Verbindung. Bitte prüfe deine Internetverbindung und versuche es erneut.');
    }
  };

  if (status === 'success') {
    return (
      <div className="bg-white rounded-2xl shadow-xl p-6 md:p-8" role="status" data-testid="camp-finder-success">
        <CheckCircle2 className="w-10 h-10 text-green-600 mb-3" />
        <h3 className="text-2xl font-heading font-bold mb-2">Danke, deine Anfrage ist bei uns!</h3>
        <p className="text-gray-600 leading-relaxed">Wir melden uns in der Regel innert 24–48 Stunden mit 2–3 passenden Camp-Vorschlägen per E-Mail.</p>
      </div>
    );
  }

  const inputClass = (field) => `${inputBase} ${fieldErrors[field] ? 'border-red-500' : 'border-gray-200'}`;
  const describedBy = (field) => (fieldErrors[field] ? `${FINDER_FIELD_IDS[field]}-error` : undefined);

  return (
    <form onSubmit={handleSubmit} noValidate className="bg-white text-dark rounded-2xl shadow-xl p-6 md:p-8" data-testid="camp-finder-form">
      <input type="text" name="_company" style={{ display: 'none' }} tabIndex="-1" autoComplete="off" aria-hidden="true" />
      <div className="space-y-4">
        <PillGroup
          name="requesterType"
          legend="Wer fragt an? *"
          options={CAMP_REQUESTER_TYPES}
          value={requesterType}
          onChange={(key) => { setRequesterType(key); clearError('requesterType'); }}
          error={fieldErrors.requesterType}
          idPrefix="cf-requester"
          columns="grid-cols-1 sm:grid-cols-3"
        />

        <div>
          <label htmlFor={FINDER_FIELD_IDS.region} className="block text-sm font-semibold mb-1">Kanton / Region *</label>
          <select id={FINDER_FIELD_IDS.region} name="region" key={defaultRegion} defaultValue={defaultRegion || ''} aria-invalid={fieldErrors.region ? 'true' : undefined} aria-describedby={describedBy('region')} onChange={() => clearError('region')} className={inputClass('region')}>
            <option value="" disabled>Bitte wählen</option>
            {CAMP_REGION_OPTIONS.map((region) => <option key={region} value={region}>{region}</option>)}
          </select>
          <FieldError id={`${FINDER_FIELD_IDS.region}-error`} error={fieldErrors.region} />
        </div>

        <PillGroup
          name="holiday"
          legend="Gewünschte Ferienzeit *"
          options={CAMP_FINDER_HOLIDAYS}
          value={holiday}
          onChange={(key) => { setHoliday(key); clearError('holiday'); }}
          error={fieldErrors.holiday}
          idPrefix="cf-holiday"
        />

        <div>
          <label htmlFor={FINDER_FIELD_IDS.childAges} className="block text-sm font-semibold mb-1">Alter des Kindes / der Kinder *</label>
          <input id={FINDER_FIELD_IDS.childAges} name="childAges" type="text" maxLength={CAMP_FINDER_FIELD_LIMITS.childAges} placeholder="z. B. 8 und 11 Jahre" aria-invalid={fieldErrors.childAges ? 'true' : undefined} aria-describedby={describedBy('childAges')} onInput={() => clearError('childAges')} className={inputClass('childAges')} />
          <FieldError id={`${FINDER_FIELD_IDS.childAges}-error`} error={fieldErrors.childAges} />
        </div>

        <PillGroup
          name="format"
          legend="Format *"
          options={CAMP_FINDER_FORMATS}
          value={format}
          onChange={(key) => { setFormat(key); clearError('format'); }}
          error={fieldErrors.format}
          idPrefix="cf-format"
          columns="grid-cols-3"
        />

        <fieldset>
          <legend className="block text-sm font-semibold mb-1">Interessen <span className="font-normal text-gray-500">(optional)</span></legend>
          <div className="flex flex-wrap gap-2">
            {CAMP_INTERESTS.map((option) => {
              const active = interests.includes(option.key);
              return (
                <button key={option.key} type="button" aria-pressed={active} onClick={() => toggleInterest(option.key)} className={`px-3 py-2 rounded-full text-sm font-semibold border transition-colors ${active ? 'border-primary bg-primaryLight text-primary' : 'border-gray-200 bg-white text-dark hover:border-primary'}`}>
                  {option.label}
                </button>
              );
            })}
          </div>
        </fieldset>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor={FINDER_FIELD_IDS.name} className="block text-sm font-semibold mb-1">Name *</label>
            <input id={FINDER_FIELD_IDS.name} name="name" type="text" autoComplete="name" maxLength={CAMP_FINDER_FIELD_LIMITS.name} aria-invalid={fieldErrors.name ? 'true' : undefined} aria-describedby={describedBy('name')} onInput={() => clearError('name')} className={inputClass('name')} />
            <FieldError id={`${FINDER_FIELD_IDS.name}-error`} error={fieldErrors.name} />
          </div>
          <div>
            <label htmlFor={FINDER_FIELD_IDS.email} className="block text-sm font-semibold mb-1">E-Mail *</label>
            <input id={FINDER_FIELD_IDS.email} name="email" type="email" inputMode="email" autoComplete="email" autoCapitalize="none" spellCheck="false" placeholder="name@beispiel.ch" aria-invalid={fieldErrors.email ? 'true' : undefined} aria-describedby={describedBy('email')} onInput={() => clearError('email')} className={inputClass('email')} />
            <FieldError id={`${FINDER_FIELD_IDS.email}-error`} error={fieldErrors.email} />
          </div>
        </div>
      </div>

      {submitError && <p className="mt-4 text-sm text-red-600" role="alert">{submitError}</p>}

      <button type="submit" disabled={status === 'submitting'} className="mt-5 w-full inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-full bg-primary font-bold text-white hover:bg-orange-600 transition-colors disabled:opacity-60">
        {status === 'submitting' ? 'Wird gesendet …' : <>Passendes Camp finden lassen <Send className="w-4 h-4" /></>}
      </button>
      <p className="mt-3 text-xs text-gray-500">
        Kostenlos und unverbindlich. Wir verwenden deine Angaben nur für diese Anfrage. Mehr dazu in der <a href="/datenschutz" className="underline hover:text-primary">Datenschutzerklärung</a>.
      </p>
    </form>
  );
}

function CampRadarBox({ defaultCanton, sourcePath }) {
  const [status, setStatus] = useState('idle');
  const [fieldErrors, setFieldErrors] = useState({});
  const [submitError, setSubmitError] = useState(null);

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (status === 'submitting') return;
    const form = event.currentTarget;
    const fd = new FormData(form);
    const values = {
      canton: String(fd.get('canton') || ''),
      ageGroup: String(fd.get('ageGroup') || ''),
      email: String(fd.get('email') || '').trim(),
    };
    const errors = validateCampRadarForm(values);
    setFieldErrors(errors);
    setSubmitError(null);
    const invalid = Object.keys(errors);
    if (invalid.length > 0) {
      form.querySelector(`[name="${invalid[0]}"]`)?.focus();
      return;
    }
    setStatus('submitting');
    let responseStatus = 0;
    try {
      const response = await fetch('/api/camp-radar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...values, sourcePath, _company: fd.get('_company') || '' }),
      });
      responseStatus = response.status;
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Der Radar konnte nicht aktiviert werden.');
      setStatus('success');
      trackCampRadarSubscribed();
    } catch (error) {
      setStatus('idle');
      setSubmitError(responseStatus
        ? (error.message || 'Der Radar konnte nicht aktiviert werden. Bitte versuche es erneut.')
        : 'Keine Verbindung. Bitte prüfe deine Internetverbindung und versuche es erneut.');
    }
  };

  const fieldClass = (field) => `${inputBase} ${fieldErrors[field] ? 'border-red-500' : 'border-gray-200'}`;

  return (
    <section id={RADAR_ID} className="bg-primaryLight border border-orange-200 rounded-2xl p-6 md:p-8 scroll-mt-24" aria-labelledby="camp-radar-heading" data-testid="camp-radar">
      <div className="flex items-start gap-3 mb-4">
        <Bell className="w-7 h-7 text-primary shrink-0 mt-0.5" aria-hidden="true" />
        <div>
          <h2 id="camp-radar-heading" className="text-xl md:text-2xl font-heading font-bold text-dark">{CAMP_RADAR_TITLE}</h2>
          <p className="mt-2 text-gray-700 leading-relaxed">{CAMP_RADAR_TEXT}</p>
        </div>
      </div>
      {status === 'success' ? (
        <p className="flex items-center gap-2 font-semibold text-green-700" role="status" data-testid="camp-radar-success">
          <CheckCircle2 className="w-5 h-5" /> Dein Radar ist aktiv. Wir haben dir eine kurze Bestätigung geschickt.
        </p>
      ) : (
        <form onSubmit={handleSubmit} noValidate data-testid="camp-radar-form">
          <input type="text" name="_company" style={{ display: 'none' }} tabIndex="-1" autoComplete="off" aria-hidden="true" />
          <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_1.4fr_auto] gap-3 sm:items-start">
            <div>
              <label htmlFor="cr-canton" className="sr-only">Kanton</label>
              <select id="cr-canton" name="canton" key={defaultCanton} defaultValue={defaultCanton || ''} aria-invalid={fieldErrors.canton ? 'true' : undefined} className={fieldClass('canton')}>
                <option value="" disabled>Kanton</option>
                {CAMP_CANTONS.map((canton) => <option key={canton.slug} value={canton.slug}>{canton.label}</option>)}
              </select>
              <FieldError id="cr-canton-error" error={fieldErrors.canton} />
            </div>
            <div>
              <label htmlFor="cr-age" className="sr-only">Alter des Kindes</label>
              <select id="cr-age" name="ageGroup" defaultValue="" aria-invalid={fieldErrors.ageGroup ? 'true' : undefined} className={fieldClass('ageGroup')}>
                <option value="" disabled>Alter des Kindes</option>
                {CAMP_AGE_GROUPS.map((group) => <option key={group.key} value={group.key}>{group.label}</option>)}
              </select>
              <FieldError id="cr-age-error" error={fieldErrors.ageGroup} />
            </div>
            <div>
              <label htmlFor="cr-email" className="sr-only">E-Mail</label>
              <input id="cr-email" name="email" type="email" inputMode="email" autoComplete="email" autoCapitalize="none" spellCheck="false" placeholder="E-Mail" aria-invalid={fieldErrors.email ? 'true' : undefined} className={fieldClass('email')} />
              <FieldError id="cr-email-error" error={fieldErrors.email} />
            </div>
            <button type="submit" disabled={status === 'submitting'} className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-full bg-primary font-bold text-white hover:bg-orange-600 transition-colors disabled:opacity-60">
              {status === 'submitting' ? 'Wird aktiviert …' : 'Radar aktivieren'}
            </button>
          </div>
          {submitError && <p className="mt-3 text-sm text-red-600" role="alert">{submitError}</p>}
          <p className="mt-3 text-xs text-gray-600">
            Kostenlos. Wir nutzen deine E-Mail nur für den Feriencamp-Radar und geben sie nicht weiter – Abmeldung jederzeit mit 1 Klick. <a href="/datenschutz" className="underline hover:text-primary">Datenschutz</a>
          </p>
        </form>
      )}
    </section>
  );
}

function CampCard({ course, onOpen }) {
  const format = getCampFormatLabel(getCampFormat(course));
  const ageLabel = getCampAgeLabel(course);
  const cantonLabel = resolveCampCanton(course.canton)?.label || course.canton;
  const price = getPriceLabel(course);
  return (
    <a href={buildCoursePath(course)} onClick={(event) => onOpen(event, course)} className="group bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden hover:shadow-lg hover:-translate-y-0.5 transition-all" data-testid="camp-card">
      <div className="relative h-36 bg-gray-100 overflow-hidden">
        {course.image_url ? (
          <img src={course.image_url} alt={course.title || 'Feriencamp'} className="h-full w-full object-cover group-hover:scale-105 transition-transform duration-300" loading="lazy" decoding="async" />
        ) : (
          <div className="h-full flex items-center justify-center text-3xl" aria-hidden="true">⛺</div>
        )}
        {isCampPartner(course) && (
          <span className="absolute top-2 left-2 inline-flex items-center gap-1 rounded-full bg-white/95 px-2 py-0.5 text-[11px] font-bold text-primary shadow-sm">
            <Award className="w-3 h-3" aria-hidden="true" />KursNavi-Partner
          </span>
        )}
      </div>
      <div className="p-4">
        <p className="text-xs text-primary font-semibold mb-1">{course.instructor_name || 'Anbieter'}</p>
        <h3 className="font-heading font-bold text-dark leading-snug line-clamp-2">{course.title}</h3>
        <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-xs text-gray-500">
          <span className="inline-flex items-center gap-1"><CalendarDays className="w-3.5 h-3.5" />{getCampDateLabel(course)}</span>
          {cantonLabel && <span className="inline-flex items-center gap-1"><MapPin className="w-3.5 h-3.5" />{cantonLabel}</span>}
          {ageLabel && <span className="inline-flex items-center gap-1"><Users className="w-3.5 h-3.5" />{ageLabel}</span>}
          {format && <span className="inline-flex items-center gap-1">{format === 'Tagescamp' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}{format}</span>}
          {price && <span>{price}</span>}
        </div>
      </div>
    </a>
  );
}

export default function FeriencampsPage({ courses = [], loading = false, cantonSlug = '', setView, setSelectedCourse }) {
  const canton = getCampCantonBySlug(cantonSlug);
  const seo = buildCampCantonSeo(canton);
  const sourcePath = getCampCantonPath(canton?.slug);
  useFeriencampsHead(canton);

  const [holiday, setHoliday] = useState('');
  const [age, setAge] = useState('');
  const [format, setFormat] = useState('');
  const [requesterType, setRequesterType] = useState('');
  // «Weitere laden» gilt nur für die aktuelle Filterauswahl.
  const filterKey = `${cantonSlug}|${holiday}|${age}|${format}`;
  const [paging, setPaging] = useState({ key: filterKey, count: COURSES_PER_PAGE });
  const visibleCount = paging.key === filterKey ? paging.count : COURSES_PER_PAGE;

  const campCounts = useMemo(() => countCampsByCanton(courses), [courses]);
  const matching = useMemo(
    () => filterCampCourses(courses, { cantonSlug: canton?.slug || '', holiday, age, format }),
    [courses, canton, holiday, age, format]
  );
  const visible = matching.slice(0, visibleCount);
  const loaded = !loading || courses.length > 0;
  const cantonCount = canton ? campCounts.get(canton.slug) || 0 : null;
  useRobots(canton && loaded ? (cantonCount >= MIN_INDEXABLE_CAMP_CANTON_COURSES ? 'index,follow' : 'noindex,follow') : null);

  const cantonOptions = CAMP_CANTONS.filter((option) => campCounts.get(option.slug) || option.slug === canton?.slug);
  const indexableCantons = CAMP_CANTONS.filter((option) => (campCounts.get(option.slug) || 0) >= MIN_INDEXABLE_CAMP_CANTON_COURSES);

  const openCourse = (event, course) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    setSelectedCourse?.(course);
    setView?.('detail');
    window.history.pushState({ view: 'detail' }, '', buildCoursePath(course));
    window.scrollTo(0, 0);
  };

  const goToFinder = (event, preset) => {
    event?.preventDefault();
    if (preset) setRequesterType(preset);
    scrollToSection(FINDER_ID, preset ? null : FINDER_FIELD_IDS.requesterType);
  };

  const selectClass = 'w-full min-w-0 truncate rounded-lg border border-gray-200 bg-white px-2.5 py-2 text-sm font-semibold text-dark focus:border-primary outline-none';

  return (
    <main className="min-h-screen bg-beige" data-testid="feriencamps-page">
      <section className="bg-dark text-white">
        <div className="max-w-6xl mx-auto px-4 py-8 md:py-12">
          {canton && (
            <nav className="text-sm text-gray-300 mb-3" aria-label="Brotkrumen">
              <a href="/feriencamps" onClick={(event) => navigateTo(event, '/feriencamps')} className="hover:text-white underline-offset-2 hover:underline">Feriencamps Schweiz</a>
              <span aria-hidden="true"> › </span><span>{canton.label}</span>
            </nav>
          )}
          <h1 className="text-3xl md:text-5xl font-heading font-bold leading-tight">{seo.heading}</h1>
          <p className="mt-3 text-base md:text-lg text-gray-200 max-w-3xl">{seo.subheadline}</p>
          <div className="mt-5 flex flex-wrap gap-3">
            <a href={`#${FINDER_ID}`} onClick={(event) => goToFinder(event)} className="inline-flex items-center gap-2 px-5 py-3 rounded-full bg-primary font-bold text-white hover:bg-orange-600 transition-colors" data-testid="camp-finder-jump">
              Passendes Camp finden lassen <ArrowRight className="w-4 h-4" />
            </a>
            <a href={`#${RADAR_ID}`} onClick={(event) => { event.preventDefault(); scrollToSection(RADAR_ID, 'cr-canton'); }} className="inline-flex items-center gap-2 px-5 py-3 rounded-full border border-white/40 font-semibold text-white hover:bg-white/10 transition-colors">
              <Bell className="w-4 h-4" /> Feriencamp-Radar
            </a>
          </div>
        </div>
      </section>

      <section className="max-w-6xl mx-auto px-4 pt-5 pb-10 md:pb-14" aria-labelledby="camps-heading">
        <h2 id="camps-heading" className="sr-only">Feriencamps</h2>

        <div className="mb-5 space-y-2" data-testid="camp-filters">
          <div className="-mx-4 px-4 flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Schulferien filtern">
            {[{ key: '', label: 'Alle' }, ...CAMP_HOLIDAYS].map((option) => {
              const active = option.key === holiday;
              return (
                <button key={option.key || 'alle'} type="button" aria-pressed={active} onClick={() => setHoliday(option.key)} className={`shrink-0 px-3.5 py-1.5 rounded-full text-sm font-semibold border transition-colors ${active ? 'bg-dark text-white border-dark' : 'bg-white text-dark border-gray-200 hover:border-primary hover:text-primary'}`}>
                  {option.label}
                </button>
              );
            })}
          </div>
          <div className="grid grid-cols-3 gap-2 max-w-2xl">
            <label className="sr-only" htmlFor="cf-filter-canton">Nach Kanton filtern</label>
            <select id="cf-filter-canton" value={canton?.slug || ''} onChange={(event) => navigateTo(null, getCampCantonPath(event.target.value))} className={selectClass}>
              <option value="">Alle Kantone</option>
              {cantonOptions.map((option) => <option key={option.slug} value={option.slug}>{option.label}</option>)}
            </select>
            <label className="sr-only" htmlFor="cf-filter-age">Nach Alter filtern</label>
            <select id="cf-filter-age" value={age} onChange={(event) => setAge(event.target.value)} className={selectClass}>
              <option value="">Alle Alter</option>
              {CAMP_AGE_GROUPS.map((group) => <option key={group.key} value={group.key}>{group.label}</option>)}
            </select>
            <label className="sr-only" htmlFor="cf-filter-format">Nach Camp-Art filtern</label>
            <select id="cf-filter-format" value={format} onChange={(event) => setFormat(event.target.value)} className={selectClass}>
              <option value="">Alle Camp-Arten</option>
              {CAMP_FORMATS.map((option) => <option key={option.key} value={option.key}>{option.label}</option>)}
            </select>
          </div>
        </div>

        {!loaded ? (
          <p className="text-gray-500" role="status">Feriencamps werden geladen …</p>
        ) : matching.length === 0 ? (
          <div className="bg-white border border-gray-100 rounded-2xl p-7 max-w-2xl" data-testid="camps-empty">
            <h3 className="font-heading font-bold text-dark text-lg">Zu dieser Auswahl ist gerade kein Camp online.</h3>
            <p className="text-gray-600 mt-2">Wir kennen trotzdem passende Angebote – sag uns kurz, was du suchst, wir melden uns mit 2–3 Vorschlägen.</p>
            <a href={`#${FINDER_ID}`} onClick={(event) => goToFinder(event)} className="inline-flex items-center gap-2 mt-4 text-primary font-bold hover:underline">
              Passendes Camp finden lassen <ArrowRight className="w-4 h-4" />
            </a>
          </div>
        ) : (
          <>
            <p className="text-sm text-gray-500 mb-3">{matching.length} {matching.length === 1 ? 'Camp' : 'Camps'}</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5" data-testid="camp-courses">
              {visible.map((course) => <CampCard key={course.id} course={course} onOpen={openCourse} />)}
            </div>
            {visibleCount < matching.length && (
              <div className="mt-8 text-center">
                <button type="button" onClick={() => setPaging({ key: filterKey, count: visibleCount + COURSES_PER_PAGE })} className="px-6 py-3 rounded-full border border-gray-300 bg-white font-semibold hover:border-primary hover:text-primary transition-colors">
                  Weitere Camps laden
                </button>
              </div>
            )}
          </>
        )}
      </section>

      <section id={FINDER_ID} className="bg-dark text-white scroll-mt-20" aria-labelledby="camp-finder-heading">
        <div className="max-w-6xl mx-auto px-4 py-10 md:py-14 grid gap-8 lg:grid-cols-[1fr_520px] lg:items-start">
          <div>
            <p className="text-sm font-semibold tracking-wide uppercase text-orange-200 mb-2">Feriencamp-Finder</p>
            <h2 id="camp-finder-heading" className="text-2xl md:text-4xl font-heading font-bold leading-tight">In 30 Sekunden das passende Camp finden lassen</h2>
            <ul className="mt-6 space-y-3 text-gray-100">
              <li className="flex items-start gap-3"><Users className="w-5 h-5 text-orange-200 shrink-0 mt-0.5" />Für ein Kind, Geschwister oder als Firma für die Ferienbetreuung</li>
              <li className="flex items-start gap-3"><Clock className="w-5 h-5 text-orange-200 shrink-0 mt-0.5" />2–3 passende Camp-Vorschläge in der Regel innert 24–48 Stunden</li>
              <li className="flex items-start gap-3"><CheckCircle2 className="w-5 h-5 text-orange-200 shrink-0 mt-0.5" />Kostenlos, unverbindlich, ohne Login</li>
            </ul>
          </div>
          <CampFinderForm requesterType={requesterType} setRequesterType={setRequesterType} defaultRegion={canton?.label || ''} sourcePath={sourcePath} />
        </div>
      </section>

      <div className="max-w-6xl mx-auto px-4 py-10 md:py-14 space-y-6">
        <CampRadarBox defaultCanton={canton?.slug || ''} sourcePath={sourcePath} />

        <section className="bg-white border border-gray-200 rounded-2xl p-6 md:p-8" aria-labelledby="camp-hr-heading" data-testid="camp-hr-box">
          <div className="flex items-start gap-3">
            <Briefcase className="w-7 h-7 text-dark shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <h2 id="camp-hr-heading" className="text-xl md:text-2xl font-heading font-bold text-dark">Für Arbeitgeber &amp; HR: Ferienbetreuung als Mitarbeiter-Benefit</h2>
              <p className="mt-2 text-gray-700 leading-relaxed">13 Wochen Schulferien stellen berufstätige Eltern jedes Jahr vor grosse Herausforderungen. KursNavi unterstützt Schweizer Unternehmen bei der unkomplizierten Vermittlung geprüfter Feriencamps oder exklusiver Firmen-Ferienwochen in allen Kantonen.</p>
              <a href={`#${FINDER_ID}`} onClick={(event) => goToFinder(event, 'company_hr')} className="inline-flex items-center gap-2 mt-4 px-5 py-3 rounded-full border border-dark font-bold text-dark hover:bg-dark hover:text-white transition-colors" data-testid="camp-hr-cta">
                Unverbindlich für Ihr Unternehmen anfragen <ArrowRight className="w-4 h-4" />
              </a>
            </div>
          </div>
        </section>
      </div>

      <section className="bg-white border-t border-gray-100" aria-labelledby="camp-faq-heading">
        <div className="max-w-3xl mx-auto px-4 py-10 md:py-14">
          <h2 id="camp-faq-heading" className="text-2xl font-heading font-bold text-dark mb-4">Häufige Fragen von Eltern</h2>
          <div className="divide-y divide-gray-100">
            {FERIENCAMPS_FAQS.map((faq) => (
              <details key={faq.q} className="group py-4">
                <summary className="cursor-pointer list-none font-semibold text-dark flex justify-between gap-4">
                  {faq.q}<span className="text-primary group-open:rotate-45 transition-transform" aria-hidden="true">+</span>
                </summary>
                <p className="mt-2 text-gray-600 leading-relaxed">{faq.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {indexableCantons.length > 0 && (
        <section className="max-w-6xl mx-auto px-4 py-10" aria-labelledby="camp-cantons-heading" data-testid="camp-canton-links">
          <h2 id="camp-cantons-heading" className="text-xl font-heading font-bold text-dark mb-4">Feriencamps nach Kanton</h2>
          <ul className="flex flex-wrap gap-2">
            {indexableCantons.map((option) => (
              <li key={option.slug}>
                <a href={getCampCantonPath(option.slug)} onClick={(event) => { navigateTo(event, getCampCantonPath(option.slug)); if (event.defaultPrevented) window.scrollTo(0, 0); }} aria-current={option.slug === canton?.slug ? 'page' : undefined} className={`inline-block px-4 py-2 rounded-full border text-sm font-semibold transition-colors ${option.slug === canton?.slug ? 'bg-dark text-white border-dark' : 'bg-white border-gray-200 text-dark hover:border-primary hover:text-primary'}`}>
                  Feriencamps {option.label}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
