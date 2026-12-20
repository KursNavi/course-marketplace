import React from 'react';
import { CheckCircle, XCircle, Info } from 'lucide-react';
import { PLANS } from '../constants/plans';
import { isKursInABoxEnabled } from '../lib/kursInABox';

const getAccentClasses = (accent) => {
  switch (accent) {
    case 'green':
      return {
        border: 'border-green-500',
        text: 'text-green-600',
        bg: 'bg-green-600',
        icon: 'text-green-500',
        btnOutline: 'text-green-700 border-green-500 hover:bg-green-50',
        btnSolid: 'bg-green-600 hover:bg-green-700 text-white',
        savingsBg: 'bg-green-50 text-green-700',
      };
    case 'blue':
      return {
        border: 'border-blue-500',
        text: 'text-blue-600',
        bg: 'bg-blue-600',
        icon: 'text-blue-500',
        btnOutline: 'text-blue-700 border-blue-500 hover:bg-blue-50',
        btnSolid: 'bg-blue-600 hover:bg-blue-700 text-white',
        savingsBg: 'bg-blue-50 text-blue-700',
      };
    case 'purple':
      return {
        border: 'border-purple-500',
        text: 'text-purple-600',
        bg: 'bg-purple-600',
        icon: 'text-purple-500',
        btnOutline: 'text-purple-700 border-purple-500 hover:bg-purple-50',
        btnSolid: 'bg-purple-600 hover:bg-purple-700 text-white',
        savingsBg: 'bg-purple-50 text-purple-700',
      };
    case 'orange':
      return {
        border: 'border-orange-500',
        text: 'text-orange-600',
        bg: 'bg-orange-600',
        icon: 'text-orange-500',
        btnOutline: 'text-orange-700 border-orange-500 hover:bg-orange-50',
        btnSolid: 'bg-orange-600 hover:bg-orange-700 text-white',
        savingsBg: 'bg-orange-50 text-orange-700',
      };
    default:
      return {
        border: 'border-gray-300',
        text: 'text-gray-800',
        bg: 'bg-gray-700',
        icon: 'text-gray-500',
        btnOutline: 'text-gray-700 border-gray-300 hover:bg-gray-50',
        btnSolid: 'bg-gray-700 hover:bg-gray-800 text-white',
        savingsBg: 'bg-gray-50 text-gray-700',
      };
  }
};

export default function PlanCardGrid({
  currentTier = null,
  onPlanSelect = null,
  renderAction = null,
  className = '',
}) {
  // Kurs-in-a-Box (nur mit Schalter): Jahrespakete regeln nur noch Sichtbarkeit,
  // Profil und Anfragen. Die alten Online-Buchungs-Prozentsätze entfallen.
  const hideBookingFees = isKursInABoxEnabled();
  return (
    <div className={`grid md:grid-cols-2 lg:grid-cols-4 gap-6 ${className}`}>
      {PLANS.map((plan) => {
        const colors = getAccentClasses(plan.accent);
        const isCurrent = currentTier === plan.id;

        return (
          <div
            key={plan.id}
            className={[
              'relative flex flex-col rounded-2xl border bg-white p-6 shadow-sm transition hover:shadow-lg',
              `border-t-4 ${colors.border}`,
              isCurrent ? 'ring-2 ring-orange-300' : '',
              plan.lift ? 'md:-translate-y-2' : '',
              plan.badgeText ? 'pt-8' : '',
            ].join(' ')}
          >
            {/* Badge — floating pill above the card */}
            {plan.badgeText && (
              <div className={`absolute -top-3.5 left-1/2 -translate-x-1/2 rounded-full px-5 py-1.5 text-xs font-bold tracking-wide text-white shadow-md ${colors.bg}`}>
                {plan.badgeText}
              </div>
            )}

            {/* Plan name + tagline + price */}
            <div className="mb-4">
              <h3 className="text-xl font-bold font-heading text-gray-800">{plan.title}</h3>
              {plan.tagline && (
                <p className="mt-0.5 text-xs text-gray-500">{plan.tagline}</p>
              )}
              <div className={`mt-2 text-3xl font-bold ${plan.id === 'basic' ? 'text-gray-900' : colors.text}`}>
                {plan.priceText}
                <span className="text-sm font-normal text-gray-500">{plan.periodText}</span>
              </div>
            </div>

            {/* Feature list */}
            <ul className="mb-6 flex-1 space-y-2.5 text-sm">
              {plan.features.filter((feature) => !(hideBookingFees && feature.bookingFee)).map((feature, idx) => {
                const textClass = feature.excluded
                  ? 'text-gray-400'
                  : feature.dim
                    ? 'text-gray-500'
                    : feature.isStrong
                      ? 'font-semibold text-gray-900'
                      : 'text-gray-700';

                return (
                  <li
                    key={idx}
                    className={`flex items-start${feature.separator ? ' border-t border-gray-100 pt-2.5 mt-3' : ''}`}
                  >
                    {feature.excluded ? (
                      <XCircle className="mt-0.5 mr-2 h-4 w-4 shrink-0 text-red-400" />
                    ) : (
                      <CheckCircle className={`mt-0.5 mr-2 h-4 w-4 shrink-0 ${colors.icon}`} />
                    )}
                    <span className={textClass}>{feature.text}</span>
                    {feature.description && (
                      <div className="group/tip relative ml-auto shrink-0 pl-1">
                        <Info className="h-3.5 w-3.5 text-gray-300 cursor-help transition-colors hover:text-gray-500" />
                        <div className="invisible group-hover/tip:visible opacity-0 group-hover/tip:opacity-100 transition-all absolute bottom-full right-0 mb-2 z-20 w-48 rounded-lg bg-gray-900 px-3 py-2 text-xs font-normal leading-relaxed text-white shadow-lg">
                          {feature.description}
                          <div className="absolute top-full right-3 border-4 border-transparent border-t-gray-900" />
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>

            {/* Savings note */}
            {plan.savingsNote && (
              <div className={`mb-4 rounded-lg px-3 py-2 text-center text-xs font-medium ${colors.savingsBg}`}>
                {plan.savingsNote}
              </div>
            )}

            {/* Laufzeit-Hinweis für bezahlte Jahrespakete (nicht Enterprise) */}
            {plan.priceAnnualCHF > 0 && !plan.isContactOnly && (
              <p className="mb-3 text-center text-xs text-gray-400">
                Laufzeit: 1 Jahr · keine automatische Verlängerung
              </p>
            )}

            {/* Enterprise: Kontakt-Hinweis statt Laufzeit */}
            {plan.isContactOnly && (
              <p className="mb-3 text-center text-xs text-gray-400">
                Für grössere Kursbestände · individuell nach Absprache
              </p>
            )}

            {/* CTA */}
            {renderAction ? (
              renderAction({ plan, colors, isCurrent })
            ) : plan.isContactOnly ? (
              <a
                href="mailto:info@kursnavi.ch?subject=Enterprise-Anfrage"
                className={`w-full rounded-lg border py-2 font-bold transition text-center block ${colors.btnOutline}`}
              >
                {plan.ctaLabel}
              </a>
            ) : (
              <button
                type="button"
                onClick={() => onPlanSelect?.(plan)}
                className={`w-full rounded-lg border py-2 font-bold transition ${
                  plan.buttonVariant === 'solid' ? colors.btnSolid : colors.btnOutline
                }`}
              >
                {plan.ctaLabel}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
