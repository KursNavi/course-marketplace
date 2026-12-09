/**
 * Schreibschutz privilegierter Felder (Migration 20261208120000).
 *
 * Statische Absicherung der Migration – die echte Wirkung prüft
 * scripts/db-schreibschutz-tests.mjs gegen das Testprojekt (CI).
 *   - Alle drei Trigger existieren und laufen vor den bestehenden ("aa_…").
 *   - Die geschützten Profilfelder sind vollständig abgedeckt.
 *   - Die Prio-Grenzen der Datenbank entsprechen den Paketen der Webseite.
 *   - Keine DROP-Anweisungen ausserhalb des Rückweg-Kommentars.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { PLANS } from '../src/constants/plans';

const SQL = fs.readFileSync(
  path.resolve(process.cwd(), 'supabase/migrations/20261208120000_protect_privileged_columns.sql'),
  'utf8',
);
const CODE = SQL.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');

describe('Migration Schreibschutz', () => {
  it('legt die drei Schutz-Trigger an', () => {
    expect(CODE).toMatch(/CREATE OR REPLACE TRIGGER aa_protect_profile_columns\s+BEFORE INSERT OR UPDATE ON public\.profiles/);
    expect(CODE).toMatch(/CREATE OR REPLACE TRIGGER aa_protect_course_columns\s+BEFORE INSERT OR UPDATE ON public\.courses/);
    expect(CODE).toMatch(/CREATE OR REPLACE TRIGGER aa_protect_booking_columns\s+BEFORE INSERT ON public\.bookings/);
  });

  it('greift nur bei normalen Nutzern, nicht bei Admin oder Serverrolle', () => {
    expect(CODE).toMatch(/->> 'role',[\s\S]*?= 'authenticated'\s+AND NOT private\.is_admin\(\)/);
  });

  it.each([
    'role', 'is_professional', 'package_tier', 'package_expires_at', 'credit_balance_cents',
    'pending_package_tier', 'stripe_customer_id', 'stripe_connect_account_id',
    'basic_lead_ranking_factor', 'package_started_at',
  ])('schützt profiles.%s bei UPDATE', (column) => {
    expect(CODE).toContain(`NEW.${column} := OLD.${column};`);
  });

  it('erlaubt beim Profil nur den Wechsel auf "Verifizierung beantragt"', () => {
    expect(CODE).toMatch(/NEW\.verification_status IS DISTINCT FROM 'pending' THEN\s+NEW\.verification_status := OLD\.verification_status/);
  });

  it('Prio-Grenzen entsprechen den Paketen der Webseite', () => {
    const limit = (tier) => PLANS.find((plan) => plan.id === tier).maxPrioCourses;
    expect(limit('basic')).toBe(0);
    expect(CODE).toContain(`WHEN 'pro' THEN ${limit('pro')}`);
    expect(CODE).toContain(`WHEN 'premium' THEN ${limit('premium')}`);
    expect(limit('enterprise')).toBe(Infinity);
    expect(CODE).toContain("WHEN 'enterprise' THEN NULL");
  });

  it('setzt selbst angelegte Buchungen nie auf bezahlt', () => {
    expect(CODE).toContain('NEW.is_paid := false;');
    expect(CODE).toContain("NEW.status := 'confirmed';");
    expect(CODE).toContain('NEW.payout_eligible_at := NULL;');
  });

  it('enthält keine DROP-Anweisung ausserhalb des Rückweg-Kommentars', () => {
    expect(CODE).not.toMatch(/\bDROP\b/i);
  });
});
