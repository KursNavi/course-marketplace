/**
 * Lead-Paywall: Freischaltung nach Stripe-Zahlung.
 *  - Webhook streng idempotent (Doppel-Events, paralleler Bestätigungsseiten-Aufruf)
 *  - vollständige Mail genau einmal
 *  - Datenschutz: Kontaktdaten nur für freigeschaltete Leads und nur mit
 *    passender, bezahlter Session bzw. für den eingeloggten Anbieter
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMemorySupabase } from './helpers/memorySupabase.js';

let db;
let sentEmails;
let failNextMail;
let stripeSessions;
let createdCheckouts;

vi.mock('@supabase/supabase-js', () => ({ createClient: vi.fn(() => db.client) }));
vi.mock('resend', () => ({ Resend: class Resend {} }));
vi.mock('../api/_lib/email-config.js', () => ({
  getEmailConfig: () => ({ from: 'KursNavi <info@test.local>', adminEmail: 'admin@test.local', supportEmail: 'hilfe@test.local' }),
  resolveUserEmail: async (_s, _u, email) => email,
  sendEmailOrThrow: async (_r, tag, payload) => {
    if (failNextMail) {
      failNextMail = false;
      throw new Error('resend down');
    }
    sentEmails.push({ tag, ...payload });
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
        retrieve: async (id) => {
          if (!stripeSessions[id]) throw Object.assign(new Error('No such session'), { type: 'StripeInvalidRequestError' });
          return stripeSessions[id];
        },
      },
    },
  }),
  logStripeError: () => {},
}));

const TOKEN = 'T'.repeat(43);
const OTHER_TOKEN = 'U'.repeat(43);
const CONTACT = { name: 'Anna Muster', email: 'anna@example.com', phone: '079 555 66 77', message: 'Bitte ruf an: 079 555 66 77' };

async function lib() {
  return import('../api/_lib/lead-paywall.js');
}

async function seed() {
  const { encryptLeadContact } = await lib();
  db = createMemorySupabase({
    leads: [
      {
        id: 'lead-1',
        provider_id: 'prov-1',
        course_id: 42,
        lead_intent: 'single_inquiry',
        group_size_estimate: null,
        course_region_snapshot: 'Zürich',
        status: 'sent',
        unlock_status: 'locked',
        unlock_price_cents: 1500,
        unlock_token: TOKEN,
        unlocked_at: null,
        unlock_stripe_session_id: null,
        unlock_email_sent_at: null,
        created_at: '2026-12-10T10:00:00.000Z',
      },
      {
        id: 'lead-2',
        provider_id: 'prov-2',
        course_id: 43,
        status: 'sent',
        unlock_status: 'locked',
        unlock_price_cents: 4900,
        unlock_token: OTHER_TOKEN,
        unlock_email_sent_at: null,
        created_at: '2026-12-10T10:00:00.000Z',
      },
    ],
    lead_unlock_contacts: [
      { lead_id: 'lead-1', ciphertext: encryptLeadContact(CONTACT) },
      { lead_id: 'lead-2', ciphertext: encryptLeadContact({ ...CONTACT, name: 'Bea' }) },
    ],
    courses: [
      { id: 42, title: 'Töpfern am Abend', category_area: 'kunst_kreativitaet', canton: 'Zürich' },
      { id: 43, title: 'Teamkochen', category_area: 'kochen', canton: 'Bern' },
    ],
    profiles: [
      { id: 'prov-1', email: 'atelier@test.local', lead_email: 'anfragen@atelier.test', package_tier: 'basic', package_expires_at: null },
      { id: 'prov-2', email: 'koch@test.local', lead_email: null, package_tier: 'basic', package_expires_at: null },
    ],
  }, { users: { 'jwt-prov-1': { id: 'prov-1' } } });
}

function paidSession(overrides = {}) {
  return {
    id: 'cs_test_paid_1',
    payment_status: 'paid',
    status: 'complete',
    currency: 'chf',
    amount_total: 1500,
    payment_intent: 'pi_1',
    metadata: { type: 'lead_unlock', leadId: 'lead-1', providerId: 'prov-1' },
    ...overrides,
  };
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

const lead1 = () => db.tables.leads.find((row) => row.id === 'lead-1');
const unlockMails = () => sentEmails.filter((m) => m.tag === 'lead-unlocked-to-provider');

beforeEach(async () => {
  process.env.LEAD_MESSAGE_ENCRYPTION_KEY = Buffer.alloc(32, 5).toString('base64');
  process.env.VITE_SITE_URL = 'https://kursnavi.ch';
  sentEmails = [];
  failNextMail = false;
  stripeSessions = {};
  createdCheckouts = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await seed();
});

afterEach(() => vi.restoreAllMocks());

describe('Webhook: Freischaltung (checkout.session.completed)', () => {
  async function deliver(session = paidSession(), stripe = { refunds: { create: vi.fn() } }) {
    const { processLeadUnlockCheckout } = await lib();
    return processLeadUnlockCheckout({ supabase: db.client, resend: {}, stripe, session, baseUrl: 'https://kursnavi.ch' });
  }

  it('schaltet frei, protokolliert die Zahlung und sendet die vollständige Mail', async () => {
    const result = await deliver();
    expect(result.httpStatus).toBe(200);
    expect(lead1()).toMatchObject({
      unlock_status: 'unlocked',
      unlock_stripe_session_id: 'cs_test_paid_1',
      unlock_stripe_payment_intent_id: 'pi_1',
      unlock_amount_paid_cents: 1500,
    });
    expect(lead1().unlocked_at).toBeTruthy();
    expect(lead1().unlock_email_sent_at).toBeTruthy();

    const [full] = unlockMails();
    expect(full.to).toBe('anfragen@atelier.test');
    expect(full.replyTo).toBe('anna@example.com');
    // KursNavi sieht als BCC exakt, was der Anbieter nach der Zahlung bekommt.
    expect(full.bcc).toBe('admin@test.local');
    expect(full.html).toContain('Anna Muster');
    expect(full.html).toContain('anna@example.com');
    expect(full.html).toContain('079 555 66 77');
    // unzensierte Originalnachricht
    expect(full.html).toContain('Bitte ruf an: 079 555 66 77');
    expect(full.html).not.toContain('[nach Freischaltung sichtbar]');
    expect(full.html).toContain('Töpfern am Abend');
  });

  it('Kurs-Link nutzt den echten Kategorie-Slug, wenn category_area eine Taxonomie-ID ist', async () => {
    db.tables.courses[0].category_area = '12';
    db.tables.v_course_full_categories = [{
      course_id: 42, is_primary: true,
      level1_slug: 'privat_hobby', level1_label_de: 'Privat & Hobby',
      level2_slug: 'kunst', level2_label_de: 'Kunst',
      level3_slug: 'keramik', level3_label_de: 'Keramik',
    }];
    await deliver();
    const [full] = unlockMails();
    expect(full.html).toContain('https://kursnavi.ch/courses/kunst/zuerich/42-toepfern-am-abend');
    expect(full.html).not.toContain('/courses/kurs/');
  });

  it('ist streng idempotent: dasselbe Event dreimal → genau eine Mail', async () => {
    await deliver();
    const firstUnlockedAt = lead1().unlocked_at;
    const second = await deliver();
    const third = await deliver();
    expect(second.httpStatus).toBe(200);
    expect(third.body.note).toBe('Lead already unlocked');
    expect(unlockMails()).toHaveLength(1);
    expect(lead1().unlocked_at).toBe(firstUnlockedAt);
  });

  it('parallele Zustellung (Promise.all) → trotzdem nur eine Mail', async () => {
    await Promise.all([deliver(), deliver(), deliver()]);
    expect(unlockMails()).toHaveLength(1);
    expect(lead1().unlock_status).toBe('unlocked');
  });

  it('Mailfehler → 500 (Stripe wiederholt) und beim Retry wird die Mail nachgeholt', async () => {
    failNextMail = true;
    const first = await deliver();
    expect(first.httpStatus).toBe(500);
    expect(lead1().unlock_status).toBe('unlocked');
    expect(lead1().unlock_email_sent_at).toBeNull();

    const retry = await deliver();
    expect(retry.httpStatus).toBe(200);
    expect(unlockMails()).toHaveLength(1);
  });

  it('nicht bezahlte Session schaltet nicht frei', async () => {
    const result = await deliver(paidSession({ payment_status: 'unpaid' }));
    expect(result.httpStatus).toBe(200);
    expect(lead1().unlock_status).toBe('locked');
    expect(unlockMails()).toHaveLength(0);
  });

  it('falscher Betrag oder falsche Währung schaltet nicht frei', async () => {
    await deliver(paidSession({ amount_total: 100 }));
    await deliver(paidSession({ currency: 'eur' }));
    expect(lead1().unlock_status).toBe('locked');
    expect(unlockMails()).toHaveLength(0);
  });

  it('zweite Zahlung für denselben Lead wird automatisch erstattet', async () => {
    await deliver();
    const refunds = { create: vi.fn().mockResolvedValue({}) };
    const result = await deliver(paidSession({ id: 'cs_test_paid_2', payment_intent: 'pi_2' }), { refunds });
    expect(result.body.note).toBe('Duplicate lead unlock refunded');
    expect(refunds.create).toHaveBeenCalledWith({ payment_intent: 'pi_2' });
    expect(lead1().unlock_stripe_session_id).toBe('cs_test_paid_1');
    expect(unlockMails()).toHaveLength(1);
  });

  it('der Webhook leitet Freischaltungs-Sessions nie in die Buchungslogik', async () => {
    const source = (await import('node:fs')).readFileSync('api/webhook.js', 'utf8');
    const unlockBranch = source.indexOf('LEAD_UNLOCK_CHECKOUT_TYPE');
    const bookingBranch = source.indexOf('} else if (metadata.courseId) {');
    expect(unlockBranch).toBeGreaterThan(-1);
    expect(unlockBranch).toBeLessThan(bookingBranch);
    expect(source).toContain('checkout.session.async_payment_succeeded');
  });
});

describe('API /api/lead-unlock', () => {
  async function call(req) {
    vi.resetModules();
    const { default: handler } = await import('../api/lead-unlock.js');
    const res = makeRes();
    await handler({ headers: { host: 'kursnavi.ch', 'x-forwarded-proto': 'https' }, query: {}, ...req }, res);
    return res;
  }

  it('GET mit Token startet Stripe-Checkout in CHF mit dem gespeicherten Preis', async () => {
    const res = await call({ method: 'GET', query: { token: TOKEN } });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe('https://checkout.stripe.test/pay/cs_test_new');
    const [params] = createdCheckouts;
    expect(params.mode).toBe('payment');
    expect(params.payment_method_types).toBeUndefined(); // Zahlarten aus dem Stripe-Dashboard (Karte, TWINT)
    expect(params.line_items[0].price_data).toMatchObject({ currency: 'chf', unit_amount: 1500 });
    expect(params.metadata).toEqual({ type: 'lead_unlock', leadId: 'lead-1', providerId: 'prov-1' });
    expect(params.metadata.courseId).toBeUndefined();
    expect(params.success_url).toContain('/anfrage-freischalten?token=');
    expect(params.success_url).toContain('session_id={CHECKOUT_SESSION_ID}');
  });

  it('GET mit ungültigem Token: kein Checkout, Hinweisseite', async () => {
    const res = await call({ method: 'GET', query: { token: 'X'.repeat(43) } });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toContain('/anfrage-freischalten?status=invalid');
    expect(createdCheckouts).toHaveLength(0);
  });

  it('GET für bereits freigeschalteten Lead: kein zweiter Checkout', async () => {
    Object.assign(lead1(), { unlock_status: 'unlocked', unlocked_at: '2026-12-11T00:00:00Z', unlock_stripe_session_id: 'cs_old' });
    const res = await call({ method: 'GET', query: { token: TOKEN } });
    expect(res.headers.location).toContain('status=already');
    expect(createdCheckouts).toHaveLength(0);
  });

  it('POST nur mit Token liefert bei gesperrtem Lead keine Kontaktdaten', async () => {
    const res = await call({ method: 'POST', body: { token: TOKEN } });
    expect(res.statusCode).toBe(200);
    expect(res._body.contact).toBeUndefined();
    expect(JSON.stringify(res._body)).not.toContain('anna@example.com');
    expect(JSON.stringify(res._body)).not.toContain('Anna');
  });

  it('POST mit bezahlter Session schaltet frei (falls Webhook noch fehlt) und zeigt die Kontaktdaten', async () => {
    stripeSessions.cs_test_paid_1 = paidSession();
    const res = await call({ method: 'POST', body: { token: TOKEN, sessionId: 'cs_test_paid_1' } });
    expect(res.statusCode).toBe(200);
    expect(res._body.contact).toEqual(CONTACT);
    expect(lead1().unlock_status).toBe('unlocked');
    expect(unlockMails()).toHaveLength(1);

    // Danach kommt der Webhook: keine zweite Mail.
    const { processLeadUnlockCheckout } = await lib();
    await processLeadUnlockCheckout({ supabase: db.client, resend: {}, stripe: null, session: paidSession(), baseUrl: 'https://kursnavi.ch' });
    expect(unlockMails()).toHaveLength(1);
  });

  it('POST mit fremder Session (anderer Lead) wird abgelehnt', async () => {
    stripeSessions.cs_test_other = paidSession({ id: 'cs_test_other', metadata: { type: 'lead_unlock', leadId: 'lead-2' }, amount_total: 4900 });
    const res = await call({ method: 'POST', body: { token: TOKEN, sessionId: 'cs_test_other' } });
    expect(res.statusCode).toBe(403);
    expect(lead1().unlock_status).toBe('locked');
  });

  it('POST nur mit Token bei freigeschaltetem Lead liefert trotzdem keine Kontaktdaten', async () => {
    stripeSessions.cs_test_paid_1 = paidSession();
    await call({ method: 'POST', body: { token: TOKEN, sessionId: 'cs_test_paid_1' } });
    const res = await call({ method: 'POST', body: { token: TOKEN } });
    expect(res._body.lead.status).toBe('unlocked');
    expect(res._body.contact).toBeUndefined();
  });

  it('Dashboard-Liste: gesperrt nur maskierte Vorschau + Link, freigeschaltet mit Kontaktdaten, nur eigene Leads', async () => {
    let res = await call({ method: 'GET', query: { action: 'list' }, headers: { host: 'kursnavi.ch', authorization: 'Bearer jwt-prov-1' } });
    expect(res.statusCode).toBe(200);
    expect(res._body.quota).toMatchObject({ tier: 'basic', limit: 3 });
    expect(res._body.leads).toHaveLength(1);
    const [locked] = res._body.leads;
    expect(locked.status).toBe('locked');
    expect(locked.contact).toBeUndefined();
    expect(locked.preview).toBe('Bitte ruf an: [nach Freischaltung sichtbar]');
    expect(locked.unlockUrl).toBe(`https://kursnavi.ch/api/lead-unlock?token=${TOKEN}`);
    expect(JSON.stringify(res._body)).not.toContain('anna@example.com');
    expect(JSON.stringify(res._body)).not.toContain('Bea');

    stripeSessions.cs_test_paid_1 = paidSession();
    await call({ method: 'POST', body: { token: TOKEN, sessionId: 'cs_test_paid_1' } });
    res = await call({ method: 'GET', query: { action: 'list' }, headers: { host: 'kursnavi.ch', authorization: 'Bearer jwt-prov-1' } });
    const [unlocked] = res._body.leads;
    expect(unlocked.status).toBe('unlocked');
    expect(unlocked.contact).toEqual(CONTACT);
    expect(unlocked.unlockUrl).toBeUndefined();
  });

  it('Dashboard-Liste ohne Login: 401', async () => {
    const res = await call({ method: 'GET', query: { action: 'list' } });
    expect(res.statusCode).toBe(401);
  });
});

describe('Freischaltungs-Mail: Anzahl Personen & Wunschzeitraum', () => {
  it('zeigt die gespeicherten Angaben', async () => {
    Object.assign(lead1(), { participants_bucket: '5+', preferred_timeframe: 'in_2_3_months' });
    const { processLeadUnlockCheckout } = await lib();
    await processLeadUnlockCheckout({ supabase: db.client, resend: {}, stripe: { refunds: { create: vi.fn() } }, session: paidSession(), baseUrl: 'https://kursnavi.ch' });
    const [full] = unlockMails();
    expect(full.html).toContain('5+ Personen');
    expect(full.html).toContain('In 2–3 Monaten');
  });

  it('ohne Angaben (oder ohne Migration) keine leeren Zeilen', async () => {
    const { processLeadUnlockCheckout } = await lib();
    await processLeadUnlockCheckout({ supabase: db.client, resend: {}, stripe: { refunds: { create: vi.fn() } }, session: paidSession(), baseUrl: 'https://kursnavi.ch' });
    expect(unlockMails()[0].html).not.toContain('Anzahl Personen');
  });
});
