/**
 * Kurs-in-a-Box: Der persönliche Empfehlungscode (byos_ref_code) ist nicht
 * öffentlich lesbar (Migration 20261223130000).
 *  - Spaltenrecht für anon/authenticated entzogen
 *  - nur get_my_box_course_ref_codes() liefert Codes — nur der eigenen Kurse
 *  - der Browser-Code fragt die Spalte nirgends direkt ab
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { BOX_COURSE_PUBLIC_COLUMNS } from '../src/lib/kursInABox';

const read = (p) => fs.readFileSync(path.resolve(process.cwd(), p), 'utf8');
const stripSqlComments = (sql) => sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');

const SQL = stripSqlComments(read('supabase/migrations/20261223130000_kurs_in_a_box_ref_code_private.sql'));

describe('Migration: Empfehlungscode privat', () => {
  it('entzieht anon und authenticated das Leserecht auf byos_ref_code', () => {
    expect(SQL).toMatch(/REVOKE SELECT \(byos_ref_code\) ON public\.box_courses FROM PUBLIC, anon, authenticated;/);
    // und vergibt es nirgends neu
    expect(SQL).not.toMatch(/GRANT SELECT[^;]*byos_ref_code/);
  });

  it('liefert Codes nur für die eigenen Kurse der angemeldeten Kursleitung', () => {
    const fn = SQL.match(/CREATE OR REPLACE FUNCTION public\.get_my_box_course_ref_codes\(\)[\s\S]*?\$\$;/)[0];
    expect(fn).toContain('SECURITY DEFINER');
    expect(fn).toContain("SET search_path = ''");
    expect(fn).toContain('c.tutor_id = private.my_tutor_id()');
    expect(fn).toContain('auth.uid() IS NOT NULL');
    expect(SQL).toMatch(/REVOKE ALL ON FUNCTION public\.get_my_box_course_ref_codes\(\) FROM PUBLIC, anon;/);
    expect(SQL).toMatch(/GRANT EXECUTE ON FUNCTION public\.get_my_box_course_ref_codes\(\) TO authenticated;/);
    expect(SQL).not.toMatch(/GRANT EXECUTE[^;]*get_my_box_course_ref_codes[^;]*anon/);
  });

  it('ändert keine Daten und keine anderen Tabellen', () => {
    expect(SQL).not.toMatch(/\b(UPDATE|DELETE FROM|TRUNCATE|DROP TABLE|ALTER TABLE)\b/i);
  });
});

describe('Browser-Code liest byos_ref_code nicht direkt', () => {
  it('öffentliche Spaltenliste enthält den Code nicht', () => {
    expect(BOX_COURSE_PUBLIC_COLUMNS).not.toContain('byos_ref_code');
    expect(BOX_COURSE_PUBLIC_COLUMNS).not.toContain('meeting_link_hidden');
  });

  it('kein .select(…byos_ref_code…) in src/', () => {
    const offenders = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(jsx?|mjs)$/.test(entry.name)) {
          const code = fs.readFileSync(full, 'utf8');
          // .select('…byos_ref_code…') oder eine Spaltenliste als Text (eine Zeile, mit Komma)
          const selectsIt = /\.select\(\s*['"`][^'"`\n]*\bbyos_ref_code\b/.test(code);
          const columnList = /['"`][^'"`\n]*,[^'"`\n]*\bbyos_ref_code\b[^'"`\n]*['"`]|['"`][^'"`\n]*\bbyos_ref_code\b[^'"`\n]*,[^'"`\n]*['"`]/.test(code);
          if (selectsIt || columnList) offenders.push(full);
        }
      }
    };
    walk(path.resolve(process.cwd(), 'src'));
    expect(offenders).toEqual([]);
  });
});
