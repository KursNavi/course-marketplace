import React from 'react';
import { ArrowRight } from 'lucide-react';
import { BOX_OVERVIEW_PATH } from '../lib/boxCoursePublic';
import { useBoxCourseCards } from '../lib/useBoxCourseCards';
import BoxCourseCard from './BoxCourseCard';
import { navigateInternal } from '../lib/navigation';
import { SectionMarker } from './SectionMarker';

/**
 * Startseite: «Sofort buchbare Live-Praxiskurse (mit TWINT)» direkt unter der
 * Suche. Ohne Schalter oder ohne aktive Kurse erscheint gar nichts — die
 * Startseite sieht dann genau aus wie bisher.
 */
export default function LivePraxisHomeSection({ enabled, limit = 3 }) {
  const { cards } = useBoxCourseCards(enabled);
  if (cards.length === 0) return null;

  return (
    <section className="pt-10 md:pt-14 bg-beige max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 w-full" data-testid="home-live-praxis-section">
      <div className="flex flex-col md:flex-row md:items-end md:justify-between mb-6 pb-4 border-b border-grey gap-3">
        <div>
          <div className="mb-2">
            <SectionMarker>Neu auf KursNavi</SectionMarker>
          </div>
          <h2 className="font-heading text-2xl md:text-3xl font-bold text-dark">Sofort buchbare Live-Praxiskurse (mit TWINT)</h2>
          <p className="font-sans text-gray-500 mt-1">Kompakte Kurse direkt von erfahrenen Praktikern – kostenlos reservieren, bezahlt wird erst, wenn der Kurs stattfindet.</p>
        </div>
        <a
          href={BOX_OVERVIEW_PATH}
          onClick={(e) => navigateInternal(e, BOX_OVERVIEW_PATH)}
          className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline whitespace-nowrap"
        >
          Alle Live-Praxiskurse <ArrowRight className="w-4 h-4" aria-hidden="true" />
        </a>
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        {cards.slice(0, limit).map((card) => <BoxCourseCard key={card.id || card.slug} card={card} />)}
      </div>
    </section>
  );
}
