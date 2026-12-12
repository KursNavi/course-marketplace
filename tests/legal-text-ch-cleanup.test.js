import { describe, expect, it } from 'vitest';
import { LEGAL_CONTENT } from '../src/lib/legalText.js';
import { TRANSLATIONS } from '../src/lib/constants.js';

const LANGUAGES = ['de', 'en', 'fr', 'it'];

function agbSection(language, number) {
  return LEGAL_CONTENT[language].agb.sections.find((section) => section.heading.startsWith(`${number}.`));
}

function paragraph(text, number) {
  // Absatz von "9.5 …" bis zum nächsten nummerierten Absatz.
  const start = text.indexOf(`${number} `);
  const next = text.slice(start + 1).search(/\n\d+\.\d+ /);
  return next === -1 ? text.slice(start) : text.slice(start, start + 1 + next);
}

describe('AGB – Plattformgebühr (Ziff. 9.5)', () => {
  it.each(LANGUAGES)('%s: nennt keinen pauschalen Satz, sondern verweist auf das Anbieterpaket im Teacher-Hub', (language) => {
    const text = paragraph(agbSection(language, 9).text, '9.5');
    expect(text).not.toMatch(/\b15\s?%/);
    expect(text).toContain('www.kursnavi.ch/teacher-hub');
  });
});

describe('AGB – Auszahlung an Anbieter (Ziff. 9.3)', () => {
  it('de: Stripe Connect, direkte Stellvertretung, Auszahlung nach Leistungserbringung', () => {
    const text = paragraph(agbSection('de', 9).text, '9.3');
    expect(text).toContain('Stripe Connect');
    expect(text).toContain('direkte Stellvertreterin im Namen und auf Rechnung des Anbieters');
    expect(text).toContain('nach Leistungserbringung');
    expect(text).not.toMatch(/Kursbeginn/);
  });

  it.each(LANGUAGES)('%s: nennt keine Auszahlung bei Kursbeginn', (language) => {
    const text = paragraph(agbSection(language, 9).text, '9.3');
    expect(text).not.toMatch(/Kursbeginn|course start|début du cours|inizio del corso/i);
  });
});

describe('So funktioniert\'s – Auszahlungshinweis für Anbieter', () => {
  it.each(LANGUAGES)('%s: verspricht keine Auszahlung schon bei Kursbeginn', (language) => {
    expect(TRANSLATIONS[language].tutor_desc_3).not.toMatch(/Kursbeginn|starts|début|inizio/i);
  });

  it('de: Auszahlung nach Durchführung des Kurses', () => {
    expect(TRANSLATIONS.de.tutor_desc_3).toBe('Automatische Auszahlung nach Durchführung des Kurses.');
  });
});

describe('AGB/Datenschutz – Stand-Datum', () => {
  it('nennt den 12. Dezember 2026', () => {
    expect(LEGAL_CONTENT.de.updated_at).toBe('Stand: 12. Dezember 2026');
    expect(LEGAL_CONTENT.de.agb.intro).toContain('Stand: 12. Dezember 2026');
    expect(LEGAL_CONTENT.de.datenschutz.intro).toContain('Stand: 12. Dezember 2026');
  });
});

describe('Datenschutz – Kampagnen-Zuordnung nach Einwilligung', () => {
  const cookieSection = (language) => LEGAL_CONTENT[language].datenschutz.sections
    .find((section) => section.heading.startsWith('5.'));

  it('de: Kampagnen-Parameter und Herkunfts-Domain nur als Hostname, ohne Suchbegriffe', () => {
    const { text } = cookieSection('de');
    expect(text).toContain('Messung der Kampagnenwirkung');
    expect(text).toContain('Kampagnen-Parameter');
    expect(text).toContain('nur der Hostname erfasst (z. B. «google.com»)');
    expect(text).toContain('ohne dort eingegebene Suchbegriffe');
  });

  it.each(LANGUAGES)('%s: Hinweis ist genau einmal enthalten', (language) => {
    const { text } = cookieSection(language);
    expect(text.split('google.com').length - 1).toBe(1);
  });
});
