/**
 * Zentrale Teamevent-Anfrage (/teamevents-kreativ) über api/send-lead.js.
 *
 * Kernaussagen: Lead mit lead_intent = 'team_event_concierge' ohne Kurs und
 * Anbieter, Gruppengrösse und Attribution (nur mit Zustimmung) gespeichert,
 * Concierge-Mail mit allen Angaben an info@kursnavi.ch — und keine verlorene
 * Anfrage, wenn die Datenbank-Migration noch fehlt.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let mockSupabase;
let sentEmails;
let insertedLeads;
let leadUpdates;
let leadInsertError;
let failingEmailTags;
let recentCount;

vi.mock('@supabase/supabase-js', () => ({ createClient: vi.fn(() => mockSupabase) }));
vi.mock('resend', () => ({ Resend: class Resend {} }));
vi.mock('../api/_lib/email-config.js', () => ({
  getEmailConfig: () => ({ from: 'KursNavi <info@test.local>', adminEmail: 'admin@test.local', supportEmail: 'info@test.local' }),
  resolveUserEmail: async () => null,
  sendEmailOrThrow: async (_resend, tag, payload) => {
    if (failingEmailTags.has(tag)) throw new Error(`${tag} failed`);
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
    const query = {
      eq: () => query,
      gte: async () => ({ count: recentCount, error: null }),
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
          return { select: () => ({ single: async () => (error ? { data: null, error } : { data: { id: 'lead-c1' }, error: null }) }) };
        },
        update: (values) => ({
          eq: async (_column, id) => { leadUpdates.push({ id, values }); return { error: null }; },
        }),
      };
    },
  };
}

const VALID_BODY = {
  intent: 'team_event_concierge',
  name: 'Mia Muster',
  email: 'Mia@Firma.ch',
  region: 'Zürich',
  groupSize: '10-20',
  topic: 'Töpfern',
  preferredDate: 'Ende März',
  message: 'Firmenanlass\nca. 3 Stunden',
  eventId: '6f1c2b0e-8a7d-4c3b-9e2f-1a2b3c4d5e6f',
  analyticsConsent: true,
  attribution: { source: 'google', medium: 'cpc', campaign: 'teamevents', landingPage: '/teamevents-kreativ' },
};

async function send(body) {
  const { default: handler } = await import('../api/send-lead.js');
  const res = makeRes();
  await handler({ method: 'POST', body, headers: { 'x-forwarded-for': '203.0.113.7' } }, res);
  return res;
}

describe('Teamevent-Concierge-Anfrage', () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.LEAD_HASH_SALT = 'test-salt';
    mockSupabase = buildSupabase();
    sentEmails = [];
    insertedLeads = [];
    leadUpdates = [];
    leadInsertError = null;
    failingEmailTags = new Set();
    recentCount = 0;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.LEAD_HASH_SALT;
  });

  it('speichert den Lead ohne Kurs/Anbieter und ohne Klartext-Kontaktdaten', async () => {
    const res = await send(VALID_BODY);

    expect(res._status).toBe(200);
    expect(res._body).toMatchObject({ success: true, lead_id: 'lead-c1', event_id: VALID_BODY.eventId });
    expect(insertedLeads).toHaveLength(1);
    const row = insertedLeads[0];
    expect(row).toMatchObject({
      course_id: null,
      provider_id: null,
      lead_intent: 'team_event_concierge',
      group_size_estimate: 10,
      course_topic_snapshot: 'Töpfern',
      course_region_snapshot: 'Zürich',
      status: 'pending',
      attribution_source: 'google',
      attribution_medium: 'cpc',
      attribution_campaign: 'teamevents',
      attribution_landing_page: '/teamevents-kreativ',
    });
    expect(row.requester_email_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.requester_ip_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain('Mia');
    expect(JSON.stringify(row)).not.toContain('firma.ch');
  });

  it('schreibt Attribution nur nach Cookie-Zustimmung', async () => {
    await send({ ...VALID_BODY, analyticsConsent: false });
    expect(Object.keys(insertedLeads[0]).filter((key) => key.startsWith('attribution_'))).toEqual([]);
  });

  it('schickt alle Angaben an info@kursnavi.ch, Antwort direkt an die Person', async () => {
    await send(VALID_BODY);

    const concierge = sentEmails.find((mail) => mail._tag === 'team-event-concierge');
    expect(concierge.to).toBe('info@kursnavi.ch');
    expect(concierge.replyTo).toBe('mia@firma.ch');
    expect(concierge.subject).toBe('Teamevent-Anfrage: 10–20 Personen, Zürich – Töpfern');
    for (const text of ['Mia Muster', 'mia@firma.ch', 'Zürich', '10–20 Personen', 'Töpfern', 'Ende März', 'Firmenanlass<br>ca. 3 Stunden', 'lead-c1', 'google / cpc']) {
      expect(concierge.html).toContain(text);
    }
    expect(sentEmails.find((mail) => mail._tag === 'team-event-concierge-confirmation').to).toBe('mia@firma.ch');
    expect(leadUpdates.find((update) => update.values.status === 'sent')).toMatchObject({
      id: 'lead-c1',
      values: { email_delivery_status: 'accepted', email_provider_message_id: 'resend-team-event-concierge' },
    });
  });

  it('lehnt unvollständige Anfragen ab, ohne etwas zu speichern oder zu senden', async () => {
    const res = await send({ ...VALID_BODY, groupSize: '' });
    expect(res._status).toBe(400);
    expect(res._body.error).toBe('Bitte wähle die ungefähre Gruppengrösse.');
    expect(insertedLeads).toEqual([]);
    expect(sentEmails).toEqual([]);
  });

  it('beantwortet den Honeypot still mit 200', async () => {
    const res = await send({ ...VALID_BODY, _company: 'Bot GmbH' });
    expect(res._status).toBe(200);
    expect(insertedLeads).toEqual([]);
    expect(sentEmails).toEqual([]);
  });

  it('bremst Wiederholungen derselben Adresse', async () => {
    recentCount = 1;
    const res = await send(VALID_BODY);
    expect(res._status).toBe(429);
    expect(sentEmails).toEqual([]);
  });

  it('verliert die Anfrage nicht, wenn die Migration noch fehlt', async () => {
    leadInsertError = { message: 'null value in column "provider_id" violates not-null constraint' };
    const res = await send(VALID_BODY);

    expect(res._status).toBe(200);
    const concierge = sentEmails.find((mail) => mail._tag === 'team-event-concierge');
    expect(concierge.html).toContain('20261212120000_lead_team_event_concierge.sql');
    expect(concierge.html).toContain('Mia Muster');
  });

  it('meldet einen Fehler, wenn die Mail an KursNavi scheitert, und markiert den Lead', async () => {
    failingEmailTags.add('team-event-concierge');
    const res = await send(VALID_BODY);

    expect(res._status).toBe(500);
    expect(leadUpdates.find((update) => update.values.status === 'failed')).toMatchObject({ id: 'lead-c1' });
  });
});

describe('Migrationen', () => {
  const read = (file) => readFileSync(resolve('supabase/migrations', file), 'utf8').replace(/\s+/g, ' ');

  it('erweitert lead_intent und erlaubt provider_id = NULL nur für Concierge-Leads', () => {
    const sql = read('20261212120000_lead_team_event_concierge.sql');
    expect(sql).toContain("'availability', 'price_details', 'advice', 'team_event', 'single_inquiry', 'team_event_concierge'");
    expect(sql).toContain('ALTER COLUMN provider_id DROP NOT NULL');
    expect(sql).toContain("CHECK (provider_id IS NOT NULL OR lead_intent = 'team_event_concierge')");
    expect(sql).not.toMatch(/GRANT\s+(?:INSERT|UPDATE|DELETE|ALL)/i);
    expect(sql).not.toMatch(/CREATE\s+POLICY/i);
  });

  it('liefert Website, Telefon und E-Mail in der öffentlichen Ansicht nur für bezahlte Pakete', () => {
    const sql = read('20261212120100_public_teacher_profiles_hide_basic_contacts.sql');
    expect(sql).toContain('CASE WHEN paid.is_paid THEN p.website_url ELSE NULL END AS website_url');
    expect(sql).toContain('CASE WHEN paid.is_paid THEN p.phone ELSE NULL END AS phone');
    expect(sql).toContain('CASE WHEN paid.is_paid AND p.show_email_publicly THEN p.email ELSE NULL END AS email');
    expect(sql).toContain("IN ('pro', 'premium', 'enterprise') AS is_paid");
    expect(sql).not.toMatch(/p\.(social_\w+|contact_email|public_contact_email|street)\b/);
    expect(sql).toContain('DROP VIEW IF EXISTS public.public_teacher_profiles;');
    expect(sql).toContain('GRANT SELECT ON public.public_teacher_profiles TO anon, authenticated');
  });
});
