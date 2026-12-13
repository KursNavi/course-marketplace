/**
 * Kostenlose Kurzantwort auf gesperrte Leads (POST action=reply):
 *  - höchstens 1× (replied_at), Lead bleibt freischaltbar
 *  - Kontaktdaten in der Antwort → blockiert, nichts verbraucht
 *  - Mail an die anfragende Person mit CTA "Jetzt konkret anfragen"
 *  - Info an KursNavi ohne Daten der anfragenden Person
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMemorySupabase } from './helpers/memorySupabase.js';
import { getCategoryLocationPathForCourse } from '../src/lib/categoryLocation.js';

let db;
let sentEmails;
let failMailTag;
let createdCheckouts;

vi.mock('@supabase/supabase-js', () => ({ createClient: vi.fn(() => db.client) }));
vi.mock('resend', () => ({ Resend: class Resend {} }));
vi.mock('../api/_lib/email-config.js', () => ({
  getEmailConfig: () => ({ from: 'KursNavi <info@test.local>', adminEmail: 'admin@test.local', supportEmail: 'hilfe@test.local' }),
  resolveUserEmail: async (_s, _u, email) => email,
  sendEmailOrThrow: async (_r, tag, payload) => {
    if (failMailTag === tag) {
      failMailTag = null;
      throw new Error('resend down');
    }
    sentEmails.push({ tag, ...payload, contactsAtSend: db.tables.lead_unlock_contacts.length });
    return { data: { id: `mail-${sentEmails.length}` }, error: null };
  },
}));
vi.mock('../api/_lib/stripe.js', () => ({
  getStripeClient: () => ({
    checkout: {
      sessions: {
        create: async (params) => {
          createdCheckouts.push(params);
          return { id: 'cs_test_new', url: 'https://checkout.stripe.test/pay/cs_test_new' };
        },
        retrieve: async () => { throw new Error('not used'); },
      },
    },
  }),
  logStripeError: () => {},
}));

const TOKEN = 'T'.repeat(43);
const CONTACT = { name: 'Anna Muster', email: 'anna@example.com', phone: '079 555 66 77', message: 'Bitte ruf an: 079 555 66 77' };
const COURSE = { id: 42, title: 'Töpfern am Abend', category_area: 'kunst', canton: 'Zürich', status: 'published' };

async function lib() {
  return import('../api/_lib/lead-paywall.js');
}

async function seed({ otherCourses = [] } = {}) {
  const { encryptLeadContact } = await lib();
  db = createMemorySupabase({
    leads: [{
      id: 'lead-1',
      provider_id: 'prov-1',
      course_id: 42,
      lead_intent: 'single_inquiry',
      course_region_snapshot: 'Zürich',
      status: 'sent',
      unlock_status: 'locked',
      unlock_price_cents: 1000,
      unlock_token: TOKEN,
      unlocked_at: null,
      unlock_stripe_session_id: null,
      unlock_email_sent_at: null,
      declined_at: null,
      decline_reason: null,
      decline_email_sent_at: null,
      created_at: '2026-12-10T10:00:00.000Z',
    }],
    lead_unlock_contacts: [{ lead_id: 'lead-1', ciphertext: encryptLeadContact(CONTACT) }],
    courses: [COURSE, ...otherCourses],
    profiles: [{ id: 'prov-1', email: 'atelier@test.local', lead_email: null, full_name: 'Atelier Ton', package_tier: 'basic', package_expires_at: null }],
  }, { users: { 'jwt-prov-1': { id: 'prov-1' } } });
}

function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    _body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this._body = body; return this; },
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    end() { return this; },
  };
}

async function call(req) {
  vi.resetModules();
  const { default: handler } = await import('../api/lead-unlock.js');
  const res = makeRes();
  await handler({ headers: { host: 'kursnavi.ch', 'x-forwarded-proto': 'https' }, query: {}, ...req }, res);
  return res;
}

const decline = (body = {}) => call({ method: 'POST', body: { action: 'decline', token: TOKEN, ...body } });
const reply = (text, body = {}) => call({ method: 'POST', body: { action: 'reply', token: TOKEN, text, ...body } });
const CLEAN = 'Ja, der Kurs eignet sich auch für Anfänger. Material ist inbegriffen, nächster Termin am 14. März um 18:30 Uhr.';
const lead1 = () => db.tables.leads.find((row) => row.id === 'lead-1');
const contacts = () => db.tables.lead_unlock_contacts.filter((row) => row.lead_id === 'lead-1');
const mails = (tag) => sentEmails.filter((m) => m.tag === tag);

beforeEach(async () => {
  process.env.LEAD_MESSAGE_ENCRYPTION_KEY = Buffer.alloc(32, 5).toString('base64');
  process.env.VITE_SITE_URL = 'https://kursnavi.ch';
  // KI-Stufe in den API-Tests aus: nur Regeln (sicherer Fallback). Die KI-Stufe
  // selbst testet tests/lead-reply-check.test.js.
  delete process.env.LEAD_SCORING_PROVIDER;
  sentEmails = [];
  failMailTag = null;
  createdCheckouts = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await seed();
});

afterEach(() => vi.restoreAllMocks());

const replyMails = () => mails('lead-reply-to-requester');

describe('Kurzantwort: Erfolg', () => {
  it('sendet die Antwort im Namen von KursNavi an die anfragende Person', async () => {
    const res = await reply(CLEAN);
    expect(res.statusCode).toBe(200);
    expect(res._body).toEqual({ replied: true });

    const [mail] = replyMails();
    expect(mail.to).toBe('anna@example.com');
    expect(mail.replyTo).toBe('hilfe@test.local');
    expect(mail.bcc).toBeUndefined();
    expect(mail.subject).toBe('Antwort von Atelier Ton auf deine Frage zu Töpfern am Abend');
    expect(mail.html).toContain('Antwort von <strong>Atelier Ton</strong> auf deine Frage zu <strong>Töpfern am Abend</strong>:');
    expect(mail.html).toContain(CLEAN);
    expect(mail.html).toContain('Jetzt konkret anfragen');
    expect(mail.html).toMatch(/href="https:\/\/kursnavi\.ch\/courses\/[^"]*42-toepfern-am-abend"/);
    // Keine Anbieter-Mailadresse in der Mail
    expect(JSON.stringify(mail)).not.toContain('atelier@test.local');
  });

  it('Lead bleibt gesperrt und freischaltbar, Kontaktdaten bleiben gespeichert', async () => {
    await reply(CLEAN);
    expect(lead1().unlock_status).toBe('locked');
    expect(lead1().replied_at).toBeTruthy();
    expect(contacts()).toHaveLength(1);
    const res = await call({ method: 'GET', query: { token: TOKEN } });
    expect(res.headers.location).toBe('https://checkout.stripe.test/pay/cs_test_new');
    expect(createdCheckouts).toHaveLength(1);
  });

  it('Info an KursNavi: Antworttext und Status, keine Daten der anfragenden Person', async () => {
    await reply(CLEAN);
    const [notice] = mails('lead-reply-admin-notice');
    expect(notice.to).toBe('admin@test.local');
    expect(notice.html).toContain(CLEAN);
    expect(notice.html).toContain('lead-1');
    expect(notice.html).toContain('nicht verfügbar – nur Regelprüfung');
    for (const secret of ['Anna', 'anna@example.com', '079 555 66 77']) expect(JSON.stringify(notice)).not.toContain(secret);
  });

  it('höchstens einmal: zweite Antwort → 409, keine zweite Mail', async () => {
    await reply(CLEAN);
    const second = await reply('Noch eine Frage beantwortet.');
    expect(second.statusCode).toBe(409);
    expect(second._body.alreadyReplied).toBe(true);
    expect(replyMails()).toHaveLength(1);
  });

  it('Doppelklick parallel → genau eine Mail', async () => {
    await Promise.all([reply(CLEAN), reply(CLEAN), reply(CLEAN)]);
    expect(replyMails()).toHaveLength(1);
  });

  it('Kurzinfo der Reaktionsseite meldet die bereits gesendete Antwort', async () => {
    await reply(CLEAN);
    const res = await call({ method: 'POST', body: { token: TOKEN } });
    expect(res._body.lead.repliedAt).toBeTruthy();
    expect(res._body.lead.status).toBe('locked');
  });

  it('Absage bleibt nach einer Kurzantwort möglich', async () => {
    await reply(CLEAN);
    const res = await decline();
    expect(res.statusCode).toBe(200);
    expect(lead1().unlock_status).toBe('declined');
  });
});

describe('Kurzantwort: Anti-Umgehung', () => {
  it.each([
    ['mail - at - mail - punkt - com'],
    ['Ruf an: null sieben neun eins zwei drei vier fünf sechs sieben'],
    ['Alles Weitere auf unserer Website'],
    ['Schreib mir auf Instagram @atelier.ton'],
  ])('blockiert «%s»: 422 mit Preis, nichts gesendet, nichts verbraucht', async (text) => {
    const res = await reply(text);
    expect(res.statusCode).toBe(422);
    expect(res._body.blocked).toBe(true);
    expect(res._body.error).toBe('Deine Antwort scheint Kontaktdaten oder Hinweise zur direkten Kontaktaufnahme zu enthalten. Bitte entferne diese – oder schalte die Anfrage direkt für CHF 10 frei.');
    expect(sentEmails).toHaveLength(0);
    expect(lead1().replied_at ?? null).toBeNull();
    // Danach ist eine saubere Antwort weiterhin möglich.
    const ok = await reply(CLEAN);
    expect(ok.statusCode).toBe(200);
  });

  it('KI-Treffer (Stufe 2) blockiert ebenfalls', async () => {
    const { replyToLockedLead } = await lib();
    const result = await replyToLockedLead({
      supabase: db.client,
      resend: {},
      lead: { ...lead1() },
      text: 'Wir sind die mit dem roten Ofen beim Bahnhof, frag dort nach Ruth.',
      baseUrl: 'https://kursnavi.ch',
      checkReply: async () => ({ allowed: false, stage: 'ai', reasons: ['ai_contact'], ai: 'contact' }),
    });
    expect(result.status).toBe('blocked');
    expect(result.message).toContain('CHF 10');
    expect(sentEmails).toHaveLength(0);
  });

  it('über 400 Zeichen → 400', async () => {
    const res = await reply('a'.repeat(401));
    expect(res.statusCode).toBe(400);
    expect(sentEmails).toHaveLength(0);
  });

  it('leer → 400', async () => {
    expect((await reply('   ')).statusCode).toBe(400);
  });

  it('genau 400 Zeichen sind erlaubt', async () => {
    const text = 'Gerne, '.repeat(58).slice(0, 400);
    expect(text).toHaveLength(400);
    expect((await reply(text)).statusCode).toBe(200);
  });

  it('nur bei gesperrten Leads: freigeschaltet → 409', async () => {
    Object.assign(lead1(), { unlock_status: 'unlocked', unlocked_at: '2026-12-11T00:00:00Z', unlock_stripe_session_id: 'cs_old' });
    expect((await reply(CLEAN)).statusCode).toBe(409);
    expect(sentEmails).toHaveLength(0);
  });

  it('nur bei gesperrten Leads: abgesagt → 409', async () => {
    await decline();
    sentEmails = [];
    expect((await reply(CLEAN)).statusCode).toBe(409);
    expect(sentEmails).toHaveLength(0);
  });

  it('ungültiger Token → 404', async () => {
    expect((await reply(CLEAN, { token: 'X'.repeat(43) })).statusCode).toBe(404);
  });

  it('GET löst nie eine Antwort aus', async () => {
    await call({ method: 'GET', query: { token: TOKEN, action: 'reply', text: CLEAN } });
    expect(replyMails()).toHaveLength(0);
  });

  it('Mailfehler → 500, replied_at zurückgesetzt, Retry klappt', async () => {
    failMailTag = 'lead-reply-to-requester';
    const first = await reply(CLEAN);
    expect(first.statusCode).toBe(500);
    expect(lead1().replied_at).toBeNull();
    const retry = await reply(CLEAN);
    expect(retry.statusCode).toBe(200);
    expect(replyMails()).toHaveLength(1);
  });
});

describe('Dashboard-Liste', () => {
  const list = () => call({ method: 'GET', query: { action: 'list' }, headers: { host: 'kursnavi.ch', 'x-forwarded-proto': 'https', authorization: 'Bearer jwt-prov-1' } });

  it('gesperrte Anfrage hat den Antwort-Link, nach der Antwort das Datum', async () => {
    let [item] = (await list())._body.leads;
    expect(item.replyUrl).toBe(`https://kursnavi.ch/anfrage-beantworten?token=${TOKEN}`);
    expect(item.repliedAt).toBeNull();
    await reply(CLEAN);
    [item] = (await list())._body.leads;
    expect(item.repliedAt).toBeTruthy();
  });
});

describe('Migration 20261214120000_lead_details_and_reply.sql', () => {
  const sql = readFileSync(resolve(process.cwd(), 'supabase/migrations/20261214120000_lead_details_and_reply.sql'), 'utf8');
  const flat = sql.replace(/\s+/g, ' ');

  it('ist idempotent', () => {
    expect(sql.match(/ADD COLUMN(?! IF NOT EXISTS)/g) || []).toHaveLength(0);
    const addConstraints = sql.match(/ADD CONSTRAINT (\w+)/g).map((m) => m.split(' ')[2]);
    for (const name of addConstraints) expect(sql).toContain(`DROP CONSTRAINT IF EXISTS ${name}`);
  });

  it('Spalten und erlaubte Werte stimmen mit der App überein', async () => {
    for (const column of ['participants_bucket TEXT', 'preferred_timeframe TEXT', 'replied_at TIMESTAMPTZ']) {
      expect(flat).toContain(`ADD COLUMN IF NOT EXISTS ${column}`);
    }
    const { LEAD_PARTICIPANT_OPTIONS, LEAD_TIMEFRAME_OPTIONS } = await import('../src/lib/leadForm.js');
    expect(flat).toContain(`participants_bucket IN (${LEAD_PARTICIPANT_OPTIONS.map((o) => `'${o.value}'`).join(', ')})`);
    expect(flat).toContain(`preferred_timeframe IN (${LEAD_TIMEFRAME_OPTIONS.map((o) => `'${o.value}'`).join(', ')})`);
    expect(flat).toContain('CHECK (replied_at IS NULL OR unlock_status IS NOT NULL)');
  });
});
