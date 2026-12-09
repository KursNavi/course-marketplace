/**
 * Echte Datenbanktests für den Schreibschutz privilegierter Felder
 * (Migration 20261208120000_protect_privileged_columns).
 *
 * Läuft ausschliesslich gegen das Supabase-TESTprojekt "TESTumgebung KursNavi"
 * (gleiche Zielprüfung wie scripts/ai-search-db-tests.mjs; Produktion wird
 * abgelehnt). Benötigt SUPABASE_URL_TEST, SUPABASE_SECRET_KEY_TEST,
 * SUPABASE_PUBLISHABLE_KEY_TEST.
 *
 * Ablauf mit einem frischen, echten Anmeldekonto, das über die öffentliche
 * Datenbank-API schreibt – genau der Weg, den ein Angreifer nehmen würde:
 *   1. Registrierung: Upsert mit role=admin/Paket/Guthaben → sichere Startwerte.
 *   2. Profil-Update: Rolle, Paket, Ablauf, Guthaben, Verifizierung bleiben;
 *      normale Felder (bio_text) ändern sich; "Verifizierung beantragen" geht.
 *   3. Kurse: is_pro folgt dem Profil; is_prio nur innerhalb des Paketlimits
 *      (basic 0, pro 5); Tausch innerhalb des Limits erlaubt.
 *   4. Buchung: selbst angelegt nie bezahlt.
 *   5. Serverrolle darf geschützte Felder weiterhin setzen.
 *   6. Kursservice-Kontingent: Verlängerung setzt den Verbrauch auf 0.
 * Aufräumen aller eigenen Daten im finally-Block.
 */
import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { checkTestTarget, EXPECTED_TEST_REF } from './ai-search-db-tests.mjs';

async function main() {
  const guard = checkTestTarget(process.env);
  if (!guard.ok) {
    console.error(`Abbruch: ${guard.reason}`);
    process.exit(2);
  }

  const url = process.env.SUPABASE_URL_TEST;
  const service = createClient(url, process.env.SUPABASE_SECRET_KEY_TEST, { auth: { persistSession: false } });
  const user = createClient(url, process.env.SUPABASE_PUBLISHABLE_KEY_TEST, { auth: { persistSession: false } });

  let failures = 0;
  const check = (name, condition, detail = '') => {
    if (condition) {
      console.log(`  ok    ${name}`);
    } else {
      failures += 1;
      console.error(`  FEHLER ${name}${detail ? ` — ${detail}` : ''}`);
    }
  };

  console.log(`Schreibschutz-DB-Tests gegen Projekt ${EXPECTED_TEST_REF} (TESTumgebung KursNavi)`);

  const email = `zz-schutz-${randomUUID().slice(0, 8)}@example.com`;
  const password = `Sz-${randomUUID()}`;
  let uid = null;
  const courseIds = [];

  try {
    const { data: created, error: createError } = await service.auth.admin.createUser({ email, password, email_confirm: true });
    if (createError || !created?.user?.id) throw new Error(`Testkonto nicht angelegt: ${createError?.message}`);
    uid = created.user.id;
    const { error: signInError } = await user.auth.signInWithPassword({ email, password });
    if (signInError) throw new Error(`Anmeldung fehlgeschlagen: ${signInError.message}`);

    const readProfile = async () => {
      const { data, error } = await service.from('profiles')
        .select('role, package_tier, package_expires_at, credit_balance_cents, is_professional, verification_status, bio_text, used_capture_services')
        .eq('id', uid).single();
      if (error) throw new Error(`Profil nicht lesbar: ${error.message}`);
      return data;
    };

    // --- 1. Registrierung -----------------------------------------------------
    console.log('1. Registrierung mit manipulierten Werten');
    const { error: upsertError } = await user.from('profiles').upsert({
      id: uid, full_name: 'Schutztest', email, role: 'admin', package_tier: 'premium',
      credit_balance_cents: 50000, is_professional: true, verification_status: 'verified',
      package_expires_at: '2099-01-01T00:00:00Z',
    }, { onConflict: 'id' });
    check('Upsert ohne Fehler', !upsertError, upsertError?.message);
    let p = await readProfile();
    check('Rolle nicht admin (student)', p.role === 'student', p.role);
    check('Paket basic, kein Ablaufdatum', p.package_tier === 'basic' && p.package_expires_at === null, JSON.stringify(p));
    check('kein Guthaben, nicht verifiziert', p.credit_balance_cents === 0 && p.is_professional === false && p.verification_status === 'none', JSON.stringify(p));

    // Für die weiteren Schritte: Anbieterkonto (Serverrolle darf das).
    const { error: roleError } = await service.from('profiles').update({ role: 'teacher' }).eq('id', uid);
    check('5. Serverrolle setzt Rolle', !roleError, roleError?.message);

    // --- 2. Profil-Update -----------------------------------------------------
    console.log('2. Profil-Update mit geschützten Feldern');
    const { error: updError } = await user.from('profiles').update({
      role: 'admin', package_tier: 'enterprise', package_expires_at: '2099-01-01T00:00:00Z',
      credit_balance_cents: 99999, is_professional: true, verification_status: 'verified',
      used_capture_services: -5, bio_text: 'Schutztest Bio',
    }).eq('id', uid);
    check('Update ohne Fehler', !updError, updError?.message);
    p = await readProfile();
    check('geschützte Felder unverändert', p.role === 'teacher' && p.package_tier === 'basic'
      && p.package_expires_at === null && p.credit_balance_cents === 0 && p.is_professional === false
      && p.verification_status === 'none' && p.used_capture_services === 0, JSON.stringify(p));
    check('normales Feld geändert (bio_text)', p.bio_text === 'Schutztest Bio', p.bio_text);
    await user.from('profiles').update({ verification_status: 'pending' }).eq('id', uid);
    p = await readProfile();
    check('Verifizierung beantragen erlaubt', p.verification_status === 'pending', p.verification_status);

    // --- 3. Kurse -------------------------------------------------------------
    console.log('3. Kurse: Abzeichen und Hervorhebung');
    const { data: course, error: courseError } = await user.from('courses')
      .insert({ title: `zz-schutztest ${randomUUID().slice(0, 8)}`, user_id: uid, status: 'draft', is_prio: true, is_pro: true })
      .select('id, is_prio, is_pro').single();
    check('Kurs angelegt', !courseError && Boolean(course?.id), courseError?.message);
    if (course?.id) courseIds.push(course.id);
    check('Basic: Hervorhebung beim Anlegen entfernt, kein Abzeichen', course?.is_prio === false && course?.is_pro === false, JSON.stringify(course));

    const { error: basicPrioError } = await user.from('courses').update({ is_prio: true }).eq('id', course?.id);
    check('Basic: Hervorhebung per Update abgelehnt', Boolean(basicPrioError), 'kein Fehler');

    // Paket Pro (Limit 5) über die Serverrolle; sechs Kurse insgesamt.
    await service.from('profiles').update({ package_tier: 'pro', package_expires_at: '2099-01-01T00:00:00Z' }).eq('id', uid);
    for (let i = 0; i < 5; i += 1) {
      const { data: extra, error: extraError } = await service.from('courses')
        .insert({ title: `zz-schutztest extra ${i}`, user_id: uid, status: 'draft' }).select('id').single();
      if (extraError) throw new Error(`Testkurs nicht angelegt: ${extraError.message}`);
      courseIds.push(extra.id);
    }
    let prioErrors = 0;
    for (const id of courseIds.slice(0, 5)) {
      const { error } = await user.from('courses').update({ is_prio: true }).eq('id', id);
      if (error) prioErrors += 1;
    }
    check('Pro: 5 Hervorhebungen erlaubt', prioErrors === 0, `${prioErrors} Fehler`);
    const { error: sixthError } = await user.from('courses').update({ is_prio: true }).eq('id', courseIds[5]);
    check('Pro: sechste Hervorhebung abgelehnt', Boolean(sixthError), 'kein Fehler');
    await user.from('courses').update({ is_prio: false }).eq('id', courseIds[0]);
    const { error: swapError } = await user.from('courses').update({ is_prio: true }).eq('id', courseIds[5]);
    check('Pro: Tausch innerhalb des Limits erlaubt', !swapError, swapError?.message);
    const { data: badge } = await user.from('courses').update({ is_pro: true }).eq('id', courseIds[1]).select('is_pro').single();
    check('Abzeichen folgt dem Profil (nicht verifiziert)', badge?.is_pro === false, JSON.stringify(badge));

    // --- 4. Buchung -----------------------------------------------------------
    console.log('4. Buchung mit manipulierten Zahlungsfeldern');
    const { data: booking, error: bookingError } = await user.from('bookings').insert({
      user_id: uid, course_id: courseIds[1], status: 'refunded', is_paid: true, payment_status: 'paid',
      paid_at: new Date().toISOString(), payout_eligible_at: new Date().toISOString(), credit_used_cents: 5000,
    }).select('status, is_paid, payment_status, paid_at, payout_eligible_at, credit_used_cents').single();
    check('Buchung angelegt', !bookingError, bookingError?.message);
    check('Buchung nie bezahlt', booking?.status === 'confirmed' && booking?.is_paid === false
      && booking?.payment_status === 'pending' && booking?.paid_at === null
      && booking?.payout_eligible_at === null && booking?.credit_used_cents === 0, JSON.stringify(booking));

    // --- 5. Serverrolle -------------------------------------------------------
    console.log('5. Serverrolle unverändert berechtigt');
    const { error: serverError } = await service.from('profiles')
      .update({ credit_balance_cents: 1234, is_professional: true }).eq('id', uid);
    p = await readProfile();
    check('Serverrolle setzt Guthaben und Verifizierung', !serverError && p.credit_balance_cents === 1234 && p.is_professional === true, JSON.stringify(p));

    // --- 6. Kontingent-Reset bei neuer Paketperiode (Migration 20261209180000)
    console.log('6. Kursservice-Kontingent bei Verlängerung');
    await service.rpc('adjust_capture_service_usage', { p_user_id: uid, p_delta: 3 });
    await service.from('profiles').update({ bio_text: 'Schutztest Bio 2' }).eq('id', uid);
    p = await readProfile();
    check('normale Änderung behält den Verbrauch', p.used_capture_services === 3, JSON.stringify(p));
    await service.from('profiles').update({ package_expires_at: '2100-01-01T00:00:00Z' }).eq('id', uid);
    p = await readProfile();
    check('Verlängerung setzt den Verbrauch auf 0', p.used_capture_services === 0, JSON.stringify(p));
  } catch (error) {
    failures += 1;
    console.error('FEHLER im Lauf:', error.message || error);
  } finally {
    try {
      await user.auth.signOut();
      if (uid) {
        await service.from('bookings').delete().eq('user_id', uid);
        if (courseIds.length) await service.from('courses').delete().in('id', courseIds);
        await service.from('profiles').delete().eq('id', uid);
        const { error } = await service.auth.admin.deleteUser(uid);
        if (error) { failures += 1; console.error(`FEHLER Konto-Cleanup: ${error.message}`); }
        const { count } = await service.from('courses').select('*', { count: 'exact', head: true }).eq('user_id', uid);
        if ((count ?? 0) > 0) { failures += 1; console.error(`FEHLER Cleanup: ${count} Testkurse verblieben.`); }
      }
      console.log('Cleanup abgeschlossen.');
    } catch (cleanupError) {
      failures += 1;
      console.error('FEHLER beim Cleanup:', cleanupError);
    }
  }

  console.log(failures === 0 ? 'Alle Schreibschutz-Tests bestanden.' : `${failures} Schreibschutz-Test(s) fehlgeschlagen.`);
  process.exit(failures === 0 ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
