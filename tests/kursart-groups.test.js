import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  PRIVAT_KURSART_GROUPS,
  KINDER_KURSART_GROUPS,
  BERUF_KURSART_GROUPS,
  findKursartGroup,
  getKursartFilterValues,
  kursartMatchesFilter,
  saeulenMatchFilter,
  selectKursartGroup,
  toggleSaeulenGroup,
  getKursartFilterLabel,
} from '../src/lib/kursartGroups.js';

const ROOT = process.cwd();

function readCheckValues(column) {
  const sql = readFileSync(path.join(ROOT, 'supabase/migrations/20260503_add_privat_kinder_kursart.sql'), 'utf8');
  const match = sql.match(new RegExp(`CHECK \\(${column} IN \\(([^)]*)\\)`));
  return match[1].split(',').map((v) => v.trim().replace(/'/g, ''));
}

describe('Kursart-Gruppen: keine Migration, nur bestehende DB-Werte', () => {
  it('Privat & Hobby: 2 Gruppen, decken alle erlaubten privat_kursart-Werte genau einmal ab', () => {
    expect(PRIVAT_KURSART_GROUPS.map((g) => g.label)).toEqual(['Eintages-Workshop / Einzeltermin', 'Mehrtägig / Wochenkurs']);
    const allowed = readCheckValues('privat_kursart');
    const covered = PRIVAT_KURSART_GROUPS.flatMap((g) => g.values);
    expect([...covered].sort()).toEqual([...allowed].sort());
    for (const group of PRIVAT_KURSART_GROUPS) expect(allowed).toContain(group.key);
  });

  it('Kinder & Jugend: 3 Gruppen, decken alle erlaubten kinder_kursart-Werte genau einmal ab', () => {
    expect(KINDER_KURSART_GROUPS.map((g) => g.label)).toEqual(['Einzeltermin / Workshop / Event', 'Mehrtägig / Laufender Kurs', 'Feriencamp / Ferienkurs']);
    const allowed = readCheckValues('kinder_kursart');
    const covered = KINDER_KURSART_GROUPS.flatMap((g) => g.values);
    expect([...covered].sort()).toEqual([...allowed].sort());
    for (const group of KINDER_KURSART_GROUPS) expect(allowed).toContain(group.key);
  });

  it('Beruf & Karriere: 3 Gruppen über die 4 bestehenden Säulen', () => {
    expect(BERUF_KURSART_GROUPS.map((g) => g.label)).toEqual(['Workshop / Eintägig', 'Mehrtägig / Fachkurs', 'Zertifikat / Ausbildung']);
    expect(BERUF_KURSART_GROUPS.flatMap((g) => g.values).sort()).toEqual(['ausbildung', 'fachkurs', 'workshop', 'zertifikatslehrgang']);
  });

  it('Teamevents bleiben bei workshop_event (Grundlage von /teamevents-kreativ)', () => {
    expect(PRIVAT_KURSART_GROUPS[0].key).toBe('workshop_event');
    expect(PRIVAT_KURSART_GROUPS[0].values).toEqual(['workshop_event']);
  });
});

describe('Suchfilter mit ODER-Logik', () => {
  it('«Mehrtägig / Wochenkurs» findet wochenkurs, einfuehrungskurs und retreat_intensiv', () => {
    for (const value of ['wochenkurs', 'einfuehrungskurs', 'retreat_intensiv']) {
      expect(kursartMatchesFilter(value, 'wochenkurs', 'privat')).toBe(true);
    }
    expect(kursartMatchesFilter('workshop_event', 'wochenkurs', 'privat')).toBe(false);
  });

  it('«Feriencamp / Ferienkurs» und «Einzeltermin / Workshop / Event» fassen die Kinder-Werte zusammen', () => {
    expect(kursartMatchesFilter('ferienkurs', 'feriencamp', 'kinder')).toBe(true);
    expect(kursartMatchesFilter('feriencamp', 'feriencamp', 'kinder')).toBe(true);
    expect(kursartMatchesFilter('kindergeburtstag', 'events_workshops', 'kinder')).toBe(true);
    expect(kursartMatchesFilter('freizeitkurs', 'feriencamp', 'kinder')).toBe(false);
  });

  it('«Zertifikat / Ausbildung» findet beide Säulen', () => {
    expect(saeulenMatchFilter(['ausbildung'], 'zertifikatslehrgang')).toBe(true);
    expect(saeulenMatchFilter(['zertifikatslehrgang', 'fachkurs'], 'zertifikatslehrgang')).toBe(true);
    expect(saeulenMatchFilter(['fachkurs'], 'zertifikatslehrgang')).toBe(false);
    expect(saeulenMatchFilter(null, 'workshop')).toBe(false);
    expect(saeulenMatchFilter(null, '')).toBe(true);
  });

  it('alte URL-Einzelwerte funktionieren weiter und landen in ihrer Gruppe', () => {
    expect(getKursartFilterValues('ferienkurs', 'kinder')).toEqual(['feriencamp', 'ferienkurs']);
    expect(getKursartFilterValues('retreat_intensiv', 'privat')).toEqual(['wochenkurs', 'einfuehrungskurs', 'retreat_intensiv']);
    expect(getKursartFilterValues('kindergeburtstag')).toEqual(['events_workshops', 'kindergeburtstag']);
    expect(saeulenMatchFilter(['zertifikatslehrgang'], 'ausbildung')).toBe(true);
    // Kurzformen aus geteilten Links
    expect(kursartMatchesFilter('retreat_intensiv', 'retreat', 'privat')).toBe(true);
    expect(kursartMatchesFilter('kindergeburtstag', 'geburtstag', 'kinder')).toBe(true);
    expect(saeulenMatchFilter(['zertifikatslehrgang'], 'zertifikat')).toBe(true);
  });

  it('unbekannte Werte werfen keinen Fehler und suchen nur nach sich selbst', () => {
    expect(getKursartFilterValues('gibtsnicht')).toEqual(['gibtsnicht']);
    expect(kursartMatchesFilter('wochenkurs', 'gibtsnicht', 'privat')).toBe(false);
    expect(getKursartFilterValues('')).toEqual([]);
    expect(findKursartGroup(null)).toBeNull();
  });

  it('«workshop» ist in Beruf & Karriere die Säule, nicht ein Privat-Alias', () => {
    expect(findKursartGroup('workshop', 'professionell').key).toBe('workshop');
    expect(findKursartGroup('workshop').key).toBe('workshop');
    expect(getKursartFilterLabel('ausbildung', 'professionell')).toBe('Zertifikat / Ausbildung');
  });
});

describe('Formular: bestehende Detailwerte bleiben erhalten', () => {
  const wochenkursGroup = PRIVAT_KURSART_GROUPS[1];
  const workshopGroup = PRIVAT_KURSART_GROUPS[0];

  it('Klick auf die schon aktive Gruppe überschreibt retreat_intensiv nicht', () => {
    expect(selectKursartGroup(wochenkursGroup, 'retreat_intensiv')).toBe('retreat_intensiv');
  });

  it('Umstellen auf eine andere Gruppe speichert deren Schlüssel', () => {
    expect(selectKursartGroup(workshopGroup, 'retreat_intensiv')).toBe('workshop_event');
    expect(selectKursartGroup(wochenkursGroup, '')).toBe('wochenkurs');
  });

  it('Beruf: Gruppen an/aus lassen andere Säulen unangetastet', () => {
    const zert = BERUF_KURSART_GROUPS[2];
    const workshop = BERUF_KURSART_GROUPS[0];
    expect(toggleSaeulenGroup(zert, ['ausbildung', 'fachkurs'])).toEqual(['fachkurs']);
    expect(toggleSaeulenGroup(workshop, ['ausbildung'])).toEqual(['ausbildung', 'workshop']);
    expect(toggleSaeulenGroup(zert, [])).toEqual(['zertifikatslehrgang']);
  });
});
