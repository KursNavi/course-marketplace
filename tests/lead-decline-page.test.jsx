/**
 * Bestätigungsseite /anfrage-absagen: Öffnen ändert nichts, abgesagt wird
 * erst nach Klick (POST mit action=decline).
 */
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import LeadDeclinePage from '../src/components/LeadDeclinePage.jsx';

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

    render(<LeadDeclinePage setView={() => {}} />);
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

    render(<LeadDeclinePage setView={() => {}} />);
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
    render(<LeadDeclinePage setView={() => {}} />);
    await waitFor(() => expect(screen.getByText('Anfrage jetzt kostenlos absagen')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Anfrage jetzt kostenlos absagen'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).reason).toBeNull();
  });

  it('bereits freigeschaltet: kein Absage-Button', async () => {
    window.history.replaceState({}, '', `/anfrage-absagen?token=${TOKEN}`);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ lead: { ...LEAD, status: 'unlocked' } })));
    render(<LeadDeclinePage setView={() => {}} />);
    await waitFor(() => expect(screen.getByText('Bereits freigeschaltet')).toBeInTheDocument());
    expect(screen.queryByText('Anfrage jetzt kostenlos absagen')).toBeNull();
  });

  it('bereits abgesagt', async () => {
    window.history.replaceState({}, '', `/anfrage-absagen?token=${TOKEN}`);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ lead: { ...LEAD, status: 'declined' } })));
    render(<LeadDeclinePage setView={() => {}} />);
    await waitFor(() => expect(screen.getByText('Anfrage abgesagt')).toBeInTheDocument());
  });

  it('Fehler beim Versand: Hinweis und erneut versuchbar', async () => {
    window.history.replaceState({}, '', `/anfrage-absagen?token=${TOKEN}`);
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(jsonResponse({ lead: LEAD }))
      .mockResolvedValueOnce(jsonResponse({ error: 'Die Absage ist gespeichert, aber …' }, 500)));
    render(<LeadDeclinePage setView={() => {}} />);
    await waitFor(() => expect(screen.getByText('Anfrage jetzt kostenlos absagen')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Anfrage jetzt kostenlos absagen'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Die Absage ist gespeichert'));
    expect(screen.getByText('Anfrage jetzt kostenlos absagen')).toBeEnabled();
  });

  it('ohne Token: Link ungültig, kein Request', () => {
    window.history.replaceState({}, '', '/anfrage-absagen');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    render(<LeadDeclinePage setView={() => {}} />);
    expect(screen.getByText('Link ungültig')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
