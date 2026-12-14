/**
 * Lead-Paywall im Anfrageformular (api/send-lead.js):
 *  - innerhalb des Kontingents: alles wie bisher
 *  - Kontingent erschöpft: gesperrt speichern, Vorschau-Mail ohne
 *    Kontaktdaten, KursNavi bekommt genau diese Vorschau per BCC (keine
 *    separate Admin-Info — die gibt es nur, wenn die Vorschau scheitert)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMemorySupabase } from './helpers/memorySupabase.js';
import { decryptLeadContact } from '../api/_lib/lead-paywall.js';

let db;
let sentEmails;
let failMailTag;

vi.mock('@supabase/supabase-js', () => ({ createClient: vi.fn(() => db.client) }));
vi.mock('resend', () => ({ Resend: class Resend {} }));
vi.mock('../api/_lib/email-config.js', () => ({
  getEmailConfig: () => ({
    from: 'KursNavi <info@test.local>',
    adminEmail: 'admin@test.local',
    supportEmail: 'hilfe@test.local',
  }),
  resolveUserEmail: async (_s, _u, email) => email,
  sendEmailOrThrow: async (_r, tag, payload) => {
    if (tag === failMailTag) throw new Error(`${tag} rejected`);
    sentEmails.push({ tag, ...payload });
    return { data: { id: `mail-${sentEmails.length}` }, error: null };
  },
}));

const PROVIDER = 'provider-1';
const REQUESTER = {
  name: 'Anna Muster',
  email: 'anna.muster@example.com',
  phone: '079 555 66 77',
  message: 'Hallo! Wir sind ein Team aus Bern. Erreichbar unter 079 555 66 77 oder anna.muster@example.com, siehe auch www.muster-ag.ch',
};

function seed({ tier = 'basic', expires = null, includedLeads = 0, coursePrice = 120, freeReason = null } = {}) {
  const recent = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  db = createMemorySupabase({
    courses: [{
      id: 42,
      title: 'Keramik-Workshop',
      user_id: PROVIDER,
      booking_type: 'lead',
      category_area: 'kunst_kreativitaet',
      canton: 'Bern',
      price: coursePrice,
      free_reason: freeReason,
    }],
    profiles: [{ id: PROVIDER, email: 'atelier@test.local', lead_email: null, package_tier: tier, package_expires_at: expires, full_name: 'Atelier Ton' }],
    leads: Array.from({ length: includedLeads }, (_, i) => ({
      id: `old-${i}`,
      provider_id: PROVIDER,
      course_id: 42,
      status: 'sent',
      unlock_status: null,
      requester_email_hash: `hash-${i}`,
      created_at: recent,
    })),
    lead_message_payloads: [],
    lead_unlock_contacts: [],
  });
}

function makeRes() {
  return {
    _status: null,
    _body: null,
    status(code) { this._status = code; return this; },
    json(body) { this._body = body; return this; },
  };
}

async function sendLead(body = {}) {
  vi.resetModules();
  const { default: handler } = await import('../api/send-lead.js');
  const res = makeRes();
  await handler({
    method: 'POST',
    headers: { host: 'kursnavi.ch', 'x-forwarded-proto': 'https', 'x-forwarded-for': `10.0.0.${Math.floor(Math.random() * 200)}` },
    body: { courseId: 42, ...REQUESTER, ...body },
  }, res);
  return res;
}

const mail = (tag) => sentEmails.find((m) => m.tag === tag);
const newLead = () => db.tables.leads.find((row) => !String(row.id).startsWith('old-'));

beforeEach(() => {
  process.env.LEAD_HASH_SALT = 'test-salt';
  process.env.LEAD_MESSAGE_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  process.env.VITE_SITE_URL = 'https://kursnavi.ch';
  sentEmails = [];
  failMailTag = null;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

describe('innerhalb des Kontingents', () => {
  it('Basic mit 2 von 3 Anfragen: vollständige Mail wie bisher', async () => {
    seed({ tier: 'basic', includedLeads: 2 });
    const res = await sendLead();
    expect(res._status).toBe(200);

    const full = mail('lead-to-provider');
    expect(full).toBeDefined();
    expect(full.html).toContain('Anna Muster');
    expect(full.replyTo).toBe('anna.muster@example.com');
    expect(mail('lead-preview-to-provider')).toBeUndefined();
    expect(mail('lead-locked-admin-notice')).toBeUndefined();
    expect(newLead().unlock_status).toBeUndefined();
    expect(db.tables.lead_unlock_contacts).toHaveLength(0);
  });

  it('Enterprise wird nie gesperrt', async () => {
    seed({ tier: 'enterprise', includedLeads: 500 });
    await sendLead();
    expect(mail('lead-to-provider')).toBeDefined();
    expect(mail('lead-preview-to-provider')).toBeUndefined();
  });

  it('abgelaufenes Pro-Paket zählt wie Basic', async () => {
    seed({ tier: 'pro', expires: '2020-01-01T00:00:00Z', includedLeads: 3 });
    await sendLead();
    expect(mail('lead-preview-to-provider')).toBeDefined();
  });

  it('ohne Migration (Spalte fehlt) wird regulär zugestellt', async () => {
    seed({ tier: 'basic', includedLeads: 10 });
    // Simuliert PostgREST ohne Spalte unlock_status: Die Kontingentabfrage scheitert.
    const originalFrom = db.client.from;
    db.client.from = (table) => {
      const builder = originalFrom(table);
      if (table === 'leads') {
        builder.is = () => Promise.resolve({ count: null, error: { message: 'column leads.unlock_status does not exist' } });
      }
      return builder;
    };
    const res = await sendLead();
    expect(res._status).toBe(200);
    expect(mail('lead-to-provider')).toBeDefined();
    expect(mail('lead-preview-to-provider')).toBeUndefined();
  });
});

describe('Kontingent erschöpft', () => {
  beforeEach(() => seed({ tier: 'basic', includedLeads: 3, coursePrice: 120 }));

  it('speichert den Lead gesperrt mit Preis und sicherem Token', async () => {
    const res = await sendLead();
    expect(res._status).toBe(200);
    const lead = newLead();
    expect(lead.unlock_status).toBe('locked');
    // Kurspreis CHF 120 → Staffel CHF 100–249.99
    expect(lead.unlock_price_cents).toBe(1000);
    expect(lead.unlock_token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('legt Name, E-Mail, Telefon und Originalnachricht nur verschlüsselt ab', async () => {
    await sendLead();
    const lead = newLead();
    expect(JSON.stringify(lead)).not.toContain('Anna');
    expect(JSON.stringify(lead)).not.toContain('anna.muster@example.com');
    const [stored] = db.tables.lead_unlock_contacts;
    expect(stored.lead_id).toBe(lead.id);
    expect(stored.ciphertext).not.toContain('Anna');
    expect(decryptLeadContact(stored.ciphertext)).toEqual({
      name: REQUESTER.name,
      email: REQUESTER.email,
      phone: REQUESTER.phone,
      message: REQUESTER.message,
    });
  });

  it('Vorschau-Mail: Kurs, Art, Region und Nachricht sichtbar — Kontaktdaten nicht', async () => {
    await sendLead({ intent: 'team_event', groupSize: 14 });
    expect(mail('lead-to-provider')).toBeUndefined();
    const preview = mail('lead-preview-to-provider');
    expect(preview.to).toBe('atelier@test.local');
    expect(preview.replyTo).toBeUndefined();
    // KursNavi sieht exakt, was der Anbieter bekommt.
    expect(preview.bcc).toBe('admin@test.local');

    expect(preview.html).toContain('Keramik-Workshop');
    expect(preview.html).toContain('Firmen-Teamevent / Privatgruppe');
    expect(preview.html).toContain('ca. 14 Personen');
    expect(preview.html).toContain('Bern');
    expect(preview.html).toContain('Wir sind ein Team aus Bern');
    expect(preview.html).toContain('[nach Freischaltung sichtbar]');

    expect(preview.html).not.toContain('Anna');
    expect(preview.html).not.toContain('anna.muster');
    expect(preview.html).not.toContain('079 555 66 77');
    expect(preview.html).not.toContain('muster-ag');
  });

  it('Vorschau-Mail erklärt das Kontingent und hat beide Buttons', async () => {
    await sendLead({ intent: 'team_event', groupSize: 8 });
    const preview = mail('lead-preview-to-provider');
    const token = newLead().unlock_token;
    expect(preview.html).toContain('Dein kostenloses Kontingent (3 Gratis-Anfragen pro Jahr im Basic-Paket) ist erreicht');
    expect(preview.html).toContain('Kontaktdaten jetzt freischalten (CHF 49)');
    expect(preview.html).toContain(`https://kursnavi.ch/api/lead-unlock?token=${token}`);
    expect(preview.html).toContain('Paket upgraden (Pro: bis zu 3 Anfragen/Monat + Website-Link)');
    expect(preview.html).toContain('https://kursnavi.ch/teacher-hub');
  });

  it.each([
    ['unter CHF 100 pro Person', 85, null, 2500, 'CHF 25'],
    ['ausdrücklich kostenlos', 0, 'Schnupperabend', 2500, 'CHF 25'],
    ['ab CHF 100 pro Person', 100, null, 4900, 'CHF 49'],
    ['«Preis auf Anfrage»', null, null, 4900, 'CHF 49'],
  ])('Teamevent %s → %s Rappen', async (_label, coursePrice, freeReason, cents, label) => {
    seed({ tier: 'basic', includedLeads: 3, coursePrice, freeReason });
    await sendLead({ intent: 'team_event', groupSize: 10 });
    expect(newLead().unlock_price_cents).toBe(cents);
    expect(mail('lead-preview-to-provider').html).toContain(`Kontaktdaten jetzt freischalten (${label})`);
  });

  it('Preis CHF 35 bei Kursen ab CHF 500', async () => {
    seed({ tier: 'basic', includedLeads: 3, coursePrice: 890 });
    await sendLead();
    expect(newLead().unlock_price_cents).toBe(3500);
    expect(mail('lead-preview-to-provider').html).toContain('Kontaktdaten jetzt freischalten (CHF 35)');
  });

  it.each([
    ['ohne Preis (NULL)', null],
    ['mit Preis 0 ohne free_reason', 0],
  ])('Preis CHF 35 bei «Preis auf Anfrage» %s', async (_label, coursePrice) => {
    seed({ tier: 'basic', includedLeads: 3, coursePrice });
    await sendLead();
    expect(newLead().unlock_price_cents).toBe(3500);
    expect(mail('lead-preview-to-provider').html).toContain('Kontaktdaten jetzt freischalten (CHF 35)');
  });

  it('Preis CHF 15 bei ausdrücklich kostenlosem Kurs (Preis 0 mit free_reason)', async () => {
    seed({ tier: 'basic', includedLeads: 3, coursePrice: 0, freeReason: 'Schnupperabend' });
    await sendLead();
    expect(newLead().unlock_price_cents).toBe(1500);
    expect(mail('lead-preview-to-provider').html).toContain('Kontaktdaten jetzt freischalten (CHF 15)');
  });

  it.each([
    [60, 500, 'CHF 5'],
    [180, 1000, 'CHF 10'],
    [390, 1500, 'CHF 15'],
  ])('Kurspreis CHF %s → Freischaltung %s Rappen', async (coursePrice, cents, label) => {
    seed({ tier: 'basic', includedLeads: 3, coursePrice });
    await sendLead();
    expect(newLead().unlock_price_cents).toBe(cents);
    expect(mail('lead-preview-to-provider').html).toContain(`Kontaktdaten jetzt freischalten (${label})`);
  });

  it('Vorschau-Mail enthält den dezenten Link «Anfrage kostenlos absagen» auf die Bestätigungsseite (kein direkter API-Link)', async () => {
    await sendLead();
    const preview = mail('lead-preview-to-provider');
    const token = newLead().unlock_token;
    expect(preview.html).toContain('Anfrage kostenlos absagen');
    expect(preview.html).toContain(`https://kursnavi.ch/anfrage-absagen?token=${token}`);
    expect(preview.html).not.toContain('action=decline');
  });

  it('keine separate Admin-Info, wenn die Vorschau (mit BCC) rausging — keine Doppel-Mail', async () => {
    await sendLead();
    expect(mail('lead-preview-to-provider').bcc).toBe('admin@test.local');
    expect(mail('lead-locked-admin-notice')).toBeUndefined();
    expect(sentEmails.filter((m) => m.to === 'admin@test.local' || m.bcc === 'admin@test.local')).toHaveLength(1);
  });

  it('scheitert die Vorschau-Mail: Warnung an KursNavi ohne Klartext-Kontaktdaten', async () => {
    failMailTag = 'lead-preview-to-provider';
    const res = await sendLead();
    expect(res._status).toBe(500);
    const notice = mail('lead-locked-admin-notice');
    expect(notice.to).toBe('admin@test.local');
    expect(notice.subject).toContain('Vorschau-Mail an Anbieter fehlgeschlagen');
    expect(notice.html).toContain('FEHLGESCHLAGEN');
    expect(notice.html).toContain(newLead().id);
    expect(notice.html).toContain('Keramik-Workshop');
    expect(notice.html).toContain('Atelier Ton');
    expect(notice.html).toContain('CHF 10');
    expect(notice.html).not.toContain('Anna');
    expect(notice.html).not.toContain('anna.muster@example.com');
    expect(notice.html).not.toContain('079 555 66 77');
  });

  it('Kurs-Link nutzt den echten Kategorie-Slug statt «kurs», wenn category_area eine Taxonomie-ID ist', async () => {
    db.tables.courses[0].category_area = '12';
    db.tables.v_course_full_categories = [{
      course_id: 42, is_primary: true,
      level1_slug: 'privat_hobby', level1_label_de: 'Privat & Hobby',
      level2_slug: 'kunst', level2_label_de: 'Kunst',
      level3_slug: 'textil', level3_label_de: 'Textil',
    }];
    await sendLead();
    const html = mail('lead-preview-to-provider').html;
    expect(html).toContain('https://kursnavi.ch/courses/kunst/bern/42-keramik-workshop');
    expect(html).not.toContain('/courses/kurs/');
  });

  it('keine Mail an irgendwen enthält die Kontaktdaten — ausser der Bestätigung an die anfragende Person selbst', async () => {
    await sendLead();
    for (const m of sentEmails.filter((e) => e.tag !== 'lead-confirmation-requester')) {
      expect(m.html).not.toContain('anna.muster@example.com');
      expect(m.html).not.toContain('Anna Muster');
    }
    expect(mail('lead-confirmation-requester').to).toBe('anna.muster@example.com');
  });

  it('die API-Antwort an das Formular verrät nichts über die Sperre', async () => {
    const res = await sendLead();
    expect(res._body).toMatchObject({ success: true, delivery_status: 'accepted' });
    expect(JSON.stringify(res._body)).not.toMatch(/locked|unlock|token/i);
  });

  it('gesperrte Leads zählen nicht ins Kontingent', async () => {
    await sendLead();
    await sendLead({ email: 'zweite@example.com' });
    const locked = db.tables.leads.filter((row) => row.unlock_status === 'locked');
    expect(locked).toHaveLength(2);
  });

  it('scheitert das Speichern der Kontaktdaten, wird regulär zugestellt (keine verlorene Anfrage)', async () => {
    db.failOn('lead_unlock_contacts', 'insert');
    await sendLead();
    expect(newLead().unlock_status).toBeNull();
    expect(newLead().unlock_token).toBeNull();
    expect(mail('lead-to-provider')).toBeDefined();
    expect(mail('lead-preview-to-provider')).toBeUndefined();
  });

  it('ohne Verschlüsselungsschlüssel wird regulär zugestellt', async () => {
    delete process.env.LEAD_MESSAGE_ENCRYPTION_KEY;
    await sendLead();
    expect(newLead().unlock_status).toBeUndefined();
    expect(mail('lead-to-provider')).toBeDefined();
  });
});

describe('Concierge-Anfragen (/teamevents-kreativ)', () => {
  it('laufen nicht über die Paywall', async () => {
    seed({ tier: 'basic', includedLeads: 10 });
    vi.resetModules();
    // Der Zweig wird vor jeder Kontingentprüfung verlassen: kein leads-select
    // mit unlock_status-Filter.
    const { default: handler } = await import('../api/send-lead.js');
    const res = makeRes();
    await handler({ method: 'POST', headers: { host: 'kursnavi.ch' }, body: { intent: 'team_event_concierge' } }, res);
    const quotaQueries = db.log.filter((q) => q.table === 'leads' && q.filters.some(([, column]) => column === 'unlock_status'));
    expect(quotaQueries).toHaveLength(0);
  });
});

describe('Anzahl Personen & Wunschzeitraum', () => {
  it('innerhalb des Kontingents: gespeichert und in der regulären Mail sichtbar', async () => {
    seed({ tier: 'basic', includedLeads: 0 });
    const res = await sendLead({ participants: '3-4', timeframe: 'next_month' });
    expect(res._status).toBe(200);
    expect(newLead()).toMatchObject({ participants_bucket: '3-4', preferred_timeframe: 'next_month' });
    const full = mail('lead-to-provider');
    expect(full.html).toMatch(/Anzahl Personen:<\/td><td[^>]*><strong>3–4 Personen<\/strong>/);
    expect(full.html).toMatch(/Wunschzeitraum:<\/td><td[^>]*><strong>Nächster Monat<\/strong>/);
  });

  it('ungültige Werte werden verworfen', async () => {
    seed({ tier: 'basic', includedLeads: 0 });
    await sendLead({ participants: '<b>99</b>', timeframe: 'gestern' });
    expect(newLead().participants_bucket).toBeUndefined();
    expect(newLead().preferred_timeframe).toBeUndefined();
    expect(mail('lead-to-provider').html).not.toContain('Anzahl Personen');
  });

  it('gesperrt: Vorschau-Mail zeigt beide Angaben und den Link zur kostenlosen Kurzantwort', async () => {
    seed({ tier: 'basic', includedLeads: 3 });
    await sendLead({ participants: '1', timeframe: 'asap' });
    const preview = mail('lead-preview-to-provider');
    const token = newLead().unlock_token;
    expect(preview.html).toContain('1 Person');
    expect(preview.html).toContain('Möglichst bald');
    expect(preview.html).toContain('Kurze Rückfrage kostenlos beantworten (ohne Kontaktdaten)');
    expect(preview.html).toContain(`https://kursnavi.ch/anfrage-beantworten?token=${token}`);
    expect(preview.html).toContain(`https://kursnavi.ch/anfrage-absagen?token=${token}`);
  });

  it('Migration fehlt: Lead wird ohne die Angaben gespeichert, Mail zeigt sie trotzdem', async () => {
    seed({ tier: 'basic', includedLeads: 0 });
    db.failOn('leads', 'insert', { message: 'column "participants_bucket" of relation "leads" does not exist' });
    const res = await sendLead({ participants: '2', timeframe: 'flexible' });
    expect(res._status).toBe(200);
    expect(newLead().participants_bucket).toBeUndefined();
    expect(mail('lead-to-provider').html).toContain('2 Personen');
    expect(mail('lead-to-provider').html).toContain('Flexibel');
  });
});
