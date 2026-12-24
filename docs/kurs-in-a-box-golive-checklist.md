# Kurs-in-a-Box – Go-live-Checkliste (Production)

Reihenfolge strikt einhalten. Solange Schritt 3 nicht erledigt ist, bleibt auf
kursnavi.ch alles unsichtbar: Ohne Schalter antworten alle Kurs-in-a-Box-Seiten
und -Endpunkte wie unbekannte Seiten (404), Sitemap, Suche, Startseite und
Navigation sehen exakt aus wie bisher.

Rückweg jederzeit: `ENABLE_KURS_IN_A_BOX` und `VITE_ENABLE_KURS_IN_A_BOX` in
Vercel (Production) wieder entfernen und neu deployen.

---

## 1) SQL-Migrationen auf der **Produktions**-Datenbank

Supabase-Dashboard des **Produktions**-Projekts → SQL Editor. Jede Datei
vollständig einfügen und einzeln ausführen, genau in dieser Reihenfolge.
Alle fünf sind rein ergänzend (neue Tabellen, Spalten, Funktionen); bestehende
Tabellen wie `courses`, `bookings`, `profiles` werden nicht verändert.

| # | Sprint | Datei |
|---|--------|-------|
| 1 | Sprint 1 – Fundament | `supabase/migrations/20261218120000_kurs_in_a_box_foundation.sql` |
| 2 | Sprint 2 – Foto der Kursleitung | `supabase/migrations/20261223120000_kurs_in_a_box_tutor_photo.sql` |
| 3 | Sprint 2 – Empfehlungscode privat | `supabase/migrations/20261223130000_kurs_in_a_box_ref_code_private.sql` |
| 4 | Sprint 3A – Reservieren & Zahlung | `supabase/migrations/20261223150000_kurs_in_a_box_payments.sql` |
| 5 | Sprint 3B – Automatik, PDF-Belege, Bewertungen, Adresse Pflicht | `supabase/migrations/20261224120000_kurs_in_a_box_lifecycle.sql` |

Sprint 4 (Suche, `/live-praxiskurse`, Startseite, Sitemap, JSON-LD) braucht
**keine** eigene Migration.

Nach jeder Datei kurz prüfen:

- [ ] Ausführung ohne Fehlermeldung («Success. No rows returned» ist richtig).
- [ ] Nach Datei 1: Tabellen `tutor_profiles`, `box_courses`, `box_bookings`, `box_reviews` sind im Table Editor sichtbar.
- [ ] Nach Datei 5: Funktion `box_reserve_booking` existiert (Database → Functions).

Bricht eine Datei mit Fehler ab: **nicht** mit der nächsten weitermachen.
Fehlermeldung sichern. Rückweg je Datei liegt unter
`supabase/rollback/<gleicher Name>_down.sql` (in umgekehrter Reihenfolge
ausführen).

---

## 2) Stripe Live-Mode: Webhook, TWINT, Secret

Stripe-Dashboard, oben rechts auf **Live-Modus** (nicht Testmodus).

1. Entwickler → Webhooks → **Endpoint hinzufügen**
   - URL: `https://kursnavi.ch/api/box/stripe-webhook`
   - Ereignisse von: **Ihr Konto**
   - Genau diese 5 Ereignisse auswählen:
     - [ ] `checkout.session.completed`
     - [ ] `checkout.session.async_payment_succeeded`
     - [ ] `checkout.session.async_payment_failed`
     - [ ] `charge.dispute.created`
     - [ ] `charge.dispute.closed`
   - Dies ist ein **eigener** Endpoint. Den bestehenden Verzeichnis-Webhook
     (`/api/webhook`) nicht anfassen.
2. Beim neuen Endpoint **Signatur-Secret anzeigen** (`whsec_…`) und kopieren.
3. Einstellungen → Zahlungsmethoden: **TWINT** ist im Live-Modus «Aktiviert»
   (nicht nur «Beantragt»). Karte ist ebenfalls aktiv.
4. Optional (Auszahlungs-Onboarding der Kursleitenden): zweiter Endpoint mit
   derselben URL, «Ereignisse von: **Verbundene Konten**», Ereignis
   `account.updated`; dessen Secret als `STRIPE_BOX_CONNECT_WEBHOOK_SECRET`.
5. Vercel → Projekt `course-marketplace` → Settings → Environment Variables:
   - [ ] `STRIPE_BOX_WEBHOOK_SECRET` = `whsec_…` aus Punkt 2, nur **Production** angehakt
   - [ ] (optional) `STRIPE_BOX_CONNECT_WEBHOOK_SECRET`, nur **Production**
   - [ ] Gegenprüfen: `STRIPE_SECRET_KEY` für Production ist ein Live-Schlüssel (`sk_live_…`), `CRON_SECRET` ist für Production gesetzt.

---

## 3) Schalter in Production einschalten + Redeploy

Vercel → Settings → Environment Variables, jeweils nur **Production**:

- [ ] `ENABLE_KURS_IN_A_BOX` = `true`
- [ ] `VITE_ENABLE_KURS_IN_A_BOX` = `true`

Genau `true`, kleingeschrieben, ohne Leerzeichen. Dann Deployments → letztes
Production-Deployment → **Redeploy** (ohne Build-Cache). Ohne Redeploy wirkt
`VITE_…` nicht, weil der Wert beim Bauen in die Seite eingebaut wird.

Nach dem Deploy (Status «Ready») kurz prüfen:

- [ ] `https://kursnavi.ch/kurs-anbieten` zeigt die Anbieter-Weiche (keine 404-Seite).
- [ ] Hauptmenü zeigt «Live-Praxiskurse» als 2. Punkt.
- [ ] `https://kursnavi.ch/live-praxiskurse` lädt (ohne Kurse: «Gerade sind keine Live-Praxiskurse ausgeschrieben»).
- [ ] `https://kursnavi.ch/sitemap.xml` enthält am Ende `/kurs-anbieten` und `/live-praxiskurse`; Anzahl der übrigen URLs unverändert.
- [ ] Stripe → Webhook-Endpoint → «Testereignis senden» (`checkout.session.completed`) → Antwort **200** (`ignored` ist richtig, weil kein echter Kurs dahinter steht).

---

## 4) Echter CHF-5-Testlauf auf kursnavi.ch

Mit echtem Geld, im Live-Modus. Rechne mit einigen Rappen Stripe-Gebühren,
die bei der Rückerstattung nicht zurückkommen.

1. **Testkurs anlegen** (eigenes Kursleitungs-Konto, `/kurs-erstellen`)
   - [ ] Profil mit Adresse ausfüllen. (Die Freigabe im Admin-Bereich ist fürs Veröffentlichen nicht nötig, sie schaltet nur das Abzeichen «Geprüfter Praktiker» frei.)
   - [ ] Titel z. B. «TEST – bitte nicht buchen», Preis **CHF 5**, Mindestzahl **1**, Maximum 2.
   - [ ] Startdatum **8–30 Tage** in der Zukunft (dann wird der Kurs bei der ersten Reservation sofort bestätigt und der Bezahllink kommt sofort).
   - [ ] Veröffentlichen → Kurs erscheint unter `/live-praxiskurse`, auf der Startseite und mit Abzeichen in der Suche (nach bis zu 1 Minute).
2. **Reservieren** – in einem privaten Browserfenster mit einer zweiten E-Mail-Adresse
   - [ ] `/k/<slug>` öffnen, Formular absenden.
   - [ ] Reservierungs-Mail kommt an, oranger Knopf sieht in Gmail/Outlook sauber aus.
3. **Echt mit TWINT zahlen**
   - [ ] Bezahllink aus der Mail öffnen → Stripe Checkout zeigt **TWINT** und Karte, Betrag CHF 5.
   - [ ] Mit TWINT bezahlen. Zahlungsbestätigung kommt per Mail.
   - [ ] Stripe → Webhook-Endpoint: Ereignisse mit Status **200**.
4. **PDF-Belege prüfen**
   - [ ] **Spesenquittung** (Anhang der Zahlungsbestätigung): Name und Adresse der Kursleitung, getrennte KursNavi-Servicegebühr, Hinweis «nicht MWST-pflichtig», Betrag CHF 5.
   - [ ] **Teilnahmebestätigung**: entsteht erst **nach Kursende** (Nachfass-Mail des Tagesjobs um 08:00). Mit dem Testkurs aus Schritt 5 ist das nicht prüfbar. Wer sie live sehen will: einen zweiten Testkurs bis nach dem Kursende laufen lassen, die Nachfass-Mail und das PDF unter `/k/bestaetigung/…` prüfen und die Zahlung danach in Stripe manuell erstatten.
5. **Absage & Rückerstattung**
   - [ ] Im Dashboard den Testkurs **absagen**.
   - [ ] Absage-Mail kommt an, Stripe zeigt die Rückerstattung über CHF 5 (TWINT: Gutschrift kann 1–3 Tage dauern).
   - [ ] Kurs verschwindet aus `/live-praxiskurse`, Startseite, Suche und Sitemap.
6. **Aufräumen**
   - [ ] Testkurs bleibt «Abgesagt» (nicht löschen, damit Belege und Buchung nachvollziehbar bleiben) oder im Admin-Bereich entfernen.
   - [ ] Test-Reservation/Teilnehmer-E-Mail nicht weiter verwenden.

Läuft ein Schritt schief: Schalter (Schritt 3) wieder ausschalten, redeployen,
Fehler melden. Bereits bezahlte Beträge können jederzeit im Stripe-Dashboard
erstattet werden.

---

## Nachtrag (nach dem Live-Gang): Praxis-Verbesserungen

Bearbeiten/Löschen im Dashboard, Kursbild, Kursreihen (Anzahl Termine),
dynamische Preis-Richtwerte, Profil vorausfüllen, LinkedIn/Lebenslauf
freiwillig, RAV-Vorteile im Merkblatt.

**Reihenfolge zwingend: zuerst SQL, dann Merge.** Der neue Code liest die
Spalten `session_count` und `schedule_note`. Fehlen sie, laden Kursseiten,
Kurslisten und der Tagesjob nicht.

| # | Inhalt | Datei |
|---|--------|-------|
| 6 | Anzahl Termine + Rhythmus, Schutz nach 1. Reservation, Löschen buchungsfreier Kurse | `supabase/migrations/20261227120000_kurs_in_a_box_sessions_delete.sql` |

1. [ ] Test-Datenbank (Supabase-Testprojekt): Datei 6 im SQL Editor ausführen → Preview prüfen.
2. [ ] Produktions-Datenbank: Datei 6 im SQL Editor ausführen («Success. No rows returned»).
3. [ ] Erst danach den PR auf `main` mergen.

Rein ergänzend: bestehende Kurse erhalten `session_count = 1` (wie bisher ein
Termin); die Verzeichnis-Tabellen (`courses`, `bookings`, `profiles` …)
bleiben unberührt. Rückweg:
`supabase/rollback/20261227120000_kurs_in_a_box_sessions_delete_down.sql`
(nur zusammen mit dem Code-Stand davor).
