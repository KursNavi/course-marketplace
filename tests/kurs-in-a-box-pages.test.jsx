/**
 * Kurs-in-a-Box: Darstellung der neuen Seiten und der AGB mit/ohne Schalter.
 */
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import KursAnbietenPage from '../src/components/KursAnbietenPage';
import MerkblattKursleiterPage from '../src/components/MerkblattKursleiterPage';
import LegalPage from '../src/components/LegalPage';

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  window.localStorage.clear();
});

describe('Anbieter-Weiche /kurs-anbieten', () => {
  it('zeigt beide Karten mit den Gebühren', () => {
    render(<KursAnbietenPage user={null} />);
    expect(screen.getByText('Unabhängige Kursleiter & Praktiker')).toBeTruthy();
    expect(screen.getByText('Schulen & Ateliers mit eigener Website')).toBeTruthy();
    const box = screen.getByTestId('offer-card-box');
    expect(box.textContent).toMatch(/CHF 0 Fixkosten/);
    expect(box.textContent).toMatch(/8\s% Vermittlungsgebühr/);
    expect(box.textContent).toMatch(/0\s% Servicegebühr/);
    expect(box.textContent).toMatch(/4\s% Zahlungs- & Tool-Pauschale/);
    expect(screen.getByTestId('offer-card-school-cta').getAttribute('href')).toBe('/teacher-hub');
  });

  it('schickt nicht angemeldete Nutzer zum Login und merkt sich den Wizard', () => {
    render(<KursAnbietenPage user={null} />);
    fireEvent.click(screen.getByTestId('offer-card-box-cta'));
    expect(window.location.pathname).toBe('/login');
    expect(window.localStorage.getItem('postLoginKursInABox')).toBeTruthy();
  });

  it('schickt angemeldete Nutzer direkt in den Wizard', () => {
    render(<KursAnbietenPage user={{ id: 'u1' }} />);
    fireEvent.click(screen.getByTestId('offer-card-box-cta'));
    expect(window.location.pathname).toBe('/kurs-erstellen');
  });
});

describe('Merkblatt /merkblatt-kursleiter', () => {
  it('nennt die Schweizer Grundregeln und den Hinweis «keine Beratung»', () => {
    render(<MerkblattKursleiterPage />);
    const text = document.body.textContent;
    expect(text).toMatch(/CHF 2'500 Gewinn pro Jahr/);
    expect(text).toMatch(/CHF 1'400 pro Monat bzw\. CHF 16'800 pro Jahr/);
    expect(text).toMatch(/VORHER deinem RAV/);
    expect(text).toMatch(/Jeder Franken/);
    expect(screen.getByTestId('merkblatt-disclaimer').textContent).toMatch(/keine Steuer- oder Rechtsberatung/);
  });
});

describe('AGB /agb', () => {
  const props = { pageKey: 'agb', lang: 'de', setView: vi.fn() };

  it('bleibt ohne Schalter unverändert (kein Teil B, Guthaben-Klausel wie bisher)', () => {
    render(<LegalPage {...props} />);
    expect(screen.queryByTestId('agb-part-B')).toBeNull();
    expect(document.body.textContent).toMatch(/Guthaben verfällt nicht/);
  });

  it('zeigt mit Schalter Teil A und Teil B, ohne Guthaben-Klausel', () => {
    vi.stubEnv('VITE_ENABLE_KURS_IN_A_BOX', 'true');
    render(<LegalPage {...props} />);
    expect(screen.getByTestId('agb-part-A').textContent).toMatch(/Teil A/);
    expect(screen.getByTestId('agb-part-B').textContent).toMatch(/Kurs-in-a-Box/);
    expect(document.body.textContent).not.toMatch(/Guthaben verfällt nicht/);
    expect(document.body.textContent).toMatch(/Stand: 18\. Dezember 2026/);
  });
});
