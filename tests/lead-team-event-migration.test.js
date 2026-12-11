import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const migration = readFileSync(
  resolve(process.cwd(), 'supabase/migrations/20261211120000_lead_team_event_intent.sql'),
  'utf8',
);
const flat = migration.replace(/\s+/g, ' ');

describe('lead team event migration', () => {
  it('allows the new intents and keeps the legacy ones', () => {
    expect(flat).toContain("lead_intent IS NULL OR lead_intent IN ( 'availability', 'price_details', 'advice', 'team_event', 'single_inquiry' )");
  });

  it('adds a bounded optional group size', () => {
    expect(flat).toContain('ADD COLUMN IF NOT EXISTS group_size_estimate INTEGER');
    expect(flat).toContain('group_size_estimate IS NULL OR group_size_estimate BETWEEN 1 AND 1000');
  });

  it('does not broaden browser grants or add public policies', () => {
    expect(migration).not.toMatch(/GRANT\s+(?:INSERT|UPDATE|DELETE|ALL)[\s\S]+TO\s+(?:anon|authenticated)/i);
    expect(migration).not.toMatch(/CREATE\s+POLICY/i);
  });
});
