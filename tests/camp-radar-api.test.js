/**
 * Feriencamp-Radar (api/camp-radar.js): Anmeldung per Upsert, Honeypot,
 * Rate-Limit, Bestätigung mit 1-Klick-Abmeldelink, Admin-Notiz ohne
 * E-Mail-Adresse und Abmeldung über den Token.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let mockSupabase;
let sentEmails;
let upserts;
let updates;
let ipCount;
let existingRow;
let updateResult;

vi.mock('@supabase/supabase-js', () => ({ createClient: vi.fn(() => mockSupabase) }));
vi.mock('resend', () => ({ Resend: class Resend {} }));
vi.mock('../api/_lib/email-config.js', () => ({
  getEmailConfig: () => ({ from: 'KursNavi <info@test.local>', adminEmail: 'admin@test.local', supportEmail: 'info@test.local' }),
  sendEmailOrThrow: async (_resend, tag, payload) => {
    sentEmails.push({ ...payload, _tag: tag });
    return { data: { id: `resend-${tag}` }, error: null };
  },
}));

const TOKEN = '0b9d5c0e-1f3a-4c2b-8e7d-6a5b4c3d2e1f';

function buildSupabase() {
  return {
    from(table) {
      if (table !== 'camp_radar_subscriptions') throw new Error(`unexpected table ${table}`);
      return {
        select: (_columns, options) => {
          const filters = {};
          const query = {
            eq: (column, value) => {
              filters[column] = value;
              // Zähler für die Admin-Notiz: ...eq('canton').eq('status') ist das Ende der Kette.
              if (options?.head && column === 'status') return Promise.resolve({ count: 3, error: null });
              return query;
            },
            gte: async () => ({ count: ipCount, error: null }),
            maybeSingle: async () => ({ data: existingRow, error: null }),
          };
          return query;
        },
        upsert: (values, options) => {
          upserts.push({ values, options });
          return { select: () => ({ single: async () => ({ data: { id: 'sub-1', unsubscribe_token: TOKEN }, error: null }) }) };
        },
        update: (values) => ({
          eq: (column, value) => ({
            select: async () => { updates.push({ values, column, value }); return updateResult; },
          }),
        }),
      };
    },
  };
}

function makeRes() {
  return {
    _status: null,
    _body: null,
    headers: {},
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this._status = code; return this; },
    json(body) { this._body = body; return this; },
    send(body) { this._body = body; return this; },
  };
}

async function call({ method = 'POST', body, query = {} }) {
  const { default: handler } = await import('../api/camp-radar.js');
  const res = makeRes();
  await handler({ method, body, query, headers: { 'x-forwarded-for': '203.0.113.9', host: 'kursnavi.ch' } }, res);
  return res;
}

const VALID = { canton: 'zuerich', ageGroup: '8-10', email: 'Eltern@Beispiel.ch', sourcePath: '/feriencamps/zuerich' };

describe('Feriencamp-Radar', () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.LEAD_HASH_SALT = 'test-salt';
    mockSupabase = buildSupabase();
    sentEmails = [];
    upserts = [];
    updates = [];
    ipCount = 0;
    existingRow = null;
    updateResult = { data: [{ id: 'sub-1' }], error: null };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.LEAD_HASH_SALT;
  });

  it('meldet per Upsert auf (email, canton) an — Adresse kleingeschrieben, IP nur als Hash', async () => {
    const res = await call({ body: VALID });

    expect(res._status).toBe(200);
    expect(res._body).toEqual({ success: true });
    expect(upserts).toHaveLength(1);
    expect(upserts[0].options).toEqual({ onConflict: 'email,canton' });
    expect(upserts[0].values).toMatchObject({
      email: 'eltern@beispiel.ch',
      canton: 'zuerich',
      child_age_group: '8-10',
      holiday_preference: null,
      status: 'active',
      source_path: '/feriencamps/zuerich',
      unsubscribed_at: null,
    });
    expect(upserts[0].values.ip_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(upserts[0].values)).not.toContain('203.0.113.9');
  });

  it('schickt eine Bestätigung mit 1-Klick-Abmeldelink und eine Admin-Notiz ohne Adresse', async () => {
    await call({ body: VALID });

    const confirmation = sentEmails.find((mail) => mail._tag === 'camp-radar-confirmation');
    const unsubscribeUrl = `https://kursnavi.ch/api/camp-radar/unsubscribe?token=${TOKEN}`;
    expect(confirmation.to).toBe('eltern@beispiel.ch');
    expect(confirmation.subject).toBe('Feriencamp-Radar für Zürich ist aktiv');
    expect(confirmation.html).toContain(unsubscribeUrl);
    expect(confirmation.headers).toEqual({ 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });

    const admin = sentEmails.find((mail) => mail._tag === 'camp-radar-admin-note');
    expect(admin.to).toBe('info@kursnavi.ch');
    expect(admin.subject).toBe('Feriencamp-Radar: neue Anmeldung Zürich (8–10 Jahre)');
    expect(admin.html).toContain('<strong>3</strong>');
    expect(admin.html).not.toContain('beispiel.ch');
  });

  it('beantwortet den Honeypot still und lehnt ungültige Angaben ab', async () => {
    const bot = await call({ body: { ...VALID, _company: 'x' } });
    expect(bot._status).toBe(200);

    const invalid = await call({ body: { ...VALID, canton: 'vaud' } });
    expect(invalid._status).toBe(400);
    expect(invalid._body.error).toBe('Bitte wähle deinen Kanton.');
    expect(upserts).toEqual([]);
    expect(sentEmails).toEqual([]);
  });

  it('bremst viele Anmeldungen von derselben IP', async () => {
    ipCount = 5;
    const res = await call({ body: VALID });
    expect(res._status).toBe(429);
    expect(upserts).toEqual([]);
  });

  it('schickt keine zweite Mail, wenn dieselbe Adresse sich gerade erst angemeldet hat', async () => {
    existingRow = { id: 'sub-1', status: 'active', updated_at: new Date().toISOString() };
    const res = await call({ body: VALID });
    expect(res._status).toBe(200);
    expect(res._body).toMatchObject({ success: true, already_active: true });
    expect(upserts).toEqual([]);
    expect(sentEmails).toEqual([]);
  });

  it('meldet eine früher abgemeldete Adresse wieder an', async () => {
    existingRow = { id: 'sub-1', status: 'unsubscribed', updated_at: new Date().toISOString() };
    await call({ body: VALID });
    expect(upserts).toHaveLength(1);
    expect(upserts[0].values.status).toBe('active');
  });

  it('meldet über den Token mit 1 Klick ab', async () => {
    const res = await call({ method: 'GET', query: { action: 'unsubscribe', token: TOKEN } });
    expect(res._status).toBe(200);
    expect(res._body).toContain('Du bist abgemeldet');
    expect(res._body).toContain('noindex');
    expect(res.headers['Cache-Control']).toBe('no-store');
    expect(updates[0]).toMatchObject({ column: 'unsubscribe_token', value: TOKEN, values: { status: 'unsubscribed' } });
  });

  it('akzeptiert die Abmeldung auch als List-Unsubscribe-POST', async () => {
    const res = await call({ method: 'POST', query: { action: 'unsubscribe', token: TOKEN } });
    expect(res._status).toBe(200);
    expect(updates).toHaveLength(1);
  });

  it('weist kaputte oder unbekannte Abmeldelinks freundlich ab', async () => {
    const broken = await call({ method: 'GET', query: { action: 'unsubscribe', token: 'abc' } });
    expect(broken._status).toBe(400);
    expect(updates).toEqual([]);

    updateResult = { data: [], error: null };
    const unknown = await call({ method: 'GET', query: { action: 'unsubscribe', token: TOKEN } });
    expect(unknown._status).toBe(404);
  });

  it('erlaubt für die Anmeldung nur POST', async () => {
    const res = await call({ method: 'GET', body: VALID });
    expect(res._status).toBe(405);
  });
});
