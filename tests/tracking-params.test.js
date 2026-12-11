import { describe, expect, it } from 'vitest';
import { pickTrackingParams, withTrackingParams } from '../src/lib/trackingParams.js';

describe('Tracking-Parameter bei URL-Normalisierung', () => {
  const landing = '?utm_source=google&utm_medium=cpc&utm_campaign=yoga&utm_term=yoga%20bern&utm_content=ad-a&gclid=g-1&gbraid=gb&wbraid=wb&fbclid=fb&q=privat&ref=x';

  it('behält nur utm_*, gclid, gbraid, wbraid und fbclid', () => {
    expect(pickTrackingParams(landing).toString()).toBe(
      'utm_source=google&utm_medium=cpc&utm_campaign=yoga&utm_term=yoga+bern&utm_content=ad-a&gclid=g-1&gbraid=gb&wbraid=wb&fbclid=fb'
    );
  });

  it('hängt die Parameter an den kanonischen Pfad an', () => {
    expect(withTrackingParams('/courses/sport/bern/12-yoga', '?gclid=abc&utm_source=google&debug=1'))
      .toBe('/courses/sport/bern/12-yoga?utm_source=google&gclid=abc');
  });

  it('ergänzt eine bestehende eigene Query, ohne Werte zu verdoppeln', () => {
    expect(withTrackingParams('/search?q=yoga&utm_source=newsletter', '?utm_source=google&utm_medium=email'))
      .toBe('/search?q=yoga&utm_source=newsletter&utm_medium=email');
  });

  it('lässt das Ziel unverändert, wenn keine Tracking-Parameter vorhanden sind', () => {
    expect(withTrackingParams('/search', '?q=yoga')).toBe('/search');
    expect(withTrackingParams('/courses/a/b/', '')).toBe('/courses/a/b/');
  });

  it('setzt die Parameter vor einen Hash', () => {
    expect(withTrackingParams('/ratgeber#teil-2', '?utm_campaign=x')).toBe('/ratgeber?utm_campaign=x#teil-2');
  });
});
