/**
 * Kurs-in-a-Box: Wizard (entschlackter Schritt 3, keine Kursliste) und
 * Kursliste im Dashboard.
 */
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';

const db = vi.hoisted(() => ({
  tutor: null,
  courses: [],
}));

vi.mock('../src/lib/supabase', () => {
  const query = (table) => {
    const result = () => (table === 'tutor_profiles'
      ? { data: db.tutor, error: null }
      : { data: db.courses, error: null });
    const chain = {
      select: () => chain,
      eq: () => chain,
      order: () => Promise.resolve(result()),
      maybeSingle: () => Promise.resolve(result()),
    };
    return chain;
  };
  return {
    supabase: {
      from: vi.fn(query),
      auth: { getSession: vi.fn(async () => ({ data: { session: { access_token: 't' } } })) },
    },
  };
});

import KursInABoxWizard from '../src/components/KursInABoxWizard';
import BoxCoursesList from '../src/components/BoxCoursesList';

afterEach(() => {
  cleanup();
  db.tutor = null;
  db.courses = [];
});

const tutorRow = {
  id: 'tp1', display_name: 'Anna', headline: null, bio: 'Ehemalige Dozentin mit Praxis.', linkedin_url: 'https://www.linkedin.com/in/anna',
  cv_file_path: null, address_line: 'Weg 1', postal_code: '6003', city: 'Luzern',
  legal_self_responsibility_accepted_at: '2026-12-18T10:00:00Z', verification_status: 'pending',
};
const courseRow = {
  id: 'c1', slug: 'excel-abc12', title: 'Excel im Büro', status: 'gathering', start_at: '2027-02-01T17:00:00Z',
  display_price_chf: 214, tutor_price_chf: 200, min_participants: 4, max_participants: 10,
};

describe('Wizard /kurs-erstellen', () => {
  it('Schritt 1: Strasse, PLZ und Ort sind Pflicht (für die Quittung) und ohne sie geht es nicht weiter', async () => {
    db.tutor = null;
    render(<KursInABoxWizard user={{ id: 'u1', name: 'Anna' }} />);
    await screen.findByTestId('box-step-profile');
    for (const label of [/Strasse und Nr\./, /^PLZ/, /^Ort/]) {
      expect(screen.getByLabelText(label).getAttribute('aria-required')).toBe('true');
    }
    expect(screen.getByTestId('box-address-hint').textContent).toContain('Quittung');
    fireEvent.click(screen.getByRole('button', { name: /Weiter/ }));
    expect(await screen.findByText('Bitte gib deine Adresse für die Quittung an.')).toBeTruthy();
    expect(screen.getByText('Bitte gib eine 4-stellige PLZ ein.')).toBeTruthy();
    expect(screen.getByText('Bitte gib deinen Ort ein.')).toBeTruthy();
    expect(screen.getByTestId('box-step-profile')).toBeTruthy();
  });

  it('zeigt keine Liste bestehender Kurse', async () => {
    db.tutor = tutorRow;
    db.courses = [courseRow];
    render(<KursInABoxWizard user={{ id: 'u1', name: 'Anna' }} />);
    await screen.findByTestId('box-step-idea');
    expect(screen.queryByText('Deine Kurse')).toBeNull();
    expect(screen.queryByText('Excel im Büro')).toBeNull();
  });

  it('Schritt 3 hat Titel, Beschreibung, Lernziele – aber keinen Untertitel und keinen Ablauf; nur 2 Ort-Optionen', async () => {
    db.tutor = tutorRow;
    render(<KursInABoxWizard user={{ id: 'u1', name: 'Anna' }} />);
    await screen.findByTestId('box-step-idea');
    fireEvent.change(screen.getByLabelText(/1\. Thema/), { target: { value: 'Excel für KMU' } });
    fireEvent.click(screen.getByText('Selbst ausfüllen'));
    await screen.findByTestId('box-step-review');
    expect(screen.getByLabelText('Titel')).toBeTruthy();
    expect(screen.getByLabelText('Beschreibung')).toBeTruthy();
    expect(screen.getByLabelText(/Lernziele/)).toBeTruthy();
    expect(screen.queryByLabelText('Untertitel')).toBeNull();
    expect(screen.queryByText('Ablauf')).toBeNull();
    expect(screen.queryByText(/Programmpunkt/)).toBeNull();
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(2);
    expect(screen.getByText('Vor Ort (eigener Raum / draussen)')).toBeTruthy();
    expect(screen.queryByText(/brauche noch einen Raum/)).toBeNull();
  });
});

describe('Dashboard: Kurs-in-a-Box-Kurse', () => {
  it('listet die eigenen Kurse mit Status', async () => {
    db.tutor = { id: 'tp1' };
    db.courses = [courseRow];
    render(<BoxCoursesList userId="u1" />);
    await waitFor(() => expect(screen.getByTestId('dashboard-box-courses')).toBeTruthy());
    expect(screen.getByText('Excel im Büro')).toBeTruthy();
    expect(screen.getByTestId('dashboard-box-courses').textContent).toMatch(/Sammelt Teilnehmende/);
    expect(screen.getByTestId('dashboard-box-courses').textContent).toMatch(/CHF 214/);
  });

  it('zeigt nichts ohne Kursleiter-Profil', async () => {
    render(<BoxCoursesList userId="u1" />);
    await new Promise((r) => setTimeout(r, 10));
    expect(screen.queryByTestId('dashboard-box-courses')).toBeNull();
  });
});
