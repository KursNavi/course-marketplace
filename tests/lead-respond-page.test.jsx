/**
 * Bestätigungsseite /anfrage-absagen: Öffnen ändert nichts, abgesagt wird
 * erst nach Klick (POST mit action=decline).
 */
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import LeadRespondPage from '../src/components/LeadRespondPage.jsx';
import { LEAD_FREE_REPLY_NOTICE } from '../src/lib/leadPaywall.js';

const TOKEN = 'T'.repeat(43);
const LEAD = { id: 'lead-1', courseTitle: 'Töpfern am Abend', status: 'locked', priceCents: 1000 };

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState({}, '', '/');
});

describe('Bestätigungsseite /anfrage-absagen', () => {
  it('Öffnen lädt nur die Kurzinfo — keine Absage ohne Klick', async () => {
    window.history.replaceState({}, '', `/anfrage-absagen?token=${TOKEN}`);
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ lead: LEAD }));
    vi.stubGlobal('fetch', fetchMock);

    render(<LeadRespondPage setView={() => {}} />);
    await waitFor(() => expect(screen.getByText('Anfrage jetzt kostenlos absagen')).toBeInTheDocument());
    expect(screen.getByText('Töpfern am Abend')).toBeInTheDocument();
    expect(screen.getByLabelText('Termin passt nicht')).toBeInTheDocument();
    expect(screen.getByLabelText('Passt nicht zum Angebot')).toBeInTheDocument();
    expect(screen.getByLabelText('Ausgebucht')).toBeInTheDocument();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/lead-unlock');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ token: TOKEN });
  });

  it('Klick sendet POST mit action=decline und optionalem Grund und bestätigt die Absage', async () => {
    window.history.replaceState({}, '', `/anfrage-absagen?token=${TOKEN}`);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ lead: LEAD }))
      .mockResolvedValueOnce(jsonResponse({ lead: { ...LEAD, status: 'declined' }, declined: true, alreadyDeclined: false }));
    vi.stubGlobal('fetch', fetchMock);

    render(<LeadRespondPage setView={() => {}} />);
    await waitFor(() => expect(screen.getByText('Anfrage jetzt kostenlos absagen')).toBeInTheDocument());
    fireEvent.click(screen.getByLabelText('Ausgebucht'));
    fireEvent.click(screen.getByText('Anfrage jetzt kostenlos absagen'));

    await waitFor(() => expect(screen.getByText('Anfrage abgesagt')).toBeInTheDocument());
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ action: 'decline', token: TOKEN, reason: 'fully_booked' });
    expect(screen.getByText(/Dir entstehen keine Kosten/)).toBeInTheDocument();
  });

  it('ohne Grund wird reason=null gesendet', async () => {
    window.history.replaceState({}, '', `/anfrage-absagen?token=${TOKEN}`);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ lead: LEAD }))
      .mockResolvedValueOnce(jsonResponse({ lead: LEAD, declined: true }));
    vi.stubGlobal('fetch', fetchMock);
    render(<LeadRespondPage setView={() => {}} />);
    await waitFor(() => expect(screen.getByText('Anfrage jetzt kostenlos absagen')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Anfrage jetzt kostenlos absagen'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).reason).toBeNull();
  });

  it('bereits freigeschaltet: kein Absage-Button', async () => {
    window.history.replaceState({}, '', `/anfrage-absagen?token=${TOKEN}`);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ lead: { ...LEAD, status: 'unlocked' } })));
    render(<LeadRespondPage setView={() => {}} />);
    await waitFor(() => expect(screen.getByText('Bereits freigeschaltet')).toBeInTheDocument());
    expect(screen.queryByText('Anfrage jetzt kostenlos absagen')).toBeNull();
  });

  it('bereits abgesagt', async () => {
    window.history.replaceState({}, '', `/anfrage-absagen?token=${TOKEN}`);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ lead: { ...LEAD, status: 'declined' } })));
    render(<LeadRespondPage setView={() => {}} />);
    await waitFor(() => expect(screen.getByText('Anfrage abgesagt')).toBeInTheDocument());
  });

  it('Fehler beim Versand: Hinweis und erneut versuchbar', async () => {
    window.history.replaceState({}, '', `/anfrage-absagen?token=${TOKEN}`);
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(jsonResponse({ lead: LEAD }))
      .mockResolvedValueOnce(jsonResponse({ error: 'Die Absage ist gespeichert, aber …' }, 500)));
    render(<LeadRespondPage setView={() => {}} />);
    await waitFor(() => expect(screen.getByText('Anfrage jetzt kostenlos absagen')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Anfrage jetzt kostenlos absagen'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Die Absage ist gespeichert'));
    expect(screen.getByText('Anfrage jetzt kostenlos absagen')).toBeEnabled();
  });

  it('ohne Token: Link ungültig, kein Request', () => {
    window.history.replaceState({}, '', '/anfrage-absagen');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    render(<LeadRespondPage setView={() => {}} />);
    expect(screen.getByText('Link ungültig')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('Reaktionsseite /anfrage-beantworten: kostenlose Kurzantwort', () => {
  const open = () => window.history.replaceState({}, '', `/anfrage-beantworten?token=${TOKEN}`);
  const BLOCKED = 'Deine Antwort scheint Kontaktdaten oder Hinweise zur direkten Kontaktaufnahme zu enthalten. Bitte entferne diese – oder schalte die Anfrage direkt für CHF 10 frei.';

  it('zeigt alle drei Optionen; Antwortbereich offen mit Hinweis direkt über dem Textfeld', async () => {
    open();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ lead: LEAD })));
    render(<LeadRespondPage setView={() => {}} />);
    await waitFor(() => expect(screen.getByText('Kurzantwort kostenlos senden')).toBeInTheDocument());

    expect(screen.getByText('Kontaktdaten freischalten (CHF 10)').closest('a')).toHaveAttribute('href', `/api/lead-unlock?token=${TOKEN}`);
    expect(screen.getByRole('button', { name: /Kurze Rückfrage kostenlos beantworten \(ohne Kontaktdaten\)/ })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: /^Anfrage kostenlos absagen$/ })).toHaveAttribute('aria-expanded', 'false');

    expect(LEAD_FREE_REPLY_NOTICE).toBe('Hinweis: In dieser kostenlosen Kurzantwort sind keinerlei Kontaktdaten erlaubt (keine E-Mail-Adressen, Telefonnummern, Webseiten, Social-Media-Namen oder umschriebene Angaben wie «at» / «punkt»). Unsere automatische & KI-gestützte Prüfung erkennt Kontaktdaten in jeder Schreibweise und blockiert solche Antworten.');
    const notice = screen.getByText(LEAD_FREE_REPLY_NOTICE);
    const textarea = screen.getByLabelText('Deine Kurzantwort');
    expect(notice.compareDocumentPosition(textarea) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(textarea).toHaveAttribute('maxLength', '400');
    expect(screen.getByText('400 Zeichen übrig')).toBeInTheDocument();
    fireEvent.change(textarea, { target: { value: 'Ja.' } });
    expect(screen.getByText('397 Zeichen übrig')).toBeInTheDocument();
  });

  it('sendet per POST action=reply und bestätigt', async () => {
    open();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ lead: LEAD }))
      .mockResolvedValueOnce(jsonResponse({ replied: true }));
    vi.stubGlobal('fetch', fetchMock);
    render(<LeadRespondPage setView={() => {}} />);
    await waitFor(() => expect(screen.getByLabelText('Deine Kurzantwort')).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText('Deine Kurzantwort'), { target: { value: '  Ja, Material ist inbegriffen.  ' } });
    fireEvent.click(screen.getByText('Kurzantwort kostenlos senden'));
    await waitFor(() => expect(screen.getByText(/Deine Antwort wurde an die interessierte Person gesendet/)).toBeInTheDocument());
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ action: 'reply', token: TOKEN, text: 'Ja, Material ist inbegriffen.' });
  });

  it('blockierte Antwort: rote Meldung mit Preis, Text bleibt zum Korrigieren', async () => {
    open();
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(jsonResponse({ lead: LEAD }))
      .mockResolvedValueOnce(jsonResponse({ blocked: true, error: BLOCKED }, 422)));
    render(<LeadRespondPage setView={() => {}} />);
    await waitFor(() => expect(screen.getByLabelText('Deine Kurzantwort')).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText('Deine Kurzantwort'), { target: { value: 'mail - at - mail - punkt - com' } });
    fireEvent.click(screen.getByText('Kurzantwort kostenlos senden'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(BLOCKED));
    expect(screen.getByRole('alert')).toHaveClass('text-red-700');
    expect(screen.getByLabelText('Deine Kurzantwort')).toHaveValue('mail - at - mail - punkt - com');
    expect(screen.getByLabelText('Deine Kurzantwort')).toHaveAttribute('aria-invalid', 'true');
  });

  it('leere Antwort wird gar nicht erst gesendet', async () => {
    open();
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ lead: LEAD }));
    vi.stubGlobal('fetch', fetchMock);
    render(<LeadRespondPage setView={() => {}} />);
    await waitFor(() => expect(screen.getByLabelText('Deine Kurzantwort')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Kurzantwort kostenlos senden'));
    expect(screen.getByRole('alert')).toHaveTextContent('Bitte gib eine kurze Antwort ein.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('bereits geantwortet: kein Textfeld mehr, Freischalten bleibt möglich', async () => {
    open();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ lead: { ...LEAD, repliedAt: '2026-12-13T10:00:00Z' } })));
    render(<LeadRespondPage setView={() => {}} />);
    await waitFor(() => expect(screen.getByText(/bereits kostenlos geantwortet/)).toBeInTheDocument());
    expect(screen.queryByLabelText('Deine Kurzantwort')).toBeNull();
    expect(screen.getByText('Kontaktdaten freischalten (CHF 10)')).toBeInTheDocument();
  });
});
