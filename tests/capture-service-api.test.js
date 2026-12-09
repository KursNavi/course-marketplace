/**
 * Kursservice: Bestellung (api/create-capture-service-checkout.js) und
 * Zahlungsbestätigung (api/webhook.js, Abschnitt capture_service).
 *
 * Hintergrund (08.12.2026): Tabelle und Zähler fehlten in der Datenbank;
 * Fehler wurden still übergangen, Gratis-Buchungen gingen verloren.
 * Diese Tests sichern: nichts wird als "gebucht" gemeldet, das nicht
 * gespeichert ist; Kontingent atomar; Mails an Anbieter und KursNavi;
 * Werte aus dem Browser werden ignoriert.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Readable } from 'node:stream';

let db;
const stripeState = { sessions: [], customers: [], event: null };
const sentMails = [];

vi.mock('@supabase/supabase-js', () => ({ createClient: vi.fn(() => db) }));
vi.mock('stripe', () => ({
  default: vi.fn(function Stripe() {
    return {
      customers: { create: vi.fn(async (args) => { stripeState.customers.push(args); return { id: 'cus_new' }; }) },
      checkout: { sessions: { create: vi.fn(async (args) => { stripeState.sessions.push(args); return { id: 'cs_1', url: 'https://checkout.stripe.test/cs_1' }; }) } },
      webhooks: { constructEvent: vi.fn(() => stripeState.event) },
    };
  }),
}));
vi.mock('resend', () => ({
  Resend: vi.fn(function Resend() {
    return { emails: { send: vi.fn(async (mail) => { sentMails.push(mail); return { data: { id: 'mail' }, error: null }; }) } };
  }),
}));

const USER_ID = '00000000-0000-4000-8000-0000000000aa';

/** Minimaler Supabase-Ersatz mit Protokoll der Aufrufe. */
function buildDb({ profile, reserve = { reserved: true, used_after: 2 }, insertError = null, updateRows = null, existingStatus = null } = {}) {
  const calls = { rpc: [], inserts: [], updates: [] };
  const chain = (result) => {
    const c = {
      select: () => c, eq: () => c, single: async () => result, maybeSingle: async () => result,
      then: (resolve) => resolve(result),
    };
    return c;
  };
  return {
    calls,
    auth: { getUser: async () => ({ data: { user: { id: USER_ID, email: 'Anbieter@Example.com' } }, error: null }) },
    from(table) {
      if (table === 'profiles') {
        return {
          select: () => chain({ data: profile, error: profile ? null : { message: 'nf' } }),
          update: (values) => { calls.updates.push({ table, values }); return chain({ error: null }); },
        };
      }
      if (table === 'capture_service_requests') {
        return {
          insert: (row) => {
            calls.inserts.push(row);
            return chain(insertError ? { data: null, error: insertError } : { data: { id: 'req-1', ...row }, error: null });
          },
          update: (values) => {
            calls.updates.push({ table, values });
            return chain({ data: updateRows ?? [], error: null });
          },
          select: () => chain({ data: existingStatus ? { id: 'req-1', status: existingStatus } : null, error: null }),
        };
      }
      throw new Error(`unerwartete Tabelle ${table}`);
    },
    rpc: async (name, args) => {
      calls.rpc.push({ name, args });
      if (name === 'reserve_capture_service_units') return { data: [reserve], error: null };
      return { data: 0, error: null };
    },
  };
}

function makeRes() {
  return {
    statusCode: null, body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    send(body) { this.body = body; return this; },
  };
}

const checkoutReq = (courses, extra = {}) => ({
  method: 'POST',
  headers: { authorization: 'Bearer token', host: 'kursnavi.ch' },
  body: { courses, ...extra },
});

beforeEach(() => {
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service';
  process.env.STRIPE_SECRET_KEY = 'sk_test_x';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_x';
  process.env.RESEND_API_KEY = 're_x';
  stripeState.sessions.length = 0;
  stripeState.customers.length = 0;
  sentMails.length = 0;
});

const { default: checkout } = await import('../api/create-capture-service-checkout.js');
const { default: webhook } = await import('../api/webhook.js');

describe('Bestellung: vollständig durch das Kontingent gedeckt', () => {
  it('reserviert atomar, speichert den Auftrag und mailt Anbieter und KursNavi', async () => {
    db = buildDb({ profile: { package_tier: 'pro', used_capture_services: 0 } });
    const res = makeRes();
    await checkout(checkoutReq([{ url: 'https://a.ch/kurs', type: 'new' }, { url: 'https://a.ch/alt', type: 'update' }]), res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ success: true, requestId: 'req-1', usedServices: 2 });
    expect(db.calls.rpc[0]).toEqual({ name: 'reserve_capture_service_units', args: { p_user_id: USER_ID, p_units: 2, p_included: 5 } });
    expect(db.calls.inserts[0]).toMatchObject({ status: 'paid', total_amount: 0, free_units: 2, free_courses: 2, user_email: 'anbieter@example.com' });
    expect(stripeState.sessions).toHaveLength(0);
    expect(sentMails.map((m) => m.to)).toEqual(expect.arrayContaining(['anbieter@example.com']));
    expect(sentMails).toHaveLength(2);
    expect(sentMails.find((m) => m.subject.includes('Erfassungsservice')).html).toContain('https://a.ch/kurs');
  });

  it('meldet 409 und speichert nichts, wenn das Kontingent inzwischen verbraucht ist', async () => {
    db = buildDb({ profile: { package_tier: 'pro', used_capture_services: 0 }, reserve: { reserved: false, used_after: 5 } });
    const res = makeRes();
    await checkout(checkoutReq([{ url: 'https://a.ch/kurs' }]), res);
    expect(res.statusCode).toBe(409);
    expect(db.calls.inserts).toHaveLength(0);
    expect(sentMails).toHaveLength(0);
  });

  it('gibt das Kontingent zurück und meldet einen Fehler, wenn das Speichern scheitert', async () => {
    db = buildDb({ profile: { package_tier: 'pro', used_capture_services: 0 }, insertError: { message: 'relation does not exist' } });
    const res = makeRes();
    await checkout(checkoutReq([{ url: 'https://a.ch/kurs' }]), res);
    expect(res.statusCode).toBe(500);
    expect(res.body.success).toBeUndefined();
    expect(db.calls.rpc.map((c) => c.name)).toEqual(['reserve_capture_service_units', 'adjust_capture_service_usage']);
    expect(db.calls.rpc[1].args).toEqual({ p_user_id: USER_ID, p_delta: -1 });
    expect(sentMails).toHaveLength(0);
  });
});

describe('Bestellung: Zahlung erforderlich', () => {
  it('speichert zuerst den Auftrag und übergibt Auftrag und Gratis-Einheiten an Stripe', async () => {
    db = buildDb({ profile: { package_tier: 'pro', used_capture_services: 4, stripe_customer_id: 'cus_1' } });
    const res = makeRes();
    await checkout(checkoutReq([{ url: 'https://a.ch/1' }, { url: 'https://a.ch/2' }]), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.url).toContain('checkout.stripe.test');
    expect(db.calls.inserts[0]).toMatchObject({ status: 'pending', free_units: 1, paid_courses: 1, total_amount: 30 });
    expect(stripeState.sessions[0].metadata).toMatchObject({ type: 'capture_service', requestId: 'req-1', freeUnits: '1' });
    expect(stripeState.sessions[0].line_items[0].price_data.unit_amount).toBe(3000);
    expect(db.calls.rpc).toHaveLength(0);
  });

  it('startet keine Zahlung, wenn der Auftrag nicht gespeichert werden kann', async () => {
    db = buildDb({ profile: { package_tier: 'basic', used_capture_services: 0, stripe_customer_id: 'cus_1' }, insertError: { message: 'x' } });
    const res = makeRes();
    await checkout(checkoutReq([{ url: 'https://a.ch/1' }]), res);
    expect(res.statusCode).toBe(500);
    expect(stripeState.sessions).toHaveLength(0);
  });

  it('ignoriert Preisangaben aus dem Browser', async () => {
    db = buildDb({ profile: { package_tier: 'basic', used_capture_services: 0, stripe_customer_id: 'cus_1' } });
    const res = makeRes();
    await checkout(checkoutReq([{ url: 'https://a.ch/1' }], { totalAmount: 0, freeCount: 1, paidCount: 0 }), res);
    expect(stripeState.sessions[0].line_items[0].price_data.unit_amount).toBe(3000);
    expect(db.calls.rpc).toHaveLength(0);
  });

  it('abgelaufenes Pro-Paket zählt als Basic (kein Kontingent)', async () => {
    db = buildDb({ profile: { package_tier: 'pro', package_expires_at: '2020-01-01T00:00:00Z', used_capture_services: 0, stripe_customer_id: 'cus_1' } });
    const res = makeRes();
    await checkout(checkoutReq([{ url: 'https://a.ch/1' }]), res);
    expect(stripeState.sessions).toHaveLength(1);
    expect(db.calls.inserts[0]).toMatchObject({ free_units: 0, total_amount: 30 });
  });
});

describe('Bestellung: Eingaben', () => {
  it('lehnt leere URLs ab', async () => {
    db = buildDb({ profile: { package_tier: 'pro', used_capture_services: 0 } });
    const res = makeRes();
    await checkout(checkoutReq([{ url: '   ' }]), res);
    expect(res.statusCode).toBe(400);
    expect(db.calls.inserts).toHaveLength(0);
  });

  it('entschärft HTML in Links und Notizen der Mails', async () => {
    db = buildDb({ profile: { package_tier: 'pro', used_capture_services: 0 } });
    await checkout(checkoutReq([{ url: 'https://a.ch/<script>alert(1)</script>', notes: '<img src=x onerror=alert(1)>' }]), makeRes());
    const html = sentMails.map((m) => m.html).join('\n');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;');
  });
});

describe('Zahlungsbestätigung (Stripe-Webhook)', () => {
  const webhookReq = () => {
    const req = Readable.from([Buffer.from('{}')]);
    req.method = 'POST';
    req.headers = { 'stripe-signature': 'sig', host: 'kursnavi.ch' };
    return req;
  };
  const captureEvent = (metadata = {}) => ({
    type: 'checkout.session.completed',
    data: { object: {
      id: 'cs_1', amount_total: 3000, customer_details: { email: 'anbieter@example.com' },
      metadata: { type: 'capture_service', userId: USER_ID, requestId: 'req-1', courseCount: '2', freeCount: '1', paidCount: '1', freeUnits: '1', ...metadata },
    } },
  });

  it('setzt den Auftrag auf bezahlt, rechnet die Gratis-Einheiten an und mailt mit Kursliste', async () => {
    stripeState.event = captureEvent();
    db = buildDb({ updateRows: [{ id: 'req-1', user_id: USER_ID, user_email: 'anbieter@example.com', courses: [{ url: 'https://a.ch/1', type: 'new' }, { url: 'https://a.ch/2', type: 'new' }], total_courses: 2, free_courses: 1, paid_courses: 1, free_units: 1 }] });
    const res = makeRes();
    await webhook(webhookReq(), res);

    expect(res.statusCode).not.toBe(500);
    expect(db.calls.updates.find((u) => u.table === 'capture_service_requests').values).toMatchObject({ status: 'paid', stripe_session_id: 'cs_1' });
    expect(db.calls.rpc).toEqual([{ name: 'adjust_capture_service_usage', args: { p_user_id: USER_ID, p_delta: 1 } }]);
    expect(sentMails).toHaveLength(2);
    expect(sentMails.map((m) => m.html).join('\n')).toContain('https://a.ch/2');
  });

  it('verarbeitet eine doppelte Zustellung nicht ein zweites Mal', async () => {
    stripeState.event = captureEvent();
    db = buildDb({ updateRows: [], existingStatus: 'paid' });
    const res = makeRes();
    await webhook(webhookReq(), res);
    expect(res.statusCode).toBe(200);
    expect(db.calls.rpc).toHaveLength(0);
    expect(sentMails).toHaveLength(0);
  });
});
