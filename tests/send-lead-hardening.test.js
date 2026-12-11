/**
 * Härtung des Lead-Prozesses in api/send-lead.js.
 *
 * Kernaussage der Tests: Es darf keine erfolgreich versandte Anfrage ohne
 * dauerhaften Lead-Datensatz geben.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { randomBytes } from 'crypto';

// --- Mocks -----------------------------------------------------------------

let mockSupabase;
let mockSentEmails;
let insertedLeads;
let insertedPayloads;
let leadUpdates;
let leadInsertError;
let payloadInsertError;
let courseSelectError;
let mockEmailShouldFail;
let mockFailingEmailTags;
let sentStatusUpdateErrors;

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => mockSupabase),
}));

// Muss konstruierbar sein — der Handler ruft `new Resend(...)`.
vi.mock('resend', () => ({
  Resend: class Resend {},
}));

vi.mock('../api/_lib/email-config.js', () => ({
  getEmailConfig: () => ({ from: 'KursNavi <info@test.local>', adminEmail: 'admin@test.local' }),
  resolveUserEmail: async (_supabase, _userId, email) => email,
  sendEmailOrThrow: async (_resend, _tag, payload) => {
    // Die Admin-Warnung soll auch dann ankommen, wenn nur die Anbieter-Mail scheitert.
    if (mockEmailShouldFail && _tag !== 'lead-delivery-alert') throw new Error('Resend down');
    if (mockFailingEmailTags.has(_tag)) throw new Error(`${_tag} failed`);
    mockSentEmails.push({ ...payload, _tag });
    return { data: { id: 'resend-email-1' }, error: null };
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

const COURSE = {
  id: 42,
  title: 'Yoga für Anfänger',
  user_id: 'provider-1',
  booking_type: 'lead',
  category_area: 'Yoga & Achtsamkeit',
  canton: 'Zürich',
};

function buildSupabase({ providerTier = 'basic', leadEmail = null } = {}) {
  return {
    from(table) {
      if (table === 'courses') {
        return {
          select: (columns) => {
            expect(columns).toContain('category_area');
            expect(columns.split(',').map((column) => column.trim())).not.toContain('area');
            return {
              eq: () => ({
                single: async () => courseSelectError
                  ? { data: null, error: courseSelectError }
                  : { data: COURSE, error: null },
              }),
            };
          },
        };
      }
      if (table === 'profiles') {
        return {
          select: (columns) => {
            expect(columns).toContain('lead_email');
            return {
              eq: () => ({ single: async () => ({ data: { email: 'anbieter@test.local', lead_email: leadEmail, package_tier: providerTier, full_name: 'Atelier Glanz' }, error: null }) }),
            };
          },
        };
      }
      if (table === 'leads') {
        return {
          // Rate-Limit-Abfrage
          select: () => ({
            eq: () => ({ eq: () => ({ gte: async () => ({ count: 0, error: null }) }) }),
          }),
          insert: (values) => {
            insertedLeads.push(values);
            const error = typeof leadInsertError === 'function' ? leadInsertError(values) : leadInsertError;
            return {
              select: () => ({
                single: async () => error
                  ? { data: null, error }
                  : { data: { id: 'lead-1' }, error: null },
              }),
            };
          },
          update: (values) => ({
            eq: async (_col, id) => {
              leadUpdates.push({ id, values });
              const error = values.status === 'sent' ? sentStatusUpdateErrors.shift() || null : null;
              return { error };
            },
          }),
        };
      }
      if (table === 'lead_message_payloads') {
        return {
          insert: async (values) => {
            if (payloadInsertError) return { error: payloadInsertError };
            insertedPayloads.push(values);
            return { error: null };
          },
        };
      }
      throw new Error(`unerwartete Tabelle: ${table}`);
    },
  };
}

async function callHandler(body = {}) {
  const { default: handler } = await import('../api/send-lead.js');
  const req = {
    method: 'POST',
    body: {
      courseId: 42,
      name: 'Sara Muster',
      email: 'sara@example.com',
      message: 'Ich möchte am Dienstagskurs teilnehmen.',
      ...body,
    },
  };
  const res = makeRes();
  await handler(req, res);
  return res;
}

// --- Setup -----------------------------------------------------------------

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  mockSentEmails = [];
  insertedLeads = [];
  insertedPayloads = [];
  leadUpdates = [];
  leadInsertError = null;
  payloadInsertError = null;
  courseSelectError = null;
  mockEmailShouldFail = false;
  mockFailingEmailTags = new Set();
  sentStatusUpdateErrors = [];
  mockSupabase = buildSupabase();

  process.env.SUPABASE_URL = 'https://test.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
  process.env.RESEND_API_KEY = 'test-resend-key';
  process.env.LEAD_HASH_SALT = 'test-salt';
  process.env.LEAD_MESSAGE_ENCRYPTION_KEY = randomBytes(32).toString('base64');

  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  vi.restoreAllMocks();
});

// --- Tests -----------------------------------------------------------------

describe('Erfolgreicher Lead', () => {
  it('legt den Lead-Datensatz an und versendet die E-Mail', async () => {
    const res = await callHandler();

    expect(res._status).toBe(200);
    expect(insertedLeads).toHaveLength(1);
    expect(mockSentEmails).toHaveLength(2);
    expect(mockSentEmails[0].to).toBe('anbieter@test.local');
    expect(mockSentEmails[1].to).toBe('sara@example.com');
    expect(mockSentEmails[0].html).not.toContain('Anfragestatus');
    expect(mockSentEmails[0].html).not.toContain('api/lead-action');
    expect(leadUpdates).toContainEqual({
      id: 'lead-1',
      values: expect.objectContaining({
        status: 'sent',
        email_delivery_status: 'accepted',
        email_provider_message_id: 'resend-email-1',
      }),
    });
    expect(insertedLeads[0].email_delivery_status).toBe('pending');
    expect(insertedLeads[0]).not.toHaveProperty('expected_response_by');
    expect(res._body.lead_id).toBe('lead-1');
    expect(res._body.delivery_status).toBe('accepted');
    expect(res._body).not.toHaveProperty('expected_response_by');
    expect(res._body.confirmation_email_sent).toBe(true);
  });

  it('verwendet die optionale separate Lead-Adresse', async () => {
    mockSupabase = buildSupabase({ leadEmail: 'leads@test.local' });

    const res = await callHandler();

    expect(res._status).toBe(200);
    expect(mockSentEmails[0].to).toBe('leads@test.local');
  });

  it('fällt bei einer ungültigen Lead-Adresse auf die Profiladresse zurück', async () => {
    mockSupabase = buildSupabase({ leadEmail: 'keine-gueltige-adresse' });

    const res = await callHandler();

    expect(res._status).toBe(200);
    expect(mockSentEmails[0].to).toBe('anbieter@test.local');
  });

  it('akzeptiert eine leere optionale Nachricht und erzeugt Provider-Kontext', async () => {
    const res = await callHandler({ message: '', intent: 'availability', phone: '079 111 22 33' });

    expect(res._status).toBe(200);
    expect(insertedPayloads).toHaveLength(0);
    expect(insertedLeads[0]).toEqual(expect.objectContaining({
      lead_intent: 'availability',
      course_topic_snapshot: 'Yoga & Achtsamkeit',
      course_region_snapshot: 'Zürich',
    }));
    expect(mockSentEmails[0].html).toContain('Termine und Verfügbarkeit');
    expect(mockSentEmails[0].html).toContain('079 111 22 33');
  });

  it('speichert Attribution nur bei erteilter Analytics-Einwilligung', async () => {
    await callHandler({
      analyticsConsent: true,
      attribution: {
        source: 'google', medium: 'cpc', campaign: 'kunst-zuerich',
        gclid: 'test-gclid', landingPage: '/kampagne/kunst-zuerich'
      }
    });

    expect(insertedLeads[0]).toEqual(expect.objectContaining({
      attribution_source: 'google',
      attribution_medium: 'cpc',
      attribution_campaign: 'kunst-zuerich',
      attribution_gclid: 'test-gclid',
      attribution_landing_page: '/kampagne/kunst-zuerich',
    }));

    insertedLeads = [];
    await callHandler({ analyticsConsent: false, attribution: { source: 'google', gclid: 'should-not-persist' } });
    expect(insertedLeads[0]).not.toHaveProperty('attribution_source');
    expect(insertedLeads[0]).not.toHaveProperty('attribution_gclid');
  });

  it('speichert das Paket des Anbieters als Snapshot am Lead', async () => {
    mockSupabase = buildSupabase({ providerTier: 'premium' });
    await callHandler();
    expect(insertedLeads[0].provider_tier_at_lead).toBe('premium');
  });

  it('normalisiert ein unbekanntes Paket zu null statt zu raten', async () => {
    mockSupabase = buildSupabase({ providerTier: 'irgendwas-neues' });
    await callHandler();
    // null zählt in der Penalty nie mit — besser als ein falsches 'basic'.
    expect(insertedLeads[0].provider_tier_at_lead).toBeNull();
  });

  it('legt den Anfragetext verschlüsselt und mit Ablaufdatum ab', async () => {
    await callHandler({ message: 'Sehr konkrete Anfrage von Sara' });

    expect(insertedPayloads).toHaveLength(1);
    const payload = insertedPayloads[0];
    expect(payload.lead_id).toBe('lead-1');
    expect(payload.ciphertext).toMatch(/^v1\./);
    expect(payload.ciphertext).not.toContain('Sara');

    const days = (new Date(payload.expires_at) - Date.now()) / 86400000;
    expect(days).toBeGreaterThan(59);
    expect(days).toBeLessThan(61);
  });
});

describe('Obligatorischer Lead-Datensatz', () => {
  it('versendet KEINE E-Mail, wenn der Lead nicht angelegt werden kann', async () => {
    leadInsertError = { message: 'insert failed' };

    const res = await callHandler();

    expect(res._status).toBe(500);
    // Das ist der Kern: keine versandte, aber ungemessene Anfrage.
    expect(mockSentEmails).toHaveLength(0);
    expect(insertedPayloads).toHaveLength(0);
  });

  it('meldet den Fehler dem Aufrufer statt ihn nur zu protokollieren', async () => {
    leadInsertError = { message: 'insert failed' };
    const res = await callHandler();
    expect(res._body.error).toMatch(/nicht erfasst/i);
  });
});

describe('Anfragetext ist nicht versandkritisch', () => {
  it('versendet die E-Mail auch, wenn der Text nicht gespeichert werden kann', async () => {
    payloadInsertError = { message: 'payload insert failed' };

    const res = await callHandler();

    expect(res._status).toBe(200);
    expect(mockSentEmails).toHaveLength(2);
    expect(leadUpdates).toContainEqual({ id: 'lead-1', values: { quality_error_code: 'payload_write_failed' } });
  });

  it('versendet die E-Mail auch ohne Verschlüsselungsschlüssel', async () => {
    delete process.env.LEAD_MESSAGE_ENCRYPTION_KEY;

    const res = await callHandler();

    expect(res._status).toBe(200);
    expect(mockSentEmails).toHaveLength(2);
    expect(insertedPayloads).toHaveLength(0);
  });

  it('schreibt den Anfragetext bei einem Fehler nicht ins Log', async () => {
    payloadInsertError = { message: 'payload insert failed' };
    await callHandler({ message: 'Sara Muster, Telefon 079 111 22 33' });

    for (const call of console.error.mock.calls) {
      expect(JSON.stringify(call)).not.toContain('079 111 22 33');
      expect(JSON.stringify(call)).not.toContain('Sara Muster');
    }
  });
});

describe('E-Mail-Fehler', () => {
  it('markiert den Lead als failed und meldet einen Fehler', async () => {
    mockEmailShouldFail = true;

    const res = await callHandler();

    expect(res._status).toBe(500);
    expect(leadUpdates).toContainEqual({
      id: 'lead-1',
      values: expect.objectContaining({
        status: 'failed',
        email_delivery_status: 'failed',
        email_delivery_error_code: 'send_failed',
      }),
    });
  });

  it('markiert einen bereits akzeptierten Versand nicht fälschlich als fehlgeschlagen', async () => {
    sentStatusUpdateErrors = [{ message: 'database unavailable' }, { message: 'database unavailable' }];

    const res = await callHandler();

    expect(res._status).toBe(500);
    expect(mockSentEmails).toHaveLength(1);
    expect(leadUpdates.filter((update) => update.values.status === 'sent')).toHaveLength(2);
    expect(leadUpdates.some((update) => update.values.status === 'failed')).toBe(false);
  });
});

describe('Eingabeprüfung bleibt bestehen', () => {
  it('meldet einen Datenbankfehler nicht fälschlich als unbekannten Kurs', async () => {
    courseSelectError = { code: '42703', message: 'column does not exist' };
    const res = await callHandler();
    expect(res._status).toBe(500);
    expect(res._body.error).toMatch(/nicht geladen/);
    expect(mockSentEmails).toHaveLength(0);
  });

  it('weist fehlende Felder ab', async () => {
    const { default: handler } = await import('../api/send-lead.js');
    const res = makeRes();
    await handler({ method: 'POST', body: { courseId: 42 } }, res);
    expect(res._status).toBe(400);
    expect(insertedLeads).toHaveLength(0);
  });

  it('weist andere Methoden als POST ab', async () => {
    const { default: handler } = await import('../api/send-lead.js');
    const res = makeRes();
    await handler({ method: 'GET', body: {} }, res);
    expect(res._status).toBe(405);
  });
});

describe('Teamevent / Privatgruppe', () => {
  it('speichert team_event mit Gruppengrösse und zeigt beides dem Anbieter', async () => {
    const res = await callHandler({ intent: 'team_event', groupSize: 12 });

    expect(res._status).toBe(200);
    expect(insertedLeads[0]).toEqual(expect.objectContaining({
      lead_intent: 'team_event',
      group_size_estimate: 12,
    }));
    expect(mockSentEmails[0].html).toContain('Firmen-Teamevent / Privatgruppe');
    expect(mockSentEmails[0].html).toContain('ca. 12 Personen');
  });

  it('speichert single_inquiry ohne Anliegen-Zeile und ohne Gruppengrösse', async () => {
    const res = await callHandler({ intent: 'single_inquiry', groupSize: 30 });

    expect(res._status).toBe(200);
    expect(insertedLeads[0].lead_intent).toBe('single_inquiry');
    expect(insertedLeads[0]).not.toHaveProperty('group_size_estimate');
    expect(mockSentEmails[0].html).not.toContain('Anliegen:');
    expect(mockSentEmails[0].html).not.toContain('Gruppengrösse:');
  });

  it('verwirft eine unplausible Gruppengrösse', async () => {
    await callHandler({ intent: 'team_event', groupSize: 'viele' });
    expect(insertedLeads[0]).not.toHaveProperty('group_size_estimate');
    insertedLeads = [];
    await callHandler({ intent: 'team_event', groupSize: 5000 });
    expect(insertedLeads[0]).not.toHaveProperty('group_size_estimate');
  });

  it('speichert den Lead trotzdem, solange die Teamevent-Migration fehlt', async () => {
    leadInsertError = (values) => (values.lead_intent === 'team_event'
      ? { message: 'new row for relation "leads" violates check constraint "leads_lead_intent_check"' }
      : null);
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await callHandler({ intent: 'team_event', groupSize: 8 });

    expect(res._status).toBe(200);
    expect(insertedLeads).toHaveLength(2);
    expect(insertedLeads[1].lead_intent).toBeNull();
    expect(insertedLeads[1]).not.toHaveProperty('group_size_estimate');
    // Der Anbieter erfährt trotzdem, dass es um ein Teamevent geht.
    expect(mockSentEmails[0].html).toContain('ca. 8 Personen');
  });
});

describe('Admin-Info bei Teamevent-Anfragen', () => {
  const notices = () => mockSentEmails.filter((mail) => mail._tag === 'lead-team-event-notice');

  it('informiert info@kursnavi.ch nach erfolgreichem Versand zum Nachfassen', async () => {
    const res = await callHandler({ intent: 'team_event', groupSize: 25 });

    expect(res._status).toBe(200);
    expect(notices()).toHaveLength(1);
    const [notice] = notices();
    expect(notice.to).toBe('info@kursnavi.ch');
    expect(notice.subject).toBe('Teamevent-Anfrage zum Nachfassen: Yoga für Anfänger');
    expect(notice.html).toContain('Teamevent-Anfrage zum Nachfassen');
    expect(notice.html).toContain('lead-1');
    expect(notice.html).toContain('Yoga für Anfänger');
    expect(notice.html).toContain('Atelier Glanz');
    expect(notice.html).toContain('ca. 25 Personen');
    // Keine Kontaktdaten der anfragenden Person — die stehen in der BCC-Kopie.
    expect(notice.html).not.toContain('sara@example.com');
    // Die Anbieter-Mail ging zuerst raus.
    expect(mockSentEmails[0]._tag).toBe('lead-to-provider');
  });

  it('nennt eine fehlende Gruppengrösse ausdrücklich', async () => {
    await callHandler({ intent: 'team_event' });
    expect(notices()[0].html).toContain('nicht angegeben');
  });

  it('schickt bei Einzelanfragen keine Teamevent-Info', async () => {
    await callHandler({ intent: 'single_inquiry', groupSize: 25 });
    await callHandler();
    expect(notices()).toHaveLength(0);
  });

  it('schickt keine Teamevent-Info, wenn die Anfrage den Anbieter nicht erreicht', async () => {
    mockEmailShouldFail = true;
    await callHandler({ intent: 'team_event', groupSize: 25 });
    expect(notices()).toHaveLength(0);
  });

  it('meldet der anfragenden Person trotzdem Erfolg, wenn die Info scheitert', async () => {
    mockFailingEmailTags.add('lead-team-event-notice');
    const res = await callHandler({ intent: 'team_event', groupSize: 25 });
    expect(res._status).toBe(200);
    expect(res._body.success).toBe(true);
  });
});

describe('Admin-Warnung bei Versandfehler', () => {
  it('schickt info@kursnavi.ch Lead-ID, Kurs, Anbieter und die Anfrage', async () => {
    mockEmailShouldFail = true;

    const res = await callHandler({ intent: 'team_event', groupSize: 10 });

    expect(res._status).toBe(500);
    const alerts = mockSentEmails.filter((mail) => mail._tag === 'lead-delivery-alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0].to).toBe('info@kursnavi.ch');
    expect(alerts[0].subject).toContain('Yoga für Anfänger');
    expect(alerts[0].html).toContain('lead-1');
    expect(alerts[0].html).toContain('Atelier Glanz');
    expect(alerts[0].html).toContain('anbieter@test.local');
    expect(alerts[0].html).toContain('sara@example.com');
    expect(alerts[0].html).toContain('ca. 10 Personen');
  });

  it('warnt nicht bei erfolgreichem Versand', async () => {
    await callHandler();
    expect(mockSentEmails.some((mail) => mail._tag === 'lead-delivery-alert')).toBe(false);
  });
});
