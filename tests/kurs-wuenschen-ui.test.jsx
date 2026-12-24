/**
 * «Kurs wünschen» im Browser:
 *  - /kurs-wuenschen: Suchbegriff aus ?q=, Pflichtfelder, Honeypot-Feld,
 *    Hinweistext am Button, offene Wünsche + «Möchte ich auch! (+1)»
 *  - /kurs-erstellen?wunsch=<token>: Banner, Schritt 2 & 3 vorausgefüllt,
 *    Veröffentlichen erfüllt den Wunsch (Vorab-Reservationen), Link bleibt
 *    über den Login erhalten
 *  - Admin-Tab «Kurs-Wünsche»: Freigeben, KI-Entwurf & Übergabe-Link
 *  - Hilfsfunktionen (Pfade, Nachricht, Entwurf → Formular)
 */
import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';

const db = vi.hoisted(() => ({ tutor: null, publishedCourse: null, inserts: [], session: { access_token: 't' } }));

vi.mock('../src/lib/supabase', () => {
  const query = (table) => {
    const state = {};
    const result = () => {
      if (table === 'tutor_profiles') return { data: db.tutor, error: null };
      if (table === 'profiles') return { data: null, error: null };
      if (table === 'box_courses' && state.insert) return { data: db.publishedCourse, error: null };
      return { data: [], error: null };
    };
    const chain = {
      select: () => chain,
      insert: (row) => { state.insert = row; db.inserts.push({ table, row }); return chain; },
      update: () => chain,
      eq: () => chain,
      in: () => chain,
      order: () => Promise.resolve(result()),
      single: () => Promise.resolve(result()),
      maybeSingle: () => Promise.resolve(result()),
      then: (resolve, reject) => Promise.resolve(result()).then(resolve, reject),
    };
    return chain;
  };
  return {
    supabase: {
      from: vi.fn(query),
      rpc: vi.fn(async () => ({ data: null, error: null })),
      auth: { getSession: vi.fn(async () => ({ data: { session: db.session } })) },
      storage: { from: () => ({ upload: async () => ({ error: null }), list: async () => ({ data: [] }), getPublicUrl: () => ({ data: { publicUrl: 'https://x/a.jpg' } }) }) },
    },
  };
});

import KursWuenschenPage from '../src/components/KursWuenschenPage';
import KursInABoxWizard from '../src/components/KursInABoxWizard';
import AdminCourseWishes from '../src/components/admin/AdminCourseWishes';
import { readStored } from '../src/lib/safeStorage';
import { POST_LOGIN_KURS_IN_A_BOX_KEY, resolvePostLoginKursInABoxPath } from '../src/lib/kursInABox';
import {
  buildCourseWishPath,
  buildHandoverMessage,
  wishDraftToCourseFields,
  wishPromptVariant,
  WISH_SUBMIT_HINT,
} from '../src/lib/courseWish';
import { readWishToken, WISH_TOKEN_STORAGE_KEY } from '../src/lib/courseWishClient';

const TOKEN = 'W'.repeat(43);
const fetchCalls = [];

function mockFetch(routes) {
  const fn = vi.fn(async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    fetchCalls.push({ url, method: init.method || 'GET', body, headers: init.headers || {} });
    const key = body?.action || (String(url).includes('handover=') ? 'handover' : 'list');
    const [status, payload] = routes[key] || [404, { error: 'nf' }];
    return { ok: status < 400, status, json: async () => payload };
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

beforeEach(() => {
  fetchCalls.length = 0;
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Object.assign(db, { tutor: null, publishedCourse: null, inserts: [], session: { access_token: 't' } });
  window.history.pushState({}, '', '/');
});

// ---------------------------------------------------------------------------

describe('/kurs-wuenschen', () => {
  const WISHES = [{
    id: '33333333-3333-4333-8333-333333333333', title_wish: 'Python für Einsteiger', details: 'Abends', location_mode: 'in_person',
    canton: 'BE', budget_band: '250_500', group_size_bucket: '5_plus', supporter_count: 2, created_at: '2026-12-20T10:00:00Z',
  }];

  it('übernimmt den Suchbegriff, prüft Pflichtfelder und sendet den Wunsch (mit Honeypot-Feld)', async () => {
    window.history.pushState({}, '', '/kurs-wuenschen?q=Excel%20Pivot');
    mockFetch({ list: [200, { wishes: [] }], create: [201, { ok: true, message: 'Danke! Dein Kurs-Wunsch ist angekommen.' }] });
    render(<KursWuenschenPage />);
    expect(screen.getByLabelText(/1\. Was möchtest du lernen/).value).toBe('Excel Pivot');
    expect(screen.getByTestId('wish-submit-hint').textContent).toBe(WISH_SUBMIT_HINT);
    expect(document.title).toContain('Kurs wünschen');

    fireEvent.click(screen.getByTestId('wish-submit'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(/Budget/);

    fireEvent.click(within(screen.getByTestId('wish-location')).getByText('Vor Ort'));
    fireEvent.change(screen.getByLabelText('Kanton'), { target: { value: 'ZH' } });
    fireEvent.click(within(screen.getByTestId('wish-budget')).getByText('CHF 100–250'));
    fireEvent.click(within(screen.getByTestId('wish-group')).getByText('Team / Gruppe (5+)'));
    fireEvent.change(screen.getByLabelText(/5\. Vorname/), { target: { value: 'Lea' } });
    fireEvent.change(screen.getByLabelText('E-Mail'), { target: { value: 'lea@example.ch' } });
    fireEvent.click(screen.getByTestId('wish-submit'));

    expect(await screen.findByTestId('wish-submit-success')).toBeTruthy();
    const sent = fetchCalls.find((c) => c.body?.action === 'create').body;
    expect(sent).toMatchObject({
      title_wish: 'Excel Pivot', location_mode: 'in_person', canton: 'ZH', budget_band: '100_250',
      group_size_bucket: '5_plus', name: 'Lea', email: 'lea@example.ch', website: '',
    });
  });

  it('zeigt offene Wünsche ohne persönliche Daten und zählt «+1» sofort hoch', async () => {
    window.history.pushState({}, '', '/kurs-wuenschen');
    mockFetch({ list: [200, { wishes: WISHES }], support: [201, { ok: true, supporter_count: 3, message: 'Danke, du bist dabei!' }] });
    render(<KursWuenschenPage />);
    const card = await screen.findByTestId('wish-card');
    expect(card.textContent).toContain('Python für Einsteiger');
    expect(card.textContent).toContain('Vor Ort · BE');
    expect(card.textContent).toContain('CHF 250–500');
    expect(card.textContent).toContain('Team / Gruppe (5+)');
    expect(within(card).getByTestId('wish-count').textContent).toBe('2 Interessierte');

    fireEvent.click(within(card).getByTestId('wish-plus-one'));
    fireEvent.change(within(card).getByLabelText('Vorname'), { target: { value: 'Marco' } });
    fireEvent.change(within(card).getByLabelText('E-Mail'), { target: { value: 'marco@example.ch' } });
    fireEvent.click(within(card).getByRole('button', { name: /Dabei sein/ }));
    expect(await within(card).findByTestId('wish-support-success')).toBeTruthy();
    expect(within(card).getByTestId('wish-count').textContent).toBe('3 Interessierte');
    expect(fetchCalls.find((c) => c.body?.action === 'support').body).toMatchObject({ request_id: WISHES[0].id, name: 'Marco', email: 'marco@example.ch' });
  });
});

// ---------------------------------------------------------------------------

const tutorRow = {
  id: 'tp1', display_name: 'Anna', headline: null, bio: 'Ehemalige Dozentin mit Praxis.', linkedin_url: null,
  cv_file_path: null, address_line: 'Weg 1', postal_code: '6003', city: 'Luzern',
  legal_self_responsibility_accepted_at: '2026-12-18T10:00:00Z', verification_status: 'pending',
};
const PREVIEW = {
  wish: { title_wish: 'ChatGPT für HR', details: null, location_mode: 'in_person', canton: 'ZH', budget_band: '100_250', group_size_bucket: '2_3', supporter_count: 3 },
  draft: {
    title: 'ChatGPT im HR-Alltag', description: 'Ein praxisnaher Kurs für HR-Teams.', learning_outcomes: ['Prompts schreiben', 'Inserate entwerfen'],
    topic_area: 'ki_praxis', duration_minutes: 120, session_count: 1, tutor_price_chf: 190, target_audience: 'HR-Fachleute',
  },
};

describe('/kurs-erstellen?wunsch=<token>', () => {
  it('Banner + vorausgefüllte Schritte; Veröffentlichen legt Vorab-Reservationen an', async () => {
    window.history.pushState({}, '', `/kurs-erstellen?wunsch=${TOKEN}`);
    db.tutor = tutorRow;
    db.publishedCourse = { id: '44444444-4444-4444-8444-444444444444', slug: 'chatgpt-im-hr-alltag-x1', title: 'ChatGPT im HR-Alltag', status: 'gathering', display_price_chf: 203, tutor_price_chf: 190 };
    mockFetch({ handover: [200, PREVIEW], fulfill: [200, { ok: true, reserved: 2, waitlist: 1, existing: 0, notified: 3 }] });
    render(<KursInABoxWizard user={{ id: 'u1', name: 'Anna' }} />);

    const banner = await screen.findByTestId('box-wish-banner');
    expect(banner.textContent).toContain('Kurs-Wunsch übernehmen: 3 Interessierte warten bereits auf diesen Kurs!');
    expect(banner.textContent).toContain('Alle Angaben sind vorausgefüllt – passe bei Bedarf an und wähle dein Datum.');
    expect(banner.textContent).not.toContain('@');

    await screen.findByTestId('box-step-review');
    expect(screen.getByLabelText('Titel').value).toBe('ChatGPT im HR-Alltag');
    expect(screen.getByLabelText('Beschreibung').value).toBe('Ein praxisnaher Kurs für HR-Teams.');
    expect(screen.getByLabelText(/Lernziele/).value).toBe('Prompts schreiben\nInserate entwerfen');
    expect(screen.getByLabelText('Themenbereich').value).toBe('ki_praxis');
    expect(screen.getByTestId('box-price-input').value).toBe('190');
    expect(screen.getByLabelText('Kanton').value).toBe('ZH');
    expect(screen.getByLabelText('Vor Ort (eigener Raum / draussen)').checked).toBe(true);

    // Schritt 2 ist ebenfalls vorausgefüllt
    fireEvent.click(screen.getByTestId('box-step-link-2'));
    expect(screen.getByLabelText(/1\. Thema/).value).toBe('ChatGPT für HR');
    expect(screen.getByLabelText(/2\. Zielgruppe/).value).toBe('HR-Fachleute');
    fireEvent.click(screen.getByText('Selbst ausfüllen'));
    await screen.findByTestId('box-step-review');

    fireEvent.change(screen.getByLabelText(/Kursort/), { target: { value: 'Bahnhofstrasse 1, Zürich' } });
    fireEvent.click(screen.getByTestId('box-publish'));

    const done = await screen.findByTestId('box-wish-fulfilled');
    expect(done.textContent).toContain('3 Interessierte aus dem Kurs-Wunsch haben jetzt einen kostenlos vorgemerkten Platz');
    const fulfil = fetchCalls.find((c) => c.body?.action === 'fulfill');
    expect(fulfil.body).toEqual({ action: 'fulfill', token: TOKEN, course_id: db.publishedCourse.id });
    expect(fulfil.headers.Authorization).toBe('Bearer t');
    expect(db.inserts.find((i) => i.table === 'box_courses').row).toMatchObject({ title: 'ChatGPT im HR-Alltag', canton: 'ZH', status: 'gathering' });
    expect(window.localStorage.getItem(WISH_TOKEN_STORAGE_KEY)).toBeNull();
  });

  it('ohne Login: Banner sichtbar und ?wunsch= bleibt über den Login erhalten', async () => {
    window.history.pushState({}, '', `/kurs-erstellen?wunsch=${TOKEN}`);
    db.session = null;
    mockFetch({ handover: [200, PREVIEW] });
    render(<KursInABoxWizard user={null} />);
    expect(await screen.findByTestId('box-wish-banner')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Anmelden \/ Konto erstellen/ }));
    expect(readStored(POST_LOGIN_KURS_IN_A_BOX_KEY)).toBe(`/kurs-erstellen?wunsch=${TOKEN}`);
    expect(window.location.pathname).toBe('/login');
    // Nach dem Login: AuthView führt genau dorthin zurück
    expect(resolvePostLoginKursInABoxPath(readStored(POST_LOGIN_KURS_IN_A_BOX_KEY))).toBe(`/kurs-erstellen?wunsch=${TOKEN}`);
    // Auch ohne ?wunsch= in der Adresse ist der Code noch gemerkt (z. B. nach Registrierung)
    expect(readWishToken('')).toBe(TOKEN);
  });

  it('bereits übernommener Wunsch: Hinweis statt Vorausfüllen', async () => {
    window.history.pushState({}, '', `/kurs-erstellen?wunsch=${TOKEN}`);
    db.tutor = tutorRow;
    mockFetch({ handover: [410, { error: 'Dieser Kurs-Wunsch wurde bereits übernommen.', code: 'already_fulfilled' }] });
    render(<KursInABoxWizard user={{ id: 'u1', name: 'Anna' }} />);
    expect((await screen.findByTestId('box-wish-banner-error')).textContent).toContain('bereits übernommen');
    expect(screen.getByTestId('box-step-idea')).toBeTruthy();
    expect(window.localStorage.getItem(WISH_TOKEN_STORAGE_KEY)).toBeNull();
  });
});

// ---------------------------------------------------------------------------

describe('Admin-Tab «Kurs-Wünsche»', () => {
  const ADMIN_WISHES = [
    { id: '55555555-5555-4555-8555-555555555555', title_wish: 'Teamevent Kochen', details: null, location_mode: 'in_person', canton: 'LU', budget_band: 'flexible', group_size_bucket: '5_plus', status: 'pending', supporter_count: 1, has_handover: false, created_at: '2026-12-20T10:00:00Z' },
    { id: '66666666-6666-4666-8666-666666666666', title_wish: 'ChatGPT für HR', details: 'Einsteiger', location_mode: 'online', canton: null, budget_band: '100_250', group_size_bucket: '1', status: 'approved', supporter_count: 3, has_handover: false, created_at: '2026-12-19T10:00:00Z' },
  ];

  it('zeigt Wünsche mit Anzahl, Freigeben und KI-Entwurf & Übergabe-Link mit Kopierknöpfen', async () => {
    const url = `https://kursnavi.ch/kurs-erstellen?wunsch=${TOKEN}`;
    mockFetch({
      'admin-list': [200, { wishes: ADMIN_WISHES }],
      'admin-status': [200, { ok: true, status: 'approved' }],
      'admin-handover': [200, { ok: true, url, message: `Auf KursNavi wünschen sich gerade 3 Interessierte genau diesen Kurs … ${url}`, draft: PREVIEW.draft, ai: true, supporter_count: 3 }],
    });
    const notify = vi.fn();
    render(<AdminCourseWishes showNotification={notify} />);
    const rows = await screen.findAllByTestId('admin-wish-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('Möglicher Teamevent');
    expect(within(rows[1]).getByTestId('admin-wish-count').textContent).toBe('3 Interessierte');

    fireEvent.click(within(rows[0]).getByTestId('admin-wish-approve'));
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.stringContaining('Freigegeben')));
    expect(fetchCalls.find((c) => c.body?.action === 'admin-status').body).toMatchObject({ request_id: ADMIN_WISHES[0].id, status: 'approved' });

    fireEvent.click(within(rows[1]).getByTestId('admin-wish-handover-btn'));
    const panel = await screen.findByTestId('admin-wish-handover');
    expect(within(panel).getByTestId('admin-wish-link').textContent).toBe(url);
    expect(within(panel).getByTestId('admin-wish-message').value).toContain('3 Interessierte');
    expect(within(panel).getByTestId('admin-wish-copy-link')).toBeTruthy();
    expect(within(panel).getByTestId('admin-wish-copy-message')).toBeTruthy();
    expect(fetchCalls.every((c) => c.headers.Authorization === 'Bearer t')).toBe(true);
  });
});

// ---------------------------------------------------------------------------

describe('Hilfsfunktionen', () => {
  it('Karte bei 0–3 Treffern, sonst Balken; Link mit Suchbegriff', () => {
    expect([0, 1, 3, 4, 50].map(wishPromptVariant)).toEqual(['card', 'card', 'card', 'bar', 'bar']);
    expect(buildCourseWishPath('  Yoga   am Morgen ')).toBe('/kurs-wuenschen?q=Yoga%20am%20Morgen');
    expect(buildCourseWishPath('')).toBe('/kurs-wuenschen');
  });

  it('Anfrage-Nachricht nach Vorgabe', () => {
    const message = buildHandoverMessage({
      wish: { title_wish: 'ChatGPT für HR', location_mode: 'in_person', canton: 'ZH', budget_band: '250_500', group_size_bucket: '5_plus' },
      supporterCount: 4,
      url: 'https://kursnavi.ch/kurs-erstellen?wunsch=x',
    });
    expect(message).toContain('Auf KursNavi wünschen sich gerade 4 Interessierte genau diesen Kurs (ChatGPT für HR, Vor Ort · ZH, Budget CHF 250–500)');
    expect(message).toContain('Hier ist der fertige Entwurf – Sie müssen nur noch Datum & Preis bestätigen: https://kursnavi.ch/kurs-erstellen?wunsch=x');
    expect(message).toContain('Teamevent');
  });

  it('Entwurf → Formularfelder (Online bleibt online, Dauer auf Auswahl gerundet)', () => {
    expect(wishDraftToCourseFields({ title: 'A', duration_minutes: 100, session_count: 3, tutor_price_chf: 333 }, { location_mode: 'online', canton: 'ZH' }))
      .toMatchObject({ title: 'A', duration_minutes: 90, session_count: 3, location_mode: 'online', canton: '', tutor_price_chf: 333 });
  });

  it('Login-Rücksprung nimmt nur Wizard-Pfade an', () => {
    expect(resolvePostLoginKursInABoxPath('1')).toBe('/kurs-erstellen');
    expect(resolvePostLoginKursInABoxPath('https://evil.example/kurs-erstellen')).toBe('/kurs-erstellen');
    expect(resolvePostLoginKursInABoxPath('/kurs-erstellen?wunsch=abc_-1')).toBe('/kurs-erstellen?wunsch=abc_-1');
  });
});
