import React from 'react';
import { Link2, Store } from 'lucide-react';
import { calculateBoxPricing, formatChf } from '../lib/kursInABox';

/**
 * Live-Rechner neben dem Preisfeld: zeigt für einen Kurspreis beide Wege.
 * Beispiel CHF 200 → Marktplatz: Teilnehmende CHF 214, du CHF 184;
 * eigener Link: Teilnehmende CHF 200, du CHF 192.
 */
export default function BoxPriceCalculator({ price }) {
  const pricing = calculateBoxPricing(price);
  if (!pricing) {
    return (
      <div className="rounded-xl border border-dashed border-gray-200 p-4 text-sm text-gray-500">
        Gib einen Kurspreis ein, dann siehst du hier sofort, was Teilnehmende zahlen und was du erhältst.
      </div>
    );
  }
  const { marketplace, ownLink } = pricing;
  return (
    <div className="space-y-3" data-testid="box-price-calculator" aria-live="polite">
      <div className="rounded-xl border border-orange-200 bg-orange-50 p-4">
        <p className="flex items-center gap-2 text-sm font-bold text-dark">
          <Store className="h-4 w-4 text-primary" /> Über KursNavi-Marktplatz
        </p>
        <p className="mt-1 text-sm text-gray-700">
          Teilnehmende zahlen <strong data-testid="calc-marketplace-buyer">{formatChf(marketplace.buyerPays)}</strong>{' '}
          <span className="text-gray-500">(Endpreis inkl. {marketplace.buyerFeePct}&nbsp;% Servicegebühr)</span>
        </p>
        <p className="text-sm text-gray-700">
          Du erhältst <strong data-testid="calc-marketplace-tutor">{formatChf(marketplace.tutorReceives)}</strong>{' '}
          <span className="text-gray-500">(−{marketplace.tutorFeePct}&nbsp;% Vermittlungsgebühr)</span>
        </p>
      </div>
      <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
        <p className="flex items-center gap-2 text-sm font-bold text-dark">
          <Link2 className="h-4 w-4 text-emerald-600" /> Über deinen eigenen Link
        </p>
        <p className="mt-1 text-sm text-gray-700">
          Teilnehmende zahlen <strong data-testid="calc-ownlink-buyer">{formatChf(ownLink.buyerPays)}</strong>{' '}
          <span className="text-gray-500">(0&nbsp;% Servicegebühr!)</span>
        </p>
        <p className="text-sm text-gray-700">
          Du erhältst <strong data-testid="calc-ownlink-tutor">{formatChf(ownLink.tutorReceives)}</strong>{' '}
          <span className="text-gray-500">(nur {ownLink.tutorFeePct}&nbsp;% Zahlungs- &amp; Tool-Pauschale)</span>
        </p>
      </div>
      <p className="text-xs text-gray-500">Pro teilnehmende Person. Gebühren fallen nur an, wenn tatsächlich bezahlt wird.</p>
    </div>
  );
}
