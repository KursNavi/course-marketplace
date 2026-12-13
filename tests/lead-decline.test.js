/**
 * Lead-Paywall: gesperrte Anfrage kostenlos absagen.
 *  - Absage nur per POST (GET / Mail-Scanner / Prefetch ändern nichts)
 *  - locked → declined, danach keine Freischaltung mehr möglich
 *  - neutrale Absage-Mail an die anfragende Person, genau einmal
 *  - verschlüsselte Kontaktdaten direkt nach dem Versand gelöscht
 *  - Status-Info an KursNavi ohne Klartext-Kontaktdaten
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
const lead1 = () => db.tables.leads.find((row) => row.id === 'lead-1');
const contacts = () => db.tables.lead_unlock_contacts.filter((row) => row.lead_id === 'lead-1');
const mails = (tag) => sentEmails.filter((m) => m.tag === tag);

beforeEach(async () => {
  process.env.LEAD_MESSAGE_ENCRYPTION_KEY = Buffer.alloc(32, 5).toString('base64');
  process.env.VITE_SITE_URL = 'https://kursnavi.ch';
  sentEmails = [];
  failMailTag = null;
  createdCheckouts = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await seed();
});

afterEach(() => vi.restoreAllMocks());

describe('Schutz vor versehentlicher Absage', () => {
  it('GET auf die API (Mail-Scanner, Prefetch) sagt nie ab', async () => {
    await call({ method: 'GET', query: { token: TOKEN, action: 'decline' } });
    await call({ method: 'HEAD', query: { token: TOKEN, action: 'decline' } });
    expect(lead1().unlock_status).toBe('locked');
    expect(contacts()).toHaveLength(1);
    expect(mails('lead-declined-to-requester')).toHaveLength(0);
  });

  it('POST ohne action=decline (Kurzinfo der Bestätigungsseite) sagt nicht ab', async () => {
    const res = await call({ method: 'POST', body: { token: TOKEN } });
    expect(res.statusCode).toBe(200);
    expect(res._body.lead).toMatchObject({ status: 'locked', courseTitle: 'Töpfern am Abend' });
    expect(lead1().unlock_status).toBe('locked');
    expect(mails('lead-declined-to-requester')).toHaveLength(0);
  });

  it('ungültiger Token: 404, nichts passiert', async () => {
    const res = await decline({ token: 'X'.repeat(43) });
    expect(res.statusCode).toBe(404);
    const bad = await decline({ token: 'kurz' });
    expect(bad.statusCode).toBe(404);
    expect(lead1().unlock_status).toBe('locked');
    expect(sentEmails).toHaveLength(0);
  });

  it('der Link in der Mail zeigt auf die Bestätigungsseite, nicht auf die API', async () => {
    const { buildDeclinePageUrl } = await lib();
    expect(buildDeclinePageUrl('https://kursnavi.ch', TOKEN)).toBe(`https://kursnavi.ch/anfrage-absagen?token=${TOKEN}`);
  });
});

describe('Absage per POST', () => {
  it('setzt declined mit Zeitpunkt und Grund, löscht die Kontaktdaten und informiert die Person', async () => {
    const res = await decline({ reason: 'fully_booked' });
    expect(res.statusCode).toBe(200);
    expect(res._body).toMatchObject({ declined: true, alreadyDeclined: false, requesterNotified: true });
    expect(JSON.stringify(res._body)).not.toContain('anna@example.com');

    expect(lead1()).toMatchObject({ unlock_status: 'declined', decline_reason: 'fully_booked' });
    expect(lead1().declined_at).toBeTruthy();
    expect(lead1().decline_email_sent_at).toBeTruthy();
    expect(contacts()).toHaveLength(0);

    const [mail] = mails('lead-declined-to-requester');
    expect(mail.to).toBe('anna@example.com');
    expect(mail.replyTo).toBe('hilfe@test.local');
    expect(mail.bcc).toBeUndefined();
    expect(mail.subject).toBe('Deine Kursanfrage: Töpfern am Abend');
  });

  it('Absage-Mail: höflicher, neutraler Text im Namen von KursNavi — ohne Anbieter und ohne Grund', async () => {
    await decline({ reason: 'not_a_fit' });
    const [mail] = mails('lead-declined-to-requester');
    expect(mail.html).toContain('Hallo Anna,');
    expect(mail.html).toContain('Vielen Dank für deine Anfrage für <strong>Töpfern am Abend</strong>.');
    expect(mail.html).toContain('Leider konnte der Anbieter deine Anfrage aktuell nicht annehmen (z. B. terminlich oder wegen Auslastung).');
    expect(mail.html).toContain('Entdecke hier weitere passende Workshops in deiner Region:');
    expect(mail.html).toContain('Weitere Workshops entdecken');
    expect(mail.html).not.toContain('Atelier Ton');
    expect(mail.html).not.toContain('Passt nicht zum Angebot');
    expect(mail.html).not.toContain('079 555 66 77');
  });

  it('Link führt zur Thema/Kanton-Seite, wenn es dort weitere Kurse gibt', async () => {
    await seed({ otherCourses: [{ id: 77, title: 'Aquarell', category_area: 'kunst', canton: 'Zürich', status: 'published' }] });
    await decline();
    const [mail] = mails('lead-declined-to-requester');
    const path = getCategoryLocationPathForCourse(COURSE);
    expect(path).toBe('/courses/kunst/zuerich');
    expect(mail.html).toContain(`href="https://kursnavi.ch${path}"`);
    expect(mail.html).toContain('https://kursnavi.ch/search');
  });

  it('ohne weitere Kurse in Thema/Kanton führt der Link zur Kurssuche', async () => {
    await seed({ otherCourses: [{ id: 78, title: 'Aquarell', category_area: 'kunst', canton: 'Bern', status: 'published' }] });
    await decline();
    const [mail] = mails('lead-declined-to-requester');
    expect(mail.html).toContain('href="https://kursnavi.ch/search"');
    expect(mail.html).not.toContain('/courses/kunst/zuerich');
  });

  it('Status-Info an KursNavi: Grund und Status, keine Klartext-Kontaktdaten, keine BCC mit Empfängeradresse', async () => {
    await decline({ reason: 'date_mismatch' });
    const [notice] = mails('lead-declined-admin-notice');
    expect(notice.to).toBe('admin@test.local');
    expect(notice.subject).toBe('Lead abgesagt: Töpfern am Abend');
    expect(notice.html).toContain('lead-1');
    expect(notice.html).toContain('Termin passt nicht');
    expect(notice.html).toContain('versendet');
    expect(notice.html).toMatch(/Kontaktdaten gelöscht:.*ja/s);
    for (const secret of ['Anna', 'anna@example.com', '079 555 66 77']) {
      expect(notice.html).not.toContain(secret);
      expect(JSON.stringify(notice)).not.toContain(secret);
    }
    // Keine Mail an KursNavi trägt die Adresse der anfragenden Person.
    for (const m of sentEmails.filter((x) => x.to === 'admin@test.local' || x.bcc === 'admin@test.local')) {
      expect(JSON.stringify(m)).not.toContain('anna@example.com');
    }
  });

  it('unbekannter Grund wird ignoriert (optional)', async () => {
    await decline({ reason: "'; DROP TABLE leads; --" });
    expect(lead1().unlock_status).toBe('declined');
    expect(lead1().decline_reason).toBeNull();
    expect(mails('lead-declined-admin-notice')[0].html).toContain('nicht angegeben');
  });

  it('ist idempotent: zweiter Klick → keine zweite Mail', async () => {
    await decline();
    const second = await decline();
    expect(second.statusCode).toBe(200);
    expect(second._body).toMatchObject({ declined: true, alreadyDeclined: true });
    expect(mails('lead-declined-to-requester')).toHaveLength(1);
    expect(mails('lead-declined-admin-notice')).toHaveLength(1);
  });

  it('Doppelklick parallel (Promise.all) → genau eine Absage-Mail', async () => {
    const { declineLockedLead } = await lib();
    const lead = { ...lead1() };
    await Promise.all([1, 2, 3].map(() => declineLockedLead({ supabase: db.client, resend: {}, lead, baseUrl: 'https://kursnavi.ch' })));
    expect(mails('lead-declined-to-requester')).toHaveLength(1);
    expect(lead1().unlock_status).toBe('declined');
  });

  it('Mailfehler → 500, Kontaktdaten bleiben für den erneuten Versuch; Retry holt die Mail nach und löscht dann', async () => {
    failMailTag = 'lead-declined-to-requester';
    const first = await decline();
    expect(first.statusCode).toBe(500);
    expect(first._body.error).toContain('Die Absage ist gespeichert');
    expect(lead1().unlock_status).toBe('declined');
    expect(lead1().decline_email_sent_at).toBeNull();
    expect(contacts()).toHaveLength(1);
    const [failedNotice] = mails('lead-declined-admin-notice');
    expect(failedNotice.subject).toContain('FEHLGESCHLAGEN');
    expect(failedNotice.html).not.toContain('anna@example.com');

    const retry = await decline();
    expect(retry.statusCode).toBe(200);
    expect(mails('lead-declined-to-requester')).toHaveLength(1);
    expect(contacts()).toHaveLength(0);
  });

  it('Kontaktdaten erst NACH dem Versand gelöscht (Reihenfolge)', async () => {
    await decline();
    const ops = db.log.filter((entry) => entry.table === 'lead_unlock_contacts').map((entry) => entry.op);
    expect(ops).toEqual(['select', 'delete']);
    // Beim Versand der Absage lagen die Kontaktdaten noch vor, bei der Status-Info schon nicht mehr.
    expect(mails('lead-declined-to-requester')[0].contactsAtSend).toBe(1);
    expect(mails('lead-declined-admin-notice')[0].contactsAtSend).toBe(0);
  });

  it('bereits freigeschaltete Anfrage kann nicht abgesagt werden (409), Kontaktdaten bleiben', async () => {
    Object.assign(lead1(), { unlock_status: 'unlocked', unlocked_at: '2026-12-11T00:00:00Z', unlock_stripe_session_id: 'cs_old' });
    const res = await decline();
    expect(res.statusCode).toBe(409);
    expect(lead1().unlock_status).toBe('unlocked');
    expect(contacts()).toHaveLength(1);
    expect(mails('lead-declined-to-requester')).toHaveLength(0);
  });
});

describe('Nach der Absage', () => {
  it('Freischalt-Link startet keinen Checkout mehr', async () => {
    await decline();
    const res = await call({ method: 'GET', query: { token: TOKEN } });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe('https://kursnavi.ch/anfrage-freischalten?status=declined');
    expect(createdCheckouts).toHaveLength(0);
  });

  it('Zahlung aus einem vorher geöffneten Checkout wird erstattet, Lead bleibt abgesagt', async () => {
    await decline();
    const { processLeadUnlockCheckout } = await lib();
    const refunds = { create: vi.fn().mockResolvedValue({}) };
    const result = await processLeadUnlockCheckout({
      supabase: db.client,
      resend: {},
      stripe: { refunds },
      baseUrl: 'https://kursnavi.ch',
      session: {
        id: 'cs_test_late',
        payment_status: 'paid',
        currency: 'chf',
        amount_total: 1000,
        payment_intent: 'pi_late',
        metadata: { type: 'lead_unlock', leadId: 'lead-1' },
      },
    });
    expect(result.httpStatus).toBe(200);
    expect(result.body.note).toBe('Payment for declined lead refunded');
    expect(refunds.create).toHaveBeenCalledWith({ payment_intent: 'pi_late' });
    expect(lead1().unlock_status).toBe('declined');
    expect(sentEmails.filter((m) => m.tag === 'lead-unlocked-to-provider')).toHaveLength(0);
  });

  it('declined zählt nicht zum inklusiven Kontingent', async () => {
    await decline();
    const { countIncludedLeads } = await lib();
    const { count } = await countIncludedLeads({ supabase: db.client, providerId: 'prov-1', since: null });
    expect(count).toBe(0);
  });
});

describe('Dashboard-Liste', () => {
  const list = () => call({ method: 'GET', query: { action: 'list' }, headers: { host: 'kursnavi.ch', 'x-forwarded-proto': 'https', authorization: 'Bearer jwt-prov-1' } });

  it('gesperrte Anfrage hat Freischalt- und Absage-Link', async () => {
    const res = await list();
    const [item] = res._body.leads;
    expect(item.unlockUrl).toBe(`https://kursnavi.ch/api/lead-unlock?token=${TOKEN}`);
    expect(item.declineUrl).toBe(`https://kursnavi.ch/anfrage-absagen?token=${TOKEN}`);
  });

  it('abgesagte Anfrage: keine Links, keine Vorschau, keine Kontaktdaten', async () => {
    await decline();
    const res = await list();
    const [item] = res._body.leads;
    expect(item.status).toBe('declined');
    expect(item.unlockUrl).toBeUndefined();
    expect(item.declineUrl).toBeUndefined();
    expect(item.preview).toBeUndefined();
    expect(item.contact).toBeUndefined();
  });
});

describe('Migration 20261213120000_lead_decline.sql', () => {
  const sql = readFileSync(resolve(process.cwd(), 'supabase/migrations/20261213120000_lead_decline.sql'), 'utf8');
  const flat = sql.replace(/\s+/g, ' ');

  it('ist idempotent', () => {
    expect(sql.match(/ADD COLUMN(?! IF NOT EXISTS)/g) || []).toHaveLength(0);
    const addConstraints = sql.match(/ADD CONSTRAINT (\w+)/g).map((m) => m.split(' ')[2]);
    expect(addConstraints.length).toBeGreaterThan(0);
    for (const name of addConstraints) expect(sql).toContain(`DROP CONSTRAINT IF EXISTS ${name}`);
  });

  it('erweitert den Status um declined und legt Zeitpunkt, Grund und Versandmarke an', () => {
    expect(flat).toContain("unlock_status IS NULL OR unlock_status IN ('locked', 'unlocked', 'declined')");
    for (const column of ['declined_at TIMESTAMPTZ', 'decline_reason TEXT', 'decline_email_sent_at TIMESTAMPTZ']) {
      expect(flat).toContain(`ADD COLUMN IF NOT EXISTS ${column}`);
    }
    expect(flat).toContain("decline_reason IS NULL OR decline_reason IN ('date_mismatch', 'not_a_fit', 'fully_booked')");
    expect(flat).toContain("unlock_status IS DISTINCT FROM 'declined' OR declined_at IS NOT NULL");
  });

  it('Gründe in SQL und App stimmen überein', async () => {
    const { LEAD_DECLINE_REASONS } = await import('../src/lib/leadPaywall.js');
    for (const reason of Object.keys(LEAD_DECLINE_REASONS)) expect(flat).toContain(`'${reason}'`);
  });
});
