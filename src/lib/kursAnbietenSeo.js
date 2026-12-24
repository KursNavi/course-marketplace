/**
 * /kurs-anbieten: SEO-Inhalte der Landingpage «Eigene Kurse & Workshops in der
 * Schweiz anbieten». Eine Quelle für die Seite (KursAnbietenPage), das erste
 * HTML (scripts/prerender-static.mjs) und das FAQPage-JSON-LD — Google
 * verlangt, dass die strukturierten Fragen/Antworten exakt sichtbar sind.
 *
 * Bewusst ohne Browser-Abhängigkeit (läuft auch im Build-Skript).
 */
// Bewusst nicht aus kursInABox.js importiert: das Build-Skript läuft unter
// Node, und kursInABox.js zieht Browser-Module nach. Ein Test stellt sicher,
// dass Pfade und Gebühren mit kursInABox.js übereinstimmen.
export const KURS_ANBIETEN_PATHS = Object.freeze({
  offer: '/kurs-anbieten',
  merkblatt: '/merkblatt-kursleiter',
  wizard: '/kurs-erstellen',
});
export const KURS_ANBIETEN_FEES = Object.freeze({ tutorFeePct: 8, byosFeePct: 4, buyerServiceFeePct: 7 });
const KURS_IN_A_BOX_PATHS = KURS_ANBIETEN_PATHS;
const BOX_FEES = KURS_ANBIETEN_FEES;

const BASE_URL_FALLBACK = 'https://kursnavi.ch';

export const KURS_ANBIETEN_SEO = Object.freeze({
  path: KURS_IN_A_BOX_PATHS.offer,
  title: 'Eigene Kurse & Workshops in der Schweiz anbieten – ohne Website | KursNavi',
  description: 'Eigene Kurse & Workshops in der Schweiz anbieten – ohne Website: in 5 Minuten online, Bezahlung mit TWINT, CHF 0 Fixkosten. Ideal im Nebenerwerb & für Pensionierte.',
  robots: 'index, follow',
  // Hauptüberschrift (H1) ganz oben, über der 2-Karten-Weiche.
  heading: 'Eigene Kurse & Workshops in der Schweiz anbieten',
  chooser: 'Wie möchtest du Kurse anbieten? Wähle den Weg, der zu dir passt – du kannst später jederzeit wechseln.',
  // Überschrift (H2) des Landingpage-Teils unter der Weiche.
  sectionHeading: 'Kurs-in-a-Box: Dein Wissen als Live-Kurs weitergeben',
  intro: 'Mit Kurs-in-a-Box gibst du dein Wissen in kompakten Live-Kursen weiter – online oder vor Ort, ohne eigene Website, ohne Kassensystem und ohne Abo. KursNavi übernimmt Buchungsseite, Bezahlung mit TWINT und Karte sowie die Belege.',
});

/** «Für wen ist Kurs-in-a-Box gemacht?» */
export const KURS_ANBIETEN_AUDIENCES = Object.freeze([
  {
    key: 'praktiker',
    title: 'Berufspraktiker & Fachleute',
    text: 'Du kennst dich mit KI und ChatGPT, Excel, Fotografie oder Finanzen aus? Gib dein Praxiswissen im Nebenerwerb weiter – an einem Abend oder Samstagvormittag.',
  },
  {
    key: 'dozierende',
    title: 'Ehemalige Dozierende & Trainer',
    text: 'Unterrichte direkt und in deinem Tempo – ohne Vermittlungsdruck, ohne Schule im Rücken und ohne eigene Website.',
  },
  {
    key: 'pensionierte',
    title: 'Aktive Pensionierte',
    text: 'Gib deine Lebens- und Berufserfahrung weiter. Nach dem AHV-Rentenalter bleiben bis CHF 1\'400 pro Monat AHV-frei.',
  },
  {
    key: 'stellensuchende',
    title: 'Stellensuchende & Selbständige',
    text: 'Baue dir eine eigene Zielgruppe auf – und nutze Kurse beim RAV als Zwischenverdienst (vorher melden).',
  },
]);

/** «So einfach funktioniert's in 3 Schritten» */
export const KURS_ANBIETEN_STEPS = Object.freeze([
  {
    title: 'In 5 Minuten erstellen',
    text: 'Thema, Zielgruppe und Dauer eingeben – unsere KI schlägt Titel, Beschreibung, Lernziele und einen fairen Preis vor. Du passt alles an.',
  },
  {
    title: 'Risikofrei Teilnehmende sammeln',
    text: 'Teile deinen persönlichen Link, fertige Texte für LinkedIn und WhatsApp sowie einen QR-Flyer. Interessierte reservieren kostenlos.',
  },
  {
    title: 'Automatisch kassieren',
    text: 'Sobald genug Personen dabei sind, zahlen sie mit TWINT oder Karte. Spesenquittung und Teilnahmebestätigung entstehen automatisch.',
  },
]);

/**
 * Die 6 Fragen für FAQ-Bereich und FAQPage-JSON-LD. `link` wird nur auf der
 * Seite unter der Antwort gezeigt; der Antworttext selbst ist identisch.
 */
export const KURS_ANBIETEN_FAQS = Object.freeze([
  {
    q: 'Darf ich in der Schweiz als Privatperson eigene Kurse oder Workshops anbieten?',
    a: 'Ja. Für allgemeine Kurse und Workshops brauchst du in der Schweiz weder eine Firma noch eine Bewilligung. Du bist selbständig unterwegs und kümmerst dich selbst um Steuern und Sozialversicherungen. Für reglementierte Tätigkeiten (z. B. Gesundheitsbehandlungen) und geschützte Titel wie «Diplom» oder «eidg.» gelten eigene Regeln. Die wichtigsten Punkte stehen im Merkblatt für Kursleitende.',
    link: { href: KURS_IN_A_BOX_PATHS.merkblatt, view: 'merkblatt-kursleiter', label: 'Zum Merkblatt für Kursleitende' },
  },
  {
    q: 'Ab wann muss ich AHV oder Steuern auf meine Kurseinnahmen zahlen?',
    a: 'Steuern: Jeder Franken aus Kursen ist Einkommen und gehört in die Steuererklärung; Kosten wie Raummiete oder Material kannst du abziehen. AHV: Bleibt dein Gewinn aus dem Nebenerwerb unter CHF 2\'500 pro Jahr, musst du in der Regel keine Beiträge zahlen. Nach dem AHV-Rentenalter bleiben CHF 1\'400 pro Monat bzw. CHF 16\'800 pro Jahr beitragsfrei.',
  },
  {
    q: 'Brauche ich eine eigene Website oder ein eigenes Kassensystem?',
    a: 'Nein. Du erhältst eine fertige Buchungsseite mit eigenem Link. Bezahlt wird mit TWINT oder Karte, und Spesenquittung sowie Teilnahmebestätigung erstellt KursNavi automatisch als PDF.',
  },
  {
    q: 'Was passiert, wenn sich zu wenige Teilnehmende anmelden?',
    a: 'Dann findet der Kurs einfach nicht statt – ohne Kosten für dich und für die Interessierten. Dank «Erst reservieren, dann zahlen» wird erst bezahlt, wenn deine Mindestzahl erreicht ist. Spätestens 7 Tage vor Kursbeginn steht fest, ob der Kurs stattfindet.',
  },
  {
    q: 'Kann ich auch beim RAV als Zwischenverdienst eigene Workshops geben?',
    a: 'Ja. Melde jede Kurstätigkeit vorher deinem RAV bzw. deiner Arbeitslosenkasse. Kurseinnahmen gelten als Zwischenverdienst: Die Arbeitslosenkasse vergütet dir 70–80 % der Differenz zu deinem früheren Lohn, du hast also mehr Geld als ohne Kurse und verbrauchst weniger Taggelder.',
  },
  {
    q: 'Was kostet es, auf KursNavi einen Kurs anzubieten?',
    a: `CHF 0 Fixkosten – kein Abo, keine Grundgebühr. Gebühren fallen nur bei bezahlten Buchungen an: ${BOX_FEES.tutorFeePct} % Vermittlungsgebühr, wenn dich neue Teilnehmende über KursNavi finden. Über deinen eigenen Empfehlungslink zahlen deine Kontakte 0 % Servicegebühr, und für dich fällt nur eine Zahlungs- & Tool-Pauschale von ${BOX_FEES.byosFeePct} % an.`,
  },
]);

/** schema.org FAQPage mit exakt den sichtbaren Fragen und Antworten. */
export function buildKursAnbietenFaqJsonLd(faqs = KURS_ANBIETEN_FAQS) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map((faq) => ({
      '@type': 'Question',
      name: faq.q,
      acceptedAnswer: { '@type': 'Answer', text: faq.a },
    })),
  };
}

export function buildKursAnbietenCanonical(baseUrl = BASE_URL_FALLBACK) {
  return `${String(baseUrl).replace(/\/+$/, '')}${KURS_ANBIETEN_SEO.path}`;
}

const escapeHtml = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

/**
 * Sichtbarer Inhalt im ersten HTML (für Suchmaschinen ohne JavaScript).
 * React ersetzt ihn beim Start durch die interaktive Seite.
 */
export function buildKursAnbietenStaticHtml() {
  const list = (items, render) => items.map(render).join('');
  return [
    '<main class="px-4 py-10">',
    `<h1>${escapeHtml(KURS_ANBIETEN_SEO.heading)}</h1>`,
    `<p>${escapeHtml(KURS_ANBIETEN_SEO.chooser)}</p>`,
    '<p><a href="/kurs-erstellen">Unabhängige Kursleiter &amp; Praktiker: Ersten Kurs erstellen</a> · <a href="/teacher-hub">Schulen &amp; Ateliers mit eigener Website</a></p>',
    `<h2>${escapeHtml(KURS_ANBIETEN_SEO.sectionHeading)}</h2>`,
    `<p>${escapeHtml(KURS_ANBIETEN_SEO.intro)}</p>`,
    '<h3>Für wen ist Kurs-in-a-Box gemacht?</h3>',
    `<ul>${list(KURS_ANBIETEN_AUDIENCES, (a) => `<li><strong>${escapeHtml(a.title)}:</strong> ${escapeHtml(a.text)}</li>`)}</ul>`,
    '<h3>So einfach funktioniert&#39;s in 3 Schritten</h3>',
    `<ol>${list(KURS_ANBIETEN_STEPS, (s) => `<li><strong>${escapeHtml(s.title)}:</strong> ${escapeHtml(s.text)}</li>`)}</ol>`,
    '<h3>Häufige Fragen</h3>',
    list(KURS_ANBIETEN_FAQS, (f) => `<h4>${escapeHtml(f.q)}</h4><p>${escapeHtml(f.a)}</p>`),
    '<p><a href="/merkblatt-kursleiter">Merkblatt für Kursleitende</a> · <a href="/kurs-erstellen">Starte deinen ersten Live-Kurs in 5 Minuten – kostenlos &amp; ohne Abo</a></p>',
    '</main>',
  ].join('');
}
