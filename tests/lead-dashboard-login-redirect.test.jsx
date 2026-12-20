/**
 * Direktlink /dashboard?tab=anfragen ohne Login:
 *   ausgeloggt öffnen → Login-Seite → Passwort-Login → Dashboard, Bereich
 *   «Abonnement & Anfragen» (dashView 'subscription') mit «Deine Anfragen».
 *
 * Läuft über die echte App und das echte Login-Formular. Nur Supabase, Layout,
 * Startseite und das (sehr grosse) Dashboard sind ersetzt — der Dashboard-Ersatz
 * liest den gemerkten Bereich mit demselben Helfer wie das echte Dashboard.
 */
import React, { useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const auth = vi.hoisted(() => ({
  session: null,
  listener: null,
  metadata: {},
  profileRole: 'teacher',
}));

function makeQuery(table) {
  let single = false;
  const result = () => {
    if (table === 'profiles' && single) {
      return { data: { role: auth.profileRole, package_tier: 'basic', preferred_language: 'de', email: 'lis@example.com', full_name: 'Lis Atelier' }, error: null };
    }
    return { data: single ? null : [], error: null, count: 0 };
  };
  const q = new Proxy({}, {
    get(_target, prop) {
      if (prop === 'then') return (resolve, reject) => Promise.resolve(result()).then(resolve, reject);
      if (prop === 'single' || prop === 'maybeSingle') {
        return () => { single = true; return q; };
      }
      return () => q;
    },
  });
  return q;
}

vi.mock('../src/lib/supabase', () => ({
  supabase: {
    from: (table) => makeQuery(table),
    rpc: async () => ({ data: null, error: null }),
    storage: { from: () => ({ getPublicUrl: () => ({ data: { publicUrl: '' } }) }) },
    auth: {
      getSession: async () => ({ data: { session: auth.session } }),
      getUser: async () => ({ data: { user: auth.session?.user || null }, error: null }),
      onAuthStateChange: (callback) => {
        auth.listener = callback;
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
      signInWithPassword: async ({ email }) => {
        const user = { id: '9d587fd1-815d-4c63-9f9b-2b97c5d1e748', email, user_metadata: auth.metadata };
        auth.session = { access_token: 'jwt', user };
        setTimeout(() => auth.listener?.('SIGNED_IN', auth.session), 0);
        return { data: { user, session: auth.session }, error: null };
      },
      signOut: async () => ({ error: null }),
    },
  },
}));

vi.mock('../src/components/Layout', () => ({
  Navbar: () => <div data-testid="navbar">Navbar</div>,
  Footer: () => <div data-testid="footer">Footer</div>,
}));

vi.mock('../src/components/Home', () => ({
  Home: () => <div data-testid="home-page">Home</div>,
}));

vi.mock('../src/components/Dashboard', async () => {
  const { takeDashboardOpenTab } = await import('../src/lib/dashboardTab.js');
  return {
    default: function DashboardStub() {
      const [dashView] = useState(() => takeDashboardOpenTab('overview'));
      return <div data-testid="dashboard" data-view={dashView}>Dashboard</div>;
    },
  };
});

async function renderAppAt(url) {
  window.history.replaceState({}, '', url);
  // App.jsx wertet den Direktlink beim Laden des Moduls aus.
  vi.resetModules();
  const { default: App } = await import('../src/App.jsx');
  return render(<App />);
}

async function loginWithPassword() {
  const email = await screen.findByLabelText(/E-Mail/i, {}, { timeout: 5000 });
  fireEvent.change(email, { target: { value: 'lis@example.com' } });
  fireEvent.change(screen.getByLabelText(/^Passwort$/i), { target: { value: 'geheim123' } });
  const form = email.closest('form');
  await act(async () => { fireEvent.submit(form); });
}

describe('Direktlink «Deine Anfragen» über das Login', () => {
  beforeEach(() => {
    auth.session = null;
    auth.listener = null;
    sessionStorage.clear();
    localStorage.clear();
  });

  it.each([
    ['Anbieter (Rolle im Login-Konto)', { role: 'teacher', full_name: 'Lis Atelier' }, 'teacher'],
    ['Konto ohne Rolle im Login-Konto (z. B. Admin, Rolle nur im Profil)', {}, 'admin'],
  ])('%s: ausgeloggt /dashboard?tab=anfragen → Login → direkt «Deine Anfragen»', async (_label, metadata, profileRole) => {
    auth.metadata = metadata;
    auth.profileRole = profileRole;
    await renderAppAt('/dashboard?tab=anfragen');

    // Ausgeloggt: Login statt Startseite, Ziel bleibt gemerkt.
    await waitFor(() => expect(window.location.pathname).toBe('/login'), { timeout: 5000 });
    expect(screen.queryByTestId('home-page')).not.toBeInTheDocument();
    expect(sessionStorage.getItem('dashOpenTab')).toBe('subscription');

    await loginWithPassword();

    const dashboard = await screen.findByTestId('dashboard', {}, { timeout: 5000 });
    expect(dashboard).toHaveAttribute('data-view', 'subscription');
    expect(window.location.pathname).toBe('/dashboard');
    expect(screen.queryByTestId('home-page')).not.toBeInTheDocument();
    // Ziel wurde genau einmal verwendet.
    expect(sessionStorage.getItem('dashOpenTab')).toBeNull();
  });

  it('bereits eingeloggt: /dashboard?tab=anfragen öffnet direkt «Deine Anfragen»', async () => {
    auth.metadata = { role: 'teacher' };
    auth.session = { access_token: 'jwt', user: { id: 'u1', email: 'lis@example.com', user_metadata: auth.metadata } };
    await renderAppAt('/dashboard?tab=anfragen');
    const dashboard = await screen.findByTestId('dashboard', {}, { timeout: 5000 });
    expect(dashboard).toHaveAttribute('data-view', 'subscription');
    expect(window.location.pathname).toBe('/dashboard');
    expect(window.location.search).toBe('');
  });

  it('normales Login ohne Direktlink: Lernende landen wie bisher auf der Startseite', async () => {
    auth.metadata = { role: 'student' };
    auth.profileRole = 'student';
    await renderAppAt('/login');
    await loginWithPassword();
    await waitFor(() => expect(screen.getByTestId('home-page')).toBeInTheDocument(), { timeout: 5000 });
  });
});
