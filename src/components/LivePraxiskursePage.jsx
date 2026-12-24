import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRight, CreditCard, Loader, ShieldCheck, Users } from 'lucide-react';
import { BASE_URL } from '../lib/siteConfig';
import { KURS_IN_A_BOX_PATHS } from '../lib/kursInABox';
import { BOX_OVERVIEW_PATH } from '../lib/boxCoursePublic';
import { useBoxCourseCards } from '../lib/useBoxCourseCards';
import BoxCourseCard from './BoxCourseCard';
import { navigateInternal } from '../lib/navigation';

const FORMAT_FILTERS = [
  { value: 'all', label: 'Alle' },
  { value: 'online', label: 'Online live' },
  { value: 'presence', label: 'Vor Ort' },
];

function setHead() {
  document.title = 'Live-Praxiskurse – direkt buchbar mit TWINT | KursNavi';
  const ensure = (selector, create) => {
    let el = document.querySelector(selector);
    if (!el) {
      el = create();
      document.head.appendChild(el);
    }
    return el;
  };
  ensure('meta[name="description"]', () => Object.assign(document.createElement('meta'), { name: 'description' })).content
    = 'Kompakte Online-Live- und Präsenz-Praxiskurse von erfahrenen Praktikern: kostenlos reservieren, bezahlt wird mit TWINT oder Karte erst, wenn der Kurs sicher stattfindet.';
  ensure('link[rel="canonical"]', () => Object.assign(document.createElement('link'), { rel: 'canonical' })).href = `${BASE_URL}${BOX_OVERVIEW_PATH}`;
}

/** Übersicht aller direkt buchbaren Kurs-in-a-Box-Kurse (/live-praxiskurse). */
export default function LivePraxiskursePage({ enabled }) {
  const { cards, loading } = useBoxCourseCards(enabled);
  const [format, setFormat] = useState('all');

  useEffect(() => { setHead(); }, []);

  const visible = useMemo(() => cards.filter((card) => {
    if (format === 'online') return card.location_mode === 'online';
    if (format === 'presence') return card.location_mode !== 'online';
    return true;
  }), [cards, format]);

  return (
    <div className="bg-[#f7f3ee] text-gray-900 min-h-[60vh]">
      <section className="px-4 pb-8 pt-12 md:pt-16">
        <div className="mx-auto max-w-4xl">
          <p className="text-sm font-semibold uppercase tracking-[0.24em] text-primary">Live-Praxiskurse</p>
          <h1 className="mt-3 text-3xl font-bold leading-tight text-dark md:text-4xl">Sofort buchbare Live-Praxiskurse</h1>
          <p className="mt-3 max-w-2xl text-lg leading-relaxed text-gray-600">
            Kompakte Online-Live- und Präsenzkurse direkt von erfahrenen Praktikern – meist CHF 190–250, Endpreis inklusive Servicegebühr.
          </p>
          <ul className="mt-5 grid gap-2 text-sm text-gray-700 sm:grid-cols-3">
            <li className="flex items-center gap-2"><Users className="h-4 w-4 text-primary" aria-hidden="true" /> Kostenlos reservieren</li>
            <li className="flex items-center gap-2"><CreditCard className="h-4 w-4 text-primary" aria-hidden="true" /> Bezahlen mit TWINT oder Karte</li>
            <li className="flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" /> Erst zahlen, wenn er stattfindet</li>
          </ul>
        </div>
      </section>

      <section className="px-4 pb-16">
        <div className="mx-auto max-w-4xl">
          <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Format filtern">
            {FORMAT_FILTERS.map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={format === option.value}
                onClick={() => setFormat(option.value)}
                className={`rounded-full border px-4 py-1.5 text-sm font-semibold transition-colors ${format === option.value ? 'border-primary bg-primary text-white' : 'border-gray-300 bg-white text-gray-700 hover:border-primary'}`}
              >
                {option.label}
              </button>
            ))}
          </div>

          {loading && (
            <div className="flex justify-center py-12" aria-live="polite">
              <Loader className="h-6 w-6 animate-spin text-primary" aria-label="Kurse werden geladen" />
            </div>
          )}

          {!loading && visible.length > 0 && (
            <div className="flex flex-col gap-3" data-testid="live-praxis-list">
              {visible.map((card, index) => <BoxCourseCard key={card.id || card.slug} card={card} eager={index < 2} />)}
            </div>
          )}

          {!loading && visible.length === 0 && (
            <div className="rounded-2xl border border-dashed border-gray-300 bg-white p-8 text-center" data-testid="live-praxis-empty">
              <p className="text-lg font-semibold text-dark">
                {cards.length === 0 ? 'Gerade sind keine Live-Praxiskurse ausgeschrieben.' : 'In diesem Format gibt es gerade keine Kurse.'}
              </p>
              <p className="mt-2 text-gray-600">Neue Kurse kommen laufend dazu. Du hast selbst Praxiswissen, das andere weiterbringt?</p>
              <a
                href={KURS_IN_A_BOX_PATHS.offer}
                onClick={(e) => navigateInternal(e, KURS_IN_A_BOX_PATHS.offer)}
                className="mt-5 inline-flex items-center gap-2 rounded-full bg-primary px-6 py-3 font-bold text-white hover:bg-orange-600"
              >
                Selbst einen Kurs anbieten <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </a>
            </div>
          )}

          {!loading && visible.length > 0 && (
            <p className="mt-8 text-center text-sm text-gray-600">
              Du möchtest selbst unterrichten?{' '}
              <a href={KURS_IN_A_BOX_PATHS.offer} onClick={(e) => navigateInternal(e, KURS_IN_A_BOX_PATHS.offer)} className="font-semibold text-primary hover:underline">
                Kurs in 5 Minuten anbieten
              </a>
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
