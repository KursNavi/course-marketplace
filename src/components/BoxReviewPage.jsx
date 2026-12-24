import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle, Loader, Star } from 'lucide-react';
import { buildBoxCoursePath, formatBoxDateLong } from '../lib/boxCoursePublic';
import { getBoxReviewTokenFromPath } from '../lib/boxCourseClient';

const MAX_COMMENT = 1000;

/**
 * Kurs-in-a-Box: Bewertung (1–5 Sterne + kurzer Kommentar) über den
 * persönlichen Link aus der Nachfass-Mail. Genau 1× pro bezahlter Buchung.
 */
export default function BoxReviewPage({ token: tokenProp, fetchImpl }) {
  const token = useMemo(() => tokenProp || getBoxReviewTokenFromPath(), [tokenProp]);
  const doFetch = fetchImpl || window.fetch.bind(window);
  const [state, setState] = useState(() => ({ status: token ? 'loading' : 'invalid', info: null }));
  const [rating, setRating] = useState(0);
  const [hover, setHover] = useState(0);
  const [comment, setComment] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    if (!token) return undefined;
    doFetch(`/api/box/review?token=${encodeURIComponent(token)}`)
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!active) return;
        if (!response.ok) setState({ status: 'invalid', info: null });
        else setState({ status: data.already_reviewed ? 'done' : 'form', info: data });
      })
      .catch(() => { if (active) setState({ status: 'error', info: null }); });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  useEffect(() => {
    document.title = 'Kurs bewerten | KursNavi';
    let robots = document.querySelector('meta[name="robots"]');
    if (!robots) {
      robots = Object.assign(document.createElement('meta'), { name: 'robots' });
      document.head.appendChild(robots);
    }
    robots.content = 'noindex,nofollow';
  }, []);

  const submit = async (e) => {
    e.preventDefault();
    if (!rating) {
      setError('Bitte wähle 1 bis 5 Sterne.');
      return;
    }
    setError('');
    setSending(true);
    try {
      const response = await doFetch('/api/box/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, rating, comment: comment.trim() }),
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok || data.code === 'already_reviewed') setState((prev) => ({ ...prev, status: 'done' }));
      else setError(data.error || 'Die Bewertung hat nicht geklappt. Bitte versuche es erneut.');
    } catch {
      setError('Keine Verbindung. Bitte versuche es erneut.');
    }
    setSending(false);
  };

  const shell = (children) => (
    <div className="bg-beige px-4 py-12 sm:py-16" data-testid="box-review-page">
      <div className="mx-auto max-w-lg rounded-2xl bg-white p-6 shadow-sm sm:p-8">{children}</div>
    </div>
  );

  if (state.status === 'loading') {
    return shell(<div className="flex justify-center py-10"><Loader className="h-8 w-8 animate-spin text-primary" /></div>);
  }
  if (state.status === 'invalid' || state.status === 'error') {
    return shell(
      <div data-testid="box-review-invalid">
        <h1 className="text-2xl font-bold text-dark">{state.status === 'error' ? 'Gerade nicht erreichbar' : 'Link ungültig'}</h1>
        <p className="mt-3 text-gray-600">
          {state.status === 'error'
            ? 'Bitte lade die Seite in einem Moment neu.'
            : 'Dieser Bewertungslink ist ungültig oder unvollständig. Bitte öffne ihn direkt aus deiner E-Mail.'}
        </p>
      </div>,
    );
  }

  const { info } = state;
  const courseLink = info?.course_slug ? buildBoxCoursePath(info.course_slug) : '/';

  if (state.status === 'done') {
    return shell(
      <div className="text-center" data-testid="box-review-done">
        <CheckCircle className="mx-auto h-12 w-12 text-emerald-600" />
        <h1 className="mt-4 text-2xl font-bold text-dark">Danke für deine Bewertung!</h1>
        <p className="mt-2 text-gray-600">Sie hilft anderen bei der Wahl und erscheint auf der Kursseite (nur mit deinem Vornamen).</p>
        <a href={courseLink} className="mt-6 inline-flex rounded-full bg-primary px-6 py-3 font-bold text-white hover:bg-orange-600">Zur Kursseite</a>
      </div>,
    );
  }

  const shown = hover || rating;
  return shell(
    <form onSubmit={submit} noValidate data-testid="box-review-form">
      <p className="text-sm font-semibold text-primary">Hallo {info.first_name}</p>
      <h1 className="mt-1 text-2xl font-bold text-dark">Wie war «{info.course_title}»?</h1>
      <p className="mt-1 text-sm text-gray-600">
        {[formatBoxDateLong(info.start_at), info.tutor_name ? `mit ${info.tutor_name}` : null].filter(Boolean).join(' · ')}
      </p>

      <fieldset className="mt-6">
        <legend className="text-sm font-semibold text-gray-700">Deine Bewertung</legend>
        <div className="mt-2 flex gap-1" onMouseLeave={() => setHover(0)}>
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => setRating(n)}
              onMouseEnter={() => setHover(n)}
              aria-label={`${n} von 5 Sternen`}
              aria-pressed={rating === n}
              className="rounded p-1 focus:outline-none focus:ring-2 focus:ring-primary/40"
              data-testid={`box-review-star-${n}`}
            >
              <Star className={`h-9 w-9 ${n <= shown ? 'fill-amber-400 text-amber-400' : 'text-gray-300'}`} />
            </button>
          ))}
        </div>
      </fieldset>

      <label htmlFor="box-review-comment" className="mt-6 block text-sm font-semibold text-gray-700">
        Kurzer Kommentar <span className="font-normal text-gray-500">(optional)</span>
      </label>
      <textarea
        id="box-review-comment"
        rows={4}
        maxLength={MAX_COMMENT}
        value={comment}
        onChange={(e) => setComment(e.target.value)}
        placeholder="Was hat dir besonders geholfen?"
        className="mt-1 w-full rounded-xl border border-gray-300 px-3 py-2.5 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30"
      />
      <p className="mt-1 text-xs text-gray-500">Angezeigt werden Sterne, Kommentar und dein Vorname «{info.first_name}».</p>

      <button type="submit" disabled={sending} className="mt-6 w-full rounded-full bg-primary px-6 py-3 font-bold text-white hover:bg-orange-600 disabled:opacity-60">
        {sending ? 'Wird gesendet…' : 'Bewertung abschicken'}
      </button>
      {error && <p className="mt-3 rounded-xl bg-orange-50 p-3 text-sm text-orange-900" role="alert">{error}</p>}
    </form>,
  );
}
