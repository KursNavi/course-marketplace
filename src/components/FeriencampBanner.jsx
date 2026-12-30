import React from 'react';
import { ArrowRight, Sun } from 'lucide-react';
import { CAMP_SEASON_YEAR, FERIENCAMPS_PATH } from '../lib/feriencamps';

/**
 * Dezenter Hinweis auf /feriencamps (Kinder-Übersicht /children und
 * Kinder-Kursseiten). Normaler Link, damit Suchmaschinen ihm folgen.
 */
export default function FeriencampBanner({ className = '', compact = false }) {
  const navigate = (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    window.scrollTo(0, 0);
    window.history.pushState({}, '', FERIENCAMPS_PATH);
    window.dispatchEvent(new Event('locationchange'));
  };

  if (compact) {
    return (
      <a href={FERIENCAMPS_PATH} onClick={navigate} data-testid="feriencamp-banner" className={`flex items-center text-sm font-medium text-primary hover:text-orange-700 hover:underline ${className}`}>
        <Sun className="w-4 h-4 mr-2 shrink-0" aria-hidden="true" />
        Feriencamps &amp; Ferienkurse für Kinder in der ganzen Schweiz entdecken
      </a>
    );
  }

  return (
    <a
      href={FERIENCAMPS_PATH}
      onClick={navigate}
      data-testid="feriencamp-banner"
      className={`group flex items-center gap-3 rounded-xl border border-orange-200 bg-primaryLight px-4 py-3 text-sm text-dark hover:border-primary transition-colors ${className}`}
    >
      <Sun className="w-5 h-5 text-primary shrink-0" aria-hidden="true" />
      <span className="flex-1">
        <strong className="font-semibold">Feriencamps {CAMP_SEASON_YEAR} für dein Kind?</strong>{' '}
        <span className="text-gray-600">Tagescamps &amp; Camps mit Übernachtung nach Schulferien, Kanton und Alter finden.</span>
      </span>
      <span className="hidden sm:inline-flex items-center gap-1 font-semibold text-primary group-hover:underline">
        Feriencamps ansehen <ArrowRight className="w-4 h-4" />
      </span>
    </a>
  );
}
