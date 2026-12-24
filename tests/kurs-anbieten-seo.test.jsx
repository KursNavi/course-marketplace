/**
 * /kurs-anbieten als SEO-Landingpage «Eigene Kurse & Workshops in der Schweiz
 * anbieten»:
 *  - 2-Karten-Weiche oben bleibt, darunter Zielgruppen, 3 Schritte,
 *    Konditionen, FAQ (aufklappbar) und Abschluss-CTA
 *  - Title, Description, Canonical, index/follow und genau ein FAQPage-JSON-LD
 *    mit exakt den sichtbaren Fragen/Antworten
 *  - erstes HTML (Prerender) nur mit Schalter
 *  - Footer-Links auf /kurs-anbieten und /merkblatt-kursleiter
 *  - kein «ß»
 */
import React from 'react';
import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import KursAnbietenPage from '../src/components/KursAnbietenPage';
import { Footer } from '../src/components/Layout';
import { BOX_FEES, KURS_IN_A_BOX_PATHS } from '../src/lib/kursInABox';
import {
  KURS_ANBIETEN_AUDIENCES,
  KURS_ANBIETEN_FAQS,
  KURS_ANBIETEN_FEES,
  KURS_ANBIETEN_PATHS,
  KURS_ANBIETEN_SEO,
  KURS_ANBIETEN_STEPS,
  buildKursAnbietenFaqJsonLd,
  buildKursAnbietenStaticHtml,
} from '../src/lib/kursAnbietenSeo';

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  window.localStorage.clear();
  document.head.querySelectorAll('script[type="application/ld+json"]').forEach((el) => el.remove());
  window.history.pushState({}, '', '/');
});

const faqScripts = () => [...document.head.querySelectorAll('script[type="application/ld+json"]')]
  .map((el) => JSON.parse(el.textContent))
  .filter((data) => data['@type'] === 'FAQPage');

describe('Seite /kurs-anbieten', () => {
  it('Weiche oben unverändert, darunter die SEO-Landingpage', () => {
    render(<KursAnbietenPage user={null} />);
    // Genau eine H1 mit dem Suchbegriff, ganz oben über den 2 Karten
    const h1s = screen.getAllByRole('heading', { level: 1 });
    expect(h1s).toHaveLength(1);
    expect(h1s[0].textContent).toBe('Eigene Kurse & Workshops in der Schweiz anbieten');
    expect(h1s[0].compareDocumentPosition(screen.getByTestId('offer-card-box')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId('offer-chooser').textContent).toMatch(/^Wie möchtest du Kurse anbieten\?/);
    const box = screen.getByTestId('offer-card-box');
    const seo = screen.getByTestId('offer-seo');
    // Reihenfolge im Dokument: Weiche vor der Landingpage
    expect(box.compareDocumentPosition(seo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId('offer-card-school-cta').getAttribute('href')).toBe('/teacher-hub');
    // H2 darunter wiederholt die H1 nicht
    expect(within(seo).getByRole('heading', { level: 2 }).textContent).toBe('Kurs-in-a-Box: Dein Wissen als Live-Kurs weitergeben');
  });

  it('4 Zielgruppen, 3 Schritte, Konditionen mit Beispielrechnung', () => {
    render(<KursAnbietenPage user={null} />);
    const audiences = screen.getByTestId('offer-audiences');
    expect(within(audiences).getAllByRole('heading').map((h) => h.textContent)).toEqual([
      'Berufspraktiker & Fachleute', 'Ehemalige Dozierende & Trainer', 'Aktive Pensionierte', 'Stellensuchende & Selbständige',
    ]);
    expect(audiences.textContent).toMatch(/CHF 1'400 pro Monat AHV-frei/);
    expect(audiences.textContent).toMatch(/Zwischenverdienst/);
    const steps = within(screen.getByTestId('offer-steps')).getAllByRole('listitem');
    expect(steps.map((li) => li.querySelector('h4').textContent)).toEqual([
      'In 5 Minuten erstellen', 'Risikofrei Teilnehmende sammeln', 'Automatisch kassieren',
    ]);
    expect(steps[1].textContent).toMatch(/LinkedIn und WhatsApp sowie einen QR-Flyer/);
    expect(steps[2].textContent).toMatch(/TWINT oder Karte.*Spesenquittung und Teilnahmebestätigung/);
    const conditions = screen.getByTestId('offer-conditions').textContent;
    expect(conditions).toMatch(/8\s%Vermittlungsgebühr/);
    expect(conditions).toMatch(/0\s%Servicegebühr für deine Kontakte/);
    expect(conditions).toMatch(/4\s% Zahlungs- & Tool-Pauschale/);
    // CHF 200: Marktplatz 214 / 184, eigener Link 200 / 192
    expect(conditions).toMatch(/zahlen CHF 214 .* du erhältst CHF 184/);
    expect(conditions).toMatch(/zahlen CHF 200, du erhältst CHF 192/);
    expect(screen.getByTestId('offer-seo').textContent).toMatch(/CHF 0 Risiko dank «Erst reservieren, dann zahlen»/);
  });

  it('FAQ: 6 aufklappbare Fragen, die erste verlinkt das Merkblatt', () => {
    render(<KursAnbietenPage user={null} />);
    const faq = screen.getByTestId('offer-faq');
    const items = faq.querySelectorAll('details');
    expect(items).toHaveLength(6);
    expect([...items].every((d) => !d.open)).toBe(true);
    expect([...faq.querySelectorAll('summary')].map((s) => s.textContent)).toEqual([
      'Darf ich in der Schweiz als Privatperson eigene Kurse oder Workshops anbieten?',
      'Ab wann muss ich AHV oder Steuern auf meine Kurseinnahmen zahlen?',
      'Brauche ich eine eigene Website oder ein eigenes Kassensystem?',
      'Was passiert, wenn sich zu wenige Teilnehmende anmelden?',
      'Kann ich auch beim RAV als Zwischenverdienst eigene Workshops geben?',
      'Was kostet es, auf KursNavi einen Kurs anzubieten?',
    ]);
    const link = within(items[0]).getByRole('link', { name: /Merkblatt für Kursleitende/ });
    expect(link.getAttribute('href')).toBe('/merkblatt-kursleiter');
    fireEvent.click(link);
    expect(window.location.pathname).toBe('/merkblatt-kursleiter');
    expect(items[1].textContent).toMatch(/CHF 2'500 pro Jahr/);
    expect(items[1].textContent).toMatch(/CHF 1'400 pro Monat/);
    expect(items[5].textContent).toMatch(/CHF 0 Fixkosten/);
  });

  it('Abschluss-CTA führt zu /kurs-erstellen (ohne Login erst zur Anmeldung)', () => {
    const { unmount } = render(<KursAnbietenPage user={{ id: 'u1' }} />);
    const cta = screen.getByTestId('offer-final-cta-link');
    expect(cta.textContent).toBe('Starte deinen ersten Live-Kurs in 5 Minuten – kostenlos & ohne Abo');
    expect(cta.getAttribute('href')).toBe('/kurs-erstellen');
    fireEvent.click(cta);
    expect(window.location.pathname).toBe('/kurs-erstellen');
    unmount();
    render(<KursAnbietenPage user={null} />);
    fireEvent.click(screen.getByTestId('offer-final-cta-link'));
    expect(window.location.pathname).toBe('/login');
  });
});

describe('Meta-Tags und FAQPage-JSON-LD', () => {
  it('Title, Description, Canonical und index/follow', () => {
    document.head.querySelectorAll('meta[name="robots"]').forEach((el) => el.remove());
    const robots = document.createElement('meta');
    robots.name = 'robots';
    robots.content = 'noindex,follow'; // z. B. von einer vorher besuchten Seite
    document.head.appendChild(robots);
    render(<KursAnbietenPage user={null} />);
    expect(document.title).toBe('Eigene Kurse & Workshops in der Schweiz anbieten – ohne Website | KursNavi');
    const description = document.querySelector('meta[name="description"]').content;
    for (const word of ['Schweiz', 'TWINT', 'CHF 0 Fixkosten', 'ohne Website']) expect(description).toContain(word);
    expect(description.length).toBeLessThanOrEqual(170);
    expect(document.querySelector('link[rel="canonical"]').href).toMatch(/\/kurs-anbieten$/);
    expect(document.querySelectorAll('meta[name="robots"]')).toHaveLength(1);
    expect(document.querySelector('meta[name="robots"]').content).toBe('index, follow');
    robots.remove();
  });

  it('genau ein FAQPage mit exakt den sichtbaren Fragen und Antworten; ersetzt die Prerender-Kopie', () => {
    const prerendered = document.createElement('script');
    prerendered.type = 'application/ld+json';
    prerendered.setAttribute('data-prerender-jsonld', '0');
    prerendered.textContent = JSON.stringify(buildKursAnbietenFaqJsonLd());
    document.head.appendChild(prerendered);

    const { unmount } = render(<KursAnbietenPage user={null} />);
    const scripts = faqScripts();
    expect(scripts).toHaveLength(1);
    const [schema] = scripts;
    expect(schema['@context']).toBe('https://schema.org');
    expect(schema.mainEntity).toHaveLength(6);
    const items = [...screen.getByTestId('offer-faq').querySelectorAll('details')];
    schema.mainEntity.forEach((entry, index) => {
      expect(entry['@type']).toBe('Question');
      expect(entry.acceptedAnswer['@type']).toBe('Answer');
      expect(entry.name).toBe(items[index].querySelector('summary').textContent);
      expect(entry.acceptedAnswer.text).toBe(items[index].querySelector('p').textContent);
    });
    unmount();
    expect(faqScripts()).toHaveLength(0);
  });

  it('Pfade und Gebühren stimmen mit Kurs-in-a-Box überein', () => {
    expect(KURS_ANBIETEN_PATHS).toEqual({ offer: KURS_IN_A_BOX_PATHS.offer, merkblatt: KURS_IN_A_BOX_PATHS.merkblatt, wizard: KURS_IN_A_BOX_PATHS.wizard });
    expect(KURS_ANBIETEN_FEES).toEqual({ tutorFeePct: BOX_FEES.tutorFeePct, byosFeePct: BOX_FEES.byosFeePct, buyerServiceFeePct: BOX_FEES.buyerServiceFeePct });
  });

  it('kein «ß» in Texten, Meta-Tags und JSON-LD', () => {
    const all = JSON.stringify([KURS_ANBIETEN_SEO, KURS_ANBIETEN_AUDIENCES, KURS_ANBIETEN_STEPS, KURS_ANBIETEN_FAQS]) + buildKursAnbietenStaticHtml();
    expect(all).not.toContain('ß');
    render(<KursAnbietenPage user={null} />);
    expect(document.body.textContent).not.toContain('ß');
  });
});

describe('Erstes HTML (Prerender) für /kurs-anbieten', () => {
  const ENV_KEYS = ['PRERENDER_DIST_DIR', 'VITE_SITE_URL', 'VITE_ENABLE_KURS_IN_A_BOX', 'VERCEL', 'VERCEL_ENV',
    'SUPABASE_URL', 'VITE_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'VITE_SUPABASE_KEY', 'VITE_THEME_WORLD_DB_ENABLED', 'VITE_COURSE_PRERENDER_ENABLED'];
  let saved;
  let root;

  beforeAll(() => {
    saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  });
  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (root) rmSync(root, { recursive: true, force: true });
  });

  async function runPrerender(flag) {
    root = mkdtempSync(join(tmpdir(), 'kurs-anbieten-'));
    const dist = join(root, 'dist');
    mkdirSync(dist, { recursive: true });
    copyFileSync(resolve('index.html'), join(dist, 'index.html'));
    for (const k of ENV_KEYS) delete process.env[k];
    process.env.PRERENDER_DIST_DIR = dist;
    process.env.VITE_SITE_URL = 'https://kursnavi.ch';
    if (flag) process.env.VITE_ENABLE_KURS_IN_A_BOX = 'true';
    vi.resetModules();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await import('../scripts/prerender-static.mjs');
    } finally {
      log.mockRestore();
      warn.mockRestore();
    }
    return join(dist, 'kurs-anbieten', 'index.html');
  }

  it('mit Schalter: Title, Description, Canonical, index/follow, FAQPage und sichtbarer Text', async () => {
    const file = await runPrerender(true);
    expect(existsSync(file)).toBe(true);
    const html = readFileSync(file, 'utf-8');
    expect(html).toContain('<title>Eigene Kurse &amp; Workshops in der Schweiz anbieten – ohne Website | KursNavi</title>');
    expect(html).toMatch(/<meta name="description" content="Eigene Kurse &amp; Workshops in der Schweiz anbieten – ohne Website:[^"]*TWINT, CHF 0 Fixkosten/);
    expect(html).toContain('<link rel="canonical" href="https://kursnavi.ch/kurs-anbieten"');
    expect(html).toMatch(/<meta name="robots" content="index, follow"/);
    const blocks = [...html.matchAll(/<script type="application\/ld\+json" data-prerender-jsonld="\d+">([\s\S]*?)<\/script>/g)]
      .map((m) => JSON.parse(m[1]));
    const faq = blocks.filter((b) => b['@type'] === 'FAQPage');
    expect(faq).toHaveLength(1);
    expect(faq[0].mainEntity.map((q) => q.name)).toEqual(KURS_ANBIETEN_FAQS.map((f) => f.q));
    expect(html).toContain('<h1>Eigene Kurse &amp; Workshops in der Schweiz anbieten</h1>');
    expect(html).toContain('<h2>Kurs-in-a-Box: Dein Wissen als Live-Kurs weitergeben</h2>');
    expect(html).not.toContain('<h1>Wie möchtest du');
    expect(html).toContain('href="/merkblatt-kursleiter"');
    expect(html).toContain('href="/kurs-erstellen"');
  }, 60_000);

  it('ohne Schalter: kein eigenes HTML (Seite ist dann unbekannt)', async () => {
    const file = await runPrerender(false);
    expect(existsSync(file)).toBe(false);
  }, 60_000);
});

describe('Footer: interne Links für Kursleitende', () => {
  const t = { footer_madein: '', footer_discover: 'Entdecken', footer_support: 'Hilfe', footer_legal_header: 'Rechtliches', footer_rights: '' };

  it('mit Schalter: «Kurs anbieten» und «Merkblatt für Kursleitende»', () => {
    vi.stubEnv('VITE_ENABLE_KURS_IN_A_BOX', 'true');
    render(<Footer t={t} setView={() => {}} showNewsletter={false} />);
    const column = screen.getByTestId('footer-offer');
    expect(within(column).getByRole('link', { name: 'Kurs anbieten' }).getAttribute('href')).toBe('/kurs-anbieten');
    expect(within(column).getByRole('link', { name: 'Merkblatt für Kursleitende' }).getAttribute('href')).toBe('/merkblatt-kursleiter');
    expect(screen.getAllByRole('link', { name: 'Kurs anbieten' })).toHaveLength(1);
    fireEvent.click(within(column).getByRole('link', { name: 'Merkblatt für Kursleitende' }));
    expect(window.location.pathname).toBe('/merkblatt-kursleiter');
  });

  it('ohne Schalter: wie bisher, «Kurs anbieten» führt zu /teacher-hub, kein Merkblatt', () => {
    vi.stubEnv('VITE_ENABLE_KURS_IN_A_BOX', '');
    render(<Footer t={t} setView={() => {}} showNewsletter={false} />);
    expect(screen.queryByTestId('footer-offer')).toBeNull();
    expect(screen.getByRole('link', { name: 'Kurs anbieten' }).getAttribute('href')).toBe('/teacher-hub');
    expect(screen.queryByRole('link', { name: /Merkblatt/ })).toBeNull();
  });
});
