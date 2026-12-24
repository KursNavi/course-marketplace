/**
 * Kleine In-Memory-Supabase für die Kurs-in-a-Box-Zahlungstests.
 * Unterstützt genau die Aufrufe, die api/_lib/box-booking.js braucht:
 * select/update mit eq/neq/in/lt/gt/lte, maybeSingle, count/head und die
 * RPC box_reserve_booking (gleiche Regeln wie die SQL-Funktion).
 *
 * Erweiterungen für «Kurs wünschen» (seed-Optionen):
 *   __views        { name: (tables) => rows }  berechnete Ansichten
 *   __constraints  [(table, row, tables) => error|null]  zusätzliche Unique-Regeln
 *   __rpc          { name: (args, tables) => ({ data, error }) }  weitere RPCs
 */
let idCounter = 0;
const nextId = (prefix) => `${prefix}-${String(++idCounter).padStart(4, '0')}`;

const SEAT = ['reserved', 'payment_sent', 'paid'];
const ACTIVE = ['reserved', 'payment_sent', 'paid', 'waitlist'];
const UNIQUE = {
  box_bookings: ['stripe_payment_intent_id', 'payment_token_hash', 'certificate_hash', 'stripe_refund_id', 'review_token_hash'],
  box_reviews: ['booking_id'],
  box_courses: ['stripe_transfer_id'],
};

export function createBoxFakeDb(seed = {}) {
  const tables = {
    box_courses: [],
    box_bookings: [],
    tutor_profiles: [],
    profiles: [],
    box_reviews: [],
    ...Object.fromEntries(Object.entries(seed).filter(([k]) => !k.startsWith('__')).map(([k, v]) => [k, v.map((row) => ({ ...row }))])),
  };
  const log = { updates: [], rpc: [], inserts: [], deletes: [] };
  const users = seed.__users || {};
  const views = seed.__views || {};
  const constraints = seed.__constraints || [];
  const extraRpc = seed.__rpc || {};

  function query(table) {
    const filters = [];
    let mode = 'select';
    let values = null;
    let head = false;
    let returning = false;
    let single = false;
    let limitTo = null;
    let sortBy = null;

    const run = async () => {
      if (mode === 'insert') {
        for (const column of UNIQUE[table] || []) {
          if (values[column] != null && tables[table].some((other) => other[column] === values[column])) {
            return { data: null, error: { code: '23505', message: `duplicate ${column}` } };
          }
        }
        for (const check of constraints) {
          const violation = check(table, values, tables);
          if (violation) return { data: null, error: violation };
        }
        const row = { id: nextId(table), created_at: new Date().toISOString(), ...values };
        if (!tables[table]) tables[table] = [];
        tables[table].push(row);
        log.inserts.push({ table, row });
        return { data: returning ? { ...row } : null, error: null };
      }
      const source = views[table] ? views[table](tables) : (tables[table] || []);
      let rows = source.filter((row) => filters.every((f) => f(row)));
      if (mode === 'delete') {
        tables[table] = (tables[table] || []).filter((row) => !rows.includes(row));
        log.deletes.push({ table, ids: rows.map((r) => r.id) });
        return { data: null, error: null };
      }
      if (sortBy && mode === 'select') rows = [...rows].sort((a, b) => (String(a[sortBy.c]) < String(b[sortBy.c]) ? -sortBy.dir : String(a[sortBy.c]) > String(b[sortBy.c]) ? sortBy.dir : 0));
      if (limitTo != null && mode === 'select') rows = rows.slice(0, limitTo);
      if (mode === 'update') {
        for (const column of UNIQUE[table] || []) {
          if (values[column] == null) continue;
          const clash = tables[table].some((other) => other[column] === values[column] && !rows.includes(other));
          if (clash) return { data: null, error: { code: '23505', message: `duplicate ${column}` } };
        }
        rows.forEach((row) => Object.assign(row, values));
        log.updates.push({ table, values, ids: rows.map((r) => r.id) });
        return { data: returning ? rows.map((r) => ({ id: r.id })) : null, error: null };
      }
      if (head) return { data: null, count: rows.length, error: null };
      if (single) return { data: rows[0] ? { ...rows[0] } : null, error: null };
      return { data: rows.map((r) => ({ ...r })), error: null };
    };

    const api = {
      select(_cols, opts = {}) {
        if (mode === 'update' || mode === 'insert') returning = true;
        else head = Boolean(opts.head);
        return api;
      },
      update(v) { mode = 'update'; values = v; return api; },
      insert(v) { mode = 'insert'; values = v; return api; },
      delete() { mode = 'delete'; return api; },
      is(c, v) { filters.push((r) => (v === null ? r[c] == null : r[c] === v)); return api; },
      gte(c, v) { filters.push((r) => r[c] != null && r[c] >= v); return api; },
      eq(c, v) { filters.push((r) => r[c] === v); return api; },
      neq(c, v) { filters.push((r) => r[c] !== v); return api; },
      in(c, list) { filters.push((r) => list.includes(r[c])); return api; },
      lt(c, v) { filters.push((r) => r[c] != null && r[c] < v); return api; },
      gt(c, v) { filters.push((r) => r[c] != null && r[c] > v); return api; },
      lte(c, v) { filters.push((r) => r[c] != null && r[c] <= v); return api; },
      order(c, { ascending = true } = {}) { sortBy = { c, dir: ascending ? 1 : -1 }; return api; },
      limit(n) { limitTo = n; return api; },
      maybeSingle() { single = true; return run(); },
      single() { single = true; return run(); },
      then(resolve, reject) { return run().then(resolve, reject); },
    };
    return api;
  }

  async function rpc(name, args) {
    log.rpc.push({ name, args });
    if (extraRpc[name]) return extraRpc[name](args, tables);
    if (name !== 'box_reserve_booking') return { data: null, error: { message: `unknown rpc ${name}` } };
    const course = tables.box_courses.find((c) => c.id === args.p_course_id);
    if (!course || !['gathering', 'confirmed'].includes(course.status)) {
      return { data: null, error: { code: 'P0001', message: 'box_course_not_bookable' } };
    }
    const bookings = tables.box_bookings.filter((b) => b.course_id === course.id);
    const active = bookings.filter((b) => SEAT.includes(b.status)).length;
    const email = args.p_buyer_email.trim().toLowerCase();
    const existing = bookings.find((b) => b.buyer_email.toLowerCase() === email && ACTIVE.includes(b.status));
    if (existing) {
      return { data: [{ out_booking_id: existing.id, out_status: existing.status, out_active_count: active, out_course_status: course.status, out_duplicate: true }], error: null };
    }
    const hasWaitlist = bookings.some((b) => b.status === 'waitlist');
    const status = active >= course.max_participants || hasWaitlist ? 'waitlist' : 'reserved';
    const row = {
      id: nextId('bk'),
      course_id: course.id,
      buyer_name: args.p_buyer_name,
      buyer_email: email,
      buyer_phone: args.p_buyer_phone,
      company_name: args.p_company_name,
      status,
      source_ref: args.p_source_ref,
      applied_total_chf: args.p_applied_total_chf,
      tutor_payout_chf: args.p_tutor_payout_chf,
      platform_fee_chf: args.p_platform_fee_chf,
      buyer_fee_chf: args.p_buyer_fee_chf,
      stripe_checkout_session_id: null,
      stripe_payment_intent_id: null,
      stripe_transfer_id: null,
      stripe_refund_id: null,
      payment_token_hash: null,
      payment_link_expires_at: null,
      paid_at: null,
      certificate_hash: null,
      created_at: new Date().toISOString(),
    };
    tables.box_bookings.push(row);
    return {
      data: [{ out_booking_id: row.id, out_status: status, out_active_count: active + (status === 'reserved' ? 1 : 0), out_course_status: course.status, out_duplicate: false }],
      error: null,
    };
  }

  return {
    tables,
    log,
    from: query,
    rpc,
    auth: {
      getUser: async (token) => (users[token] ? { data: { user: users[token] }, error: null } : { data: { user: null }, error: { message: 'invalid' } }),
      admin: {
        getUserById: async (id) => {
          const user = Object.values(users).find((u) => u.id === id);
          return user ? { data: { user }, error: null } : { data: { user: null }, error: { message: 'nf' } };
        },
      },
    },
  };
}

export function makeBooking(overrides = {}) {
  return {
    id: nextId('bk'),
    course_id: 'course-1',
    buyer_name: 'Lea Muster',
    buyer_email: 'lea@example.ch',
    buyer_phone: null,
    company_name: null,
    status: 'reserved',
    source_ref: 'marketplace',
    applied_total_chf: 214,
    tutor_payout_chf: 184,
    platform_fee_chf: 30,
    buyer_fee_chf: 14,
    stripe_checkout_session_id: null,
    stripe_payment_intent_id: null,
    stripe_transfer_id: null,
    stripe_refund_id: null,
    payment_token_hash: null,
    payment_link_expires_at: null,
    paid_at: null,
    certificate_hash: null,
    created_at: '2027-01-01T10:00:00.000Z',
    ...overrides,
  };
}

/** Stripe-Ersatz mit Protokoll. */
export function createStripeFake() {
  const state = { sessions: [], refunds: [], accounts: [], accountLinks: [], retrieved: {}, refundError: null, transfers: [], existingTransfers: [], transferError: null };
  const stripe = {
    state,
    checkout: {
      sessions: {
        create: async (params) => {
          const session = { id: `cs_test_${state.sessions.length + 1}`, url: `https://checkout.stripe.test/${state.sessions.length + 1}`, ...params };
          state.sessions.push(params);
          return session;
        },
        retrieve: async (id) => {
          if (!state.retrieved[id]) throw new Error('no such session');
          return state.retrieved[id];
        },
      },
    },
    refunds: {
      create: async (params, options) => {
        if (state.refundError) throw state.refundError;
        const refund = { id: `re_${state.refunds.length + 1}`, ...params };
        state.refunds.push({ params, options });
        return refund;
      },
    },
    accounts: {
      create: async (params) => { state.accounts.push(params); return { id: 'acct_new' }; },
      retrieve: async (id) => state.retrieved[id] || { id, details_submitted: false, payouts_enabled: false },
    },
    transfers: {
      create: async (params, options) => {
        if (state.transferError) throw state.transferError;
        const transfer = { id: `tr_${state.transfers.length + 1}`, ...params, reversed: false };
        state.transfers.push({ params, options });
        state.existingTransfers.push(transfer);
        return transfer;
      },
      list: async ({ transfer_group }) => ({ data: state.existingTransfers.filter((t) => t.transfer_group === transfer_group) }),
    },
    accountLinks: {
      create: async (params) => { state.accountLinks.push(params); return { url: 'https://connect.stripe.test/onboarding' }; },
    },
    webhooks: { constructEvent: () => { throw new Error('not configured'); } },
  };
  return stripe;
}
