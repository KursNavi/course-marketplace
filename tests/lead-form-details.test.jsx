import { afterEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';

const { mockInsert } = vi.hoisted(() => ({
  mockInsert: vi.fn(() => Promise.resolve({ error: null }))
}));

vi.mock('../src/lib/supabase', () => ({
  supabase: {
    from: () => ({
      insert: mockInsert
    }),
    rpc: () => Promise.resolve({ data: [], error: null })
  }
}));

vi.mock('../src/hooks/useTaxonomy', () => ({
  useTaxonomy: () => ({
    taxonomy: {},
    getTypeLabel: (type) => ({ privat: 'Privat & Hobby' }[type] || type),
    getAreaLabel: (_type, area) => ({ sprachen_privat: 'Sprachen' }[area] || area)
  })
}));

vi.mock('../src/lib/formatPrice', () => ({
  formatPriceCHF: (value) => `CHF ${value}`,
  getPriceLabel: (course) => `CHF ${course?.price ?? 0}`
}));

vi.mock('../src/lib/siteConfig', () => ({
  BASE_URL: 'https://kursnavi.ch',
  CANONICAL_BASE_URL: 'https://kursnavi.ch',
  buildCoursePath: (course) => `/courses/${course?.id}`
}));

vi.mock('../src/lib/bereichLandingConfig', () => ({
  getBereichByAreaSlug: () => null,
  getBereichUrl: () => '/bereich'
}));

vi.mock('../src/lib/imageUtils', () => ({
  DEFAULT_COURSE_IMAGE: '/fallback.jpg'
}));

import DetailView from '../src/components/DetailView';

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState({}, '', '/');
});


/**
 * Anfrageformular: optionale 1-Klick-Angaben "Anzahl Personen" und
 * "Wunschzeitraum", Hilfstext und sanfter Teamevent-Vorschlag bei "5+".
 */
import {
  buildLeadDetailFields,
  leadParticipantsLabel,
  leadTimeframeLabel,
  LEAD_MESSAGE_HELP_TEXT,
  normalizeLeadParticipants,
  normalizeLeadTimeframe,
  shouldSuggestTeamEvent,
} from '../src/lib/leadForm.js';

const T = { lbl_description: 'Beschreibung', lbl_learn_goals: 'Lernziele', btn_book: 'Jetzt buchen' };

function workshopCourse(overrides = {}) {
  return {
    id: 'kurs-1',
    title: 'Keramik-Workshop',
    description: 'Töpfern für alle.',
    instructor_name: 'Atelier Ton',
    booking_type: 'lead',
    price: 90,
    canton: 'Zürich',
    address: 'Zürich',
    category_type: 'privat',
    category_area: 'kunst',
    privat_kursart: 'workshop_event',
    all_categories: [],
    ...overrides,
  };
}

function renderForm(course) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ success: true, lead_id: 'lead-1', event_id: 'aa944df1-3dbd-4f4d-b9fb-12e7e95a7713', delivery_status: 'accepted' }),
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <DetailView course={course} courses={[]} setView={vi.fn()} t={T} setSelectedTeacher={vi.fn()} user={null} savedCourseIds={[]} onToggleSaveCourse={vi.fn()} showNotification={vi.fn()} />
  );
  fireEvent.click(screen.getByTestId('lead-inquiry-cta'));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Sara Muster' } });
  fireEvent.change(screen.getByLabelText('E-Mail-Adresse'), { target: { value: 'sara@example.com' } });
  return fetchMock;
}

const submit = () => fireEvent.submit(screen.getByRole('button', { name: 'Anfrage absenden' }).closest('form'));
const pill = (name) => screen.getByRole('button', { name });

describe('Lead-Formular: Hilfsfunktionen', () => {
  it('normalisiert nur bekannte Werte', () => {
    expect(['1', '2', '3-4', '5+'].map(normalizeLeadParticipants)).toEqual(['1', '2', '3-4', '5+']);
    expect(normalizeLeadParticipants('7')).toBeNull();
    expect(normalizeLeadParticipants("5+'; DROP")).toBeNull();
    expect(['asap', 'next_month', 'in_2_3_months', 'flexible'].map(normalizeLeadTimeframe)).toEqual(['asap', 'next_month', 'in_2_3_months', 'flexible']);
    expect(normalizeLeadTimeframe('morgen')).toBeNull();
  });

  it('Labels für Mails', () => {
    expect(leadParticipantsLabel('1')).toBe('1 Person');
    expect(leadParticipantsLabel('3-4')).toBe('3–4 Personen');
    expect(leadParticipantsLabel('5+')).toBe('5+ Personen');
    expect(leadTimeframeLabel('in_2_3_months')).toBe('In 2–3 Monaten');
    expect(leadParticipantsLabel(null)).toBeNull();
  });

  it('buildLeadDetailFields lässt leere/ungültige Angaben weg', () => {
    expect(buildLeadDetailFields({ participants: '', timeframe: '' })).toEqual({});
    expect(buildLeadDetailFields({ participants: '3-4', timeframe: 'asap' })).toEqual({ participants: '3-4', timeframe: 'asap' });
    expect(buildLeadDetailFields({ participants: 'x', timeframe: 'flexible' })).toEqual({ timeframe: 'flexible' });
  });

  it('Teamevent-Vorschlag nur bei 5+, angebotenem Häkchen und unberührtem Häkchen', () => {
    expect(shouldSuggestTeamEvent({ participants: '5+', teamEventOffered: true, teamEventTouched: false })).toBe(true);
    expect(shouldSuggestTeamEvent({ participants: '3-4', teamEventOffered: true, teamEventTouched: false })).toBe(false);
    expect(shouldSuggestTeamEvent({ participants: '5+', teamEventOffered: false, teamEventTouched: false })).toBe(false);
    expect(shouldSuggestTeamEvent({ participants: '5+', teamEventOffered: true, teamEventTouched: true })).toBe(false);
  });
});

describe('Lead-Formular: Oberfläche', () => {
  it('zeigt beide optionalen Auswahlen über dem Nachrichtenfeld und den Hilfstext', () => {
    renderForm(workshopCourse());
    for (const name of ['1', '2', '3–4', '5+', 'Möglichst bald', 'Nächster Monat', 'In 2–3 Monaten', 'Flexibel']) {
      expect(pill(name)).toHaveAttribute('aria-pressed', 'false');
    }
    expect(screen.getByText(LEAD_MESSAGE_HELP_TEXT)).toBeInTheDocument();
    expect(LEAD_MESSAGE_HELP_TEXT).toBe('Je konkreter deine Anfrage (z. B. Wunschdatum, für wen der Kurs ist oder konkrete Frage), desto schneller und gezielter kann der Anbieter dir antworten.');
    const message = screen.getByLabelText(/Nachricht/);
    expect(message).toHaveAttribute('aria-describedby', 'lead-message-help');
    // Reihenfolge: Auswahlen stehen vor dem Nachrichtenfeld
    const personen = document.getElementById('lead-participants');
    expect(personen.compareDocumentPosition(message) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('sendet die gewählten Angaben mit; zweiter Klick hebt die Auswahl auf', async () => {
    const fetchMock = renderForm(workshopCourse());
    fireEvent.click(pill('3–4'));
    fireEvent.click(pill('Flexibel'));
    fireEvent.click(pill('Nächster Monat'));
    fireEvent.click(pill('Flexibel'));
    fireEvent.click(pill('Nächster Monat'));
    fireEvent.click(pill('Möglichst bald'));
    expect(pill('3–4')).toHaveAttribute('aria-pressed', 'true');
    submit();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({ participants: '3-4', timeframe: 'asap', intent: 'single_inquiry' });
  });

  it('ohne Auswahl werden keine Felder mitgeschickt', async () => {
    const fetchMock = renderForm(workshopCourse());
    submit();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).not.toHaveProperty('participants');
    expect(body).not.toHaveProperty('timeframe');
  });

  it('5+ bei Workshop-Kurs wählt das Teamevent-Häkchen sanft vor (und nimmt es bei weniger zurück)', async () => {
    renderForm(workshopCourse());
    const checkbox = screen.getByLabelText(/Firmen-Teamevent \/ Privatgruppe/);
    expect(checkbox).not.toBeChecked();
    fireEvent.click(pill('5+'));
    expect(checkbox).toBeChecked();
    expect(checkbox.closest('label')).toHaveAttribute('data-suggested', 'true');
    fireEvent.click(pill('2'));
    expect(checkbox).not.toBeChecked();
  });

  it('hat die Person das Häkchen selbst abgewählt, setzt 5+ es nicht wieder', () => {
    renderForm(workshopCourse());
    const checkbox = screen.getByLabelText(/Firmen-Teamevent \/ Privatgruppe/);
    fireEvent.click(pill('5+'));
    fireEvent.click(checkbox); // bewusst abgewählt
    fireEvent.click(pill('5+')); // abwählen
    fireEvent.click(pill('5+')); // wieder wählen
    expect(checkbox).not.toBeChecked();
  });

  it('nie bei Kinderkursen: kein Häkchen, 5+ ändert die Anfrageart nicht', async () => {
    const fetchMock = renderForm(workshopCourse({ category_type: 'kinder', kinder_kursart: 'kurs' }));
    expect(screen.queryByLabelText(/Firmen-Teamevent \/ Privatgruppe/)).toBeNull();
    fireEvent.click(pill('5+'));
    submit();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({ intent: 'single_inquiry', participants: '5+' });
  });

  it('nie bei Lehrgängen', () => {
    renderForm(workshopCourse({ title: 'Lehrgang Keramik-Fachausweis' }));
    expect(screen.queryByLabelText(/Firmen-Teamevent \/ Privatgruppe/)).toBeNull();
    fireEvent.click(pill('5+'));
    expect(pill('5+')).toHaveAttribute('aria-pressed', 'true');
  });
});
