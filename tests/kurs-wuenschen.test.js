/**
 * «Kurs wünschen»-Kreislauf (Server):
 *  - Wunsch anlegen inkl. Honeypot, Validierung und Spam-Limit
 *  - «Möchte ich auch! (+1)» inkl. Doppel-E-Mail-Schutz
 *  - Datenschutz: 0 E-Mails/Namen/Tokens in der öffentlichen Liste und Vorschau
 *  - Admin: Freigeben/Ablehnen, KI-Entwurf + Übergabe-Link + Anfrage-Nachricht
 *  - Übernahme: atomare Vorab-Reservationen (reserved/Warteliste), Mails mit
 *    1-Klick-Storno, KEIN Bezahllink, Bedenkzeit für die Automatik
 *  - 1-Klick-Storno ohne Login (nie bei bezahlten Buchungen)
 *  - Migration: strikte RLS, bestehende Tabellen unangetastet
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createBoxFakeDb, makeBooking } from './helpers/boxFakeDb.js';
import { hashPaymentToken, reserveBoxBooking } from '../api/_lib/box-booking.js';
import { confirmReady } from '../api/_lib/box-lifecycle.js';
import {
  WISH_ADMIN_EMAIL,
  adminCreateHandover,
  adminListCourseWishes,
  adminSetCourseWishStatus,
  createCourseWish,
  fulfillCourseWish,
  generateWishDraft,
  loadHandoverPreview,
  performCancellation,
  previewCancellation,
  priceForWish,
  supportCourseWish,
  validateWishInput,
} from '../api/_lib/box-wish.js';

const holder = vi.hoisted(() => ({ db: null, mails: [] }));
vi.mock('@supabase/supabase-js', () => ({ createClient: vi.fn(() => holder.db) }));
vi.mock('resend', () => ({
  Resend: vi.fn(function Resend() {
    return { emails: { send: vi.fn(async (mail) => { holder.mails.push(mail); return { data: { id: 'm' }, error: null }; }) } };
  }),
}));

const { default: wishHandler } = await import('../api/box/wish.js');
const { default: cancelHandler } = await import('../api/box/cancel-reservation.js');

const NOW = new Date('2099-01-10T10:00:00.000Z');
const BASE = 'https://kursnavi.ch';

const COURSE = {
  id: '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c', tutor_id: 'tutor-1', slug: 'chatgpt-fuer-hr-ab12c', title: 'ChatGPT für HR', description: 'Praxis.',
  learning_outcomes: ['Prompts schreiben', 'Stellenanzeigen entwerfen'], location_mode: 'online', location_text: null, canton: null,
  start_at: '2099-02-01T17:00:00.000Z', duration_minutes: 180, session_count: 1, schedule_note: null,
  confirm_deadline: '2099-01-25T17:00:00.000Z', min_participants: 2, max_participants: 2, tutor_price_chf: 200,
  buyer_service_fee_pct: 7, display_price_chf: 214, tutor_fee_pct: 8, byos_fee_pct: 4, byos_ref_code: 'abc123def456', status: 'gathering',
};

const SUPPORTER_SEAT = ['reserved', 'payment_sent', 'paid'];

/** Modell der SQL-Funktion box_fulfill_course_request (gleiche Regeln). */
function fulfillRpc(args, tables) {
  const request = tables.box_course_requests.find((r) => r.id === args.p_request_id);
  if (!request) return { data: null, error: { message: 'box_request_not_found' } };
  if (request.status === 'fulfilled') {
    return request.fulfilled_course_id === args.p_course_id ? { data: [], error: null } : { data: null, error: { message: 'box_request_already_fulfilled' } };
  }
  if (!['approved', 'handed_over'].includes(request.status)) return { data: null, error: { message: 'box_request_not_open' } };
  const course = tables.box_courses.find((c) => c.id === args.p_course_id);
  if (!course || course.status !== 'gathering') return { data: null, error: { message: 'box_course_not_bookable' } };
  if (course.tutor_price_chf !== args.p_expected_tutor_price_chf) return { data: null, error: { message: 'box_course_price_changed' } };
  let active = tables.box_bookings.filter((b) => b.course_id === course.id && SUPPORTER_SEAT.includes(b.status)).length;
  const rows = [];
  const supporters = tables.box_course_request_supporters
    .filter((s) => s.request_id === request.id && s.status === 'active')
    .sort((a, b) => Number(b.is_creator) - Number(a.is_creator) || String(a.created_at).localeCompare(String(b.created_at)));
  for (const s of supporters) {
    const email = s.supporter_email.toLowerCase();
    const existing = tables.box_bookings.find((b) => b.course_id === course.id && b.buyer_email === email && [...SUPPORTER_SEAT, 'waitlist'].includes(b.status));
    if (existing) {
      Object.assign(s, { status: 'converted', booking_id: existing.id });
      rows.push({ out_supporter_id: s.id, out_booking_id: existing.id, out_buyer_name: s.supporter_name, out_buyer_email: email, out_status: 'existing', out_cancel_token: null });
      continue;
    }
    const status = active >= course.max_participants ? 'waitlist' : 'reserved';
    const token = `${'a'.repeat(32)}${String(rows.length).padStart(32, '0')}`;
    const booking = makeBooking({
      course_id: course.id, buyer_name: s.supporter_name, buyer_email: email, status, source_ref: 'marketplace',
      applied_total_chf: args.p_applied_total_chf, tutor_payout_chf: args.p_tutor_payout_chf,
      platform_fee_chf: args.p_platform_fee_chf, buyer_fee_chf: args.p_buyer_fee_chf, cancel_token_hash: hashPaymentToken(token),
      created_at: NOW.toISOString(),
    });
    tables.box_bookings.push(booking);
    if (status === 'reserved') active += 1;
    Object.assign(s, { status: 'converted', booking_id: booking.id });
    rows.push({ out_supporter_id: s.id, out_booking_id: booking.id, out_buyer_name: s.supporter_name, out_buyer_email: email, out_status: status, out_cancel_token: token });
  }
  Object.assign(request, { status: 'fulfilled', fulfilled_course_id: course.id, fulfilled_at: NOW.toISOString() });
  return { data: rows, error: null };
}

const supporterUnique = (table, row, tables) => {
  if (table !== 'box_course_request_supporters') return null;
  const clash = tables.box_course_request_supporters.some((s) => s.request_id === row.request_id
    && s.supporter_email.toLowerCase() === String(row.supporter_email).toLowerCase() && ['active', 'converted'].includes(s.status || 'active'));
  return clash ? { code: '23505', message: 'duplicate box_course_request_supporters_one_per_email' } : null;
};

const publicView = (tables) => tables.box_course_requests
  .filter((r) => ['approved', 'handed_over'].includes(r.status))
  .map((r) => ({
    // absichtlich mit allen Spalten – der Server darf trotzdem nur die erlaubten weitergeben
    ...r,
    supporter_count: tables.box_course_request_supporters.filter((s) => s.request_id === r.id && s.status === 'active').length,
  }));

function seedDb({ requests = [], supporters = [], bookings = [], course = {} } = {}) {
  const db = createBoxFakeDb({
    box_courses: [{ ...COURSE, ...course }],
    box_bookings: bookings,
    box_course_requests: requests,
    box_course_request_supporters: supporters.map((s) => ({ status: 'active', is_creator: false, created_at: NOW.toISOString(), ...s })),
    tutor_profiles: [
      { id: 'tutor-1', user_id: 'user-tutor', display_name: 'Anna' },
      { id: 'tutor-2', user_id: 'user-other', display_name: 'Fremd' },
    ],
    profiles: [{ id: 'user-admin', role: 'admin' }, { id: 'user-tutor', role: 'teacher' }],
    __users: {
      'token-admin': { id: 'user-admin', email: 'admin@kursnavi.ch' },
      'token-tutor': { id: 'user-tutor', email: 'anna@example.ch' },
      'token-other': { id: 'user-other', email: 'fremd@example.ch' },
    },
    __views: { public_box_course_requests: publicView },
    __constraints: [supporterUnique],
    __rpc: { box_fulfill_course_request: fulfillRpc },
  });
  holder.db = db;
  return db;
}

const resend = () => ({ emails: { send: vi.fn(async (mail) => { holder.mails.push(mail); return { data: { id: 'm' }, error: null }; }) } });
const ctxFor = (db, extra = {}) => ({ supabase: db, resend: resend(), baseUrl: BASE, now: () => NOW, ...extra });

const WISH_BODY = {
  title_wish: 'ChatGPT für HR', details: 'Für Einsteiger, gerne abends.', location_mode: 'online', canton: '',
  budget_band: '100_250', group_size_bucket: '1', name: 'Lea', email: 'Lea@Example.ch',
};

const openWish = (overrides = {}) => ({
  id: '11111111-1111-4111-8111-111111111111', title_wish: 'ChatGPT für HR', details: 'Für Einsteiger', location_mode: 'online',
  canton: null, budget_band: '100_250', group_size_bucket: '2_3', status: 'approved', handover_token_hash: null,
  handover_draft_json: null, handover_created_at: null, fulfilled_course_id: null, fulfilled_at: null,
  created_at: '2099-01-01T10:00:00.000Z', ...overrides,
});

function makeRes() {
  return {
    statusCode: 200, headers: {}, body: '',
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(chunk) { if (chunk !== undefined) this.body = String(chunk); return this; },
    get json() { return JSON.parse(this.body || '{}'); },
  };
}
const post = (body, headers = {}) => ({ method: 'POST', body, headers: { host: 'kursnavi.ch', 'x-forwarded-for': '203.0.113.7', ...headers }, query: {} });
const get = (query) => ({ method: 'GET', headers: { host: 'kursnavi.ch' }, query });

beforeEach(() => {
  holder.mails = [];
  process.env.ENABLE_KURS_IN_A_BOX = 'true';
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service';
  process.env.RESEND_API_KEY = 're_test';
  delete process.env.COURSE_ASSIST_PROVIDER;
  delete process.env.LEAD_SCORING_PROVIDER;
});

// ---------------------------------------------------------------------------

describe('Wunsch anlegen', () => {
  it('legt einen «pending»-Wunsch an, die wünschende Person ist erste Interessierte (nur Hash, nie der Link)', async () => {
    const db = seedDb();
    const result = await createCourseWish(ctxFor(db), WISH_BODY, { ipHash: 'f'.repeat(64) });
    expect(result.status).toBe(201);
    const [wish] = db.tables.box_course_requests;
    expect(wish).toMatchObject({ title_wish: 'ChatGPT für HR', status: 'pending', budget_band: '100_250', location_mode: 'online', canton: null });
    const [creator] = db.tables.box_course_request_supporters;
    expect(creator).toMatchObject({ request_id: wish.id, supporter_email: 'lea@example.ch', is_creator: true });
    expect(creator.cancel_token_hash).toMatch(/^[0-9a-f]{64}$/);

    const confirmation = holder.mails.find((m) => m.to === 'lea@example.ch');
    const link = confirmation.html.match(/cancel-reservation\?token=([A-Za-z0-9_-]{43})/);
    expect(link).toBeTruthy();
    expect(hashPaymentToken(link[1])).toBe(creator.cancel_token_hash);
    expect(confirmation.html).not.toContain(creator.cancel_token_hash);

    const admin = holder.mails.find((m) => m.to === WISH_ADMIN_EMAIL);
    expect(admin.to).toBe('info@kursnavi.ch');
    expect(admin.subject).toBe('Neuer Kurs-Wunsch: ChatGPT für HR');
  });

  it('hebt Gruppen ab 5 Personen in der Admin-Mail als möglichen Teamevent hervor', async () => {
    const db = seedDb();
    await createCourseWish(ctxFor(db), { ...WISH_BODY, group_size_bucket: '5_plus' });
    const admin = holder.mails.find((m) => m.to === WISH_ADMIN_EMAIL);
    expect(admin.subject).toContain('Möglicher Teamevent');
    expect(admin.html).toContain('Gruppe / Team (5+)');
  });

  it('prüft Pflichtfelder: Thema, Kanton bei «Vor Ort», Budget, Gruppengrösse, E-Mail', () => {
    expect(validateWishInput({ ...WISH_BODY, title_wish: ' ' }).error).toMatch(/was du lernen/);
    expect(validateWishInput({ ...WISH_BODY, location_mode: 'in_person', canton: '' }).error).toMatch(/Kanton/);
    expect(validateWishInput({ ...WISH_BODY, location_mode: 'in_person', canton: 'zh' }).value.canton).toBe('ZH');
    expect(validateWishInput({ ...WISH_BODY, budget_band: 'gratis' }).error).toMatch(/Budget/);
    expect(validateWishInput({ ...WISH_BODY, group_size_bucket: '4' }).error).toMatch(/wie viele/);
    expect(validateWishInput({ ...WISH_BODY, email: 'kein-mail' }).error).toMatch(/E-Mail/);
    expect(validateWishInput({ ...WISH_BODY, details: 'x'.repeat(601) }).error).toMatch(/600/);
  });

  it('Honeypot: Bot-Eintrag wird still verworfen (keine Zeile, keine Mail)', async () => {
    const db = seedDb();
    const res = makeRes();
    await wishHandler(post({ action: 'create', ...WISH_BODY, website: 'https://spam.example' }), res);
    expect(res.statusCode).toBe(201);
    expect(db.tables.box_course_requests).toHaveLength(0);
    expect(holder.mails).toHaveLength(0);
  });

  it('Spam-Limit: höchstens 5 Wünsche pro IP und Stunde', async () => {
    const db = seedDb();
    for (let i = 0; i < 5; i += 1) {
      const res = makeRes();
      await wishHandler(post({ action: 'create', ...WISH_BODY, email: `p${i}@example.ch` }), res);
      expect(res.statusCode).toBe(201);
    }
    const res = makeRes();
    await wishHandler(post({ action: 'create', ...WISH_BODY, email: 'p9@example.ch' }), res);
    expect(res.statusCode).toBe(429);
    expect(db.tables.box_course_requests).toHaveLength(5);
  });

  it('ohne Schalter: 404, nichts wird gespeichert', async () => {
    process.env.ENABLE_KURS_IN_A_BOX = 'false';
    const db = seedDb();
    const res = makeRes();
    await wishHandler(post({ action: 'create', ...WISH_BODY }), res);
    expect(res.statusCode).toBe(404);
    expect(db.tables.box_course_requests).toHaveLength(0);
  });
});

describe('«Möchte ich auch! (+1)»', () => {
  it('erhöht den Zähler und verhindert ein doppeltes +1 mit derselben E-Mail', async () => {
    const wish = openWish();
    const db = seedDb({ requests: [wish], supporters: [{ id: 's1', request_id: wish.id, supporter_name: 'Lea', supporter_email: 'lea@example.ch', is_creator: true }] });
    const first = await supportCourseWish(ctxFor(db), { request_id: wish.id, name: 'Marco', email: 'marco@example.ch' });
    expect(first.status).toBe(201);
    expect(first.body.supporter_count).toBe(2);
    const again = await supportCourseWish(ctxFor(db), { request_id: wish.id, name: 'Marco', email: 'MARCO@example.ch' });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('already_supported');
    expect(db.tables.box_course_request_supporters.filter((s) => s.status === 'active')).toHaveLength(2);
    expect(holder.mails.find((m) => m.to === 'marco@example.ch').html).toContain('2 Interessierte');
  });

  it('nur für freigegebene Wünsche (pending/abgelehnt → 404)', async () => {
    const db = seedDb({ requests: [openWish({ status: 'pending' })] });
    const result = await supportCourseWish(ctxFor(db), { request_id: openWish().id, name: 'Marco', email: 'marco@example.ch' });
    expect(result.status).toBe(404);
  });
});

describe('Datenschutz', () => {
  it('öffentliche Liste: nur freigegebene Wünsche, 0 E-Mails, 0 Namen, 0 Tokens', async () => {
    const db = seedDb({
      requests: [
        openWish({ handover_token_hash: 'b'.repeat(64), requester_ip_hash: 'c'.repeat(64) }),
        openWish({ id: '22222222-2222-4222-8222-222222222222', title_wish: 'Geheimer Spam', status: 'pending' }),
      ],
      supporters: [{ id: 's1', request_id: openWish().id, supporter_name: 'Lea Geheim', supporter_email: 'lea.geheim@example.ch', cancel_token_hash: 'd'.repeat(64) }],
    });
    const res = makeRes();
    await wishHandler(get({ list: '1' }), res);
    expect(res.statusCode).toBe(200);
    const { wishes } = res.json;
    expect(wishes).toHaveLength(1);
    expect(Object.keys(wishes[0]).sort()).toEqual(['budget_band', 'canton', 'created_at', 'details', 'group_size_bucket', 'id', 'location_mode', 'supporter_count', 'title_wish']);
    expect(wishes[0].supporter_count).toBe(1);
    expect(res.body).not.toMatch(/@|lea\.geheim|Lea Geheim|bbbb|cccc|dddd|Geheimer Spam/);
  });

  it('Vorschau des Übergabe-Links zeigt nur Anzahl, Format/Kanton, Budget – nie E-Mails', async () => {
    const token = 'T'.repeat(43);
    const wish = openWish({ status: 'handed_over', handover_token_hash: hashPaymentToken(token), handover_draft_json: { title: 'ChatGPT im HR-Alltag', tutor_price_chf: 190 } });
    const db = seedDb({ requests: [wish], supporters: [{ id: 's1', request_id: wish.id, supporter_name: 'Lea', supporter_email: 'lea@example.ch' }] });
    const result = await loadHandoverPreview(db, token);
    expect(result.status).toBe(200);
    expect(result.body.wish.supporter_count).toBe(1);
    expect(JSON.stringify(result.body)).not.toMatch(/@|Lea/);
    expect((await loadHandoverPreview(db, 'x'.repeat(43))).status).toBe(404);
  });
});

describe('Admin: Freigabe, KI-Entwurf und Übergabe-Link', () => {
  it('nur Admins dürfen die Admin-Aktionen nutzen', async () => {
    seedDb({ requests: [openWish()] });
    const res = makeRes();
    await wishHandler(post({ action: 'admin-list' }, { authorization: 'Bearer token-tutor' }), res);
    expect(res.statusCode).toBe(403);
    const anon = makeRes();
    await wishHandler(post({ action: 'admin-list' }), anon);
    expect(anon.statusCode).toBe(401);
  });

  it('Liste sortiert nach Status und Anzahl Interessierter (ohne E-Mails)', async () => {
    const a = openWish({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', status: 'approved', title_wish: 'A' });
    const b = openWish({ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', status: 'approved', title_wish: 'B' });
    const c = openWish({ id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', status: 'pending', title_wish: 'C' });
    const db = seedDb({
      requests: [a, b, c],
      supporters: [
        { id: 's1', request_id: b.id, supporter_name: 'X', supporter_email: 'x@example.ch' },
        { id: 's2', request_id: b.id, supporter_name: 'Y', supporter_email: 'y@example.ch' },
        { id: 's3', request_id: a.id, supporter_name: 'Z', supporter_email: 'z@example.ch' },
      ],
    });
    const list = await adminListCourseWishes(db);
    expect(list.map((w) => w.title_wish)).toEqual(['C', 'B', 'A']);
    expect(list[1].supporter_count).toBe(2);
    expect(JSON.stringify(list)).not.toContain('@');
  });

  it('Freigeben und Ablehnen per Klick', async () => {
    const db = seedDb({ requests: [openWish({ status: 'pending' })] });
    expect((await adminSetCourseWishStatus(db, openWish().id, 'approved')).status).toBe(200);
    expect(db.tables.box_course_requests[0].status).toBe('approved');
    expect((await adminSetCourseWishStatus(db, openWish().id, 'rejected')).status).toBe(200);
    expect(db.tables.box_course_requests[0].status).toBe('rejected');
    expect((await adminSetCourseWishStatus(db, openWish().id, 'fulfilled')).status).toBe(400);
  });

  it('KI-Entwurf (Gemini-Adapter) + sicherer Übergabe-Link + fertige Anfrage-Nachricht', async () => {
    const wish = openWish();
    const db = seedDb({
      requests: [wish],
      supporters: ['a', 'b', 'c'].map((n, i) => ({ id: `s${i}`, request_id: wish.id, supporter_name: `P${n}`, supporter_email: `${n}@example.ch` })),
    });
    const aiAdapter = vi.fn(async ({ user, schema }) => {
      expect(user).toContain('ChatGPT für HR');
      expect(user).not.toContain('@');
      expect(schema.required).toEqual(expect.arrayContaining(['duration_minutes', 'session_count', 'tutor_price_chf']));
      return JSON.stringify({
        title: 'ChatGPT im HR-Alltag – Grösse zeigen', description: 'Ein praxisnaher Kurs.', learning_outcomes: ['Prompts für Stelleninserate schreiben'],
        topic_area: 'ki_praxis', duration_minutes: 170, session_count: 1, tutor_price_chf: 400, target_audience: 'HR-Fachleute',
      });
    });
    const result = await adminCreateHandover(ctxFor(db, { aiAdapter }), wish.id);
    expect(result.status).toBe(200);
    const token = result.body.url.match(/^https:\/\/kursnavi\.ch\/kurs-erstellen\?wunsch=([A-Za-z0-9_-]{43})$/)[1];
    const row = db.tables.box_course_requests[0];
    expect(row.status).toBe('handed_over');
    expect(row.handover_token_hash).toBe(hashPaymentToken(token));
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row.handover_draft_json).toMatchObject({ title: 'ChatGPT im HR-Alltag – Grösse zeigen', topic_area: 'ki_praxis', duration_minutes: 180, session_count: 1, generated_by: 'ai' });
    // Budget CHF 100–250 (Endpreis inkl. 7 %) → Kurspreis höchstens 230
    expect(row.handover_draft_json.tutor_price_chf).toBeLessThanOrEqual(233);
    expect(result.body.message).toContain('Auf KursNavi wünschen sich gerade 3 Interessierte genau diesen Kurs (ChatGPT für HR, Online live, Budget CHF 100–250)');
    expect(result.body.message).toContain(`Sie müssen nur noch Datum & Preis bestätigen: ${result.body.url}`);
    // Neuer Link macht den alten ungültig
    const second = await adminCreateHandover(ctxFor(db, { aiAdapter }), wish.id);
    expect(second.body.url).not.toBe(result.body.url);
    expect(aiAdapter).toHaveBeenCalledTimes(1); // Entwurf bleibt, nur neuer Link
    expect((await loadHandoverPreview(db, token)).status).toBe(404);
  });

  it('ohne KI-Konfiguration entsteht ein einfacher Entwurf (Knopf funktioniert immer)', async () => {
    const result = await generateWishDraft(openWish(), { env: {} });
    expect(result.ai).toBe(false);
    expect(result.draft.title).toBe('ChatGPT für HR');
    expect(result.draft.generated_by).toBe('template');
  });

  it('Preis berücksichtigt das Budget (Endpreis inkl. Servicegebühr)', () => {
    expect(priceForWish(400, { budget_band: 'under_100' }, { duration_minutes: 120, session_count: 1 }) * 1.07).toBeLessThanOrEqual(100);
    expect(priceForWish(100, { budget_band: '250_500' }, { duration_minutes: 180, session_count: 1 }) * 1.07).toBeGreaterThanOrEqual(250);
    expect(priceForWish(200, { budget_band: 'flexible' }, { duration_minutes: 180, session_count: 1 })).toBe(200);
  });
});

describe('Übernahme in /kurs-erstellen und automatische Vorab-Reservation', () => {
  const TOKEN = 'H'.repeat(43);
  function seedHandedOver(extraSupporters = []) {
    const wish = openWish({ status: 'handed_over', handover_token_hash: hashPaymentToken(TOKEN) });
    return seedDb({
      requests: [wish],
      supporters: [
        { id: 's1', request_id: wish.id, supporter_name: 'Lea', supporter_email: 'lea@example.ch', is_creator: true, created_at: '2099-01-02T10:00:00.000Z' },
        { id: 's2', request_id: wish.id, supporter_name: 'Marco', supporter_email: 'marco@example.ch', created_at: '2099-01-03T10:00:00.000Z' },
        { id: 's3', request_id: wish.id, supporter_name: 'Nina', supporter_email: 'nina@example.ch', created_at: '2099-01-04T10:00:00.000Z' },
        { id: 's4', request_id: wish.id, supporter_name: 'Weg', supporter_email: 'weg@example.ch', status: 'cancelled' },
        ...extraSupporters,
      ],
    });
  }

  it('legt atomar Reservationen bis max_participants an, Überschuss auf die Warteliste – KEIN Bezahllink', async () => {
    const db = seedHandedOver();
    const result = await fulfillCourseWish(ctxFor(db), { user: { id: 'user-tutor' }, token: TOKEN, courseId: COURSE.id });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ reserved: 2, waitlist: 1, existing: 0, notified: 3 });

    const bookings = db.tables.box_bookings;
    expect(bookings.map((b) => [b.buyer_email, b.status])).toEqual([
      ['lea@example.ch', 'reserved'], ['marco@example.ch', 'reserved'], ['nina@example.ch', 'waitlist'],
    ]);
    expect(bookings.every((b) => b.source_ref === 'marketplace' && /^[0-9a-f]{64}$/.test(b.cancel_token_hash))).toBe(true);
    expect(bookings.some((b) => b.status === 'payment_sent' || b.payment_token_hash)).toBe(false);
    expect(db.tables.box_courses[0].status).toBe('gathering');
    expect(db.tables.box_course_requests[0]).toMatchObject({ status: 'fulfilled', fulfilled_course_id: COURSE.id });
    expect(db.tables.box_course_request_supporters.find((s) => s.id === 's4').status).toBe('cancelled');
    expect(db.log.rpc.find((r) => r.name === 'box_fulfill_course_request').args).toMatchObject({ p_applied_total_chf: 214, p_expected_tutor_price_chf: 200 });

    expect(holder.mails.map((m) => m.to).sort()).toEqual(['lea@example.ch', 'marco@example.ch', 'nina@example.ch']);
    const lea = holder.mails.find((m) => m.to === 'lea@example.ch');
    expect(lea.subject).toBe('Dein Wunschkurs ist da: ChatGPT für HR');
    expect(lea.html).toContain('Wir haben dir unverbindlich einen Platz vorgemerkt!');
    expect(lea.html).toContain('sobald genug Teilnehmende dabei sind, erhältst du den TWINT-Bezahllink');
    expect(lea.html).toContain('Hier mit 1 Klick kostenlos stornieren');
    expect(lea.html).toContain('https://kursnavi.ch/k/chatgpt-fuer-hr-ab12c');
    expect(lea.html).toContain('CHF 214');
    expect(lea.html).toContain('Prompts schreiben');
    expect(lea.html).not.toContain('/api/box/pay');
    expect(holder.mails.find((m) => m.to === 'nina@example.ch').html).toContain('Warteliste');
  });

  it('mehrfach aufrufbar ohne Doppel-Reservationen; fremde Kursleitung → 403', async () => {
    const db = seedHandedOver();
    const other = await fulfillCourseWish(ctxFor(db), { user: { id: 'user-other' }, token: TOKEN, courseId: COURSE.id });
    expect(other.status).toBe(403);
    expect(db.tables.box_bookings).toHaveLength(0);
    await fulfillCourseWish(ctxFor(db), { user: { id: 'user-tutor' }, token: TOKEN, courseId: COURSE.id });
    holder.mails = [];
    const again = await fulfillCourseWish(ctxFor(db), { user: { id: 'user-tutor' }, token: TOKEN, courseId: COURSE.id });
    expect(again.status).toBe(200);
    expect(again.body.already).toBe(true);
    expect(db.tables.box_bookings).toHaveLength(3);
    expect(holder.mails).toHaveLength(0);
  });

  it('über den Endpunkt nur angemeldet; ungültiger Link → 404', async () => {
    seedHandedOver();
    const anon = makeRes();
    await wishHandler(post({ action: 'fulfill', token: TOKEN, course_id: COURSE.id }), anon);
    expect(anon.statusCode).toBe(401);
    const bad = makeRes();
    await wishHandler(post({ action: 'fulfill', token: 'Z'.repeat(43), course_id: COURSE.id }, { authorization: 'Bearer token-tutor' }), bad);
    expect(bad.statusCode).toBe(404);
  });

  it('Bedenkzeit: auch bei erreichter Mindestzahl gehen in den ersten 48 h keine Bezahllinks raus', async () => {
    const db = seedHandedOver();
    await fulfillCourseWish(ctxFor(db), { user: { id: 'user-tutor' }, token: TOKEN, courseId: COURSE.id });
    // Mindestzahl 2 ist erreicht, Kurs startet in < 30 Tagen → normalerweise sofort bestätigt.
    const daily = await confirmReady(ctxFor(db));
    expect(daily.confirmed).toBe(0);
    expect(db.tables.box_courses[0].status).toBe('gathering');

    db.tables.box_courses[0].max_participants = 5;
    const reservation = await reserveBoxBooking(ctxFor(db), { slug: COURSE.slug, name: 'Neue Person', email: 'neu@example.ch' });
    expect(reservation.status).toBe(201);
    expect(reservation.body.pay_url).toBeNull();
    expect(db.tables.box_bookings.some((b) => b.status === 'payment_sent')).toBe(false);

    // Nach 49 h übernimmt die normale Automatik.
    const later = { ...ctxFor(db), now: () => new Date(NOW.getTime() + 49 * 60 * 60 * 1000) };
    const afterGrace = await confirmReady(later);
    expect(afterGrace.confirmed).toBe(1);
  });
});

describe('1-Klick-Storno ohne Login', () => {
  const RAW = 'c'.repeat(64);
  function seedBookings(status = 'reserved') {
    return seedDb({
      course: { max_participants: 1 },
      bookings: [
        makeBooking({ id: 'bk-a', course_id: COURSE.id, buyer_email: 'lea@example.ch', status, cancel_token_hash: hashPaymentToken(RAW) }),
        makeBooking({ id: 'bk-b', course_id: COURSE.id, buyer_email: 'nina@example.ch', buyer_name: 'Nina', status: 'waitlist', created_at: '2099-01-05T10:00:00.000Z' }),
      ],
    });
  }

  it('GET zeigt nur die Bestätigungsseite und ändert nichts', async () => {
    const db = seedBookings();
    const res = makeRes();
    await cancelHandler(get({ token: RAW }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Reservation für «ChatGPT für HR» kostenlos stornieren?');
    expect(res.body).toContain('method="post"');
    expect(db.tables.box_bookings[0].status).toBe('reserved');
  });

  it('POST storniert, der Platz wird frei und die Warteliste rückt nach', async () => {
    const db = seedBookings();
    const res = makeRes();
    await cancelHandler({ method: 'POST', headers: { host: 'kursnavi.ch' }, body: `token=${RAW}`, query: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Storniert – kostenlos');
    expect(db.tables.box_bookings.find((b) => b.id === 'bk-a').status).toBe('cancelled');
    expect(db.tables.box_bookings.find((b) => b.id === 'bk-b').status).toBe('reserved');
    expect(holder.mails.find((m) => m.to === 'lea@example.ch').subject).toBe('Storniert: ChatGPT für HR');
  });

  it.each(['paid', 'refunded'])('nie bei %s-Buchungen', async (status) => {
    const db = seedBookings(status);
    const result = await performCancellation(ctxFor(db), RAW);
    expect(result.state).toBe('not_allowed');
    expect(db.tables.box_bookings[0].status).toBe(status);
  });

  it('auch payment_sent und Warteliste sind stornierbar', async () => {
    for (const status of ['payment_sent', 'waitlist']) {
      const db = seedBookings(status);
      expect((await performCancellation(ctxFor(db), RAW)).state).toBe('cancelled');
      expect(db.tables.box_bookings[0].status).toBe('cancelled');
    }
  });

  it('Wunsch-Unterstützung zurückziehen; nach der Übernahme storniert der alte Link die Vorab-Reservation', async () => {
    const supporterToken = 'S'.repeat(43);
    const wish = openWish();
    const db = seedDb({
      requests: [wish],
      supporters: [{ id: 's1', request_id: wish.id, supporter_name: 'Lea', supporter_email: 'lea@example.ch', cancel_token_hash: hashPaymentToken(supporterToken) }],
    });
    expect((await previewCancellation(ctxFor(db), supporterToken)).state).toBe('confirm');
    expect((await performCancellation(ctxFor(db), supporterToken)).state).toBe('cancelled');
    expect(db.tables.box_course_request_supporters[0].status).toBe('cancelled');
    expect((await performCancellation(ctxFor(db), supporterToken)).state).toBe('done');

    const db2 = seedDb({
      requests: [openWish({ status: 'fulfilled' })],
      supporters: [{ id: 's1', request_id: wish.id, supporter_name: 'Lea', supporter_email: 'lea@example.ch', status: 'converted', booking_id: 'bk-x', cancel_token_hash: hashPaymentToken(supporterToken) }],
      bookings: [makeBooking({ id: 'bk-x', course_id: COURSE.id, status: 'reserved' })],
    });
    const result = await performCancellation(ctxFor(db2), supporterToken);
    expect(result).toMatchObject({ state: 'cancelled', kind: 'booking' });
    expect(db2.tables.box_bookings[0].status).toBe('cancelled');
  });

  it('ungültiger Link → 404-Seite', async () => {
    seedBookings();
    const res = makeRes();
    await cancelHandler(get({ token: 'falsch' }), res);
    expect(res.statusCode).toBe(404);
    expect(res.headers['x-robots-tag']).toBe('noindex');
  });
});

describe('Migration 20261228120000_kurs_wuenschen', () => {
  const SQL = fs.readFileSync(path.resolve(process.cwd(), 'supabase/migrations/20261228120000_kurs_wuenschen.sql'), 'utf8');
  const CODE = SQL.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');

  it('fasst courses, profiles, leads und bookings nicht an', () => {
    for (const table of ['courses', 'profiles', 'leads', 'bookings', 'course_events']) {
      expect(CODE).not.toMatch(new RegExp(`(ALTER|DROP|UPDATE|DELETE FROM|TRUNCATE)\\s+(TABLE\\s+)?(public\\.)?${table}\\b`, 'i'));
      expect(CODE).not.toMatch(new RegExp(`\\bON\\s+public\\.${table}\\b`));
    }
    expect(CODE).not.toMatch(/\bDROP\s+TABLE\b/i);
    // box_bookings erhält nur eine neue Spalte
    expect(CODE.match(/ALTER TABLE public\.box_bookings[\s\S]*?;/g)).toEqual([expect.stringContaining('ADD COLUMN IF NOT EXISTS cancel_token_hash')]);
  });

  it.each(['box_course_requests', 'box_course_request_supporters'])('strikte RLS auf %s (kein Zugriff für anon, Lesen nur Admins)', (table) => {
    expect(CODE).toContain(`CREATE TABLE public.${table} (`);
    expect(CODE).toContain(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;`);
    expect(CODE).toContain(`REVOKE ALL ON public.${table} FROM PUBLIC, anon, authenticated;`);
    expect(CODE).not.toMatch(new RegExp(`GRANT[^;]*ON public\\.${table} TO[^;]*anon`));
    expect(CODE).not.toMatch(new RegExp(`GRANT (INSERT|UPDATE|DELETE|ALL)[^;]*ON public\\.${table}\\b`));
    const policies = CODE.match(new RegExp(`CREATE POLICY[^;]*ON public\\.${table}[^;]*;`, 'g'));
    expect(policies).toHaveLength(1);
    expect(policies[0]).toContain('private.is_admin()');
  });

  it('öffentliche Ansicht ohne E-Mails, Namen, Tokens und IP-Hashes', () => {
    const view = CODE.match(/CREATE VIEW public\.public_box_course_requests AS([\s\S]*?);/)[1];
    expect(view).not.toMatch(/supporter_email|supporter_name|token|ip_hash|handover_draft/);
    expect(view).toContain("r.status IN ('approved', 'handed_over')");
    expect(CODE).toContain('GRANT SELECT ON public.public_box_course_requests TO anon, authenticated;');
  });

  it('Übernahme-Funktion nur für den Server; Codes nur als SHA-256 gespeichert', () => {
    expect(CODE).toMatch(/GRANT EXECUTE ON FUNCTION public\.box_fulfill_course_request\([^)]*\)\s+TO service_role;/);
    expect(CODE).toMatch(/REVOKE ALL ON FUNCTION public\.box_fulfill_course_request\([^)]*\)\s+FROM PUBLIC, anon, authenticated;/);
    expect(CODE).toContain("encode(sha256(convert_to(v_token, 'UTF8')), 'hex')");
    expect(CODE).toContain("'marketplace'");
    expect(CODE).toMatch(/CREATE UNIQUE INDEX box_course_request_supporters_one_per_email[\s\S]*lower\(supporter_email\)/);
  });

  it('Rückweg vorhanden', () => {
    expect(fs.existsSync(path.resolve(process.cwd(), 'supabase/rollback/20261228120000_kurs_wuenschen_down.sql'))).toBe(true);
  });
});

describe('Schweizer Deutsch: 0 «ß»', () => {
  const FILES = [
    'supabase/migrations/20261228120000_kurs_wuenschen.sql',
    'api/_lib/box-wish.js',
    'api/box/wish.js',
    'api/box/cancel-reservation.js',
    'src/lib/courseWish.js',
    'src/lib/courseWishClient.js',
    'src/components/KursWuenschenPage.jsx',
    'src/components/CourseWishPrompt.jsx',
    'src/components/admin/AdminCourseWishes.jsx',
    'src/components/KursInABoxWizard.jsx',
  ];
  it.each(FILES)('%s', (file) => {
    expect(fs.readFileSync(path.resolve(process.cwd(), file), 'utf8')).not.toContain('ß');
  });
});
