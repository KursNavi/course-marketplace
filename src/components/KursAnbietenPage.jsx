import React, { useEffect } from 'react';
import { ArrowRight, Building2, CheckCircle, Link2, Sparkles, Users } from 'lucide-react';
import { BASE_URL } from '../lib/siteConfig';
import { BOX_FEES, KURS_IN_A_BOX_PATHS, startKursInABox } from '../lib/kursInABox';

const navigate = (path, view) => {
  window.scrollTo(0, 0);
  window.history.pushState({ view }, '', path);
};

const tutorBullets = [
  'CHF 0 Fixkosten – kein Abo, keine Grundgebühr',
  'In 5 Minuten online und buchbar – auch mit TWINT',
  'Erst zahlen die Teilnehmenden, wenn genug Personen dabei sind',
  'Du bestimmst Thema, Preis, Datum und Gruppengrösse',
];

const schoolBullets = [
  'Eintrag im Kursverzeichnis mit Profil und Kursseiten',
  'Anfragen von Interessierten direkt per E-Mail',
  'Jahrespakete CHF 0 / 290 / 690 für mehr Sichtbarkeit',
];

const KursAnbietenPage = ({ user }) => {
  useEffect(() => {
    document.title = 'Kurs anbieten auf KursNavi | Kursleitende & Schulen';
    let metaDesc = document.querySelector('meta[name="description"]');
    if (!metaDesc) {
      metaDesc = document.createElement('meta');
      metaDesc.name = 'description';
      document.head.appendChild(metaDesc);
    }
    metaDesc.content = 'Als Kursleiterin oder Kursleiter in 5 Minuten einen buchbaren Live-Kurs erstellen – oder als Schule mit eigener Website ins Kursverzeichnis.';
    let linkCanonical = document.querySelector('link[rel="canonical"]');
    if (!linkCanonical) {
      linkCanonical = document.createElement('link');
      linkCanonical.rel = 'canonical';
      document.head.appendChild(linkCanonical);
    }
    linkCanonical.href = `${BASE_URL}${KURS_IN_A_BOX_PATHS.offer}`;
  }, []);

  return (
    <div className="bg-[#f7f3ee] text-gray-900">
      <section className="px-4 pb-10 pt-14 md:pt-20">
        <div className="mx-auto max-w-3xl text-center">
          <p className="text-sm font-semibold uppercase tracking-[0.24em] text-primary">Kurs anbieten</p>
          <h1 className="mt-4 text-4xl font-bold leading-tight text-dark md:text-5xl">Wie möchtest du Kurse anbieten?</h1>
          <p className="mx-auto mt-4 max-w-xl text-lg leading-relaxed text-gray-600">
            Wähle den Weg, der zu dir passt. Du kannst später jederzeit wechseln.
          </p>
        </div>
      </section>

      <section className="px-4 pb-20">
        <div className="mx-auto grid max-w-5xl gap-6 lg:grid-cols-2">
          {/* Karte A: Kurs-in-a-Box */}
          <div data-testid="offer-card-box" className="flex flex-col rounded-[2rem] border-2 border-orange-200 bg-white p-7 shadow-[0_22px_70px_rgba(34,34,34,0.07)] md:p-9">
            <div className="flex items-center justify-between gap-3">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-orange-100 px-3 py-1 text-sm font-semibold text-orange-800">
                <Sparkles className="h-4 w-4" /> Kurs-in-a-Box
              </span>
              <div className="rounded-2xl bg-orange-50 p-3"><Users className="h-7 w-7 text-primary" /></div>
            </div>
            <h2 className="mt-5 text-2xl font-bold text-dark md:text-3xl">Unabhängige Kursleiter &amp; Praktiker</h2>
            <p className="mt-3 text-gray-600">
              Für Ex-Dozierende, Freelancer, Pensionierte und alle, die ihr Wissen live weitergeben möchten – ganz ohne eigene Website.
            </p>
            <ul className="mt-6 space-y-3">
              {tutorBullets.map((item) => (
                <li key={item} className="flex items-start gap-3">
                  <CheckCircle className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
                  <span className="font-medium text-gray-800">{item}</span>
                </li>
              ))}
            </ul>

            <div className="mt-6 rounded-2xl border border-gray-100 bg-gray-50 p-5 text-sm leading-relaxed text-gray-700">
              <p className="font-bold text-dark">Transparente Gebühren – nur wenn gebucht wird:</p>
              <p className="mt-2">
                <strong>{BOX_FEES.tutorFeePct}&nbsp;% Vermittlungsgebühr</strong> bei neuen Teilnehmenden, die dich über KursNavi finden.
              </p>
              <p className="mt-2 flex items-start gap-2">
                <Link2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                <span>
                  Über deinen <strong>eigenen persönlichen Link</strong> zahlen deine Kontakte <strong>0&nbsp;% Servicegebühr</strong> – für dich nur {BOX_FEES.byosFeePct}&nbsp;% Zahlungs- &amp; Tool-Pauschale.
                </span>
              </p>
            </div>

            <div className="mt-auto pt-7">
              <button
                type="button"
                data-testid="offer-card-box-cta"
                onClick={() => startKursInABox(user)}
                className="inline-flex w-full items-center justify-center rounded-full bg-primary px-6 py-4 text-lg font-bold text-white transition hover:bg-orange-600"
              >
                Ersten Kurs erstellen
                <ArrowRight className="ml-2 h-5 w-5" />
              </button>
              <p className="mt-3 text-center text-xs text-gray-500">
                Steuern &amp; AHV einfach erklärt:{' '}
                <a
                  href={KURS_IN_A_BOX_PATHS.merkblatt}
                  onClick={(e) => { e.preventDefault(); navigate(KURS_IN_A_BOX_PATHS.merkblatt, 'merkblatt-kursleiter'); }}
                  className="font-semibold text-primary hover:underline"
                >
                  Merkblatt für Kursleitende
                </a>
              </p>
            </div>
          </div>

          {/* Karte B: Schulen & Ateliers */}
          <div data-testid="offer-card-school" className="flex flex-col rounded-[2rem] border border-gray-200 bg-white p-7 shadow-sm md:p-9">
            <div className="flex items-center justify-between gap-3">
              <span className="inline-flex rounded-full bg-sky-100 px-3 py-1 text-sm font-semibold text-sky-800">Verzeichnis &amp; Anfragen</span>
              <div className="rounded-2xl bg-sky-50 p-3"><Building2 className="h-7 w-7 text-sky-700" /></div>
            </div>
            <h2 className="mt-5 text-2xl font-bold text-dark md:text-3xl">Schulen &amp; Ateliers mit eigener Website</h2>
            <p className="mt-3 text-gray-600">
              Für Kursanbieter mit eigenem Angebot und eigener Buchung: Werde gefunden und erhalte Anfragen.
            </p>
            <ul className="mt-6 space-y-3">
              {schoolBullets.map((item) => (
                <li key={item} className="flex items-start gap-3">
                  <CheckCircle className="mt-0.5 h-5 w-5 shrink-0 text-sky-600" />
                  <span className="font-medium text-gray-800">{item}</span>
                </li>
              ))}
            </ul>
            <div className="mt-auto pt-7">
              <a
                href="/teacher-hub"
                data-testid="offer-card-school-cta"
                onClick={(e) => { e.preventDefault(); navigate('/teacher-hub', 'teacher-hub'); }}
                className="inline-flex w-full items-center justify-center rounded-full border-2 border-sky-700 px-6 py-4 text-lg font-bold text-sky-800 transition hover:bg-sky-50"
              >
                Zu Verzeichnis &amp; Paketen
                <ArrowRight className="ml-2 h-5 w-5" />
              </a>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};

export default KursAnbietenPage;
