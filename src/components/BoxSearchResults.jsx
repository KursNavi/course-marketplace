import React, { useMemo } from 'react';
import { ArrowRight } from 'lucide-react';
import { CANTON_ABBR } from '../lib/constants';
import { BOX_OVERVIEW_PATH, filterBoxCardsForSearch } from '../lib/boxCoursePublic';
import { useBoxCourseCards } from '../lib/useBoxCourseCards';
import BoxCourseCard from './BoxCourseCard';
import { navigateInternal } from '../lib/navigation';

/**
 * Kurssuche: passende Kurs-in-a-Box-Kurse als eigener, klar beschrifteter
 * Block ÜBER der bestehenden Trefferliste. Die bestehenden Treffer, ihre
 * Reihenfolge, Filter und Links bleiben dadurch exakt gleich.
 * Ohne Schalter oder ohne passende Kurse: nichts.
 */
export default function BoxSearchResults({
  enabled, searchQuery, searchType, searchArea, selectedDeliveryTypes, selectedLocations, limit = 3,
}) {
  const { cards } = useBoxCourseCards(enabled);

  const matches = useMemo(() => {
    const locations = Array.isArray(selectedLocations) ? selectedLocations : [];
    const realLocations = locations.filter((loc) => loc !== 'Online');
    // Nur «Ausland» o. ä. gewählt → Kurs-in-a-Box (CH) passt nicht.
    const cantonCodes = realLocations.map((loc) => CANTON_ABBR[loc] || loc).filter((code) => /^[A-Z]{2}$/.test(code));
    if (realLocations.length > 0 && cantonCodes.length === 0 && !locations.includes('Online')) return [];
    return filterBoxCardsForSearch(cards, {
      query: searchQuery,
      type: searchType,
      area: searchArea,
      deliveryTypes: selectedDeliveryTypes,
      cantonCodes,
      onlineOnly: locations.length > 0 && realLocations.length === 0,
    });
  }, [cards, searchQuery, searchType, searchArea, selectedDeliveryTypes, selectedLocations]);

  if (matches.length === 0) return null;

  return (
    <section className="mb-6" data-testid="search-box-courses" aria-label="Direkt buchbare Live-Praxiskurse">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-sm font-bold text-dark">Direkt buchbare Live-Praxiskurse</h2>
        {matches.length > limit && (
          <a
            href={BOX_OVERVIEW_PATH}
            onClick={(e) => navigateInternal(e, BOX_OVERVIEW_PATH)}
            className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
          >
            Alle {matches.length} ansehen <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
          </a>
        )}
      </div>
      <div className="flex flex-col gap-3">
        {matches.slice(0, limit).map((card) => <BoxCourseCard key={card.id || card.slug} card={card} />)}
      </div>
    </section>
  );
}
