/**
 * AGB mit Teil A (Verzeichnis- & Anfragekurse) und Teil B (Direktbuchung
 * «Kurs-in-a-Box»). Nur aktiv bei VITE_ENABLE_KURS_IN_A_BOX=true; sonst zeigt
 * /agb unverändert die bisherigen AGB aus legalText.js.
 *
 * Teil A übernimmt die bisherigen AGB 1:1 mit zwei gezielten Änderungen:
 *  - Ziff. 9.5: Die bisherigen Paket-Gebührensätze stehen jetzt direkt in den
 *    AGB, weil die Übersicht auf /teacher-hub sie nicht mehr zeigt.
 *  - Ziff. 11.1: Die Guthaben-Klausel (unbefristetes Plattform-Guthaben,
 *    keine Rücküberweisung) ist gestrichen. Rückerstattungen erfolgen auf das
 *    ursprüngliche Zahlungsmittel.
 */

export const AGB_KURS_IN_A_BOX_DATE = '18. Dezember 2026';

// ---------------------------------------------------------------------------
// «Kein Plattform-Guthaben» — einheitlich in allen Sprachen (nur mit Schalter)
// ---------------------------------------------------------------------------
// Die neuen AGB (Teil A Ziff. 11.1, Teil B Ziff. B7.1) sehen Rückerstattungen
// in Geld auf das ursprüngliche Zahlungsmittel vor. Damit nirgends mehr ein
// Widerspruch steht, ersetzt diese Liste die bisherigen Guthaben-Sätze auf
// «Widerruf & Stornierung», in den AGB (EN) und in der FAQ «So funktioniert's».
// Exakte Sätze statt Mustern: Ändert sich ein Ausgangstext, schlägt der Test
// (tests/kurs-in-a-box-no-credit.test.js) an, statt still nichts zu ersetzen.

export const NO_CREDIT_REPLACEMENTS = Object.freeze([
  // DE – Widerruf & Stornierung, Ziff. 1
  [
    'Bei Stornierung innerhalb dieser Fristen wird der bezahlte Betrag als Plattform-Guthaben auf dem KursNavi-Konto gutgeschrieben. Das Guthaben verfällt nicht und wird automatisch bei der nächsten Buchung verrechnet. Eine Barauszahlung oder Rücküberweisung des Guthabens ist nicht möglich.',
    'Bei Stornierung innerhalb dieser Fristen wird der bezahlte Betrag in Geld auf das ursprüngliche Zahlungsmittel (z. B. TWINT oder Karte) zurückerstattet. Es wird kein Plattform-Guthaben ausgestellt.',
  ],
  // DE – FAQ
  [
    'Der Betrag wird als Guthaben auf deinem KursNavi-Konto gutgeschrieben und automatisch bei der nächsten Buchung verrechnet.',
    'Der Betrag wird in Geld auf dein ursprüngliches Zahlungsmittel zurückerstattet – es wird kein Plattform-Guthaben ausgestellt.',
  ],
  // EN – AGB Ziff. 10.1
  [
    "If a booking is cancelled within the automatic deadline, the paid amount is credited to the Participant's KursNavi account as platform credit. The credit does not expire and is automatically applied to the next booking. Cash payout or bank transfer of the platform credit is excluded.",
    'If a booking is cancelled within the automatic deadline, the paid amount is refunded in money to the original payment method. No platform credit is issued.',
  ],
  // EN – Widerruf
  [
    'If cancelled within these periods, the amount paid is credited as platform credit to your KursNavi account. Credit does not expire and is automatically deducted from your next booking. Cash refunds or bank transfers of credit are not possible.',
    'If cancelled within these periods, the amount paid is refunded in money to your original payment method (e.g. TWINT or card). No platform credit is issued.',
  ],
  // EN – FAQ
  [
    'The amount is credited to your KursNavi account as platform credit, which is automatically applied to your next booking.',
    'The amount is refunded in money to your original payment method – no platform credit is issued.',
  ],
  // FR – Widerruf
  [
    "En cas d'annulation dans ces délais, le montant payé est crédité sous forme de crédit plateforme sur votre compte KursNavi. Le crédit n'expire pas et est automatiquement déduit de votre prochaine réservation. Les remboursements en espèces ou les virements bancaires du crédit ne sont pas possibles.",
    "En cas d'annulation dans ces délais, le montant payé est remboursé en argent sur le moyen de paiement d'origine (p. ex. TWINT ou carte). Aucun crédit plateforme n'est émis.",
  ],
  // FR – FAQ
  [
    'Le montant est crédité sur votre compte KursNavi et automatiquement déduit lors de votre prochaine réservation.',
    "Le montant est remboursé en argent sur votre moyen de paiement d'origine – aucun crédit plateforme n'est émis.",
  ],
  // IT – Widerruf
  [
    "In caso di annullamento entro questi termini, l'importo pagato viene accreditato come credito piattaforma sul conto KursNavi. Il credito non scade e viene detratto automaticamente dalla prossima prenotazione. Rimborsi in contanti o bonifici bancari del credito non sono possibili.",
    "In caso di annullamento entro questi termini, l'importo pagato viene rimborsato in denaro sul metodo di pagamento originale (ad es. TWINT o carta). Non viene emesso alcun credito piattaforma.",
  ],
  // IT – FAQ
  [
    "L'importo viene accreditato sul tuo conto KursNavi e detratto automaticamente dalla prossima prenotazione.",
    "L'importo viene rimborsato in denaro sul metodo di pagamento originale – non viene emesso alcun credito piattaforma.",
  ],
]);

/** Ersetzt alle bekannten Guthaben-Sätze in einem Text. */
export function removePlatformCredit(text) {
  let out = String(text ?? '');
  for (const [from, to] of NO_CREDIT_REPLACEMENTS) out = out.split(from).join(to);
  return out;
}

/** Ganze Rechtsseite (title/intro/sections) ohne Guthaben-Sätze. */
export function removePlatformCreditFromPage(page) {
  if (!page) return page;
  return {
    ...page,
    intro: page.intro ? removePlatformCredit(page.intro) : page.intro,
    sections: (page.sections || []).map((s) => ({ ...s, text: removePlatformCredit(s.text) })),
  };
}

/**
 * Rechtsseite passend zum Schalter: mit Kurs-in-a-Box die AGB (DE) in Teil A
 * und Teil B gegliedert und in jeder Sprache ohne Guthaben-Klausel.
 */
export function resolveLegalPage(pageKey, langData, { enabled, isGerman }) {
  const page = langData?.[pageKey];
  if (!enabled || !page) return page;
  if (pageKey === 'agb' && isGerman) return buildAgbWithKursInABox(page);
  if (pageKey === 'agb' || pageKey === 'widerruf') return removePlatformCreditFromPage(page);
  return page;
}

const CREDIT_CLAUSE_RE = /Bei Stornierung innerhalb der automatischen Frist wird der bezahlte Betrag als Plattform-Guthaben[^\n]*/;
const CREDIT_CLAUSE_REPLACEMENT = 'Bei Stornierung innerhalb der automatischen Frist wird der bezahlte Betrag auf das ursprüngliche Zahlungsmittel zurückerstattet. Ein Plattform-Guthaben wird nicht ausgestellt.';

const FEE_CLAUSE_RE = /Massgebend ist der Gebührensatz des vom Anbieter gewählten Anbieterpakets gemäss der jeweils aktuellen Übersicht auf www\.kursnavi\.ch\/teacher-hub bzw\. die individuell vereinbarten Konditionen\./;
const FEE_CLAUSE_REPLACEMENT = 'Für bestehende Direktbuchungskurse nach Teil A gelten die bisherigen Sätze des gewählten Anbieterpakets (Basic 15 %, Pro 12 %, Premium 10 %, Enterprise 8 %) bzw. die individuell vereinbarten Konditionen. Anbieter können für einzelne Kurse freiwillig das einheitliche Direktbuchungsmodell gemäss Teil B nutzen; für diese Kurse gilt ausschliesslich Teil B.';

export const AGB_PART_B_SECTIONS = Object.freeze([
  {
    heading: 'B1. Geltungsbereich',
    text: 'B1.1 Teil B gilt für Kurse, die über die Funktion «Kurs-in-a-Box» als Direktbuchung angeboten werden («Box-Kurse»), insbesondere von unabhängigen Kursleiterinnen und Kursleitern («Kursleitende»).\nB1.2 Ergänzend gilt Teil A. Bei Widersprüchen geht Teil B für Box-Kurse vor.',
  },
  {
    heading: 'B2. Direkte Stellvertretung und Vertragsverhältnis',
    text: 'B2.1 Der Kursvertrag entsteht direkt zwischen der teilnehmenden bzw. buchenden Person und den Kursleitenden. LifeSkills360 ist nicht Veranstalterin und nicht Vertragspartei des Kursvertrags.\nB2.2 LifeSkills360 handelt bei Reservation, Zahlung und Rückerstattung als direkte Stellvertreterin im Namen und auf Rechnung der Kursleitenden (Art. 32 ff. OR) und stellt die technische Abwicklung über den Zahlungsdienstleister Stripe bereit.\nB2.3 Kursleitende sind für Inhalt, Durchführung, Qualität, Sicherheit und die Einhaltung aller gesetzlichen Pflichten allein verantwortlich.',
  },
  {
    heading: 'B3. Freiheit der Kursleitenden',
    text: 'B3.1 Kursleitende bestimmen Preis, Datum, Uhrzeit, Dauer, Ort bzw. Online-Durchführung, Inhalt, Mindest- und Höchstzahl der Teilnehmenden selbst.\nB3.2 Kursleitende handeln selbständig und unterliegen keinen Weisungen von LifeSkills360. Zwischen LifeSkills360 und den Kursleitenden besteht kein Arbeitsverhältnis.\nB3.3 Vorschläge des KI-Assistenten (z. B. Titel, Beschreibung, Lernziele, Preis) sind unverbindlich. Kursleitende prüfen und verantworten alle veröffentlichten Angaben selbst.',
  },
  {
    heading: 'B4. Erst reservieren, dann zahlen',
    text: 'B4.1 Interessierte reservieren einen Platz zunächst kostenlos und unverbindlich. Der Kurs zeigt den Status «Sammelt Teilnehmende».\nB4.2 Ist die Mindestzahl erreicht und bestätigen die Kursleitenden die Durchführung, erhalten die reservierenden Personen einen befristeten Zahlungslink. Zahlungen werden frühestens 30 Tage vor Kursbeginn angefordert. Mit erfolgreicher Zahlung ist die Buchung verbindlich.\nB4.3 Wird der Zahlungslink nicht fristgerecht genutzt, verfällt die Reservation; der Platz kann an Personen auf der Warteliste vergeben werden.\nB4.4 Kursleitende entscheiden spätestens 7 Tage vor Kursbeginn, ob der Kurs stattfindet. Wird die Mindestzahl bis dahin nicht erreicht oder sagen die Kursleitenden ab, findet der Kurs nicht statt; bereits geleistete Zahlungen werden gemäss Ziff. B7 vollständig zurückerstattet.',
  },
  {
    heading: 'B5. Preise und Gebühren',
    text: 'B5.1 Buchung über den KursNavi-Marktplatz: Teilnehmende zahlen den Kurspreis zuzüglich 7 % Servicegebühr. Angezeigt wird immer der Endpreis inklusive Servicegebühr, auf ganze Franken gerundet. Kursleitende zahlen eine Vermittlungsgebühr von 8 % des Kurspreises.\nB5.2 Buchung über den persönlichen Link der Kursleitenden: Teilnehmende zahlen 0 % Servicegebühr, also nur den Kurspreis. Kursleitende zahlen eine Zahlungs- & Tool-Pauschale von 4 % des Kurspreises.\nB5.3 Massgebend ist der Weg, über den die Buchung erfolgt (Marktplatz oder persönlicher Link mit Referenzcode).\nB5.4 Die Gebühren der Kursleitenden werden vor der Auszahlung abgezogen und decken auch die Kosten des Zahlungsdienstleisters. Es fallen keine Fixkosten und keine Abonnementsgebühren an.\nB5.5 Kursleitende sind für eine allfällige Mehrwertsteuer auf ihren Kurspreis selbst verantwortlich.',
  },
  {
    heading: 'B6. Auszahlung',
    text: 'B6.1 Die Auszahlung des Kurspreises abzüglich der Gebühr gemäss Ziff. B5 erfolgt über Stripe Connect 2 Tage nach Kursbeginn.\nB6.2 Ziff. 9.3 Teil A (Zurückhaltung bei Streitfällen, Rückerstattungen oder Missbrauchsverdacht) gilt sinngemäss.',
  },
  {
    heading: 'B7. Stornierung und Rückerstattung',
    text: 'B7.1 Rückerstattungen erfolgen immer in Geld auf das ursprüngliche Zahlungsmittel. Ein Plattform-Guthaben wird nicht ausgestellt.\nB7.2 Findet der Kurs nicht statt (Mindestzahl nicht erreicht, Absage durch die Kursleitenden), wird der bezahlte Betrag inklusive Servicegebühr vollständig zurückerstattet.\nB7.3 Teilnehmende können eine bezahlte Buchung bis 14 Tage vor Kursbeginn kostenlos stornieren und erhalten den bezahlten Betrag vollständig zurück. Danach besteht kein Anspruch auf Rückerstattung; Kursleitende können freiwillig Kulanz gewähren oder eine Ersatzperson zulassen.\nB7.4 Eine Reservation ohne Zahlung kann jederzeit kostenlos aufgehoben werden.',
  },
  {
    heading: 'B8. Teilnahmebestätigung, keine geschützten Titel',
    text: 'B8.1 Nach dem Kurs können Teilnehmende eine «Teilnahmebestätigung» erhalten. Sie bestätigt die Teilnahme, nicht eine geprüfte Qualifikation.\nB8.2 Box-Kurse führen nicht zu staatlich anerkannten Abschlüssen. Bezeichnungen wie «eidg. Diplom», «eidg. Fachausweis», «Diplom», «Zertifikat», «CAS», «DAS», «MAS» oder ECTS-Punkte dürfen weder im Kurs noch in der Bestätigung verwendet werden.',
  },
  {
    heading: 'B9. Eigenverantwortung der Kursleitenden',
    text: 'B9.1 Kursleitende bestätigen bei der Erstellung ihres Profils, dass sie selbst für Steuern, AHV und weitere Sozialversicherungen sowie für Meldungen an das RAV bzw. die Arbeitslosenkasse verantwortlich sind.\nB9.2 Das «Merkblatt für Kursleitende» auf KursNavi dient nur der Orientierung und ist keine Steuer- oder Rechtsberatung.\nB9.3 Kursleitende sind für allfällige Bewilligungen, Versicherungen (z. B. Haftpflicht) und die Sicherheit am Kursort verantwortlich.\nB9.4 LifeSkills360 kann Angaben der Kursleitenden (z. B. LinkedIn-Profil, Lebenslauf) prüfen und Profile oder Kurse ablehnen oder entfernen.',
  },
  {
    heading: 'B10. Bewertungen',
    text: 'B10.1 Bewerten können nur Personen, die einen Box-Kurs bezahlt haben. Angezeigt werden Sterne, Kommentar und Vorname.\nB10.2 LifeSkills360 kann Bewertungen mit rechtswidrigem oder offensichtlich sachfremdem Inhalt entfernen.',
  },
  {
    heading: 'B11. Datenschutz bei Box-Kursen',
    text: 'B11.1 Für die Durchführung erhalten Kursleitende Name, E-Mail-Adresse und – sofern angegeben – Telefonnummer und Firmenname der Teilnehmenden.\nB11.2 Zugangsdaten zu Online-Kursen (z. B. Meeting-Links) werden nur Personen mit bezahlter Buchung mitgeteilt.\nB11.3 Im Übrigen gilt die Datenschutzerklärung von KursNavi.',
  },
]);

function adaptPartASection(section) {
  if (section.heading.startsWith('9.')) {
    return { ...section, text: section.text.replace(FEE_CLAUSE_RE, FEE_CLAUSE_REPLACEMENT) };
  }
  if (section.heading.startsWith('11.')) {
    return { ...section, text: section.text.replace(CREDIT_CLAUSE_RE, CREDIT_CLAUSE_REPLACEMENT) };
  }
  return section;
}

/**
 * Baut die gegliederten AGB (Teil A + Teil B) aus den bisherigen deutschen AGB.
 * Abschnitte mit `part` werden auf der Seite als Teil-Überschrift dargestellt.
 */
export function buildAgbWithKursInABox(baseAgb) {
  if (!baseAgb?.sections) return baseAgb;
  return {
    ...baseAgb,
    updated_at: `Stand: ${AGB_KURS_IN_A_BOX_DATE}`,
    intro: `Allgemeine Geschäftsbedingungen (AGB) der LifeSkills360 GmbH für die Plattform KursNavi (www.kursnavi.ch) – Stand: ${AGB_KURS_IN_A_BOX_DATE}. Teil A gilt für Verzeichnis- und Anfragekurse sowie bestehende Direktbuchungskurse, Teil B zusätzlich für Direktbuchungen über «Kurs-in-a-Box».`,
    sections: [
      { part: 'A', heading: 'Teil A – Verzeichnis- & Anfragekurse', text: 'Gilt für alle Nutzerinnen und Nutzer sowie für Anbieter mit Kurseinträgen im Verzeichnis, Anfragekursen und bestehenden Direktbuchungskursen.' },
      ...baseAgb.sections.map(adaptPartASection),
      { part: 'B', heading: 'Teil B – Direktbuchung «Kurs-in-a-Box»', text: 'Zusätzliche Bedingungen für direkt buchbare Live-Kurse, die über «Kurs-in-a-Box» erstellt werden.' },
      ...AGB_PART_B_SECTIONS,
    ],
  };
}
