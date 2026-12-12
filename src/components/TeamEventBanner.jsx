import React from 'react';
import { ArrowRight, Users } from 'lucide-react';
import { TEAM_EVENT_LANDING_PATH } from '../lib/teamEventLanding';

/**
 * Dezenter Hinweis auf /teamevents-kreativ (Kunst-Übersicht und
 * Kunst/Kanton-Seiten). Normaler Link, damit Suchmaschinen ihm folgen.
 */
export default function TeamEventBanner({ className = '' }) {
  const navigate = (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    window.scrollTo(0, 0);
    window.history.pushState({}, '', TEAM_EVENT_LANDING_PATH);
    window.dispatchEvent(new Event('locationchange'));
  };

  return (
    <a
      href={TEAM_EVENT_LANDING_PATH}
      onClick={navigate}
      data-testid="team-event-banner"
      className={`group flex items-center gap-3 rounded-xl border border-orange-200 bg-primaryLight px-4 py-3 text-sm text-dark hover:border-primary transition-colors ${className}`}
    >
      <Users className="w-5 h-5 text-primary shrink-0" aria-hidden="true" />
      <span className="flex-1">
        <strong className="font-semibold">Kreatives Teamevent oder Gruppen-Workshop ab 5 Personen?</strong>{' '}
        <span className="text-gray-600">Wir finden passende Ateliers für deine Gruppe.</span>
      </span>
      <span className="hidden sm:inline-flex items-center gap-1 font-semibold text-primary group-hover:underline">
        Unverbindlich anfragen <ArrowRight className="w-4 h-4" />
      </span>
    </a>
  );
}
