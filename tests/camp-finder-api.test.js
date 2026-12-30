/**
 * Feriencamp-Finder (/feriencamps) über api/send-lead.js.
 *
 * Kernaussagen: Lead mit lead_intent camp_finder bzw. camp_corporate_hr ohne
 * Kurs/Anbieter und ohne Klartext-Kontaktdaten, strukturierte Angaben in
 * request_details, Attribution (inkl. gclid) nur mit Zustimmung, Mail an
 * info@kursnavi.ch mit [HIGH-VALUE] für Geschwister und Firmen, Bestätigung
 * an die anfragende Person — und keine verlorene Anfrage ohne Migration.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let mockSupabase;
let sentEmails;
let insertedLeads;
let leadUpdates;
let leadInsertError;
let recentCount;
let rateQueries;

vi.mock('@supabase/supabase-js', () => ({ createClient: vi.fn(() => mockSupabase) }));
vi.mock('resend', () => ({ Resend: class Resend {} }));
vi.mock('../api/_lib/email-config.js', () => ({
  getEmailConfig: () => ({ from: 'KursNavi <info@test.local>', adminEmail: 'admin@test.local', supportEmail: 'info@test.local' }),
  resolveUserEmail: async () => null,
  sendEmailOrThrow: async (_resend, tag, payload) => {
    sentEmails.push({ ...payload, _tag: tag });
    return { data: { id: `resend-${tag}` }, error: null };
  },
}));

function makeRes() {
  return {
    _status: null,
    _body: null,
    status(code) { this._status = code; return this; },
    json(body) { this._body = body; return this; },
  };
}

function buildSupabase() {
  const chain = () => {
    const filters = {};
    const query = {
      eq: (column, value) => { filters[column] = value; return query; },
      in: (column, values) => { filters[column] = values; return query; },
      gte: async () => { rateQueries.push({ ...filters }); return { count: filters.requester_email_hash ? recentCount : 0, error: null }; },
    };
    return query;
  };
  return {
    from(table) {
      if (table !== 'leads') throw new Error(`unexpected table ${table}`);
      return {
        select: () => chain(),
        insert: (values) => {
          insertedLeads.push(values);
          const error = typeof leadInsertError === 'function' ? leadInsertError(values) : leadInsertError;
          return { select: () => ({ single: async () => (error ? { data: null, error } : { data: { id: 'lead-camp-1' }, error: null }) }) };
        },
        update: (values) => ({
          eq: async (_column, id) => { leadUpdates.push({ id, values }); return { error: null }; },
        }),
      };
    },
  };
}

const VALID_BODY = {
  intent: 'camp_finder',
  requesterType: 'siblings',
  region: 'Zürich',
  holiday: 'sommer',
  childAges: '8 und 11 Jahre',
  format: 'tagescamp',
  interests: ['sport', 'technik', 'unbekannt'],
  name: 'Mia Muster',
  email: 'Mia@Beispiel.ch',
  sourcePath: '/feriencamps/zuerich',
  eventId: '6f1c2b0e-8a7d-4c3b-9e2f-1a2b3c4d5e6f',
  analyticsConsent: true,
  attribution: { source: 'google', medium: 'cpc', campaign: 'feriencamps', gclid: 'gclid-123', landingPage: '/feriencamps' },
};

async function send(body) {
  const { default: handler } = await import('../api/send-lead.js');
  const res = makeRes();
  await handler({ method: 'POST', body, headers: { 'x-forwarded-for': '203.0.113.7', host: 'kursnavi.ch' } }, res);
  return res;
}

describe('Feriencamp-Finder', () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.LEAD_HASH_SALT = 'test-salt';
    mockSupabase = buildSupabase();
    sentEmails = [];
    insertedLeads = [];
    leadUpdates = [];
    leadInsertError = null;
    recentCount = 0;
    rateQueries = [];
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.LEAD_HASH_SALT;
  });

  it('speichert den Lead mit allen Angaben, ohne Klartext-Kontaktdaten', async () => {
    const res = await send(VALID_BODY);

    expect(res._status).toBe(200);
    expect(res._body).toMatchObject({ success: true, lead_id: 'lead-camp-1', event_id: VALID_BODY.eventId, confirmation_email_sent: true });
    expect(insertedLeads).toHaveLength(1);
    const row = insertedLeads[0];
    expect(row).toMatchObject({
      course_id: null,
      provider_id: null,
      lead_intent: 'camp_finder',
      course_region_snapshot: 'Zürich',
      course_topic_snapshot: 'Sport, Robotik/Technik',
      request_details: {
        requester_type: 'siblings',
        region: 'Zürich',
        holiday: 'sommer',
        child_ages: '8 und 11 Jahre',
        format: 'tagescamp',
        interests: ['sport', 'technik'],
        source_path: '/feriencamps/zuerich',
      },
      status: 'pending',
      attribution_source: 'google',
      attribution_campaign: 'feriencamps',
      attribution_gclid: 'gclid-123',
    });
    expect(row.requester_email_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.requester_ip_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain('Mia');
    expect(JSON.stringify(row).toLowerCase()).not.toContain('beispiel.ch');
  });

  it('bremst Wiederholungen über beide Camp-Intents', async () => {
    await send(VALID_BODY);
    expect(rateQueries[0].lead_intent).toEqual(['camp_finder', 'camp_corporate_hr']);

    recentCount = 1;
    const res = await send(VALID_BODY);
    expect(res._status).toBe(429);
  });

  it('markiert Geschwister-Anfragen im Betreff als [HIGH-VALUE]', async () => {
    await send(VALID_BODY);

    const admin = sentEmails.find((mail) => mail._tag === 'camp-finder');
    expect(admin.to).toBe('info@kursnavi.ch');
    expect(admin.replyTo).toBe('mia@beispiel.ch');
    expect(admin.subject).toBe('[HIGH-VALUE] Feriencamp-Anfrage: Geschwister (2+ Kinder), Zürich, Sommerferien');
    for (const text of ['Mia Muster', 'mia@beispiel.ch', '8 und 11 Jahre', 'Tagescamp', 'Sport, Robotik/Technik', 'lead-camp-1', 'google / cpc', 'gclid-123']) {
      expect(admin.html).toContain(text);
    }
    const confirmation = sentEmails.find((mail) => mail._tag === 'camp-finder-confirmation');
    expect(confirmation.to).toBe('mia@beispiel.ch');
    expect(confirmation.html).toContain('Wir melden uns in der Regel innert 24–48 Stunden mit 2–3 passenden Camp-Vorschlägen');
    expect(leadUpdates.find((update) => update.values.status === 'sent')).toMatchObject({ id: 'lead-camp-1' });
  });

  it('speichert Firma/HR als camp_corporate_hr und markiert sie', async () => {
    await send({ ...VALID_BODY, intent: 'camp_corporate_hr', requesterType: 'company_hr' });
    expect(insertedLeads[0].lead_intent).toBe('camp_corporate_hr');
    expect(sentEmails.find((mail) => mail._tag === 'camp-finder').subject).toMatch(/^\[HIGH-VALUE\] Feriencamp-Anfrage: Firma \/ HR/);
  });

  it('richtet lead_intent nach «Wer fragt an?», nicht nach dem mitgeschickten intent', async () => {
    await send({ ...VALID_BODY, intent: 'camp_corporate_hr', requesterType: 'one_child' });
    expect(insertedLeads[0].lead_intent).toBe('camp_finder');
    expect(sentEmails.find((mail) => mail._tag === 'camp-finder').subject).toBe('Feriencamp-Anfrage: 1 Kind, Zürich, Sommerferien');
  });

  it('schreibt Attribution nur nach Cookie-Zustimmung', async () => {
    await send({ ...VALID_BODY, analyticsConsent: false });
    expect(Object.keys(insertedLeads[0]).filter((key) => key.startsWith('attribution_'))).toEqual([]);
  });

  it('lehnt unvollständige Anfragen ab und beantwortet den Honeypot still', async () => {
    const invalid = await send({ ...VALID_BODY, childAges: '' });
    expect(invalid._status).toBe(400);
    expect(invalid._body.error).toBe('Bitte gib das Alter des Kindes bzw. der Kinder an.');

    const bot = await send({ ...VALID_BODY, _company: 'Bot GmbH' });
    expect(bot._status).toBe(200);
    expect(insertedLeads).toEqual([]);
    expect(sentEmails).toEqual([]);
  });

  it('nimmt nur Feriencamp-Seiten als Quelle', async () => {
    await send({ ...VALID_BODY, sourcePath: 'https://evil.example/' });
    expect(insertedLeads[0].request_details.source_path).toBe('/feriencamps');
  });

  it('verliert die Anfrage nicht, wenn die Migration noch fehlt', async () => {
    leadInsertError = { message: 'new row for relation "leads" violates check constraint "leads_lead_intent_check"' };
    const res = await send(VALID_BODY);

    expect(res._status).toBe(200);
    const admin = sentEmails.find((mail) => mail._tag === 'camp-finder');
    expect(admin.html).toContain('20261230120000_feriencamps.sql');
    expect(admin.html).toContain('Mia Muster');
  });

  it('speichert ohne request_details, wenn nur diese Spalte fehlt', async () => {
    leadInsertError = (values) => ('request_details' in values ? { message: 'column "request_details" of relation "leads" does not exist' } : null);
    const res = await send(VALID_BODY);
    expect(res._status).toBe(200);
    expect(insertedLeads).toHaveLength(2);
    expect(insertedLeads[1]).not.toHaveProperty('request_details');
    expect(res._body.lead_id).toBe('lead-camp-1');
  });
});
