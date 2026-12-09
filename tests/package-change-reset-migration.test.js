/**
 * Migration 20261209180000: Kursservice-Kontingent bei Verlängerung oder
 * Paketwechsel zurücksetzen (Entscheid PO 09.12.2026). Statische Absicherung;
 * die Wirkung prüft scripts/db-schreibschutz-tests.mjs gegen TEST.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const SQL = fs.readFileSync(
  path.resolve(process.cwd(), 'supabase/migrations/20261209180000_reset_capture_usage_on_package_change.sql'),
  'utf8',
).split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');

describe('Migration Kontingent-Reset bei neuer Paketperiode', () => {
  it('läuft nur bei Änderung von Paket oder Ablaufdatum', () => {
    expect(SQL).toMatch(/CREATE OR REPLACE TRIGGER ab_reset_capture_usage_on_package_change\s+BEFORE UPDATE OF package_tier, package_expires_at ON public\.profiles/);
  });

  it('läuft nach dem Schreibschutz (alphabetische Trigger-Reihenfolge)', () => {
    expect('ab_reset_capture_usage_on_package_change' > 'aa_protect_profile_columns').toBe(true);
    expect('ab_reset_capture_usage_on_package_change' < 'trg_set_package_started_at').toBe(true);
  });

  it('setzt bei Paketwechsel oder späterem Ablaufdatum auf 0', () => {
    expect(SQL).toContain('IS DISTINCT FROM lower(coalesce(OLD.package_tier');
    expect(SQL).toContain('NEW.package_expires_at > OLD.package_expires_at');
    expect(SQL).toContain('NEW.used_capture_services := 0;');
  });

  it('enthält keine DROP-Anweisung', () => {
    expect(SQL).not.toMatch(/\bDROP\b/i);
  });
});
