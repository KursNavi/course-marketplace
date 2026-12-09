/**
 * Preis- und Kontingentberechnung des Kursservice – einzige Quelle für
 * Dashboard (Anzeige) und api/create-capture-service-checkout.js (verbindlich).
 *
 * Regeln:
 *   - CHF 30 pro neuem Kurs, CHF 15 pro einfacher Aktualisierung.
 *   - Kontingent-Zählung: 1 neuer Kurs = 1 Einheit, 2 Aktualisierungen = 1 Einheit
 *     (aufgerundet).
 *   - Inklusive Einheiten decken zuerst neue Kurse (teurer), dann Aktualisierungen.
 */
import { PLANS } from '../constants/plans.js';

// Bewusst ohne Import aus ./constants.js (lädt Icon-Bibliotheken, die im
// Server nichts verloren haben). Gleichlauf mit SERVICE_PRICING sichert
// tests/capture-service-pricing.test.js.
export const NEW_COURSE_PRICE = 30;
export const UPDATE_PRICE = 15;

/** Inklusive Kursservice-Einheiten je Paket (aus PLANS). */
export function includedCaptureServicesForTier(tier) {
  const id = String(tier || 'basic').toLowerCase().trim();
  return PLANS.find((plan) => plan.id === id)?.includedCaptureServices ?? 0;
}

/**
 * @param {Array<{type?: string}>} courses
 * @param {number} availableUnits - noch verfügbare inklusive Einheiten
 */
export function calculateCaptureServicePricing(courses, availableUnits) {
  const list = Array.isArray(courses) ? courses : [];
  const available = Math.max(0, Number(availableUnits) || 0);
  const newCount = list.filter((c) => c?.type !== 'update').length;
  const updateCount = list.length - newCount;

  const serviceUnits = newCount + Math.ceil(updateCount / 2);
  const freeServiceUnits = Math.min(available, serviceUnits);

  const freeNew = Math.min(freeServiceUnits, newCount);
  const freeUpdates = Math.min(updateCount, (freeServiceUnits - freeNew) * 2);
  const paidNew = newCount - freeNew;
  const paidUpdates = updateCount - freeUpdates;

  // Pro Eintrag: neue Kurse zuerst als kostenlos markieren, dann Aktualisierungen.
  let freeNewLeft = freeNew;
  let freeUpdatesLeft = freeUpdates;
  const freeFlags = list.map((c) => {
    if (c?.type !== 'update' && freeNewLeft > 0) { freeNewLeft -= 1; return true; }
    if (c?.type === 'update' && freeUpdatesLeft > 0) { freeUpdatesLeft -= 1; return true; }
    return false;
  });

  return {
    newCount,
    updateCount,
    serviceUnits,
    freeServiceUnits,
    freeNew,
    freeUpdates,
    paidNew,
    paidUpdates,
    freeCount: freeNew + freeUpdates,
    paidCount: paidNew + paidUpdates,
    total: paidNew * NEW_COURSE_PRICE + paidUpdates * UPDATE_PRICE,
    freeFlags,
  };
}
