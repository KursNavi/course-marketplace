/**
 * Kurs-in-a-Box Sprint 3B, Baustein 4: «Kein Plattform-Guthaben».
 * Mit Schalter gilt überall: Rückerstattung in Geld aufs ursprüngliche
 * Zahlungsmittel — auf «Widerruf & Stornierung», in den AGB (alle Sprachen),
 * in der FAQ, im Dashboard und in der Stornierungsfunktion des Verzeichnisses.
 * Ohne Schalter (Production) bleibt alles wie bisher.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { LEGAL_CONTENT } from '../src/lib/legalText';
import { TRANSLATIONS } from '../src/lib/constants';
import {
  NO_CREDIT_REPLACEMENTS,
  removePlatformCredit,
  resolveLegalPage,
} from '../src/lib/legalTextKursInABox';

// Sätze, die ein Plattform-Guthaben GEWÄHREN (nicht: «kein Guthaben»).
const CREDIT_GRANT = /als Plattform-Guthaben|als Guthaben auf|Guthaben verfällt nicht|credited (?:as platform credit|to)|platform credit, which|crédité|accreditato|credito piattaforma sul conto/i;

const pageText = (page) => [page.intro, ...page.sections.map((s) => s.text)].join('\n');
const LANGS = ['de', 'en', 'fr', 'it'];

describe('Ersetzungsliste passt zu den aktuellen Texten', () => {
  it('jeder alte Guthaben-Satz kommt in den Quelltexten wirklich vor', () => {
    const sources = [
      ...LANGS.flatMap((l) => [pageText(LEGAL_CONTENT[l].widerruf), pageText(LEGAL_CONTENT[l].agb)]),
      ...LANGS.map((l) => TRANSLATIONS[l]?.faq_a7 || ''),
    ].join('\n');
    for (const [from] of NO_CREDIT_REPLACEMENTS) expect(sources).toContain(from);
  });

  it('die neuen Sätze enthalten selbst kein Guthaben-Versprechen und kein «ß»', () => {
    for (const [, to] of NO_CREDIT_REPLACEMENTS) {
      expect(to).not.toMatch(CREDIT_GRANT);
      expect(to).not.toContain('ß');
    }
  });
});

describe('«Widerruf & Stornierung» und AGB', () => {
  it.each(LANGS)('%s: mit Schalter ohne Guthaben, mit Rückerstattung aufs Zahlungsmittel', (lang) => {
    const data = LEGAL_CONTENT[lang];
    for (const key of ['widerruf', 'agb']) {
      const page = resolveLegalPage(key, data, { enabled: true, isGerman: lang === 'de' });
      const text = pageText(page);
      expect(text).not.toMatch(CREDIT_GRANT);
    }
    const widerruf = pageText(resolveLegalPage('widerruf', data, { enabled: true, isGerman: lang === 'de' }));
    expect(widerruf).toMatch(/ursprüngliche Zahlungsmittel|original payment method|moyen de paiement d'origine|metodo di pagamento originale/);
  });

  it('DE-AGB bleiben mit Schalter in Teil A und Teil B gegliedert', () => {
    const agb = resolveLegalPage('agb', LEGAL_CONTENT.de, { enabled: true, isGerman: true });
    expect(agb.sections.some((s) => s.heading.startsWith('B7.'))).toBe(true);
  });

  it('ohne Schalter: unverändert (Production)', () => {
    for (const lang of LANGS) {
      expect(resolveLegalPage('widerruf', LEGAL_CONTENT[lang], { enabled: false, isGerman: lang === 'de' })).toBe(LEGAL_CONTENT[lang].widerruf);
    }
  });

  it('FAQ «Kann ich eine Buchung stornieren?» in allen Sprachen ohne Guthaben', () => {
    for (const lang of LANGS) {
      const answer = TRANSLATIONS[lang]?.faq_a7;
      if (!answer) continue;
      expect(removePlatformCredit(answer)).not.toMatch(CREDIT_GRANT);
    }
  });
});

describe('Seite /widerruf-storno im Browser', () => {
  afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

  it('mit Schalter: neuer Text sichtbar', async () => {
    vi.stubEnv('VITE_ENABLE_KURS_IN_A_BOX', 'true');
    const { default: LegalPage } = await import('../src/components/LegalPage');
    render(<LegalPage pageKey="widerruf" lang="de" setView={() => {}} />);
    expect(document.body.textContent).toContain('in Geld auf das ursprüngliche Zahlungsmittel');
    expect(document.body.textContent).toContain('Es wird kein Plattform-Guthaben ausgestellt.');
    expect(document.body.textContent).not.toMatch(CREDIT_GRANT);
  });

  it('ohne Schalter: bisheriger Text', async () => {
    vi.stubEnv('VITE_ENABLE_KURS_IN_A_BOX', 'false');
    const { default: LegalPage } = await import('../src/components/LegalPage');
    render(<LegalPage pageKey="widerruf" lang="de" setView={() => {}} />);
    expect(screen.getByText(/als Plattform-Guthaben/)).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Stornierungsfunktion des Verzeichnisses (api/refund-booking.js)
// ---------------------------------------------------------------------------

const holder = vi.hoisted(() => ({ db: null, stripe: null, mails: [] }));
vi.mock('@supabase/supabase-js', () => ({ createClient: vi.fn(() => holder.db) }));
vi.mock('stripe', () => ({ default: vi.fn(function Stripe() { return holder.stripe; }) }));
vi.mock('resend', () => ({
  Resend: vi.fn(function Resend() { return { emails: { send: vi.fn(async (m) => { holder.mails.push(m); return { data: { id: 'm' }, error: null }; }) } }; }),
}));

function buildRefundDb({ booking }) {
  const calls = { rpc: [], updates: [] };
  const state = { booking: { ...booking } };
  const chain = (table) => {
    const filters = {};
    let update = null;
    const run = () => {
      if (table === 'bookings') {
        if (update) {
          const matches = Object.entries(filters).every(([k, v]) => state.booking[k] === v);
          calls.updates.push({ update, matched: matches });
          if (matches) Object.assign(state.booking, update);
          return { data: matches ? { ticket_period_id: null } : null, error: null };
        }
        return { data: { ...state.booking, courses: { id: 'c1', title: 'Yoga', price: 120, user_id: 'prov' }, course_events: null }, error: null };
      }
      if (table === 'profiles') return { data: { email: 'lea@example.ch', language: 'de', credit_balance_cents: 0 }, error: null };
      return { data: null, error: null };
    };
    const c = {
      select: () => c, update: (v) => { update = v; return c; },
      eq: (k, v) => { filters[k] = v; return c; },
      single: async () => run(), maybeSingle: async () => run(),
      then: (r, j) => Promise.resolve(run()).then(r, j),
    };
    return c;
  };
  return {
    calls, state,
    auth: { getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }), admin: { getUserById: async () => ({ data: { user: { email: 'lea@example.ch' } } }) } },
    from: chain,
    rpc: async (name, args) => { calls.rpc.push({ name, args }); return { data: [{ new_balance_cents: args.p_amount_cents }], error: null }; },
  };
}

const BOOKING = {
  id: 'bk-1', user_id: 'user-1', status: 'confirmed', auto_refund_until: '2999-01-01T00:00:00Z',
  stripe_payment_intent_id: 'pi_1', credit_used_cents: 0, ticket_period_id: null, refunded_at: null,
};

describe('Verzeichnis-Stornierung (api/refund-booking.js)', () => {
  let handler;
  const makeRes = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
  const req = { method: 'POST', headers: { authorization: 'Bearer t', host: 'kursnavi.ch' }, body: { bookingId: 'bk-1' } };

  beforeEach(async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_x';
    process.env.SUPABASE_URL = 'https://x.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 's';
    process.env.RESEND_API_KEY = 're';
    holder.mails.length = 0;
    holder.stripe = {
      refunds: { create: vi.fn(async () => ({ id: 're_1' })) },
      paymentIntents: { retrieve: vi.fn(async () => ({ amount_received: 12000 })) },
    };
    ({ default: handler } = await import('../api/refund-booking.js'));
  });
  afterEach(() => { delete process.env.ENABLE_KURS_IN_A_BOX; });

  it('mit Schalter: Geld zurück aufs ursprüngliche Zahlungsmittel, KEIN Guthaben', async () => {
    process.env.ENABLE_KURS_IN_A_BOX = 'true';
    holder.db = buildRefundDb({ booking: BOOKING });
    const res = makeRes();
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ success: true, refund_method: 'original_payment', refund_amount_chf: '120.00', credit_amount_chf: '0.00' });
    expect(holder.stripe.refunds.create).toHaveBeenCalledWith(
      expect.objectContaining({ payment_intent: 'pi_1', amount: 12000 }),
      { idempotencyKey: 'refund-booking-bk-1' },
    );
    expect(holder.db.calls.rpc.filter((c) => c.name === 'add_credit')).toHaveLength(0);
    expect(holder.db.state.booking.status).toBe('refunded');
    const studentMail = holder.mails.find((m) => m.to === 'lea@example.ch' && m.subject.startsWith('Rückerstattung veranlasst'));
    expect(studentMail.html).toContain('ursprüngliches Zahlungsmittel');
    expect(studentMail.html).not.toMatch(/Guthaben von|gutgeschrieben/);
  });

  it('mit Schalter: Stripe scheitert → Buchung bleibt aktiv, klare Meldung', async () => {
    process.env.ENABLE_KURS_IN_A_BOX = 'true';
    holder.db = buildRefundDb({ booking: BOOKING });
    holder.stripe.refunds.create = vi.fn(async () => { throw new Error('Stripe down'); });
    const res = makeRes();
    await handler(req, res);
    expect(res.statusCode).toBe(502);
    expect(holder.db.state.booking.status).toBe('confirmed');
  });

  it('mit Schalter: mit altem Guthaben bezahlter Anteil geht aufs Guthaben zurück, Rest in Geld', async () => {
    process.env.ENABLE_KURS_IN_A_BOX = 'true';
    holder.db = buildRefundDb({ booking: { ...BOOKING, credit_used_cents: 2000 } });
    holder.stripe.paymentIntents.retrieve = vi.fn(async () => ({ amount_received: 10000 }));
    const res = makeRes();
    await handler(req, res);
    expect(res.body).toMatchObject({ refund_amount_chf: '100.00', credit_amount_chf: '20.00' });
    expect(holder.stripe.refunds.create.mock.calls[0][0].amount).toBe(10000);
    expect(holder.db.calls.rpc.find((c) => c.name === 'add_credit').args.p_amount_cents).toBe(2000);
  });

  it('ohne Schalter (Production): bisheriges Verhalten mit Guthaben', async () => {
    holder.db = buildRefundDb({ booking: BOOKING });
    const res = makeRes();
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(holder.stripe.refunds.create).not.toHaveBeenCalled();
    expect(holder.db.calls.rpc.find((c) => c.name === 'add_credit').args.p_amount_cents).toBe(12000);
  });
});
