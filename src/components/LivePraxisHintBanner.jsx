import React from 'react';
import { Zap } from 'lucide-react';
import { isKursInABoxEnabled, KURS_IN_A_BOX_PATHS } from '../lib/kursInABox';
import { BOX_OVERVIEW_PATH } from '../lib/boxCoursePublic';
import { navigateInternal } from '../lib/navigation';

/**
 * Dezenter Hinweis auf die neuen Live-Praxiskurse — auf bestehenden
 * Berufs-Kursseiten (IT, KI, Management …). Ohne Schalter unsichtbar,
 * damit nie auf eine (noch) nicht vorhandene Seite verlinkt wird.
 */
export default function LivePraxisHintBanner({ className = '', enabled = isKursInABoxEnabled() }) {
  if (!enabled) return null;
  return (
    <aside
      data-testid="live-praxis-hint-banner"
      className={`flex items-start gap-3 rounded-xl border border-orange-200 bg-primaryLight px-4 py-3 text-sm text-dark ${className}`}
    >
      <Zap className="w-5 h-5 text-primary shrink-0 mt-0.5" aria-hidden="true" />
      <p className="flex-1 leading-relaxed">
        <strong className="font-semibold">Neu auf KursNavi:</strong>{' '}
        Kompakte Live-Praxiskurse für CHF 190–250 direkt von erfahrenen Praktikern –{' '}
        <a href={BOX_OVERVIEW_PATH} onClick={(e) => navigateInternal(e, BOX_OVERVIEW_PATH)} className="font-semibold text-primary hover:underline">
          entdecken
        </a>{' '}
        oder{' '}
        <a href={KURS_IN_A_BOX_PATHS.offer} onClick={(e) => navigateInternal(e, KURS_IN_A_BOX_PATHS.offer)} className="font-semibold text-primary hover:underline">
          selbst unterrichten
        </a>
      </p>
    </aside>
  );
}
