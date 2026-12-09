/**
 * Migration 20261209120000 (Kursservice) definiert private.protect_profile_columns
 * neu. Dieser Test stellt sicher, dass dabei KEINE Schutzregel aus
 * 20261208120000 verloren geht und der neue Zähler geschützt ist.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const read = (name) => fs.readFileSync(path.resolve(process.cwd(), 'supabase/migrations', name), 'utf8')
  .split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');

const BEFORE = read('20261208120000_protect_privileged_columns.sql');
const AFTER = read('20261209120000_capture_service_requests.sql');

const protectFunction = (sql) => {
  const start = sql.indexOf('CREATE OR REPLACE FUNCTION private.protect_profile_columns()');
  const end = sql.indexOf('$$;', sql.indexOf('AS $$', start) + 5);
  return sql.slice(start, end);
};

const assignments = (fn) => new Set(fn.match(/NEW\.\w+ := [^;]+;/g));

describe('Migration Kursservice', () => {
  it('übernimmt jede Schutzregel der bisherigen Sperre', () => {
    const before = assignments(protectFunction(BEFORE));
    const after = assignments(protectFunction(AFTER));
    expect(before.size).toBeGreaterThan(30);
    for (const rule of before) expect(after.has(rule), rule).toBe(true);
  });

  it('schützt den Kursservice-Zähler', () => {
    const fn = protectFunction(AFTER);
    expect(fn).toContain('NEW.used_capture_services := OLD.used_capture_services;');
    expect(fn).toContain('NEW.used_capture_services := 0;');
  });

  it('Aufträge schreibt nur die Serverrolle; Kontingentfunktionen nur für service_role', () => {
    expect(AFTER).toContain('REVOKE ALL ON public.capture_service_requests FROM anon, authenticated;');
    expect(AFTER).not.toMatch(/CREATE POLICY[^;]+FOR (INSERT|UPDATE|DELETE|ALL)/);
    expect(AFTER).toMatch(/GRANT EXECUTE ON FUNCTION public\.reserve_capture_service_units\(uuid, integer, integer\)\s+TO service_role;/);
    expect(AFTER).toMatch(/GRANT EXECUTE ON FUNCTION public\.adjust_capture_service_usage\(uuid, integer\)\s+TO service_role;/);
  });

  it('enthält keine DROP-Anweisung', () => {
    expect(AFTER).not.toMatch(/\bDROP\b/i);
  });
});
