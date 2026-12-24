import React, { useEffect } from 'react';
import {
  ArrowRight, Briefcase, Building2, CheckCircle, ChevronDown, CreditCard, GraduationCap, Link2, Search, Share2, ShieldCheck, Sparkles, Sunrise, Users,
} from 'lucide-react';
import { BASE_URL } from '../lib/siteConfig';
import { BOX_FEES, KURS_IN_A_BOX_PATHS, calculateBoxPricing, formatChf, startKursInABox } from '../lib/kursInABox';
import {
  KURS_ANBIETEN_AUDIENCES,
  KURS_ANBIETEN_FAQS,
  KURS_ANBIETEN_SEO,
  KURS_ANBIETEN_STEPS,
  buildKursAnbietenCanonical,
  buildKursAnbietenFaqJsonLd,
} from '../lib/kursAnbietenSeo';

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

const AUDIENCE_ICONS = {
  praktiker: Briefcase,
  dozierende: GraduationCap,
  pensionierte: Sunrise,
  stellensuchende: Search,
};
const STEP_ICONS = [Sparkles, Share2, CreditCard];

/** Beispiel für die Konditionen: Kurspreis CHF 200. */
const EXAMPLE_PRICE = 200;

function ensureHeadElement(selector, create) {
  let el = document.querySelector(selector);
  if (!el) {
    el = create();
    document.head.appendChild(el);
  }
  return el;
}

const KursAnbietenPage = ({ user }) => {
  useEffect(() => {
    document.title = KURS_ANBIETEN_SEO.title;
    ensureHeadElement('meta[name="description"]', () => Object.assign(document.createElement('meta'), { name: 'description' }))
      .content = KURS_ANBIETEN_SEO.description;
    ensureHeadElement('link[rel="canonical"]', () => Object.assign(document.createElement('link'), { rel: 'canonical' }))
      .href = buildKursAnbietenCanonical(BASE_URL);
    // Vorher besuchte Seiten können noindex gesetzt haben.
    ensureHeadElement('meta[name="robots"]', () => Object.assign(document.createElement('meta'), { name: 'robots' }))
      .content = KURS_ANBIETEN_SEO.robots;

    // FAQPage genau einmal: die Kopie aus dem ersten HTML (Prerender) ersetzen.
    document.querySelectorAll('script[type="application/ld+json"][data-prerender-jsonld]').forEach((el) => el.remove());
    const faqScript = document.createElement('script');
    faqScript.type = 'application/ld+json';
    faqScript.setAttribute('data-schema', 'kurs-anbieten-faq');
    faqScript.textContent = JSON.stringify(buildKursAnbietenFaqJsonLd());
    document.head.appendChild(faqScript);
    return () => faqScript.remove();
  }, []);

  const example = calculateBoxPricing(EXAMPLE_PRICE);

  return (
    <div className="bg-[#f7f3ee] text-gray-900">
      <section className="px-4 pb-10 pt-14 md:pt-20">
        <div className="mx-auto max-w-3xl text-center">
          <p className="text-sm font-semibold uppercase tracking-[0.24em] text-primary">Kurs anbieten</p>
          <h1 className="mt-4 text-4xl font-bold leading-tight text-dark md:text-5xl">{KURS_ANBIETEN_SEO.heading}</h1>
          <p className="mx-auto mt-4 max-w-xl text-lg leading-relaxed text-gray-600" data-testid="offer-chooser">
            {KURS_ANBIETEN_SEO.chooser}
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

          {/* Karte B: Etablierte Anbieter & Schulen */}
          <div data-testid="offer-card-school" className="flex flex-col rounded-[2rem] border border-gray-200 bg-white p-7 shadow-sm md:p-9">
            <div className="flex items-center justify-between gap-3">
              <span className="inline-flex rounded-full bg-sky-100 px-3 py-1 text-sm font-semibold text-sky-800">Verzeichnis &amp; Anfragen</span>
              <div className="rounded-2xl bg-sky-50 p-3"><Building2 className="h-7 w-7 text-sky-700" /></div>
            </div>
            <h2 className="mt-5 text-2xl font-bold text-dark md:text-3xl">Etablierte Anbieter &amp; Schulen</h2>
            <p className="mt-3 text-gray-600">
              Für Schulen &amp; Kursanbieter mit eigener Website und eigener Buchung: Werde gefunden und erhalte Anfragen.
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

      {/* ── SEO-Landingpage: Eigene Kurse & Workshops in der Schweiz anbieten ── */}
      <section className="border-t border-orange-100 bg-white px-4 py-16" data-testid="offer-seo" aria-labelledby="offer-seo-title">
        <div className="mx-auto max-w-5xl">
          <div className="mx-auto max-w-3xl text-center">
            <p className="text-sm font-semibold uppercase tracking-[0.24em] text-primary">Kurs-in-a-Box</p>
            <h2 id="offer-seo-title" className="mt-3 text-3xl font-bold leading-tight text-dark md:text-4xl">{KURS_ANBIETEN_SEO.sectionHeading}</h2>
            <p className="mt-4 text-lg leading-relaxed text-gray-600">{KURS_ANBIETEN_SEO.intro}</p>
          </div>

          {/* a) Zielgruppen */}
          <h3 className="mt-14 text-2xl font-bold text-dark">Für wen ist Kurs-in-a-Box gemacht?</h3>
          <div className="mt-6 grid gap-4 sm:grid-cols-2" data-testid="offer-audiences">
            {KURS_ANBIETEN_AUDIENCES.map(({ key, title, text }) => {
              const Icon = AUDIENCE_ICONS[key] || Users;
              return (
                <div key={key} className="rounded-2xl border border-gray-100 bg-[#faf7f3] p-6">
                  <div className="flex items-center gap-3">
                    <span className="rounded-xl bg-orange-100 p-2.5"><Icon className="h-5 w-5 text-primary" aria-hidden="true" /></span>
                    <h4 className="text-lg font-bold text-dark">{title}</h4>
                  </div>
                  <p className="mt-3 leading-relaxed text-gray-700">{text}</p>
                </div>
              );
            })}
          </div>

          {/* b) 3 Schritte */}
          <h3 className="mt-16 text-2xl font-bold text-dark">So einfach funktioniert&apos;s in 3 Schritten</h3>
          <ol className="mt-6 grid gap-4 md:grid-cols-3" data-testid="offer-steps">
            {KURS_ANBIETEN_STEPS.map(({ title, text }, index) => {
              const Icon = STEP_ICONS[index];
              return (
                <li key={title} className="relative rounded-2xl border border-orange-100 bg-white p-6 shadow-sm">
                  <span className="absolute -top-3 left-6 rounded-full bg-primary px-3 py-0.5 text-sm font-bold text-white">{index + 1}</span>
                  <Icon className="mt-2 h-7 w-7 text-primary" aria-hidden="true" />
                  <h4 className="mt-3 text-lg font-bold text-dark">{title}</h4>
                  <p className="mt-2 text-sm leading-relaxed text-gray-700">{text}</p>
                </li>
              );
            })}
          </ol>

          {/* c) Konditionen */}
          <h3 className="mt-16 text-2xl font-bold text-dark">Transparente Schweizer Konditionen – CHF 0 Fixkosten</h3>
          <p className="mt-2 text-gray-600">Kein Abo, keine Grundgebühr. Gebühren fallen nur an, wenn wirklich jemand bezahlt.</p>
          <div className="mt-6 grid gap-4 md:grid-cols-2" data-testid="offer-conditions">
            <div className="rounded-2xl border border-gray-200 bg-white p-6">
              <p className="text-sm font-semibold uppercase tracking-wide text-gray-500">Über den KursNavi-Marktplatz</p>
              <p className="mt-2 text-3xl font-bold text-dark">{BOX_FEES.tutorFeePct}&nbsp;%</p>
              <p className="font-semibold text-gray-800">Vermittlungsgebühr</p>
              <p className="mt-3 text-sm leading-relaxed text-gray-600">
                Für neue Teilnehmende, die dich über KursNavi finden. Beispiel bei einem Kurspreis von {formatChf(EXAMPLE_PRICE)}: Teilnehmende zahlen {formatChf(example.marketplace.buyerPays)} (inkl. {BOX_FEES.buyerServiceFeePct}&nbsp;% Servicegebühr), du erhältst {formatChf(example.marketplace.tutorReceives)}.
              </p>
            </div>
            <div className="rounded-2xl border-2 border-orange-200 bg-orange-50 p-6">
              <p className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-orange-800"><Link2 className="h-4 w-4" /> Über deinen eigenen Empfehlungslink</p>
              <p className="mt-2 text-3xl font-bold text-dark">0&nbsp;%</p>
              <p className="font-semibold text-gray-800">Servicegebühr für deine Kontakte</p>
              <p className="mt-3 text-sm leading-relaxed text-gray-700">
                Für dich nur {BOX_FEES.byosFeePct}&nbsp;% Zahlungs- &amp; Tool-Pauschale. Beispiel bei {formatChf(EXAMPLE_PRICE)}: Deine Kontakte zahlen {formatChf(example.ownLink.buyerPays)}, du erhältst {formatChf(example.ownLink.tutorReceives)}.
              </p>
            </div>
          </div>
          <p className="mt-4 flex items-start gap-3 rounded-2xl bg-emerald-50 p-5 text-emerald-900">
            <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <span><strong>CHF 0 Risiko dank «Erst reservieren, dann zahlen»:</strong> Interessierte reservieren kostenlos. Bezahlt wird erst, wenn deine Mindestzahl erreicht ist – sonst entstehen weder dir noch den Teilnehmenden Kosten.</span>
          </p>

          {/* d) FAQ */}
          <h3 className="mt-16 text-2xl font-bold text-dark">Häufige Fragen zum Kurse-Anbieten in der Schweiz</h3>
          <div className="mt-6 divide-y divide-gray-100 rounded-2xl border border-gray-100 bg-white" data-testid="offer-faq">
            {KURS_ANBIETEN_FAQS.map((faq) => (
              <details key={faq.q} className="group px-5 py-4 [&_summary::-webkit-details-marker]:hidden">
                <summary className="flex cursor-pointer list-none items-start justify-between gap-4 font-semibold text-dark">
                  <span>{faq.q}</span>
                  <ChevronDown className="mt-0.5 h-5 w-5 shrink-0 text-primary transition-transform group-open:rotate-180" aria-hidden="true" />
                </summary>
                <p className="mt-3 leading-relaxed text-gray-700">{faq.a}</p>
                {faq.link && (
                  <a
                    href={faq.link.href}
                    onClick={(e) => { e.preventDefault(); navigate(faq.link.href, faq.link.view); }}
                    className="mt-2 inline-flex items-center gap-1 font-semibold text-primary hover:underline"
                  >
                    {faq.link.label} <ArrowRight className="h-4 w-4" />
                  </a>
                )}
              </details>
            ))}
          </div>

          {/* e) Abschluss-CTA */}
          <div className="mt-16 rounded-[2rem] bg-dark px-6 py-10 text-center text-white md:px-12" data-testid="offer-final-cta">
            <h3 className="text-2xl font-bold md:text-3xl">Bereit für deinen ersten Kurs?</h3>
            <p className="mx-auto mt-3 max-w-xl text-gray-300">Erstellen ist kostenlos. Bezahlt wird nur, wenn Teilnehmende buchen.</p>
            <a
              href={KURS_IN_A_BOX_PATHS.wizard}
              onClick={(e) => { e.preventDefault(); startKursInABox(user); }}
              className="mt-6 inline-flex items-center justify-center rounded-full bg-primary px-7 py-4 text-lg font-bold text-white transition hover:bg-orange-600"
              data-testid="offer-final-cta-link"
            >
              Starte deinen ersten Live-Kurs in 5 Minuten – kostenlos &amp; ohne Abo
              <ArrowRight className="ml-2 h-5 w-5 shrink-0" />
            </a>
          </div>
        </div>
      </section>
    </div>
  );
};

export default KursAnbietenPage;
