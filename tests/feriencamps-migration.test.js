import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const migration = readFileSync(resolve(process.cwd(), 'supabase/migrations/20261230120000_feriencamps.sql'), 'utf8');
const flat = migration.replace(/\s+/g, ' ');

describe('Migration Feriencamps', () => {
  it('erlaubt die beiden Camp-Intents und behält alle bisherigen', () => {
    expect(flat).toContain("lead_intent IS NULL OR lead_intent IN ( 'availability', 'price_details', 'advice', 'team_event', 'single_inquiry', 'team_event_concierge', 'camp_finder', 'camp_corporate_hr' )");
    expect(flat).toContain("CHECK (provider_id IS NOT NULL OR lead_intent IN ('team_event_concierge', 'camp_finder', 'camp_corporate_hr'))");
    expect(flat).toContain('ADD COLUMN IF NOT EXISTS request_details JSONB');
  });

  it('legt camp_radar_subscriptions mit allen Feldern und Eindeutigkeit je Adresse und Kanton an', () => {
    for (const column of [
      'id UUID PRIMARY KEY DEFAULT gen_random_uuid()',
      'created_at TIMESTAMPTZ NOT NULL DEFAULT now()',
      'email TEXT NOT NULL',
      'canton TEXT NOT NULL',
      'child_age_group TEXT NOT NULL',
      'holiday_preference TEXT,',
      "status TEXT NOT NULL DEFAULT 'active'",
      'unsubscribe_token UUID NOT NULL DEFAULT gen_random_uuid()',
      'source_path TEXT',
      'consent_at TIMESTAMPTZ NOT NULL DEFAULT now()',
    ]) {
      expect(flat).toContain(column);
    }
    expect(flat).toContain('CONSTRAINT camp_radar_email_canton_key UNIQUE (email, canton)');
    expect(flat).toContain('email = lower(btrim(email))');
    expect(flat).toContain('ON public.camp_radar_subscriptions (lower(email), canton)');
  });

  it('macht keine einzige Adresse öffentlich sichtbar', () => {
    expect(flat).toContain('ALTER TABLE public.camp_radar_subscriptions ENABLE ROW LEVEL SECURITY');
    expect(flat).toContain('REVOKE ALL ON public.camp_radar_subscriptions FROM anon, authenticated');
    expect(migration).not.toMatch(/CREATE\s+POLICY/i);
    expect(migration).not.toMatch(/GRANT\s+[^;]*\bTO\s+[^;]*\b(?:anon|authenticated)\b/i);
  });

  it('ist mehrfach ausführbar', () => {
    expect(flat).toContain('CREATE TABLE IF NOT EXISTS public.camp_radar_subscriptions');
    expect(flat).toContain('DROP CONSTRAINT IF EXISTS leads_lead_intent_check');
    expect(flat).toContain('DROP CONSTRAINT IF EXISTS leads_provider_required_check');
    expect(migration.match(/CREATE (?:UNIQUE )?INDEX(?! IF NOT EXISTS)/g)).toBeNull();
  });
});
