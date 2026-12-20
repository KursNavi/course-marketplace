/**
 * Bugfix «Deine Anfragen» + Bestätigungsseite /anfrage-freischalten:
 *  - Impersonation übergibt die Anbieter-ID an den Server
 *  - freigeschaltete Anfragen zeigen Name, E-Mail, Telefon, Nachricht, Kursname
 *  - Bestätigungsseite wartet bei kurzer Verzögerung und zeigt den Weg ins Dashboard
 */
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';

vi.mock('../src/lib/supabase', () => ({
  supabase: {
    auth: { getSession: async () => ({ data: { session: { access_token: 'test-token' } } }) },
  },
}));

import ProviderLeadsSection from '../src/components/ProviderLeadsSection.jsx';
import LeadUnlockPage, { CONFIRM_RETRY_DELAY_MS } from '../src/components/LeadUnlockPage.jsx';

const CONTACT = { name: 'Anna Muster', email: 'anna@example.com', phone: '079 555 66 77', message: 'Ich interessiere mich für den Kurs.' };
const LIST_RESPONSE = {
  quota: { tier: 'basic', limit: 3, period: 'rolling_12_months', used: 3 },
  leads: [{
    id: 'lead-1',
    status: 'unlocked',
    courseTitle: 'Aquarell für Anfänger',
    createdAt: '2026-12-19T10:00:00.000Z',
    unlockedAt: '2026-12-20T10:00:00.000Z',
    contact: CONTACT,
  }],
};

function okJson(body) {
  return { ok: true, status: 200, json: async () => body };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  window.history.replaceState({}, '', '/');
});

describe('Dashboard-Block «Deine Anfragen»', () => {
  it('zeigt bei einer freigeschalteten Anfrage Kursname, Name, E-Mail, Telefon und Nachricht', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson(LIST_RESPONSE)));
    render(<ProviderLeadsSection />);
    await waitFor(() => expect(screen.getByText('Anna Muster')).toBeInTheDocument());
    expect(screen.getByText(/3 von 3 inklusiven Anfragen/)).toBeInTheDocument();
    expect(screen.getByText('Aquarell für Anfänger')).toBeInTheDocument();
    expect(screen.getByText('anna@example.com')).toHaveAttribute('href', 'mailto:anna@example.com');
    expect(screen.getByText('079 555 66 77')).toHaveAttribute('href', 'tel:0795556677');
    expect(screen.getByText('Ich interessiere mich für den Kurs.')).toBeInTheDocument();
    expect(screen.getByText('Per E-Mail antworten').closest('a').getAttribute('href')).toMatch(/^mailto:anna@example\.com\?subject=/);
    expect(screen.queryByText(/keine gesperrten oder freigeschalteten/)).not.toBeInTheDocument();
  });

  it('ohne Impersonation fragt der Block nur die eigene Liste ab', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okJson(LIST_RESPONSE));
    vi.stubGlobal('fetch', fetchMock);
    render(<ProviderLeadsSection />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock.mock.calls[0][0]).toBe('/api/lead-unlock?action=list');
  });

  it('bei Admin-Impersonation wird die Anbieter-ID mitgeschickt', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okJson(LIST_RESPONSE));
    vi.stubGlobal('fetch', fetchMock);
    render(<ProviderLeadsSection providerId="9d587fd1-815d-4c63-9f9b-2b97c5d1e748" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock.mock.calls[0][0]).toBe('/api/lead-unlock?action=list&providerId=9d587fd1-815d-4c63-9f9b-2b97c5d1e748');
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer test-token');
  });
});

describe('Bestätigungsseite /anfrage-freischalten', () => {
  const TOKEN = 'T'.repeat(43);
  const confirmUrl = `/anfrage-freischalten?token=${TOKEN}&session_id=cs_test_123456789012`;

  it('zeigt nach der Zahlung Kontaktdaten, Antwort-Button und wo die Anfrage später zu finden ist', async () => {
    window.history.replaceState({}, '', confirmUrl);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({
      lead: { id: 'lead-1', courseTitle: 'Aquarell für Anfänger', status: 'unlocked', priceCents: 500 },
      contact: CONTACT,
    })));
    render(<LeadUnlockPage />);
    await waitFor(() => expect(screen.getByText('Kontaktdaten freigeschaltet')).toBeInTheDocument());
    expect(screen.getByText('Anna Muster')).toBeInTheDocument();
    expect(screen.getByText('Ich interessiere mich für den Kurs.')).toBeInTheDocument();
    expect(screen.getByText('Jetzt per E-Mail antworten').closest('a').getAttribute('href')).toMatch(/^mailto:anna@example\.com/);
    expect(screen.getByTestId('lead-unlock-where-to-find')).toHaveTextContent('per E-Mail geschickt');
    expect(screen.getByTestId('lead-unlock-where-to-find')).toHaveTextContent('«Abonnement & Anfragen» → «Deine Anfragen»');
    expect(screen.getByText('Anfrage im Dashboard ansehen').closest('a')).toHaveAttribute('href', '/dashboard?tab=anfragen');
  });

  it('Zahlung noch nicht bestätigt (Webhook/Stripe etwas später): prüft automatisch erneut und zeigt dann die Kontaktdaten', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    window.history.replaceState({}, '', confirmUrl);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okJson({ lead: { id: 'lead-1', status: 'locked' }, paymentPending: true }))
      .mockResolvedValueOnce({ ok: false, status: 502, json: async () => ({ error: 'Die Zahlung konnte gerade nicht geprüft werden.' }) })
      .mockResolvedValueOnce(okJson({ lead: { id: 'lead-1', status: 'unlocked' }, contact: CONTACT }));
    vi.stubGlobal('fetch', fetchMock);
    render(<LeadUnlockPage />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(screen.getByText('Zahlung wird geprüft …')).toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(CONFIRM_RETRY_DELAY_MS); });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    // Vorübergehender Fehler: kein Fehlerbildschirm, sondern weiter warten.
    expect(screen.getByText('Zahlung wird geprüft …')).toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(CONFIRM_RETRY_DELAY_MS); });
    await waitFor(() => expect(screen.getByText('Anna Muster')).toBeInTheDocument());
  });

  it('nach einer Zahlung bietet die Fehlerseite keinen neuen Checkout an (keine Doppelzahlung)', async () => {
    window.history.replaceState({}, '', confirmUrl);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: 'Diese Zahlung gehört nicht zu dieser Anfrage.' }) }));
    render(<LeadUnlockPage />);
    await waitFor(() => expect(screen.getByText('Das hat nicht geklappt')).toBeInTheDocument());
    expect(screen.queryByText('Erneut versuchen')).not.toBeInTheDocument();
    expect(document.querySelector('a[href^="/api/lead-unlock?token="]')).toBeNull();
    expect(screen.getByText('Status erneut prüfen')).toBeInTheDocument();
  });
});
