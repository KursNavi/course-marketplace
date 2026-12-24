import React, { useEffect } from 'react';
import { AlertTriangle, Briefcase, Building, Calculator, Landmark, Printer, UserCheck, Wallet } from 'lucide-react';
import { BASE_URL } from '../lib/siteConfig';
import { KURS_IN_A_BOX_PATHS } from '../lib/kursInABox';

/**
 * 1-Seiten-Merkblatt für unabhängige Kursleitende (Kurs-in-a-Box).
 * Einfache Sprache, keine Steuer- oder Rechtsberatung.
 * Beträge: Stand 2026 (AHV-Geringfügigkeitsgrenze CHF 2'500, Rentner-Freibetrag
 * CHF 1'400/Monat bzw. CHF 16'800/Jahr, MWST-Pflicht ab CHF 100'000 Umsatz).
 */
const rules = [
  {
    icon: Briefcase,
    title: 'Kurse als Nebenerwerb',
    points: [
      'Verdienst du mit Kursen weniger als CHF 2\'500 Gewinn pro Jahr, musst du darauf in der Regel keine AHV-Beiträge zahlen (ausser du möchtest es ausdrücklich).',
      'Gewinn heisst: Einnahmen minus deine Kosten (z. B. Raummiete, Material, Fahrten).',
      'Liegt der Gewinn höher, meldest du dich bei der AHV-Ausgleichskasse deines Kantons als selbständig erwerbend an.',
    ],
  },
  {
    icon: UserCheck,
    title: 'Pensioniert (ab 65)',
    points: [
      'Nach Erreichen des AHV-Rentenalters bleiben CHF 1\'400 pro Monat bzw. CHF 16\'800 pro Jahr AHV-frei.',
      'Nur auf den Betrag darüber fallen AHV-Beiträge an.',
      'Deine AHV-Rente wird durch Kurseinnahmen nicht gekürzt.',
    ],
  },
  {
    icon: AlertTriangle,
    title: 'Arbeitslos (RAV)',
    points: [
      'Melde jede Kurstätigkeit VORHER deinem RAV bzw. deiner Arbeitslosenkasse.',
      'Einnahmen aus Kursen gelten als Zwischenverdienst und werden mit dem Taggeld verrechnet.',
      'Wer nicht meldet, riskiert Rückforderungen und Kürzungen.',
    ],
    benefits: {
      title: 'Deine 3 Vorteile beim Zwischenverdienst',
      items: [
        {
          label: 'Mehr Geld am Monatsende',
          text: 'Dein Kursverdienst wird nur teilweise angerechnet: Die Arbeitslosenkasse vergütet dir 70–80 % der Differenz zu deinem früheren Lohn. Mit Kursen hast du am Ende des Monats mehr Geld als ohne.',
        },
        {
          label: 'Gesparte Taggelder',
          text: 'Mit Zwischenverdienst verbrauchst du weniger Taggelder und sammelst sogar neue Beitragszeit. Dein Anspruch hält dadurch länger.',
        },
        {
          label: 'Pluspunkt im Lebenslauf',
          text: 'Eigene Workshops zeigen Arbeitgebern Eigeninitiative, Fachkompetenz und aktive Praxis – statt einer Lücke im Lebenslauf.',
        },
      ],
      note: 'Wie viel genau angerechnet wird, berechnet deine Arbeitslosenkasse.',
    },
  },
  {
    icon: Calculator,
    title: 'Steuern',
    points: [
      'Jeder Franken aus Kursen ist Einkommen und gehört in die Steuererklärung – auch kleine Beträge.',
      'Kosten für deine Kurse kannst du abziehen. Bewahre Quittungen auf.',
      'Mehrwertsteuer wird erst ab CHF 100\'000 Umsatz pro Jahr zum Thema.',
    ],
  },
];

/** Praxis-Tipps unter den Grundregeln (unabhängige Orientierung, keine Partnerschaften). */
const tips = [
  {
    icon: Building,
    title: 'Kursraum finden (für Präsenzkurse)',
    testId: 'merkblatt-tip-raum',
    points: [
      'Viele Räume lassen sich stundenweise mieten: Coworking-Spaces, Gemeindesäle und Quartiertreffs, lokale Studios (z. B. Yoga- oder Tanzstudios) oder Buchungsportale wie Spacebase.',
      'Frag bei der Gemeinde oder im Quartierverein nach – Säle für Kurse sind dort oft günstig zu haben.',
      'Rechne die Raummiete in deinen Kurspreis ein; sie ist als Kosten abziehbar (siehe «Steuern»).',
      'Tipp: Online-Live-Kurse (z. B. mit Zoom oder Teams) kannst du ganz ohne Raummiete starten.',
    ],
  },
  {
    icon: Wallet,
    title: 'Abrechnen ohne eigene Firma (Payroll-Agenturen)',
    testId: 'merkblatt-tip-payroll',
    points: [
      'Wer nicht selbst als selbständig erwerbend abrechnen möchte, kann in der Schweiz über eine spezialisierte Payroll-Agentur abrechnen, z. B. PayrollPlus oder Smart Genossenschaft Schweiz.',
      'Die Agentur stellt dich für deine Kurse an und übernimmt AHV, Unfallversicherung und Lohnausweis – gegen eine kleine prozentuale Gebühr.',
      'Vergleiche Gebühren und Bedingungen selbst. Die Nennung ist eine unabhängige Orientierung: Es besteht keine Partnerschaft mit KursNavi, und sie ersetzt keine Steuer- oder Rechtsberatung.',
    ],
  },
];

const MerkblattKursleiterPage = () => {
  useEffect(() => {
    document.title = 'Merkblatt für Kursleitende: AHV, Steuern, RAV | KursNavi';
    let metaDesc = document.querySelector('meta[name="description"]');
    if (!metaDesc) {
      metaDesc = document.createElement('meta');
      metaDesc.name = 'description';
      document.head.appendChild(metaDesc);
    }
    metaDesc.content = 'Die Schweizer Grundregeln für unabhängige Kursleitende in einfacher Sprache: AHV im Nebenerwerb, Pensionierte, RAV und Steuern.';
    let linkCanonical = document.querySelector('link[rel="canonical"]');
    if (!linkCanonical) {
      linkCanonical = document.createElement('link');
      linkCanonical.rel = 'canonical';
      document.head.appendChild(linkCanonical);
    }
    linkCanonical.href = `${BASE_URL}${KURS_IN_A_BOX_PATHS.merkblatt}`;
  }, []);

  return (
    <div className="min-h-screen bg-[#FAF5F0] px-4 py-10 print:bg-white print:py-0">
      <article className="mx-auto max-w-3xl rounded-2xl border border-gray-100 bg-white p-6 shadow-xl md:p-10 print:border-0 print:shadow-none">
        <header className="border-b border-gray-100 pb-6">
          <p className="text-sm font-semibold uppercase tracking-[0.2em] text-primary">Merkblatt · Stand Dezember 2026</p>
          <h1 className="mt-2 text-3xl font-bold text-dark">Kurse geben in der Schweiz – das Wichtigste auf einer Seite</h1>
          <p className="mt-3 text-gray-600">
            Als Kursleiterin oder Kursleiter auf KursNavi bist du selbständig unterwegs. Du kümmerst dich selbst um Steuern und Sozialversicherungen. Diese Seite zeigt dir die Grundregeln.
          </p>
        </header>

        <div className="mt-6 grid gap-5 md:grid-cols-2">
          {rules.map(({ icon: Icon, title, points, benefits }) => (
            <section key={title} className="rounded-xl border border-gray-100 bg-gray-50 p-5 print:break-inside-avoid">
              <h2 className="flex items-center gap-2 text-lg font-bold text-dark">
                <Icon className="h-5 w-5 text-primary" /> {title}
              </h2>
              <ul className="mt-3 space-y-2 text-sm leading-relaxed text-gray-700">
                {points.map((point) => (
                  <li key={point} className="flex gap-2"><span className="text-primary">•</span><span>{point}</span></li>
                ))}
              </ul>
              {benefits && (
                <div className="mt-4 rounded-lg border border-emerald-100 bg-emerald-50 p-4" data-testid="merkblatt-rav-benefits">
                  <h3 className="text-sm font-bold text-emerald-900">{benefits.title}</h3>
                  <ol className="mt-2 space-y-2 text-sm leading-relaxed text-gray-700">
                    {benefits.items.map((item, index) => (
                      <li key={item.label} className="flex gap-2">
                        <span className="font-bold text-emerald-700">{index + 1})</span>
                        <span><strong className="text-dark">{item.label}:</strong> {item.text}</span>
                      </li>
                    ))}
                  </ol>
                  <p className="mt-2 text-xs text-gray-600">{benefits.note}</p>
                </div>
              )}
            </section>
          ))}
        </div>

        <h2 className="mt-8 text-xl font-bold text-dark">Praxis-Tipps</h2>
        <div className="mt-4 grid gap-5 md:grid-cols-2">
          {tips.map(({ icon: Icon, title, points, testId }) => (
            <section key={title} data-testid={testId} className="rounded-xl border border-orange-100 bg-orange-50/40 p-5 print:break-inside-avoid">
              <h3 className="flex items-center gap-2 text-lg font-bold text-dark">
                <Icon className="h-5 w-5 text-primary" /> {title}
              </h3>
              <ul className="mt-3 space-y-2 text-sm leading-relaxed text-gray-700">
                {points.map((point) => (
                  <li key={point} className="flex gap-2"><span className="text-primary">•</span><span>{point}</span></li>
                ))}
              </ul>
            </section>
          ))}
        </div>

        <section className="mt-6 rounded-xl border border-gray-100 p-5">
          <h2 className="flex items-center gap-2 text-lg font-bold text-dark">
            <Landmark className="h-5 w-5 text-primary" /> Wo bekomme ich verbindliche Auskunft?
          </h2>
          <ul className="mt-3 space-y-1 text-sm text-gray-700">
            <li>• AHV: Ausgleichskasse deines Kantons (Übersicht auf www.ahv-iv.ch)</li>
            <li>• Arbeitslosigkeit: dein RAV bzw. deine Arbeitslosenkasse (www.arbeit.swiss)</li>
            <li>• Steuern: Steueramt deiner Wohngemeinde bzw. deines Kantons</li>
          </ul>
        </section>

        <p data-testid="merkblatt-disclaimer" className="mt-6 rounded-xl border-l-4 border-orange-300 bg-orange-50 p-4 text-sm font-medium text-gray-800">
          Wichtig: Dieses Merkblatt ist eine vereinfachte Orientierung und <strong>keine Steuer- oder Rechtsberatung</strong>. Massgebend sind die Auskünfte der zuständigen Stellen. Beträge können sich jährlich ändern.
        </p>

        <div className="mt-6 flex justify-end print:hidden">
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 rounded-full border border-gray-300 px-5 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50"
          >
            <Printer className="h-4 w-4" /> Drucken / als PDF speichern
          </button>
        </div>
      </article>
    </div>
  );
};

export default MerkblattKursleiterPage;
