import React from 'react';
import { ArrowRight, Lightbulb } from 'lucide-react';
import { buildCourseWishPath } from '../lib/courseWish';

const go = (event, href) => {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  window.scrollTo(0, 0);
  window.history.pushState({ view: 'kurs-wuenschen' }, '', href);
};

/**
 * «Kurs wünschen» in der Suche: grosse Karte bei wenigen Treffern (0–3),
 * sonst ein dezenter 1-Zeilen-Balken am Ende der Liste.
 */
export default function CourseWishPrompt({ query, variant = 'bar' }) {
  const href = buildCourseWishPath(query);
  if (variant === 'card') {
    return (
      <div className="mt-6 rounded-2xl border-2 border-orange-200 bg-gradient-to-br from-orange-50 to-white p-6 text-center shadow-sm" data-testid="wish-prompt-card">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-orange-100">
          <Lightbulb className="h-6 w-6 text-primary" aria-hidden="true" />
        </div>
        <h3 className="mt-3 text-xl font-bold text-dark font-heading">Keinen passenden Kurs gefunden?</h3>
        <p className="mx-auto mt-2 max-w-md text-gray-700">Wünsch dir deinen Kurs – wir finden eine Kursleitung für dich! Kostenlos, unverbindlich und in 30 Sekunden.</p>
        <a href={href} onClick={(e) => go(e, href)} data-testid="wish-prompt-card-link" className="mt-4 inline-flex items-center gap-2 rounded-full bg-primary px-6 py-3 font-bold text-white hover:bg-orange-600">
          Kurs wünschen <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </a>
      </div>
    );
  }
  return (
    <a
      href={href}
      onClick={(e) => go(e, href)}
      data-testid="wish-prompt-bar"
      className="mt-6 flex items-center justify-center gap-2 rounded-lg border border-dashed border-gray-300 bg-white px-4 py-3 text-sm text-gray-600 hover:border-primary hover:text-primary"
    >
      <Lightbulb className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>Nicht das Richtige dabei? <strong className="font-semibold">Wünsch dir deinen Kurs</strong> – wir finden eine Kursleitung für dich.</span>
    </a>
  );
}
