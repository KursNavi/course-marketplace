/**
 * Lead-Paywall: Preisstaffel, Kontingente, Zählfenster und Maskierung.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  effectiveLeadTier,
  formatChfAmount,
  isLeadQuotaExhausted,
  leadQuotaForTier,
  leadQuotaWindowStart,
  leadUnlockPriceCents,
  LEAD_QUOTA_PERIOD_CALENDAR_MONTH,
  LEAD_UNLOCK_FROM_PRICE_TEXT,
  LEAD_UNLOCK_MIN_PRICE_CENTS,
  LEAD_UNLOCK_PRICE_SUMMARY,
  LEAD_UNLOCK_PRICES_CENTS,
  LEAD_QUOTA_PERIOD_ROLLING_12_MONTHS,
} from '../src/lib/leadPaywall.js';
import {
  countIncludedLeads,
  createUnlockToken,
  decryptLeadContact,
  encryptLeadContact,
  evaluateLeadQuota,
  isPlausibleUnlockToken,
  maskContactData,
  MASK_PLACEHOLDER,
} from '../api/_lib/lead-paywall.js';
import { createMemorySupabase } from './helpers/memorySupabase.js';

const KEY_ENV = { LEAD_MESSAGE_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64') };

describe('Preisstaffel der Freischaltung', () => {
  it('Firmen-Teamevent ab CHF 100 pro Person kostet CHF 49', () => {
    expect(leadUnlockPriceCents({ leadIntent: 'team_event', coursePrice: 100 })).toBe(4900);
    expect(leadUnlockPriceCents({ leadIntent: 'team_event', coursePrice: '180.00' })).toBe(4900);
    expect(leadUnlockPriceCents({ leadIntent: 'team_event', coursePrice: 2000 })).toBe(4900);
  });

  it('Firmen-Teamevent unter CHF 100 pro Person kostet CHF 25', () => {
    expect(leadUnlockPriceCents({ leadIntent: 'team_event', coursePrice: 99.99 })).toBe(2500);
    expect(leadUnlockPriceCents({ leadIntent: 'team_event', coursePrice: 80 })).toBe(2500);
    expect(leadUnlockPriceCents({ leadIntent: 'team_event', coursePrice: '45.00' })).toBe(2500);
    expect(leadUnlockPriceCents({ leadIntent: 'team_event', coursePrice: 1 })).toBe(2500);
  });

  it('Firmen-Teamevent bei ausdrücklich kostenlosem Kurs (Preis 0 mit free_reason) kostet CHF 25', () => {
    expect(leadUnlockPriceCents({ leadIntent: 'team_event', coursePrice: 0, freeReason: 'Schnupperabend' })).toBe(2500);
    expect(leadUnlockPriceCents({ leadIntent: 'team_event', coursePrice: '0', freeReason: 'Gemeinnütziger Verein' })).toBe(2500);
  });

  it('Teamevent-Grenzwert: 99.99 → CHF 25, 100 → CHF 49', () => {
    const cents = [99.99, 100].map((coursePrice) => leadUnlockPriceCents({ leadIntent: 'team_event', coursePrice }));
    expect(cents).toEqual([2500, 4900]);
  });

  it('Einzelanfrage bei Kursen ab CHF 500 kostet CHF 35', () => {
    expect(leadUnlockPriceCents({ leadIntent: 'single_inquiry', coursePrice: 500 })).toBe(3500);
    expect(leadUnlockPriceCents({ leadIntent: null, coursePrice: 1290 })).toBe(3500);
    expect(leadUnlockPriceCents({ coursePrice: '650.00' })).toBe(3500);
  });

  it('Kurspreis CHF 250 bis 499.99 kostet CHF 15', () => {
    expect(leadUnlockPriceCents({ leadIntent: 'single_inquiry', coursePrice: 499.99 })).toBe(1500);
    expect(leadUnlockPriceCents({ leadIntent: 'single_inquiry', coursePrice: 250 })).toBe(1500);
    expect(leadUnlockPriceCents({ coursePrice: '320.00' })).toBe(1500);
  });

  it('Kurspreis CHF 100 bis 249.99 kostet CHF 10', () => {
    expect(leadUnlockPriceCents({ leadIntent: 'single_inquiry', coursePrice: 249.99 })).toBe(1000);
    expect(leadUnlockPriceCents({ leadIntent: 'single_inquiry', coursePrice: 120 })).toBe(1000);
    expect(leadUnlockPriceCents({ coursePrice: '100' })).toBe(1000);
  });

  it('Kurspreis über CHF 0 und unter CHF 100 (1 – 99.99) kostet CHF 5', () => {
    expect(leadUnlockPriceCents({ leadIntent: 'single_inquiry', coursePrice: 99.99 })).toBe(500);
    expect(leadUnlockPriceCents({ coursePrice: '80.00' })).toBe(500);
    expect(leadUnlockPriceCents({ coursePrice: 1 })).toBe(500);
    expect(leadUnlockPriceCents({ coursePrice: '1.00' })).toBe(500);
    expect(leadUnlockPriceCents({ coursePrice: 0.5 })).toBe(500);
    // free_reason ändert bei bezahlten Kursen nichts
    expect(leadUnlockPriceCents({ coursePrice: 45, freeReason: 'Schnupperlektion' })).toBe(500);
  });

  it('Einzelanfrage bei ausdrücklich kostenlosem Kurs (Preis 0 mit free_reason) kostet CHF 15', () => {
    expect(leadUnlockPriceCents({ leadIntent: 'single_inquiry', coursePrice: 0, freeReason: 'Schnupperlektion' })).toBe(1500);
    expect(leadUnlockPriceCents({ leadIntent: null, coursePrice: 0, freeReason: 'Infoabend' })).toBe(1500);
    expect(leadUnlockPriceCents({ coursePrice: '0', freeReason: 'Gemeinnütziger Verein' })).toBe(1500);
    expect(leadUnlockPriceCents({ coursePrice: '0.00', freeReason: 'Probelektion' })).toBe(1500);
  });

  it('ausdrücklicher Gratiskurs: Einzelanfrage CHF 15, Teamevent CHF 25', () => {
    const free = { coursePrice: 0, freeReason: 'Schnupperabend' };
    expect(leadUnlockPriceCents({ ...free, leadIntent: 'single_inquiry' })).toBe(1500);
    expect(leadUnlockPriceCents({ ...free, leadIntent: 'team_event' })).toBe(2500);
  });

  it('Preis 0 ohne Begründung bleibt «Preis auf Anfrage»: Einzelanfrage CHF 35, Teamevent CHF 49', () => {
    expect(leadUnlockPriceCents({ leadIntent: 'single_inquiry', coursePrice: 0 })).toBe(3500);
    expect(leadUnlockPriceCents({ leadIntent: 'single_inquiry', coursePrice: '0', freeReason: '' })).toBe(3500);
    expect(leadUnlockPriceCents({ leadIntent: 'team_event', coursePrice: 0 })).toBe(4900);
    expect(leadUnlockPriceCents({ leadIntent: 'team_event', coursePrice: '0', freeReason: '' })).toBe(4900);
  });

  it('Grenzwerte der Staffel: 99.99 / 100 / 249.99 / 250 / 499.99 / 500', () => {
    const cents = [99.99, 100, 249.99, 250, 499.99, 500].map((coursePrice) => leadUnlockPriceCents({ coursePrice }));
    expect(cents).toEqual([500, 1000, 1000, 1500, 1500, 3500]);
  });

  it('Preise in Rappen entsprechen der Vorgabe', () => {
    expect(LEAD_UNLOCK_PRICES_CENTS).toEqual({
      teamEvent: 4900,
      teamEventLow: 2500,
      highValueCourse: 3500,
      upperCourse: 1500,
      midCourse: 1000,
      lowCourse: 500,
    });
    expect(LEAD_UNLOCK_MIN_PRICE_CENTS).toBe(500);
  });

  it('Texte der Staffel werden aus den Zahlen erzeugt', () => {
    expect(LEAD_UNLOCK_FROM_PRICE_TEXT).toBe('ab CHF 5 pro Freischaltung');
    expect(LEAD_UNLOCK_PRICE_SUMMARY).toBe(
      'CHF 5 bei Kursen unter CHF 100, CHF 10 bei CHF 100–249, CHF 15 bei CHF 250–499 sowie bei Gratis-/Schnupperkursen, CHF 35 ab CHF 500 oder bei «Preis auf Anfrage», CHF 25 bzw. CHF 49 bei Firmen-Teamevents (unter/ab CHF 100 pro Person).',
    );
  });

  it('"Preis auf Anfrage" kostet CHF 35 – kein Schlupfloch zum günstigeren Preis', () => {
    // price NULL / leer
    expect(leadUnlockPriceCents({ leadIntent: 'single_inquiry', coursePrice: null })).toBe(3500);
    expect(leadUnlockPriceCents({ leadIntent: 'single_inquiry', coursePrice: undefined })).toBe(3500);
    expect(leadUnlockPriceCents({ leadIntent: 'single_inquiry', coursePrice: '' })).toBe(3500);
    // price 0 ohne (oder mit leerem) free_reason
    expect(leadUnlockPriceCents({ leadIntent: 'single_inquiry', coursePrice: 0 })).toBe(3500);
    expect(leadUnlockPriceCents({ leadIntent: 'single_inquiry', coursePrice: 0, freeReason: null })).toBe(3500);
    expect(leadUnlockPriceCents({ leadIntent: 'single_inquiry', coursePrice: 0, freeReason: '   ' })).toBe(3500);
    // kein lesbarer Betrag
    expect(leadUnlockPriceCents({ coursePrice: 'auf Anfrage' })).toBe(3500);
    expect(leadUnlockPriceCents({ coursePrice: -10 })).toBe(3500);
    expect(leadUnlockPriceCents()).toBe(3500);
  });

  it('Teamevent bleibt CHF 49 bei "Preis auf Anfrage" – kein Schlupfloch zum günstigeren Preis', () => {
    expect(leadUnlockPriceCents({ leadIntent: 'team_event', coursePrice: null })).toBe(4900);
    expect(leadUnlockPriceCents({ leadIntent: 'team_event', coursePrice: undefined })).toBe(4900);
    expect(leadUnlockPriceCents({ leadIntent: 'team_event', coursePrice: '' })).toBe(4900);
    expect(leadUnlockPriceCents({ leadIntent: 'team_event', coursePrice: 0 })).toBe(4900);
    expect(leadUnlockPriceCents({ leadIntent: 'team_event', coursePrice: 0, freeReason: '   ' })).toBe(4900);
    expect(leadUnlockPriceCents({ leadIntent: 'team_event', coursePrice: 'auf Anfrage' })).toBe(4900);
    expect(leadUnlockPriceCents({ leadIntent: 'team_event', coursePrice: -10 })).toBe(4900);
    expect(leadUnlockPriceCents({ leadIntent: 'team_event' })).toBe(4900);
  });

  it('formatiert Beträge für Buttons', () => {
    expect(formatChfAmount(1500)).toBe('15');
    expect(formatChfAmount(4900)).toBe('49');
    expect(formatChfAmount(3550)).toBe('35.50');
  });
});

describe('Kontingente je Paket', () => {
  it('Basic: 3 in rollierenden 12 Monaten', () => {
    expect(leadQuotaForTier('basic')).toEqual({ limit: 3, period: LEAD_QUOTA_PERIOD_ROLLING_12_MONTHS });
    expect(isLeadQuotaExhausted('basic', 2)).toBe(false);
    expect(isLeadQuotaExhausted('basic', 3)).toBe(true);
  });

  it('Pro: 3 und Premium: 10 im Kalendermonat', () => {
    expect(leadQuotaForTier('pro')).toEqual({ limit: 3, period: LEAD_QUOTA_PERIOD_CALENDAR_MONTH });
    expect(leadQuotaForTier('premium')).toEqual({ limit: 10, period: LEAD_QUOTA_PERIOD_CALENDAR_MONTH });
    expect(isLeadQuotaExhausted('pro', 2)).toBe(false);
    expect(isLeadQuotaExhausted('pro', 3)).toBe(true);
    expect(isLeadQuotaExhausted('premium', 9)).toBe(false);
    expect(isLeadQuotaExhausted('premium', 10)).toBe(true);
  });

  it('Enterprise: unbegrenzt', () => {
    expect(leadQuotaForTier('enterprise').limit).toBeNull();
    expect(isLeadQuotaExhausted('enterprise', 10_000)).toBe(false);
  });

  it('abgelaufene Pakete zählen als Basic (ausser Enterprise), Unbekanntes als Basic', () => {
    const now = new Date('2026-12-12T10:00:00Z');
    expect(effectiveLeadTier('pro', '2026-12-01T00:00:00Z', now)).toBe('basic');
    expect(effectiveLeadTier('premium', '2027-06-01T00:00:00Z', now)).toBe('premium');
    expect(effectiveLeadTier('enterprise', '2020-01-01T00:00:00Z', now)).toBe('enterprise');
    expect(effectiveLeadTier('Gold', null, now)).toBe('basic');
    expect(effectiveLeadTier(null, null, now)).toBe('basic');
  });
});

describe('Zählfenster', () => {
  it('rollierende 12 Monate', () => {
    const start = leadQuotaWindowStart(LEAD_QUOTA_PERIOD_ROLLING_12_MONTHS, new Date('2026-12-12T10:00:00Z'));
    expect(start.toISOString()).toBe('2025-12-12T10:00:00.000Z');
  });

  it('Kalendermonat beginnt um Mitternacht Schweizer Zeit (Winterzeit)', () => {
    const start = leadQuotaWindowStart(LEAD_QUOTA_PERIOD_CALENDAR_MONTH, new Date('2026-12-12T10:00:00Z'));
    expect(start.toISOString()).toBe('2026-11-30T23:00:00.000Z');
  });

  it('Kalendermonat beginnt um Mitternacht Schweizer Zeit (Sommerzeit)', () => {
    const start = leadQuotaWindowStart(LEAD_QUOTA_PERIOD_CALENDAR_MONTH, new Date('2026-07-15T08:00:00Z'));
    expect(start.toISOString()).toBe('2026-06-30T22:00:00.000Z');
  });

  it('kurz nach Mitternacht in Zürich gilt schon der neue Monat', () => {
    const start = leadQuotaWindowStart(LEAD_QUOTA_PERIOD_CALENDAR_MONTH, new Date('2026-11-30T23:30:00Z'));
    expect(start.toISOString()).toBe('2026-11-30T23:00:00.000Z');
  });

  it('unbegrenzt: kein Fenster', () => {
    expect(leadQuotaWindowStart(null)).toBeNull();
  });
});

describe('Sichere Kontingent-Zählung', () => {
  const provider = 'prov-1';
  const recent = '2026-12-05T10:00:00.000Z';
  const rows = [
    { id: 'a', provider_id: provider, status: 'sent', unlock_status: null, created_at: recent },
    { id: 'b', provider_id: provider, status: 'pending', unlock_status: null, created_at: recent },
    { id: 'c', provider_id: provider, status: 'failed', unlock_status: null, created_at: recent },
    { id: 'd', provider_id: provider, status: 'sent', unlock_status: 'locked', created_at: recent },
    { id: 'e', provider_id: provider, status: 'sent', unlock_status: 'unlocked', created_at: recent },
    { id: 'f', provider_id: 'anderer', status: 'sent', unlock_status: null, created_at: recent },
    { id: 'g', provider_id: null, status: 'sent', unlock_status: null, lead_intent: 'team_event_concierge', created_at: recent },
    { id: 'h', provider_id: provider, status: 'sent', unlock_status: null, created_at: '2025-01-01T00:00:00.000Z' },
  ];

  it('zählt nur reguläre, nicht fehlgeschlagene Anfragen dieses Anbieters im Fenster', async () => {
    const db = createMemorySupabase({ leads: rows });
    const { count, error } = await countIncludedLeads({
      supabase: db.client,
      providerId: provider,
      since: new Date('2025-12-12T10:00:00Z'),
    });
    expect(error).toBeNull();
    // a + b; nicht: failed, locked, unlocked, anderer Anbieter, Concierge, zu alt
    expect(count).toBe(2);
  });

  it('sperrt Basic ab der 4. Anfrage im Jahr', async () => {
    const db = createMemorySupabase({ leads: [
      ...rows,
      { id: 'i', provider_id: provider, status: 'sent', unlock_status: null, created_at: recent },
    ] });
    const quota = await evaluateLeadQuota({ supabase: db.client, providerId: provider, tier: 'basic', now: new Date('2026-12-12T10:00:00Z') });
    expect(quota).toMatchObject({ gated: true, used: 3, limit: 3 });
  });

  it('Enterprise fragt die Datenbank gar nicht ab', async () => {
    const db = createMemorySupabase({ leads: rows });
    const quota = await evaluateLeadQuota({ supabase: db.client, providerId: provider, tier: 'enterprise' });
    expect(quota.gated).toBe(false);
    expect(db.log).toHaveLength(0);
  });

  it('bei einem Datenbankfehler wird NICHT gesperrt (Anfrage geht regulär raus)', async () => {
    const db = createMemorySupabase({ leads: rows });
    db.failOn('leads', 'select', { message: 'column leads.unlock_status does not exist' });
    const quota = await evaluateLeadQuota({ supabase: db.client, providerId: provider, tier: 'basic' });
    expect(quota.gated).toBe(false);
    expect(quota.error).toMatch(/unlock_status/);
  });

  it('auch ein Absturz der Abfrage sperrt nicht', async () => {
    const broken = { from: vi.fn(() => { throw new Error('boom'); }) };
    const quota = await evaluateLeadQuota({ supabase: broken, providerId: provider, tier: 'pro' });
    expect(quota.gated).toBe(false);
  });
});

describe('Maskierung im Vorschau-Text', () => {
  const masked = (text) => maskContactData(text);

  it.each([
    'anna.muster@example.ch',
    'Anna.Muster+kurse@sub.example.com',
    'anna (at) example (dot) ch',
    'anna[at]example.ch',
  ])('maskiert E-Mail-Adressen: %s', (email) => {
    const out = masked(`Bitte schreiben Sie an ${email} danke`);
    expect(out).toContain(MASK_PLACEHOLDER);
    expect(out).not.toMatch(/anna/i);
    expect(out).toMatch(/danke$/);
  });

  it.each([
    '079 123 45 67',
    '0791234567',
    '079/123.45.67',
    '044 123 45 67',
    '+41 79 123 45 67',
    '+41 (0)79 123 45 67',
    '+41791234567',
    '0041 79 123 45 67',
    '+49 170 1234567',
  ])('maskiert Telefonnummern: %s', (phone) => {
    const out = masked(`Ruf mich an: ${phone}, gerne abends.`);
    expect(out).toBe(`Ruf mich an: ${MASK_PLACEHOLDER}, gerne abends.`);
  });

  it.each([
    'https://www.meine-firma.ch/kontakt?x=1',
    'http://example.com',
    'www.meine-firma.ch',
    'meine-firma.ch',
    'instagram.com/annamuster',
  ])('maskiert Web-Adressen: %s', (url) => {
    const out = masked(`Infos unter ${url} bitte`);
    expect(out).toBe(`Infos unter ${MASK_PLACEHOLDER} bitte`);
  });

  it('lässt normale Angaben wie Datum, Preis und Gruppengrösse stehen', () => {
    const text = 'Wir sind 12 Personen, Budget ca. CHF 1500, Wunschtermin 05.03.2027 um 14:00. Geht das z.B. am Samstag?';
    expect(masked(text)).toBe(text);
  });

  it('behandelt leere Eingaben', () => {
    expect(masked('')).toBe('');
    expect(masked(null)).toBe('');
  });
});

describe('Token und verschlüsselte Kontaktdaten', () => {
  it('erzeugt lange, zufällige, URL-taugliche Tokens', () => {
    const a = createUnlockToken();
    const b = createUnlockToken();
    expect(a).not.toBe(b);
    expect(isPlausibleUnlockToken(a)).toBe(true);
    expect(isPlausibleUnlockToken('kurz')).toBe(false);
    expect(isPlausibleUnlockToken("x' OR 1=1 --".padEnd(45, 'x'))).toBe(false);
  });

  it('Kontaktdaten sind verschlüsselt und nur mit Schlüssel lesbar', () => {
    const contact = { name: 'Anna Muster', email: 'anna@example.ch', phone: '079 123 45 67', message: 'Hallo' };
    const ciphertext = encryptLeadContact(contact, KEY_ENV);
    expect(ciphertext).not.toContain('Anna');
    expect(ciphertext).not.toContain('anna@example.ch');
    expect(decryptLeadContact(ciphertext, KEY_ENV)).toEqual(contact);
    expect(() => decryptLeadContact(ciphertext, { LEAD_MESSAGE_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64') })).toThrow();
  });
});
