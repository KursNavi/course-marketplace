import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';

vi.mock('../src/lib/siteConfig', () => ({
  BASE_URL: 'https://kursnavi.ch',
  // Canonical/og:url/JSON-LD nutzen bewusst die zentrale Env-Basis, nicht
  // window.location.origin (siehe src/lib/providerSeo.js).
  CANONICAL_BASE_URL: 'https://kursnavi.ch',
  buildCoursePath: (course) => `/courses/${course?.id}`,
}));

vi.mock('../src/lib/formatPrice', () => ({
  formatPriceCHF: (value) => String(value),
  getPriceLabel: (course) => `CHF ${course?.price ?? 0}`,
}));

const providerPayload = {
  provider: {
    name: 'ICH',
    slug: 'ich',
    description: 'Testprofil',
    logoUrl: '',
    websiteUrl: 'https://anbieter.example',
    location: { city: 'Zürich', canton: 'Zürich' },
    isVerified: true,
    courseCount: 1,
  },
  entitlements: { homepageLinkRel: 'nofollow noopener' },
  courses: [
    {
      id: 'course-1',
      title: 'Testkurs Auto',
      price: 20,
      canton: 'Zürich',
      created_at: '2026-03-14T12:00:00.000Z',
      all_categories: [
        {
          category_area: 'sprachen_privat',
          category_area_label: 'Sprachen',
          category_specialty: 'reisevorbereitung',
          category_specialty_label: 'Reisevorbereitung',
          is_primary: true,
        }
      ]
    }
  ]
};

import ProviderProfilePage from '../src/components/ProviderProfilePage';

describe('ProviderProfilePage', () => {
  beforeEach(() => {
    window.history.pushState({}, '', '/anbieter/ich');
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => providerPayload,
    });
  });

  it('loads provider data without cache and shows the taxonomy label', async () => {
    render(<ProviderProfilePage t={{}} setView={vi.fn()} setSelectedCourse={vi.fn()} />);

    await waitFor(() => expect(screen.getByText('ICH')).toBeInTheDocument());
    expect(screen.getByText('Reisevorbereitung')).toBeInTheDocument();
    expect(global.fetch).toHaveBeenCalledWith(
      '/api/provider?action=profile&slug=ich',
      expect.objectContaining({
        cache: 'no-store',
        headers: expect.objectContaining({ 'Cache-Control': 'no-cache' }),
      })
    );
  });

  it('shows the provider homepage link on the public profile', async () => {
    render(<ProviderProfilePage t={{}} setView={vi.fn()} setSelectedCourse={vi.fn()} />);

    const homepageLink = await screen.findByRole('link', { name: 'anbieter.example' });
    expect(homepageLink).toHaveAttribute('href', 'https://anbieter.example');
    expect(homepageLink).toHaveAttribute('rel', 'nofollow noopener');
  });

  it('zeigt bei Basic-Anbietern keine externen Links, aber den Anfrage-Hinweis', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ...providerPayload,
        provider: {
          ...providerPayload.provider,
          // Auch falls der Server die Felder doch mitliefern sollte:
          // ohne homepageLinkRel darf nichts davon klickbar sein.
          websiteUrl: 'https://basic.example',
          contactEmail: 'basic@anbieter.example',
          phone: '044 123 45 67',
          socialInstagram: 'https://instagram.com/basic',
        },
        entitlements: { tier: 'basic', isPaidProfile: false, homepageLinkRel: null },
      }),
    });

    const { container } = render(<ProviderProfilePage t={{}} setView={vi.fn()} setSelectedCourse={vi.fn()} />);

    await waitFor(() => expect(screen.getByText('ICH')).toBeInTheDocument());
    expect(screen.getByTestId('provider-inquiry-hint')).toHaveTextContent('Wähle unten einen Kurs aus, um unverbindlich anzufragen.');
    expect(screen.queryByText('Website besuchen')).not.toBeInTheDocument();
    expect(screen.queryByText('E-Mail senden')).not.toBeInTheDocument();
    expect(container.querySelector('a[href^="mailto:"]')).toBeNull();
    expect(container.querySelector('a[href^="tel:"]')).toBeNull();
    expect(container.querySelector('a[target="_blank"]')).toBeNull();
    expect(screen.getByText('Testkurs Auto')).toBeInTheDocument();
  });

  it('zeigt bei bezahlten Anbietern keinen Anfrage-Hinweis', async () => {
    render(<ProviderProfilePage t={{}} setView={vi.fn()} setSelectedCourse={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('ICH')).toBeInTheDocument());
    expect(screen.queryByTestId('provider-inquiry-hint')).not.toBeInTheDocument();
    expect(screen.getByText('Website besuchen')).toBeInTheDocument();
  });

  it('sets SEO meta tags after provider loads', async () => {
    render(<ProviderProfilePage t={{}} setView={vi.fn()} setSelectedCourse={vi.fn()} />);

    await waitFor(() => expect(screen.getByText('ICH')).toBeInTheDocument());

    // SEO effects run asynchronously after render — wrap in waitFor to avoid CI timing races
    await waitFor(() => {
      expect(document.title).toBe('ICH – Kurse & Workshops in Zürich | KursNavi');
      expect(document.querySelector('meta[name="description"]')?.content).toBe('Testprofil');
      expect(document.querySelector('link[rel="canonical"]')?.href).toBe('https://kursnavi.ch/anbieter/ich');
      expect(document.querySelector('meta[name="robots"]')?.content).toBeTruthy();
      expect(document.querySelector('meta[property="og:type"]')?.content).toBe('website');
      expect(document.querySelector('script[data-schema="provider"]')).toBeTruthy();
    });
  });

  it('sets noindex robots tag when provider is not found', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({ error: 'Not found' }),
    });

    render(<ProviderProfilePage t={{}} setView={vi.fn()} setSelectedCourse={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('Anbieter nicht gefunden')).toBeInTheDocument();
      expect(document.querySelector('meta[name="robots"]')?.content).toBe('noindex,nofollow');
    });
  });

  it('opens the course detail when a listed course is clicked', async () => {
    const setView = vi.fn();
    const setSelectedCourse = vi.fn();

    render(<ProviderProfilePage t={{}} setView={setView} setSelectedCourse={setSelectedCourse} />);

    const courseTitle = await screen.findByText('Testkurs Auto');
    fireEvent.click(courseTitle);

    expect(setView).toHaveBeenCalledWith('detail');
    expect(setSelectedCourse).toHaveBeenCalledWith(expect.objectContaining({ id: 'course-1' }));
    expect(window.location.pathname).toBe('/courses/course-1');
  });

  it('zeigt "Verifiziert"-Badge für verifizierten Anbieter', async () => {
    render(<ProviderProfilePage t={{}} setView={vi.fn()} setSelectedCourse={vi.fn()} />);

    await waitFor(() => expect(screen.getByText('ICH')).toBeInTheDocument());
    // isVerified=true in providerPayload → "Verifiziert" appears in badge pill AND info section
    expect(screen.getAllByText('Verifiziert').length).toBeGreaterThanOrEqual(1);
  });

  it('zeigt kein "Featured"-Badge für Standard-Anbieter (entitlements leer)', async () => {
    render(<ProviderProfilePage t={{}} setView={vi.fn()} setSelectedCourse={vi.fn()} />);

    await waitFor(() => expect(screen.getByText('ICH')).toBeInTheDocument());
    // entitlements={} → isFeatured=undefined → neither "Featured" nor "Hervorgehoben"
    expect(screen.queryByText('Featured')).not.toBeInTheDocument();
    expect(screen.queryByText('Hervorgehoben')).not.toBeInTheDocument();
  });

  it('zeigt kein Paketstatus-Badge ("Hervorgehoben"/"Featured") für Enterprise-Anbieter', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ...providerPayload,
        entitlements: { isFeatured: true },
      }),
    });

    render(<ProviderProfilePage t={{}} setView={vi.fn()} setSelectedCourse={vi.fn()} />);

    await waitFor(() => expect(screen.getByText('ICH')).toBeInTheDocument());
    expect(screen.queryByText('Hervorgehoben')).not.toBeInTheDocument();
    expect(screen.queryByText('Featured')).not.toBeInTheDocument();
  });

  it('zeigt kein "Verifiziert"-Badge für nicht verifizierten Anbieter', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ...providerPayload,
        provider: { ...providerPayload.provider, isVerified: false },
      }),
    });

    render(<ProviderProfilePage t={{}} setView={vi.fn()} setSelectedCourse={vi.fn()} />);

    await waitFor(() => expect(screen.getByText('ICH')).toBeInTheDocument());
    expect(screen.queryByText('Verifiziert')).not.toBeInTheDocument();
  });

  it('zeigt das Anbieter-Coverbild ohne Zuschnitt', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ...providerPayload,
        provider: {
          ...providerPayload.provider,
          coverImageUrl: 'https://anbieter.example/cover.jpg',
        },
      }),
    });

    render(<ProviderProfilePage t={{}} setView={vi.fn()} setSelectedCourse={vi.fn()} />);

    const coverImage = await screen.findByRole('img', { name: 'ICH Cover' });
    expect(coverImage).toHaveAttribute('src', 'https://anbieter.example/cover.jpg');
    expect(coverImage).toHaveClass('w-full', 'h-auto', 'object-contain', 'max-h-[320px]');
    expect(coverImage).not.toHaveClass('object-cover');
  });
});
