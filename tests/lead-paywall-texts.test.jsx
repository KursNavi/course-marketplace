/**
 * Lead-Paywall: Paketübersicht (/teacher-hub + Dashboard), Migration und
 * Bestätigungsseite nach dem Stripe-Redirect.
 */
import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { PLANS } from '../src/constants/plans.js';
import { LEAD_QUOTAS } from '../src/lib/leadPaywall.js';
import LeadUnlockPage from '../src/components/LeadUnlockPage.jsx';

const featureTexts = (id) => PLANS.find((plan) => plan.id === id).features.map((feature) => feature.text);

describe('Paketübersicht', () => {
  it('weist die inklusiven Anfragen bei allen 4 Paketen aus', () => {
    expect(featureTexts('basic')).toContain('3 kostenlose Anfragen pro Jahr inklusive (danach CHF 15–49 pro Freischaltung)');
    expect(featureTexts('pro')).toContain('Bis zu 5 Anfragen pro Monat inklusive');
    expect(featureTexts('premium')).toContain('Bis zu 15 Anfragen pro Monat inklusive');
    expect(featureTexts('enterprise')).toContain('Unbegrenzte Anfragen inklusive');
  });

  it('Texte und Konfiguration stimmen überein', () => {
    expect(LEAD_QUOTAS.basic.limit).toBe(3);
    expect(LEAD_QUOTAS.pro.limit).toBe(5);
    expect(LEAD_QUOTAS.premium.limit).toBe(15);
    expect(LEAD_QUOTAS.enterprise.limit).toBeNull();
  });

  it('Paketpreise bleiben unverändert', () => {
    expect(PLANS.map((plan) => [plan.id, plan.priceAnnualCHF])).toEqual([
      ['basic', 0], ['pro', 290], ['premium', 690], ['enterprise', 0],
    ]);
    expect(PLANS.map((plan) => plan.priceText)).toEqual(['0 CHF', '290 CHF', '690 CHF', 'Individuell']);
  });

  it('kein Text verspricht mehr "Anfragen sind immer kostenlos"', () => {
    const plans = readFileSync(resolve(process.cwd(), 'src/constants/plans.js'), 'utf8');
    const hub = readFileSync(resolve(process.cwd(), 'src/components/TeacherHub.jsx'), 'utf8');
    expect(plans).not.toContain('Anfragen sind immer kostenlos');
    expect(hub).not.toContain('Wer nur Anfragen empfängt, zahlt keine Gebühren');
    expect(hub).not.toContain('Anfragen sind immer kostenlos');
    expect(hub).not.toContain('Anfragen ohne Gebühren');
    expect(hub).toContain('Im kostenlosen Basic-Paket sind 3 Anfragen pro Jahr gratis – danach zahlen Sie nur, wenn Sie weitere Interessenten freischalten.');
  });
});

describe('Migration 20261212130000_lead_paywall.sql', () => {
  const sql = readFileSync(resolve(process.cwd(), 'supabase/migrations/20261212130000_lead_paywall.sql'), 'utf8');
  const flat = sql.replace(/\s+/g, ' ');

  it('ist idempotent', () => {
    const adds = sql.match(/ADD COLUMN(?! IF NOT EXISTS)/g) || [];
    expect(adds).toHaveLength(0);
    expect(sql).not.toMatch(/CREATE TABLE(?! IF NOT EXISTS)/);
    expect(sql).not.toMatch(/CREATE (UNIQUE )?INDEX(?! IF NOT EXISTS)/);
    const addConstraints = sql.match(/ADD CONSTRAINT (\w+)/g).map((m) => m.split(' ')[2]);
    for (const name of addConstraints) {
      expect(sql).toContain(`DROP CONSTRAINT IF EXISTS ${name}`);
    }
  });

  it('legt Status, Preis, Token und Zahlungsprotokoll an', () => {
    for (const column of ['unlock_status TEXT', 'unlock_price_cents INTEGER', 'unlock_token TEXT', 'unlocked_at TIMESTAMPTZ', 'unlock_stripe_session_id TEXT', 'unlock_email_sent_at TIMESTAMPTZ']) {
      expect(flat).toContain(`ADD COLUMN IF NOT EXISTS ${column}`);
    }
    expect(flat).toContain("unlock_status IS NULL OR unlock_status IN ('locked', 'unlocked')");
    expect(flat).toContain('CREATE UNIQUE INDEX IF NOT EXISTS leads_unlock_stripe_session_key');
    expect(flat).toContain('CREATE UNIQUE INDEX IF NOT EXISTS leads_unlock_token_key');
  });

  it('Kontaktdaten-Tabelle ist nur für die Service-Role', () => {
    expect(flat).toContain('ALTER TABLE public.lead_unlock_contacts ENABLE ROW LEVEL SECURITY');
    expect(flat).toContain('REVOKE ALL ON TABLE public.lead_unlock_contacts FROM anon, authenticated');
    expect(sql).not.toMatch(/CREATE\s+POLICY/i);
    expect(sql).not.toMatch(/GRANT\s+(?:SELECT|INSERT|UPDATE|DELETE|ALL)[\s\S]+TO\s+(?:anon|authenticated)/i);
  });
});

describe('Bestätigungsseite /anfrage-freischalten', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.history.replaceState({}, '', '/');
  });

  it('zeigt nach erfolgreicher Zahlung Name, E-Mail, Telefon und Nachricht', async () => {
    window.history.replaceState({}, '', `/anfrage-freischalten?token=${'T'.repeat(43)}&session_id=cs_test_123456789012`);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        lead: { id: 'lead-1', courseTitle: 'Töpfern am Abend', status: 'unlocked', priceCents: 1500 },
        contact: { name: 'Anna Muster', email: 'anna@example.com', phone: '079 555 66 77', message: 'Hallo zusammen' },
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<LeadUnlockPage setView={() => {}} />);
    await waitFor(() => expect(screen.getByText('Kontaktdaten freigeschaltet')).toBeInTheDocument());
    expect(screen.getByText('Anna Muster')).toBeInTheDocument();
    expect(screen.getByText('anna@example.com')).toHaveAttribute('href', 'mailto:anna@example.com');
    expect(screen.getByText('079 555 66 77')).toBeInTheDocument();
    expect(screen.getByText('Hallo zusammen')).toBeInTheDocument();
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ token: 'T'.repeat(43), sessionId: 'cs_test_123456789012' });
  });

  it('abgebrochene Zahlung: nichts belastet, erneut freischalten möglich', () => {
    window.history.replaceState({}, '', `/anfrage-freischalten?token=${'T'.repeat(43)}&status=cancelled`);
    render(<LeadUnlockPage setView={() => {}} />);
    expect(screen.getByText('Zahlung abgebrochen')).toBeInTheDocument();
    expect(screen.getByText('Kontaktdaten jetzt freischalten').closest('a')).toHaveAttribute('href', `/api/lead-unlock?token=${'T'.repeat(43)}`);
  });

  it('ungültiger Link', () => {
    window.history.replaceState({}, '', '/anfrage-freischalten?status=invalid');
    render(<LeadUnlockPage setView={() => {}} />);
    expect(screen.getByText('Link ungültig')).toBeInTheDocument();
  });
});
