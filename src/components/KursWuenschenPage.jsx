import React, { useEffect, useState } from 'react';
import { CheckCircle, Heart, Loader, MapPin, Lightbulb, Users, Wallet } from 'lucide-react';
import { BASE_URL } from '../lib/siteConfig';
import {
  COURSE_WISH_SEO,
  WISH_BUDGET_BANDS,
  WISH_CANTON_CODES,
  WISH_GROUP_SIZES,
  WISH_LIMITS,
  WISH_LOCATION_MODES,
  WISH_PRIVACY_NOTE,
  WISH_SUBMIT_HINT,
  buildCourseWishCanonical,
  formatInterestCount,
  wishBudgetLabel,
  wishGroupLabel,
  wishLocationLabel,
} from '../lib/courseWish';
import { fetchPublicWishes, submitCourseWish, supportCourseWish } from '../lib/courseWishClient';

const inputClass = 'w-full rounded-lg border border-gray-300 px-4 py-2.5 outline-none focus:border-primary focus:ring-2 focus:ring-orange-100';
const labelClass = 'mb-1 block text-sm font-bold text-gray-700';
const chipClass = (active) => `cursor-pointer rounded-full border px-4 py-2 text-sm transition ${active ? 'border-primary bg-orange-50 font-semibold text-dark' : 'border-gray-300 text-gray-700 hover:border-primary'}`;

function ensureHeadElement(selector, create) {
  let el = document.querySelector(selector);
  if (!el) {
    el = create();
    document.head.appendChild(el);
  }
  return el;
}

function readInitialQuery() {
  if (typeof window === 'undefined') return '';
  return String(new URLSearchParams(window.location.search).get('q') || '').slice(0, WISH_LIMITS.titleMax);
}

const emptyForm = (title = '') => ({
  title_wish: title,
  location_mode: 'online',
  canton: '',
  budget_band: '',
  group_size_bucket: '',
  name: '',
  email: '',
  details: '',
  website: '',
});

function ChoiceGroup({ name, options, value, onChange, testId }) {
  return (
    <div className="flex flex-wrap gap-2" role="radiogroup" data-testid={testId}>
      {options.map((option) => (
        <label key={option.value} className={chipClass(value === option.value)}>
          <input type="radio" name={name} value={option.value} checked={value === option.value} onChange={() => onChange(option.value)} className="sr-only" />
          {option.label}
        </label>
      ))}
    </div>
  );
}

function WishCard({ wish, onSupported }) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', website: '' });
  const [state, setState] = useState({ busy: false, error: '', done: '' });

  const submit = async (event) => {
    event.preventDefault();
    setState({ busy: true, error: '', done: '' });
    const result = await supportCourseWish(wish.id, form);
    if (!result.ok) {
      setState({ busy: false, error: result.data?.error || 'Das hat nicht geklappt. Bitte versuche es erneut.', done: '' });
      return;
    }
    setState({ busy: false, error: '', done: result.data?.message || 'Danke, du bist dabei!' });
    onSupported(wish.id, result.data?.supporter_count);
  };

  return (
    <article className="flex flex-col rounded-2xl border border-gray-100 bg-white p-5 shadow-sm" data-testid="wish-card">
      <h3 className="text-lg font-bold text-dark">{wish.title_wish}</h3>
      {wish.details && <p className="mt-1 line-clamp-3 text-sm text-gray-600">{wish.details}</p>}
      <ul className="mt-3 flex flex-wrap gap-2 text-xs text-gray-700">
        <li className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2.5 py-1"><MapPin className="h-3.5 w-3.5" aria-hidden="true" />{wishLocationLabel(wish)}</li>
        <li className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2.5 py-1"><Wallet className="h-3.5 w-3.5" aria-hidden="true" />{wishBudgetLabel(wish.budget_band)}</li>
        <li className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2.5 py-1"><Users className="h-3.5 w-3.5" aria-hidden="true" />{wishGroupLabel(wish.group_size_bucket)}</li>
      </ul>
      <p className="mt-3 text-sm font-semibold text-primary" data-testid="wish-count">{formatInterestCount(wish.supporter_count)}</p>
      <div className="mt-auto pt-4">
        {state.done ? (
          <p className="flex items-start gap-2 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900" data-testid="wish-support-success">
            <CheckCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{state.done}
          </p>
        ) : !open ? (
          <button type="button" onClick={() => setOpen(true)} data-testid="wish-plus-one" className="inline-flex w-full items-center justify-center gap-2 rounded-full border-2 border-primary px-5 py-2.5 font-bold text-primary hover:bg-orange-50">
            <Heart className="h-4 w-4" aria-hidden="true" /> Möchte ich auch! (+1)
          </button>
        ) : (
          <form onSubmit={submit} className="space-y-2" data-testid="wish-support-form">
            <input aria-label="Vorname" className={inputClass} placeholder="Vorname" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} maxLength={WISH_LIMITS.nameMax} required />
            <input aria-label="E-Mail" type="email" className={inputClass} placeholder="E-Mail" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} maxLength={254} required />
            <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} />
            {state.error && <p className="text-sm text-red-600">{state.error}</p>}
            <button type="submit" disabled={state.busy} className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-primary px-5 py-2.5 font-bold text-white hover:bg-orange-600 disabled:opacity-60">
              {state.busy ? <Loader className="h-4 w-4 animate-spin" /> : <Heart className="h-4 w-4" aria-hidden="true" />} Dabei sein (kostenlos)
            </button>
            <p className="text-xs text-gray-500">Kostenlos & unverbindlich. Deine E-Mail bleibt privat.</p>
          </form>
        )}
      </div>
    </article>
  );
}

export default function KursWuenschenPage() {
  const [form, setForm] = useState(() => emptyForm(readInitialQuery()));
  const [submitState, setSubmitState] = useState({ busy: false, error: '', done: '' });
  const [wishes, setWishes] = useState([]);
  const [wishesLoading, setWishesLoading] = useState(true);

  useEffect(() => {
    document.title = COURSE_WISH_SEO.title;
    ensureHeadElement('meta[name="description"]', () => Object.assign(document.createElement('meta'), { name: 'description' }))
      .content = COURSE_WISH_SEO.description;
    ensureHeadElement('link[rel="canonical"]', () => Object.assign(document.createElement('link'), { rel: 'canonical' }))
      .href = buildCourseWishCanonical(BASE_URL);
    ensureHeadElement('meta[name="robots"]', () => Object.assign(document.createElement('meta'), { name: 'robots' }))
      .content = COURSE_WISH_SEO.robots;
  }, []);

  useEffect(() => {
    let active = true;
    fetchPublicWishes().then((list) => {
      if (!active) return;
      setWishes(list);
      setWishesLoading(false);
    });
    return () => { active = false; };
  }, []);

  const setField = (field, value) => setForm((prev) => ({ ...prev, [field]: value }));

  const submit = async (event) => {
    event.preventDefault();
    const missing = !form.title_wish.trim() ? 'Bitte beschreibe kurz, was du lernen möchtest.'
      : form.location_mode === 'in_person' && !form.canton ? 'Bitte wähle den Kanton.'
        : !form.budget_band ? 'Bitte wähle dein ungefähres Budget.'
          : !form.group_size_bucket ? 'Bitte wähle, für wie viele Personen.' : '';
    if (missing) {
      setSubmitState({ busy: false, error: missing, done: '' });
      return;
    }
    setSubmitState({ busy: true, error: '', done: '' });
    const result = await submitCourseWish(form);
    if (!result.ok) {
      setSubmitState({ busy: false, error: result.data?.error || 'Das hat nicht geklappt. Bitte versuche es erneut.', done: '' });
      return;
    }
    setSubmitState({ busy: false, error: '', done: result.data?.message || 'Danke! Dein Kurs-Wunsch ist angekommen.' });
    window.scrollTo?.(0, 0);
  };

  const onSupported = (id, count) => {
    setWishes((prev) => prev.map((w) => (w.id === id ? { ...w, supporter_count: Number.isFinite(count) ? count : Number(w.supporter_count || 0) + 1 } : w)));
  };

  return (
    <div className="bg-[#f7f3ee] pb-20 text-gray-900" data-testid="kurs-wuenschen-page">
      <section className="px-4 pb-8 pt-12 md:pt-16">
        <div className="mx-auto max-w-3xl text-center">
          <p className="text-sm font-semibold uppercase tracking-[0.24em] text-primary">Kurs wünschen</p>
          <h1 className="mt-3 text-4xl font-bold leading-tight text-dark md:text-5xl">{COURSE_WISH_SEO.heading}</h1>
          <p className="mx-auto mt-4 max-w-xl text-lg leading-relaxed text-gray-600">{COURSE_WISH_SEO.intro}</p>
        </div>
      </section>

      <section className="px-4">
        <div className="mx-auto max-w-2xl rounded-2xl border border-gray-100 bg-white p-6 shadow-sm md:p-8">
          <h2 className="flex items-center gap-2 text-2xl font-bold text-dark"><Lightbulb className="h-6 w-6 text-primary" aria-hidden="true" /> Kurs vorschlagen</h2>
          {submitState.done ? (
            <div className="mt-6 rounded-xl bg-emerald-50 p-5 text-emerald-900" data-testid="wish-submit-success">
              <p className="flex items-start gap-2 font-semibold"><CheckCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />{submitState.done}</p>
              <button type="button" onClick={() => { setForm(emptyForm()); setSubmitState({ busy: false, error: '', done: '' }); }} className="mt-4 text-sm font-semibold text-primary hover:underline">
                Weiteren Kurs wünschen
              </button>
            </div>
          ) : (
            <form onSubmit={submit} className="mt-6 space-y-5" data-testid="wish-form" noValidate>
              <div>
                <label className={labelClass} htmlFor="wish-title">1. Was möchtest du lernen? <span className="text-red-600" aria-hidden="true">*</span></label>
                <input id="wish-title" className={inputClass} placeholder="z. B. ChatGPT für HR" value={form.title_wish} onChange={(e) => setField('title_wish', e.target.value)} maxLength={WISH_LIMITS.titleMax} required />
              </div>
              <div>
                <span className={labelClass}>2. Format & Ort</span>
                <ChoiceGroup name="wish-location" options={WISH_LOCATION_MODES} value={form.location_mode} onChange={(v) => setField('location_mode', v)} testId="wish-location" />
                {form.location_mode === 'in_person' && (
                  <div className="mt-3 max-w-xs">
                    <label className={labelClass} htmlFor="wish-canton">Kanton</label>
                    <select id="wish-canton" className={inputClass} value={form.canton} onChange={(e) => setField('canton', e.target.value)}>
                      <option value="">Bitte wählen</option>
                      {WISH_CANTON_CODES.map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </div>
                )}
              </div>
              <div>
                <span className={labelClass}>3. Ungefähres Budget pro Person</span>
                <ChoiceGroup name="wish-budget" options={WISH_BUDGET_BANDS} value={form.budget_band} onChange={(v) => setField('budget_band', v)} testId="wish-budget" />
              </div>
              <div>
                <span className={labelClass}>4. Für wie viele Personen?</span>
                <ChoiceGroup name="wish-group" options={WISH_GROUP_SIZES} value={form.group_size_bucket} onChange={(v) => setField('group_size_bucket', v)} testId="wish-group" />
              </div>
              <div className="grid gap-4 md:grid-cols-2">
                <div>
                  <label className={labelClass} htmlFor="wish-name">5. Vorname</label>
                  <input id="wish-name" className={inputClass} autoComplete="given-name" value={form.name} onChange={(e) => setField('name', e.target.value)} maxLength={WISH_LIMITS.nameMax} required />
                </div>
                <div>
                  <label className={labelClass} htmlFor="wish-email">E-Mail</label>
                  <input id="wish-email" type="email" className={inputClass} autoComplete="email" value={form.email} onChange={(e) => setField('email', e.target.value)} maxLength={254} required />
                </div>
              </div>
              <div>
                <label className={labelClass} htmlFor="wish-details">Details (optional, 1–2 Sätze)</label>
                <textarea id="wish-details" rows={2} className={inputClass} placeholder="z. B. Für Einsteiger, gerne am Abend" value={form.details} onChange={(e) => setField('details', e.target.value)} maxLength={WISH_LIMITS.detailsMax} />
              </div>
              {/* Honeypot: für Menschen unsichtbar */}
              <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" value={form.website} onChange={(e) => setField('website', e.target.value)} />
              {submitState.error && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">{submitState.error}</p>}
              <div>
                <button type="submit" disabled={submitState.busy} data-testid="wish-submit" className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-primary px-8 py-3 text-lg font-bold text-white hover:bg-orange-600 disabled:opacity-60">
                  {submitState.busy && <Loader className="h-5 w-5 animate-spin" />} Kurs wünschen
                </button>
                <p className="mt-3 text-sm text-gray-600" data-testid="wish-submit-hint">{WISH_SUBMIT_HINT}</p>
                <p className="mt-2 text-xs text-gray-500">{WISH_PRIVACY_NOTE}</p>
              </div>
            </form>
          )}
        </div>
      </section>

      <section className="mt-14 px-4" aria-labelledby="open-wishes-heading">
        <div className="mx-auto max-w-5xl">
          <h2 id="open-wishes-heading" className="text-2xl font-bold text-dark">Offene Kurs-Wünsche</h2>
          <p className="mt-1 text-gray-600">Diese Kurse wünschen sich andere schon. Klick auf «Möchte ich auch!» – je mehr Interessierte, desto schneller findet sich eine Kursleitung.</p>
          {wishesLoading ? (
            <div className="flex justify-center py-12"><Loader className="h-6 w-6 animate-spin text-primary" /></div>
          ) : wishes.length === 0 ? (
            <p className="mt-6 rounded-xl bg-white p-6 text-gray-600" data-testid="wish-list-empty">Noch keine offenen Wünsche – sei die erste Person und schlag oben deinen Kurs vor!</p>
          ) : (
            <div className="mt-6 grid gap-4 md:grid-cols-2 lg:grid-cols-3" data-testid="wish-list">
              {wishes.map((wish) => <WishCard key={wish.id} wish={wish} onSupported={onSupported} />)}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
