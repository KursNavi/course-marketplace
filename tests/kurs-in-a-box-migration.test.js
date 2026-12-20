/**
 * Kurs-in-a-Box: statische Absicherung der Migration 20261218120000.
 *  - Nur neue Objekte: keine Änderungen an bestehenden Tabellen.
 *  - RLS auf allen vier neuen Tabellen.
 *  - meeting_link_hidden ist nicht öffentlich lesbar.
 *  - Gebühren/Referenzcode/Stripe-Felder sind vor Nutzern geschützt.
 *  - Spalten-Defaults stimmen mit dem Gebühren-Rechner überein.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { BOX_FEES, BOX_DEFAULTS, BOX_TOPIC_VALUES } from '../src/lib/kursInABox';
import { BOX_TOPIC_VALUES as SERVER_TOPICS } from '../api/_lib/box-course-assist.js';

const SQL = fs.readFileSync(
  path.resolve(process.cwd(), 'supabase/migrations/20261218120000_kurs_in_a_box_foundation.sql'),
  'utf8',
);
const CODE = SQL.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');

describe('Migration Kurs-in-a-Box', () => {
  it('fasst bestehende Tabellen nicht an', () => {
    for (const table of ['courses', 'profiles', 'leads', 'bookings', 'course_events']) {
      expect(CODE).not.toMatch(new RegExp(`(ALTER|DROP|UPDATE|DELETE FROM|TRUNCATE)\\s+(TABLE\\s+)?(public\\.)?${table}\\b`, 'i'));
      expect(CODE).not.toMatch(new RegExp(`\\bON\\s+public\\.${table}\\b`));
    }
    expect(CODE).not.toMatch(/\bDROP\s+TABLE\b/i);
  });

  it.each(['tutor_profiles', 'box_courses', 'box_bookings', 'box_reviews'])('aktiviert RLS auf %s', (table) => {
    expect(CODE).toContain(`CREATE TABLE public.${table} (`);
    expect(CODE).toContain(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;`);
    expect(CODE).toContain(`REVOKE ALL ON public.${table} FROM PUBLIC, anon, authenticated;`);
  });

  it('gibt meeting_link_hidden nicht zum Lesen frei', () => {
    const selectGrant = CODE.match(/GRANT SELECT \(([\s\S]*?)\) ON public\.box_courses TO anon, authenticated;/);
    expect(selectGrant).toBeTruthy();
    expect(selectGrant[1]).not.toContain('meeting_link_hidden');
    expect(selectGrant[1]).toContain('display_price_chf');
  });

  it('lässt Nutzer Gebühren, Referenzcode und Status-Bestätigung nicht selbst setzen', () => {
    for (const column of ['buyer_service_fee_pct', 'tutor_fee_pct', 'byos_fee_pct', 'byos_ref_code', 'tutor_id']) {
      expect(CODE).toContain(`NEW.${column} := OLD.${column};`);
    }
    const insertGrant = CODE.match(/GRANT INSERT \(([\s\S]*?)\) ON public\.box_courses TO authenticated;/)[1];
    expect(insertGrant).not.toMatch(/fee_pct|byos_ref_code|display_price_chf/);
    for (const column of ['stripe_connect_account_id', 'stripe_onboarding_complete', 'verification_status', 'payout_mode']) {
      expect(CODE).toContain(`NEW.${column} := OLD.${column};`);
    }
  });

  it('erlaubt Buchungen und Bewertungen nur dem Server zu schreiben', () => {
    expect(CODE).toMatch(/GRANT SELECT ON public\.box_bookings TO authenticated;/);
    expect(CODE).not.toMatch(/GRANT (INSERT|UPDATE|ALL)[^;]*ON public\.box_bookings/);
    expect(CODE).not.toMatch(/GRANT INSERT[^;]*ON public\.box_reviews/);
  });

  it('stimmt mit den Gebühren und Standardwerten der Webseite überein', () => {
    expect(CODE).toMatch(new RegExp(`buyer_service_fee_pct numeric\\(5, 2\\) NOT NULL DEFAULT ${BOX_FEES.buyerServiceFeePct}\\.0`));
    expect(CODE).toMatch(new RegExp(`tutor_fee_pct numeric\\(5, 2\\) NOT NULL DEFAULT ${BOX_FEES.tutorFeePct}\\.0`));
    expect(CODE).toMatch(new RegExp(`byos_fee_pct numeric\\(5, 2\\) NOT NULL DEFAULT ${BOX_FEES.byosFeePct}\\.0`));
    expect(CODE).toMatch(new RegExp(`min_participants integer NOT NULL DEFAULT ${BOX_DEFAULTS.minParticipants}`));
    expect(CODE).toMatch(new RegExp(`max_participants integer NOT NULL DEFAULT ${BOX_DEFAULTS.maxParticipants}`));
    expect(CODE).toMatch(/round\(tutor_price_chf \* \(1 \+ buyer_service_fee_pct \/ 100\)\)/);
    expect(CODE).toMatch(/confirm_deadline <= start_at - interval '7 days'/);
  });

  it('kennt dieselben Themenbereiche wie Wizard und KI', () => {
    const check = CODE.match(/topic_area text NOT NULL DEFAULT 'sonstiges' CHECK \(topic_area IN \(([\s\S]*?)\)\)/)[1];
    const sqlTopics = [...check.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(sqlTopics).toEqual([...BOX_TOPIC_VALUES]);
    expect([...SERVER_TOPICS]).toEqual([...BOX_TOPIC_VALUES]);
  });
});
