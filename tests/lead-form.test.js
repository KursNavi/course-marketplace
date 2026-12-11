import { describe, expect, it } from 'vitest';
import {
  buildLeadIntentFields,
  isTeamEventEligible,
  leadServerErrorType,
  parseGroupSize,
  validateLeadForm,
} from '../src/lib/leadForm.js';

describe('Anfrageformular: Prüfung', () => {
  it('verlangt nur Name und E-Mail', () => {
    expect(validateLeadForm({ name: 'Sara', email: 'sara@example.com' })).toEqual({});
  });

  it('meldet fehlende Pflichtfelder mit verständlichem Text', () => {
    const errors = validateLeadForm({ name: '  ', email: '' });
    expect(errors.name.type).toBe('missing');
    expect(errors.email.type).toBe('missing');
    expect(errors.name.message).toMatch(/Namen/);
    expect(Object.keys(errors)).toEqual(['name', 'email']);
  });

  it('erkennt eine unvollständige E-Mail-Adresse', () => {
    expect(validateLeadForm({ name: 'Sara', email: 'sara@example' }).email.type).toBe('invalid');
    expect(validateLeadForm({ name: 'Sara', email: ' sara@example.ch ' })).toEqual({});
  });

  it('prüft die Gruppengrösse nur beim Teamevent und nur, wenn ausgefüllt', () => {
    const base = { name: 'Sara', email: 'sara@example.com' };
    expect(validateLeadForm({ ...base, teamEvent: true, groupSize: '' })).toEqual({});
    expect(validateLeadForm({ ...base, teamEvent: true, groupSize: '12' })).toEqual({});
    expect(validateLeadForm({ ...base, teamEvent: true, groupSize: '0' }).groupSize.type).toBe('invalid');
    expect(validateLeadForm({ ...base, teamEvent: true, groupSize: '2.5' }).groupSize.type).toBe('invalid');
    expect(validateLeadForm({ ...base, teamEvent: false, groupSize: 'abc' })).toEqual({});
  });
});

describe('Anfrageformular: Absicht', () => {
  it('ohne Häkchen ist es eine Einzelanfrage', () => {
    expect(buildLeadIntentFields({ teamEvent: false, groupSize: '20' })).toEqual({ intent: 'single_inquiry' });
  });

  it('mit Häkchen ein Teamevent, Gruppengrösse nur wenn gültig', () => {
    expect(buildLeadIntentFields({ teamEvent: true, groupSize: '20' })).toEqual({ intent: 'team_event', groupSize: 20 });
    expect(buildLeadIntentFields({ teamEvent: true, groupSize: '' })).toEqual({ intent: 'team_event' });
  });

  it('parst die Gruppengrösse streng', () => {
    expect(parseGroupSize('')).toBeNull();
    expect(parseGroupSize(' 7 ')).toBe(7);
    expect(parseGroupSize('-3')).toBeNaN();
    expect(parseGroupSize('1001')).toBeNaN();
  });
});

describe('Anfrageformular: Fehlerarten fürs Tracking', () => {
  it('ordnet Serverantworten festen Kennungen zu', () => {
    expect(leadServerErrorType(0)).toBe('network');
    expect(leadServerErrorType(429)).toBe('rate_limited');
    expect(leadServerErrorType(400)).toBe('rejected');
    expect(leadServerErrorType(500)).toBe('server_error');
  });
});

describe('Anfrageformular: Wann gibt es das Teamevent-Häkchen?', () => {
  const category = (type, area, extra = {}) => ({ category_type: type, category_area: area, ...extra });
  const teamCourse = (extra = {}) => ({
    title: 'Teamevent: Gemeinsam kochen',
    all_categories: [category('professionell', 'teamentwicklung_zusammenarbeit', { area_id: 34 })],
    beruf_saeulen: ['workshop'],
    ...extra,
  });
  const hobbyWorkshop = (area, extra = {}) => ({
    title: 'Silberring schmieden',
    category_type: 'privat',
    category_area: area,
    privat_kursart: 'workshop_event',
    ...extra,
  });

  it('zeigt es bei allen Kursen der Teamentwicklung, auch mit Vorauswahl Fachkurs', () => {
    expect(isTeamEventEligible(teamCourse())).toBe(true);
    expect(isTeamEventEligible(teamCourse({ beruf_saeulen: ['fachkurs'] }))).toBe(true);
    // Erkennung auch über ID oder URL-Schreibweise des Bereichs.
    expect(isTeamEventEligible({ title: 'Teamtag', all_categories: [{ category_type: 'professionell', category_area: 'x', area_id: '34' }] })).toBe(true);
    expect(isTeamEventEligible({ title: 'Teamtag', category_type: 'beruflich', category_area: 'teamentwicklung-zusammenarbeit' })).toBe(true);
  });

  it('zeigt es bei einmaligen Workshops in Kunst, Kochen und Nachhaltigkeit', () => {
    for (const area of ['kunst', 'kunst_kreativ', 'kreativitaet', 'kochen_backen', 'kochen-backen', 'nachhaltigkeit_alltag']) {
      expect(isTeamEventEligible(hobbyWorkshop(area))).toBe(true);
    }
    expect(isTeamEventEligible({ title: 'Malen', privat_kursart: 'workshop_event', all_categories: [category('privat', 'irgendwas', { area_id: 12 })] })).toBe(true);
    // Alte Schreibweise des Segments.
    expect(isTeamEventEligible(hobbyWorkshop('kunst', { category_type: 'privat_hobby' }))).toBe(true);
  });

  it('nicht bei Hobbykursen, die kein einmaliger Workshop sind', () => {
    for (const kursart of ['einfuehrungskurs', 'wochenkurs', 'retreat_intensiv', null]) {
      expect(isTeamEventEligible(hobbyWorkshop('kunst', { privat_kursart: kursart }))).toBe(false);
    }
  });

  it('nicht in anderen Bereichen', () => {
    expect(isTeamEventEligible(hobbyWorkshop('yoga_achtsamkeit'))).toBe(false);
    expect(isTeamEventEligible(hobbyWorkshop('sprachen'))).toBe(false);
    expect(isTeamEventEligible({ title: 'Projektmanagement', category_type: 'professionell', category_area: 'wirtschaft_management', beruf_saeulen: ['workshop'] })).toBe(false);
    expect(isTeamEventEligible({ title: 'Kurs ohne Kategorie' })).toBe(false);
    expect(isTeamEventEligible(null)).toBe(false);
  });

  it('nie bei Kinder- & Jugendkursen', () => {
    expect(isTeamEventEligible(hobbyWorkshop('kreativitaet', { category_type: 'kinder' }))).toBe(false);
    expect(isTeamEventEligible(hobbyWorkshop('kunst', { category_type: 'kinder_jugend' }))).toBe(false);
    expect(isTeamEventEligible(hobbyWorkshop('kunst', { all_categories: [category('kinder', 'kreativitaet')] }))).toBe(false);
    expect(isTeamEventEligible(hobbyWorkshop('kunst', { kinder_kursart: 'kindergeburtstag' }))).toBe(false);
    expect(isTeamEventEligible(teamCourse({ all_categories: [category('kinder', 'teamentwicklung_zusammenarbeit')] }))).toBe(false);
  });

  it('nie bei Lehrgängen, Ausbildungen und mehrwöchigen Kursen', () => {
    expect(isTeamEventEligible(teamCourse({ beruf_saeulen: ['zertifikatslehrgang'] }))).toBe(false);
    expect(isTeamEventEligible(teamCourse({ beruf_saeulen: ['workshop', 'ausbildung'] }))).toBe(false);
    for (const title of ['CAS Teamleitung', 'Ausbildung Teamcoach', 'Teamcoach-Lehrgang', 'Diplom Teamentwicklung', 'Fachausweis Führung', 'Zertifikatskurs Teamarbeit', 'MAS Leadership', 'Mehrwöchiger Teamkurs']) {
      expect(isTeamEventEligible(teamCourse({ title }))).toBe(false);
    }
    expect(isTeamEventEligible(hobbyWorkshop('kunst', { title: 'Studienjahr Kunst Grundlagen' }))).toBe(false);
    // Der Artikel "das" ist kein DAS-Lehrgang.
    expect(isTeamEventEligible(teamCourse({ title: 'Das Teamevent für Ihre Firma' }))).toBe(true);

    const longEvent = { start_date: '2026-03-02T08:00:00Z', end_date: '2026-03-30T17:00:00Z' };
    const weekendEvent = { start_date: '2026-03-07T08:00:00Z', end_date: '2026-03-08T17:00:00Z' };
    expect(isTeamEventEligible(teamCourse({ course_events: [longEvent] }))).toBe(false);
    expect(isTeamEventEligible(teamCourse({ course_events: [weekendEvent, { start_date: '2026-04-01T08:00:00Z', end_date: null }] }))).toBe(true);
  });
});
