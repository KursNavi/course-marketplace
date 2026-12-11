import { describe, expect, it } from 'vitest';
import {
  buildLeadIntentFields,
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
