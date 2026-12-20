/**
 * Bugfix nach der ersten echten Paywall-Zahlung:
 *  - «Deine Anfragen» zählt das inklusive Kontingent korrekt und zeigt
 *    freigeschaltete Anfragen mit Kontaktdaten (echter Anbieter-Login)
 *  - Admin-Impersonation («Anschauen») liefert die Sicht des Anbieters statt
 *    der des Admins — aber nur für echte Admins
 *  - Freischaltungs-Mail verlinkt direkt auf «Deine Anfragen»
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMemorySupabase } from './helpers/memorySupabase.js';

let db;
let sentEmails;

vi.mock('@supabase/supabase-js', () => ({ createClient: vi.fn(() => db.client) }));
vi.mock('resend', () => ({ Resend: class Resend {} }));
vi.mock('../api/_lib/email-config.js', () => ({
  getEmailConfig: () => ({ from: 'KursNavi <info@test.local>', adminEmail: 'admin@test.local', supportEmail: 'hilfe@test.local' }),
  resolveUserEmail: async (_s, _u, email) => email,
  sendEmailOrThrow: async (_r, tag, payload) => {
    sentEmails.push({ tag, ...payload });
    return { data: { id: `mail-${sentEmails.length}` }, error: null };
  },
}));
vi.mock('../api/_lib/stripe.js', () => ({
  getStripeClient: () => ({ checkout: { sessions: {} } }),
  logStripeError: () => {},
}));

const PROVIDER_ID = '9d587fd1-815d-4c63-9f9b-2b97c5d1e748';
const OTHER_PROVIDER_ID = '11111111-2222-4333-8444-555555555555';
const ADMIN_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const CONTACT = { name: 'Anna Muster', email: 'anna@example.com', phone: '079 555 66 77', message: 'Ich interessiere mich für den Kurs.' };

const recent = (daysAgo) => new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString();

async function seed() {
  const { encryptLeadContact } = await import('../api/_lib/lead-paywall.js');
  const included = (id, daysAgo) => ({
    id, provider_id: PROVIDER_ID, course_id: 42, status: 'sent', unlock_status: null, created_at: recent(daysAgo),
  });
  db = createMemorySupabase({
    leads: [
      included('inc-1', 30),
      included('inc-2', 20),
      included('inc-3', 10),
      {
        id: 'lead-unlocked',
        provider_id: PROVIDER_ID,
        course_id: 42,
        lead_intent: 'single_inquiry',
        status: 'sent',
        unlock_status: 'unlocked',
        unlock_price_cents: 500,
        unlock_token: 'T'.repeat(43),
        unlocked_at: recent(0),
        unlock_stripe_session_id: 'cs_live_paid',
        created_at: recent(1),
      },
      {
        id: 'lead-other',
        provider_id: OTHER_PROVIDER_ID,
        course_id: 43,
        status: 'sent',
        unlock_status: 'unlocked',
        unlock_price_cents: 500,
        unlock_token: 'U'.repeat(43),
        unlocked_at: recent(0),
        created_at: recent(1),
      },
    ],
    lead_unlock_contacts: [
      { lead_id: 'lead-unlocked', ciphertext: encryptLeadContact(CONTACT) },
      { lead_id: 'lead-other', ciphertext: encryptLeadContact({ ...CONTACT, name: 'Fremde Person', email: 'fremd@example.com' }) },
    ],
    courses: [
      { id: 42, title: 'Aquarell für Anfänger', category_area: 'kunst_kreativitaet', canton: 'Zürich' },
      { id: 43, title: 'Teamkochen', category_area: 'kochen', canton: 'Bern' },
    ],
    profiles: [
      { id: PROVIDER_ID, role: 'teacher', email: 'atelier@test.local', package_tier: 'basic', package_expires_at: null },
      { id: OTHER_PROVIDER_ID, role: 'teacher', email: 'koch@test.local', package_tier: 'basic', package_expires_at: null },
      { id: ADMIN_ID, role: 'admin', email: 'admin@test.local', package_tier: 'basic', package_expires_at: null },
    ],
  }, {
    users: {
      'jwt-provider': { id: PROVIDER_ID },
      'jwt-other': { id: OTHER_PROVIDER_ID },
      'jwt-admin': { id: ADMIN_ID },
    },
  });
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

async function list(token, query = {}) {
  vi.resetModules();
  const { default: handler } = await import('../api/lead-unlock.js');
  const res = makeRes();
  await handler({
    method: 'GET',
    headers: { host: 'kursnavi.ch', 'x-forwarded-proto': 'https', authorization: `Bearer ${token}` },
    query: { action: 'list', ...query },
  }, res);
  return res;
}

beforeEach(async () => {
  process.env.LEAD_MESSAGE_ENCRYPTION_KEY = Buffer.alloc(32, 5).toString('base64');
  process.env.VITE_SITE_URL = 'https://kursnavi.ch';
  sentEmails = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  await seed();
});

afterEach(() => vi.restoreAllMocks());

describe('«Deine Anfragen» für den eingeloggten Anbieter', () => {
  it('3 inklusive + 1 freigeschaltete Anfrage: Kontingent 3 von 3, Kontaktdaten sichtbar', async () => {
    const res = await list('jwt-provider');
    expect(res.statusCode).toBe(200);
    expect(res._body.quota).toMatchObject({ tier: 'basic', limit: 3, used: 3 });
    expect(res._body.leads).toHaveLength(1);
    const [lead] = res._body.leads;
    expect(lead).toMatchObject({ id: 'lead-unlocked', status: 'unlocked', courseTitle: 'Aquarell für Anfänger' });
    expect(lead.contact).toEqual(CONTACT);
    expect(JSON.stringify(res._body)).not.toContain('fremd@example.com');
  });

  it('eigene ID als providerId ist erlaubt (kein Admin nötig)', async () => {
    const res = await list('jwt-provider', { providerId: PROVIDER_ID });
    expect(res.statusCode).toBe(200);
    expect(res._body.leads).toHaveLength(1);
  });
});

describe('«Deine Anfragen» bei Admin-Impersonation («Anschauen»)', () => {
  it('ohne providerId sieht der Admin seine eigene (leere) Liste — das war der Fehler im Dashboard', async () => {
    const res = await list('jwt-admin');
    expect(res._body.quota.used).toBe(0);
    expect(res._body.leads).toHaveLength(0);
  });

  it('mit providerId sieht der Admin genau die Sicht des Anbieters', async () => {
    const res = await list('jwt-admin', { providerId: PROVIDER_ID });
    expect(res.statusCode).toBe(200);
    expect(res._body.quota).toMatchObject({ limit: 3, used: 3 });
    expect(res._body.leads.map((lead) => lead.id)).toEqual(['lead-unlocked']);
    expect(res._body.leads[0].contact).toEqual(CONTACT);
  });

  it('Nicht-Admins dürfen keine fremde providerId abfragen', async () => {
    const res = await list('jwt-other', { providerId: PROVIDER_ID });
    expect(res.statusCode).toBe(403);
    expect(JSON.stringify(res._body)).not.toContain('anna@example.com');
  });

  it('ungültige providerId wird abgelehnt', async () => {
    const res = await list('jwt-admin', { providerId: 'kein-uuid' });
    expect(res.statusCode).toBe(400);
  });
});

describe('Freischaltungs-Mail', () => {
  it('verlinkt direkt auf «Deine Anfragen» im Dashboard', async () => {
    const { sendUnlockedLeadEmail } = await import('../api/_lib/lead-paywall.js');
    const lead = db.tables.leads.find((row) => row.id === 'lead-unlocked');
    lead.unlock_email_sent_at = null;
    await sendUnlockedLeadEmail({ supabase: db.client, resend: {}, lead, baseUrl: 'https://kursnavi.ch' });
    const mail = sentEmails.find((m) => m.tag === 'lead-unlocked-to-provider');
    expect(mail.html).toContain('https://kursnavi.ch/dashboard?tab=anfragen');
    expect(mail.html).toContain('«Abonnement &amp; Anfragen»');
    expect(mail.html).toContain('anna@example.com');
  });
});
