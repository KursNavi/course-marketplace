/**
 * Kurs-in-a-Box (Sprint 4): aktive Kurskarten für Suche, Startseite und
 * /live-praxiskurse. Bewusst ohne Supabase-Client — die Karten kommen vom
 * Server (api/box-course?format=list), der auch den Schalter prüft.
 */
import { useEffect, useState } from 'react';
import { isKursInABoxEnabled } from './kursInABox';

let boxCardsPromise = null;

/**
 * Einmal pro Seitenaufruf geladen und geteilt. Jeder Fehler ergibt eine
 * leere Liste — der Bereich blendet sich dann aus, die Seite bleibt heil.
 * @returns {Promise<object[]>}
 */
export function fetchBoxCourseCards(fetchImpl = (...args) => window.fetch(...args)) {
  if (!boxCardsPromise) {
    boxCardsPromise = Promise.resolve()
      .then(() => fetchImpl('/api/box-course?format=list', { headers: { Accept: 'application/json' } }))
      .then((response) => (response?.ok ? response.json() : { courses: [] }))
      .then((data) => (Array.isArray(data?.courses) ? data.courses : []))
      .catch(() => []);
  }
  return boxCardsPromise;
}

/** Nur für Tests: geteilten Zwischenspeicher leeren. */
export function resetBoxCourseCardsCache() {
  boxCardsPromise = null;
}

/**
 * Ohne Schalter wird gar nichts geladen.
 * @returns {{ cards: object[], loading: boolean }}
 */
export function useBoxCourseCards(enabled = isKursInABoxEnabled()) {
  const [state, setState] = useState(() => ({ cards: [], loading: enabled }));

  useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    fetchBoxCourseCards().then((cards) => {
      if (active) setState({ cards, loading: false });
    });
    return () => { active = false; };
  }, [enabled]);

  return enabled ? state : { cards: [], loading: false };
}
