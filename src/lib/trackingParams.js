/**
 * Kampagnen- und Klick-Parameter, die bei einer URL-Normalisierung in der
 * Adresszeile erhalten bleiben müssen.
 *
 * Die App korrigiert Adressen (z. B. eine Kursseite auf ihre kanonische Form
 * oder die Suchseite auf den aktuellen Filterstand). Dabei darf nur der Pfad
 * bzw. die eigenen Parameter ersetzt werden — utm_* und Klick-IDs von Google
 * oder Meta müssen stehen bleiben, sonst kann Google Analytics nach der
 * Cookie-Einwilligung die Herkunft des Besuchs nicht mehr zuordnen.
 *
 * Die Parameter stehen nur in der Adresszeile. Gespeichert oder versendet wird
 * hier nichts; das <link rel="canonical"> bleibt immer ohne Query-Parameter.
 */
export const CAMPAIGN_PARAMS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
export const CLICK_ID_PARAMS = ['gclid', 'gbraid', 'wbraid', 'fbclid'];
export const TRACKING_PARAMS = [...CAMPAIGN_PARAMS, ...CLICK_ID_PARAMS];

function currentSearch() {
  return typeof window === 'undefined' ? '' : window.location.search;
}

/** Nur die Tracking-Parameter aus einem Query-String, in fester Reihenfolge. */
export function pickTrackingParams(search = currentSearch(), allowed = TRACKING_PARAMS) {
  const source = new URLSearchParams(search || '');
  const picked = new URLSearchParams();
  allowed.forEach((name) => {
    const value = source.get(name);
    if (value) picked.set(name, value);
  });
  return picked;
}

/**
 * Hängt die Tracking-Parameter der aktuellen Adresse an ein Normalisierungs-
 * Ziel an. Parameter, die das Ziel selbst schon trägt, werden nicht doppelt
 * gesetzt. Ein Hash im Ziel bleibt am Ende.
 */
export function withTrackingParams(target, search = currentSearch()) {
  const tracking = pickTrackingParams(search);
  if (!tracking.toString()) return target;

  const hashIndex = target.indexOf('#');
  const hash = hashIndex >= 0 ? target.slice(hashIndex) : '';
  const withoutHash = hashIndex >= 0 ? target.slice(0, hashIndex) : target;
  const queryIndex = withoutHash.indexOf('?');
  const path = queryIndex >= 0 ? withoutHash.slice(0, queryIndex) : withoutHash;
  const params = new URLSearchParams(queryIndex >= 0 ? withoutHash.slice(queryIndex + 1) : '');

  tracking.forEach((value, name) => {
    if (!params.has(name)) params.set(name, value);
  });
  const query = params.toString();
  return `${path}${query ? `?${query}` : ''}${hash}`;
}
