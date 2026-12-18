import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor, cleanup } from '@testing-library/react';

// ---------------------------------------------------------------------------
// Regression: Termine im Anbieter-Kurseditor gingen beim Speichern verloren.
//
// Native input[type="date"] fields showed the picked value while the React
// `events` state kept an older snapshot, so `validEvents` was built from stale
// (or empty) dates. After saving and reloading the Termine were gone again.
//
// This test drives the real TeacherForm: it types several Startdaten, checks
// that the "Mindestens ein Termin mit Datum" hint disappears, saves, and then
// re-mounts the editor from what actually landed in course_events — the
// component equivalent of a full page reload.
// ---------------------------------------------------------------------------

// --- In-memory stand-in for the Supabase tables the save path touches -------
const db = {
    courses: [],
    course_events: [],
    course_locations: [],
    course_category_assignments: []
};
let nextEventId = 1000;
let restoreCourseFormatAfterRelatedWrite = false;
let ignoreCourseUpdates = false;

const matches = (row, filters) => filters.every(([kind, col, val]) => (
    kind === 'in' ? val.includes(row[col]) : row[col] === val
));

const runQuery = (state) => {
    const table = db[state.table];
    if (!table) return { data: null, error: { message: `unknown table ${state.table}` } };

    if (state.op === 'select') {
        return { data: table.filter(row => matches(row, state.filters)), error: null };
    }
    if (state.op === 'delete') {
        const kept = table.filter(row => !matches(row, state.filters));
        db[state.table] = kept;
        return { data: null, error: null };
    }
    if (state.op === 'update') {
        if (state.table === 'courses' && ignoreCourseUpdates) {
            return { data: [], error: null };
        }
        const updated = [];
        table.forEach(row => {
            if (matches(row, state.filters)) {
                Object.assign(row, state.payload);
                updated.push(row);
            }
        });
        return { data: updated, error: null };
    }
    if (state.op === 'insert') {
        const rows = Array.isArray(state.payload) ? state.payload : [state.payload];
        const inserted = rows.map(row => ({ id: row.id ?? nextEventId++, ...row }));
        table.push(...inserted);
        if (restoreCourseFormatAfterRelatedWrite && state.table === 'course_category_assignments') {
            const courseId = inserted[0]?.course_id;
            const course = db.courses.find(row => row.id === courseId);
            if (course) course.privat_kursart = 'wochenkurs';
        }
        return { data: inserted, error: null };
    }
    return { data: null, error: null };
};

const makeBuilder = (table) => {
    const state = { table, op: null, payload: null, filters: [] };
    const builder = {
        select() { state.op = state.op || 'select'; return builder; },
        insert(payload) { state.op = 'insert'; state.payload = payload; return builder; },
        update(payload) { state.op = 'update'; state.payload = payload; return builder; },
        delete() { state.op = 'delete'; return builder; },
        eq(col, val) { state.filters.push(['eq', col, val]); return builder; },
        in(col, vals) { state.filters.push(['in', col, vals]); return builder; },
        single() { state.single = true; return builder; },
        maybeSingle() { state.maybeSingle = true; return builder; },
        then(resolve, reject) {
            const result = runQuery(state);
            if (state.single || state.maybeSingle) {
                result.data = Array.isArray(result.data) ? (result.data[0] || null) : result.data;
            }
            return Promise.resolve(result).then(resolve, reject);
        }
    };
    return builder;
};

vi.mock('../src/lib/supabase', () => ({
    supabase: {
        from: (table) => makeBuilder(table),
        auth: { getSession: async () => ({ data: { session: { access_token: 'test-token' } } }) }
    }
}));

vi.mock('../src/hooks/useTaxonomy', () => ({
    useTaxonomy: () => ({
        loading: false,
        taxonomy: null,
        types: [],
        areas: [],
        specialties: [],
        focuses: [],
        isV2: false,
        getAreas: () => [],
        getSpecialties: () => [],
        getSpecialtyObjects: () => [],
        getFocuses: () => []
    })
}));

vi.mock('../src/lib/imageUtils', () => ({
    DEFAULT_COURSE_IMAGE: 'https://example.test/default.jpg',
    computeImageHash: async () => 'hash',
    getExistingImageByHash: async () => null,
    uploadImageWithHash: async () => 'https://example.test/uploaded.jpg',
    getUserCourseImages: async () => [],
    deleteImageFromLibrary: async () => ({}),
    isUnsplashUrl: () => false,
    importUnsplashImage: async (url) => url
}));

vi.mock('../src/lib/courseRefresh', () => ({
    refreshCoursesAfterMutation: async () => {}
}));

vi.mock('browser-image-compression', () => ({ default: async (file) => file }));

const { default: TeacherForm } = await import('../src/components/TeacherForm.jsx');

const COURSE_ID = 1;
const USER_ID = 'user-1';

const baseCourse = {
    id: COURSE_ID,
    user_id: USER_ID,
    title: 'Töpferkurs für Einsteiger',
    description: 'Ein Kurs zum Ausprobieren.',
    keywords: 'töpfern, keramik',
    booking_type: 'lead',
    status: 'draft',
    category_type: 'privat',
    category_area: 'Kreativ',
    category_specialty: 'Töpfern',
    category_focus: '',
    image_url: 'https://example.test/course.jpg',
    languages: ['Deutsch'],
    delivery_types: ['presence']
};

const renderEditor = (courseEvents, courseOverrides = {}, formOverrides = {}) => render(
    <TeacherForm
        t={{ btn_back_dash: 'Zurück', edit_course: 'Kurs bearbeiten', create_course: 'Kurs erstellen', success_msg: 'Gespeichert' }}
        setView={() => {}}
        user={{ id: USER_ID, name: 'Test Anbieter' }}
        initialData={{ ...baseCourse, ...courseOverrides, course_events: courseEvents }}
        fetchCourses={() => {}}
        showNotification={() => {}}
        setEditingCourse={() => {}}
        {...formOverrides}
    />
);

// Re-reads course_events from the fake DB — this is what a full page reload
// would hand back to the editor.
const reloadEventsFromDb = () => db.course_events
    .filter(ev => ev.course_id === COURSE_ID)
    .map(ev => ({ ...ev }));

// The Termin labels are not wired to their inputs via htmlFor, so resolve each
// input through its label's wrapper instead of guessing at DOM order.
const inputsForLabel = (labelText) => screen
    .queryAllByText(labelText)
    .map(label => label.parentElement.querySelector('input'))
    .filter(Boolean);

describe('TeacherForm – Hinweis zu Suchbegriffen', () => {
    beforeEach(() => {
        cleanup();
        vi.unstubAllGlobals();
        db.courses = [{ ...baseCourse }];
        db.course_events = [];
        db.course_locations = [];
        db.course_category_assignments = [];
        restoreCourseFormatAfterRelatedWrite = false;
    });

    it('erklärt die Suchlogik und enthält ein Beispiel für irrelevante Treffer', async () => {
        renderEditor([]);

        // Seit 17.12.2026 unter «Weitere Details (optional)» — standardmässig zugeklappt.
        await waitFor(() => expect(screen.getByTestId('toggle-optional-details')).toBeInTheDocument());
        expect(screen.queryByRole('textbox', { name: /Suchbegriffe für die Suche/i })).not.toBeInTheDocument();
        await act(async () => { fireEvent.click(screen.getByTestId('toggle-optional-details')); });

        const keywordsInput = await screen.findByRole('textbox', { name: /Suchbegriffe für die Suche/i });
        expect(keywordsInput).toHaveAttribute('aria-describedby', 'course-keywords-hint');
        expect(screen.getByText(/Damit keine irrelevanten Kurse erscheinen/i)).toBeInTheDocument();
        expect(screen.getByText(/nicht die Kursbeschreibung/i)).toBeInTheDocument();
        expect(screen.getByText(/Fotokurs.*Kaffee und Gipfeli.*bei «Kaffee» erscheinen/i)).toBeInTheDocument();
        expect(screen.getByText(/automatisch 5–8 passende Suchbegriffe/i)).toBeInTheDocument();
    });
});

const startDateInputs = () => inputsForLabel('Startdatum');
const endDateInputs = () => inputsForLabel('Enddatum (optional)');

describe('TeacherForm – Termine (start_date/end_date) reach the state and survive a reload', () => {
    beforeEach(() => {
        cleanup();
        vi.unstubAllGlobals();
        vi.spyOn(window, 'alert').mockImplementation(() => {});
        db.courses = [{ ...baseCourse }];
        db.course_events = [
            { id: 1, course_id: COURSE_ID, start_date: '2026-09-01', end_date: null, location: 'Bahnhofstrasse 1, 8000 Zürich', canton: 'Zürich', schedule_description: '', max_participants: 0 }
        ];
        db.course_locations = [];
        db.course_category_assignments = [];
        nextEventId = 1000;
        ignoreCourseUpdates = false;
    });

    it('keeps every entered Startdatum, clears the hint, and still shows all Termine after a reload', async () => {
        renderEditor(reloadEventsFromDb());

        // The editor opens in "Konkrete Termine" mode because the course has dated events.
        await waitFor(() => expect(startDateInputs().length).toBe(1));

        // Add two more Termin rows.
        const addButton = screen.getByRole('button', { name: /Termin hinzufügen/i });
        await act(async () => { fireEvent.click(addButton); });
        await act(async () => { fireEvent.click(addButton); });
        expect(startDateInputs().length).toBe(3);

        // Clear the only dated Termin so the missing-fields hint appears.
        await act(async () => {
            fireEvent.change(startDateInputs()[0], { target: { value: '' } });
        });
        expect(screen.getByText('Mindestens ein Termin mit Datum')).toBeInTheDocument();

        // Enter all three Startdaten inside ONE React batch. A handler that reads
        // `events` from its render closure loses the earlier values here.
        await act(async () => {
            const inputs = startDateInputs();
            fireEvent.change(inputs[0], { target: { value: '2026-10-05' } });
            fireEvent.change(inputs[1], { target: { value: '2026-10-12' } });
            fireEvent.change(inputs[2], { target: { value: '2026-10-19' } });
        });

        // Every field kept its own value — none was overwritten by a stale snapshot.
        expect(startDateInputs().map(i => i.value)).toEqual(['2026-10-05', '2026-10-12', '2026-10-19']);

        // An Enddatum on the last Termin must land in state too.
        await act(async () => {
            fireEvent.change(endDateInputs()[2], { target: { value: '2026-10-20' } });
        });

        // The hint is gone now that dated Termine exist.
        expect(screen.queryByText('Mindestens ein Termin mit Datum')).not.toBeInTheDocument();

        // Save.
        await act(async () => {
            // Same as the Playwright specs: let the JS validator decide, not the
            // browser's constraint validation (which would block requestSubmit).
            document.querySelector('form').noValidate = true;
            fireEvent.click(screen.getByTestId('save-course'));
        });

        expect(window.alert).not.toHaveBeenCalled();

        // All three Termine were written to course_events, not an empty list.
        await waitFor(() => {
            expect(db.course_events.filter(ev => ev.course_id === COURSE_ID)).toHaveLength(3);
        });
        const savedDates = db.course_events.map(ev => ev.start_date).sort();
        expect(savedDates).toEqual(['2026-10-05', '2026-10-12', '2026-10-19']);
        expect(db.course_events.find(ev => ev.start_date === '2026-10-19').end_date).toBe('2026-10-20');

        // --- Full reload: unmount and re-open the editor from the DB state -----
        cleanup();
        renderEditor(reloadEventsFromDb());

        await waitFor(() => expect(startDateInputs().length).toBe(3));
        expect(startDateInputs().map(i => i.value).sort()).toEqual(['2026-10-05', '2026-10-12', '2026-10-19']);
        expect(screen.queryByText('Mindestens ein Termin mit Datum')).not.toBeInTheDocument();
    });

    it('meldet ein fehlendes Update als Fehler statt den Speichervorgang als erfolgreich zu melden', async () => {
        ignoreCourseUpdates = true;
        const notifications = [];
        renderEditor(reloadEventsFromDb(), {}, { showNotification: (message) => notifications.push(message) });

        await waitFor(() => expect(startDateInputs().length).toBe(1));
        await act(async () => { fireEvent.click(screen.getByTestId('save-course')); });

        await waitFor(() => expect(notifications.some((message) => message.includes('Berechtigung'))).toBe(true));
        expect(notifications).not.toContain('Gespeichert');
    });

    // Aus PR #160, der am 21.09.2026 geschlossen statt gemergt wurde: Der
    // zugehoerige Fix war schon ueber #159 in main, der PR enthielt aber ZWEI
    // Tests — und nur der vorige landete. Dieser deckt genau die Abfolge ab,
    // bei der im September Kursdaten still verlorengingen: feste Standorte
    // -> konkrete Termine -> mehrere Lead-Termine mit Ort -> speichern.
    //
    // Hoeherer Timeout: Der Fall rendert den Editor, wechselt den Modus und
    // fuellt drei Termine mit je drei Feldern. Im Gesamtlauf brauchte er 5507 ms
    // gegen das 5000-ms-Standardlimit und war genau deshalb rot — moeglicherweise
    // der Grund, warum PR #160 damals liegenblieb.
    it('persistiert Lead-Termine beim Einschalten von «Konkrete Daten» und übernimmt den Kursort', { timeout: 30000 }, async () => {
        sessionStorage.clear();
        db.course_events = [];
        db.course_locations = [{
            id: 'location-1',
            course_id: COURSE_ID,
            location_type: 'presence',
            street: 'Else-Züblin-Strasse 21',
            city: '8404 Winterthur',
            canton: 'Zürich',
            sort_order: 0
        }];

        renderEditor([], {
            booking_type: 'lead',
            course_locations: db.course_locations
        }, { isAdminImpersonating: false });

        const toggle = await screen.findByRole('switch', { name: /Konkrete Daten angeben/i });
        expect(toggle).not.toBeChecked();
        document.querySelector('form').noValidate = true;

        await act(async () => { fireEvent.click(toggle); });

        const dateInputs = startDateInputs;
        await waitFor(() => expect(dateInputs().length).toBeGreaterThanOrEqual(1));
        // Kein Adressfeld pro Termin: der Termin übernimmt den Kursort von oben.
        expect(screen.getAllByRole('button', { name: /Anderer Ort für diesen Termin/i })).toHaveLength(1);
        const dates = ['2026-10-02', '2026-10-09', '2026-10-17'];
        for (let index = 0; index < dates.length; index += 1) {
            await act(async () => {
                fireEvent.change(dateInputs()[index], { target: { value: dates[index] } });
                if (index < dates.length - 1) {
                    fireEvent.click(screen.getByRole('button', { name: /Termin hinzufügen/i }));
                }
            });
        }
        await act(async () => { fireEvent.click(screen.getByTestId('save-course')); });

        await waitFor(() => expect(db.course_events.filter(ev => ev.course_id === COURSE_ID)).toHaveLength(3));
        expect(db.course_events.map(ev => ev.start_date).sort()).toEqual(dates);
        expect(db.course_events.map(ev => ev.location)).toEqual([
            'Else-Züblin-Strasse 21, 8404 Winterthur',
            'Else-Züblin-Strasse 21, 8404 Winterthur',
            'Else-Züblin-Strasse 21, 8404 Winterthur'
        ]);
        expect(db.course_events.every(ev => ev.canton === 'Zürich')).toBe(true);
        expect(window.alert).not.toHaveBeenCalled();
    });

    it('does not wipe saved Termine when a single date field is edited', async () => {
        renderEditor(reloadEventsFromDb());
        await waitFor(() => expect(startDateInputs().length).toBe(1));

        await act(async () => {
            fireEvent.change(startDateInputs()[0], { target: { value: '2026-11-03' } });
        });

        await act(async () => {
            // Same as the Playwright specs: let the JS validator decide, not the
            // browser's constraint validation (which would block requestSubmit).
            document.querySelector('form').noValidate = true;
            fireEvent.click(screen.getByTestId('save-course'));
        });

        expect(window.alert).not.toHaveBeenCalled();
        await waitFor(() => {
            expect(db.course_events.filter(ev => ev.course_id === COURSE_ID)).toHaveLength(1);
        });
        // Updated in place (same row id), not deleted and re-created empty.
        expect(db.course_events[0].id).toBe(1);
        expect(db.course_events[0].start_date).toBe('2026-11-03');
    });

    it('sends newly added platform Termine with the inherited location through the admin API', async () => {
        const existingEvent = {
            id: 'event-1',
            course_id: COURSE_ID,
            start_date: '2026-10-05',
            end_date: '2026-10-09',
            location: 'Atelierstrasse 8, 8000 Zürich',
            canton: 'Zürich',
            schedule_description: '',
            max_participants: 0
        };
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ ok: true, courseId: COURSE_ID })
        });
        vi.stubGlobal('fetch', fetchMock);

        renderEditor([existingEvent], {
            booking_type: 'platform',
            price: 120,
            status: 'draft'
        }, {
            user: { id: USER_ID, name: 'Test Anbieter', stripe_connect_onboarding_complete: true },
            isAdminImpersonating: true
        });

        const dateInputs = () => [...document.querySelectorAll('input[type="date"]')];
        await waitFor(() => expect(dateInputs()).toHaveLength(1));
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Termin hinzufügen/i })); });
        expect(dateInputs()).toHaveLength(2);

        await act(async () => {
            fireEvent.change(dateInputs()[1], { target: { value: '2027-02-15' } });
            document.querySelector('form').noValidate = true;
            fireEvent.click(screen.getByTestId('save-course'));
        });

        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        const body = JSON.parse(fetchMock.mock.calls[0][1].body);
        expect(body.validEvents).toHaveLength(2);
        expect(body.validEvents.map(event => event.start_date)).toEqual(['2026-10-05', '2027-02-15']);
        expect(body.validEvents[1]).toMatchObject({
            street: 'Atelierstrasse 8',
            city: '8000 Zürich',
            canton: 'Zürich'
        });
    });

    it('saves a lead course in Feste-Standorte mode without concrete Termine through the admin API', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ ok: true, courseId: COURSE_ID })
        });
        vi.stubGlobal('fetch', fetchMock);

        renderEditor([], {
            booking_type: 'lead',
            course_locations: [{
                id: 'location-1',
                location_type: 'presence',
                street: 'Bahnhofstrasse 1',
                city: '8000 Zürich',
                canton: 'Zürich',
                sort_order: 0
            }]
        }, {
            isAdminImpersonating: true
        });

        // Ohne Termine öffnet der Kurs mit «Konkrete Daten angeben?» = Aus.
        await waitFor(() => expect(screen.getByRole('switch', { name: /Konkrete Daten angeben/i })).not.toBeChecked());
        document.querySelector('form').noValidate = true;

        await act(async () => {
            fireEvent.click(screen.getByTestId('save-course'));
        });

        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        const body = JSON.parse(fetchMock.mock.calls[0][1].body);
        expect(body.locationMode).toBe('locations');
        expect(body.validEvents).toEqual([]);
        expect(body.locations[0]).toMatchObject({
            street: 'Bahnhofstrasse 1',
            city: '8000 Zürich',
            canton: 'Zürich'
        });
        expect(window.alert).not.toHaveBeenCalled();
    });

    it('sends lead-course Termine through the admin API and preserves structured count on edit', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ ok: true, courseId: COURSE_ID })
        });
        vi.stubGlobal('fetch', fetchMock);

        renderEditor([{
            id: 'event-1',
            course_id: COURSE_ID,
            start_date: '2026-10-02',
            end_date: null,
            location: 'Atelierstrasse 8, 8000 Zürich',
            canton: 'Zürich',
            schedule_description: '17:30 Uhr',
            max_participants: 8
        }], {
            booking_type: 'lead',
            session_count: 3,
            session_length: 'Rund 5 Stunden',
            course_locations: [{
                id: 'location-1',
                location_type: 'presence',
                street: 'Atelierstrasse 8',
                city: '8000 Zürich',
                canton: 'Zürich',
                sort_order: 0
            }]
        }, {
            isAdminImpersonating: true
        });

        await waitFor(() => expect(screen.getByRole('switch', { name: /Konkrete Daten angeben/i })).toBeChecked());
        document.querySelector('form').noValidate = true;

        await act(async () => {
            fireEvent.click(screen.getByTestId('save-course'));
        });

        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        const body = JSON.parse(fetchMock.mock.calls[0][1].body);
        expect(body.locationMode).toBe('events');
        expect(body.validEvents).toHaveLength(1);
        expect(body.validEvents[0]).toMatchObject({
            start_date: '2026-10-02',
            location: 'Atelierstrasse 8, 8000 Zürich',
            canton: 'Zürich'
        });
        expect(body.course.session_count).toBe(3);
        expect(window.alert).not.toHaveBeenCalled();
    });

    it('uses the just-selected Feste-Standorte mode when saving immediately', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ ok: true, courseId: COURSE_ID })
        });
        vi.stubGlobal('fetch', fetchMock);

        renderEditor([{
            id: 'event-1',
            course_id: COURSE_ID,
            start_date: '2026-10-05',
            end_date: null,
            location: 'Bahnhofstrasse 1, 8000 Zürich',
            canton: 'Zürich',
            schedule_description: '',
            max_participants: 0
        }], {
            booking_type: 'lead',
            course_locations: [{
                id: 'location-1',
                location_type: 'presence',
                street: 'Bahnhofstrasse 1',
                city: '8000 Zürich',
                canton: 'Zürich',
                sort_order: 0
            }]
        }, {
            isAdminImpersonating: true
        });

        const toggle = await screen.findByRole('switch', { name: /Konkrete Daten angeben/i });
        expect(toggle).toBeChecked();
        document.querySelector('form').noValidate = true;

        // Schalter aus (= laufend / auf Anfrage) und sofort speichern.
        await act(async () => {
            fireEvent.click(toggle);
            fireEvent.click(screen.getByTestId('save-course'));
        });

        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        const body = JSON.parse(fetchMock.mock.calls[0][1].body);
        expect(body.locationMode).toBe('locations');
        expect(body.validEvents).toEqual([]);
        expect(window.alert).not.toHaveBeenCalled();
    });

    it('zeigt einen gespeicherten Detailwert (einfuehrungskurs) als Gruppe und behält ihn beim Speichern', async () => {
        db.courses = [{ ...baseCourse, privat_kursart: 'einfuehrungskurs' }];
        renderEditor([], { privat_kursart: 'einfuehrungskurs' });

        await waitFor(() => {
            expect(screen.getByRole('radio', { name: 'Mehrtägig / Wochenkurs' })).toBeChecked();
        });
        expect(screen.getByRole('radio', { name: 'Eintages-Workshop / Einzeltermin' })).not.toBeChecked();
        // Nur noch 2 Buttons bei Privat & Hobby
        expect(screen.getAllByRole('radio')).toHaveLength(2);

        document.querySelector('form').noValidate = true;
        await act(async () => { fireEvent.click(screen.getByTestId('save-course')); });

        await waitFor(() => expect(window.alert).not.toHaveBeenCalled());
        await waitFor(() => expect(db.courses[0].keywords).toBe('töpfern, keramik'));
        expect(db.courses[0].privat_kursart).toBe('einfuehrungskurs');
    });

    it('does not block provider metadata edits because of a legacy location without canton', async () => {
        db.courses = [{ ...baseCourse, privat_kursart: 'wochenkurs' }];
        restoreCourseFormatAfterRelatedWrite = true;
        db.course_locations = [{
            id: 'location-legacy',
            course_id: COURSE_ID,
            location_type: 'presence',
            street: 'Bahnhofstrasse 1',
            city: '8000 Zürich',
            canton: null,
            sort_order: 0
        }];

        renderEditor([], {
            privat_kursart: 'wochenkurs',
            course_locations: db.course_locations
        }, {
            isAdminImpersonating: false
        });

        const workshopRadio = await screen.findByRole('radio', { name: 'Eintages-Workshop / Einzeltermin' });
        document.querySelector('form').noValidate = true;

        await act(async () => {
            fireEvent.click(workshopRadio);
            fireEvent.click(screen.getByTestId('save-course'));
        });

        await waitFor(() => expect(db.courses[0].privat_kursart).toBe('workshop_event'));
        expect(window.alert).not.toHaveBeenCalledWith('Bitte wähle für jeden Präsenz-Standort einen Kanton aus.');
    });

    it('sends the newly selected private course format through the admin API', async () => {
        let savedCourse;
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                ok: true,
                courseId: COURSE_ID,
                course: { id: COURSE_ID, privat_kursart: 'workshop_event' }
            })
        });
        vi.stubGlobal('fetch', fetchMock);

        renderEditor([], {
            privat_kursart: 'wochenkurs',
            course_locations: [{
                id: 'location-1',
                location_type: 'presence',
                street: 'Bahnhofstrasse 1',
                city: '8000 Zürich',
                canton: 'Zürich',
                sort_order: 0
            }]
        }, {
            isAdminImpersonating: true,
            onCourseSaved: (course) => { savedCourse = course; }
        });

        const workshopRadio = await screen.findByRole('radio', { name: 'Eintages-Workshop / Einzeltermin' });
        expect(screen.getByRole('radio', { name: 'Mehrtägig / Wochenkurs' })).toBeChecked();

        document.querySelector('form').noValidate = true;
        await act(async () => {
            fireEvent.click(workshopRadio);
            fireEvent.click(screen.getByTestId('save-course'));
        });

        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        const body = JSON.parse(fetchMock.mock.calls[0][1].body);
        expect(body.course.privat_kursart).toBe('workshop_event');
        expect(savedCourse).toMatchObject({ id: COURSE_ID, privat_kursart: 'workshop_event' });
        expect(window.alert).not.toHaveBeenCalled();
    });

    it('übernimmt nach Admin-Save den vollständigen Kurszustand für das sofortige erneute Bearbeiten', async () => {
        const savedCourse = {
            ...baseCourse,
            course_events: [{
                id: 'event-1',
                start_date: '2026-11-06',
                location: 'Else-Züblin-Strasse 21, 8000 Zürich',
                canton: 'Zürich'
            }],
            course_locations: [{
                id: 'location-1',
                location_type: 'presence',
                street: 'Else-Züblin-Strasse 21',
                city: '8000 Zürich',
                canton: 'Zürich',
                sort_order: 0
            }]
        };
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ ok: true, courseId: COURSE_ID, course: savedCourse })
        });
        vi.stubGlobal('fetch', fetchMock);
        let dashboardCourse;

        const view = renderEditor([], {
            course_locations: savedCourse.course_locations
        }, {
            isAdminImpersonating: true,
            onCourseSaved: (course) => { dashboardCourse = course; }
        });

        document.querySelector('form').noValidate = true;
        await act(async () => { fireEvent.click(screen.getByTestId('save-course')); });
        await waitFor(() => expect(dashboardCourse?.course_events).toHaveLength(1));

        view.unmount();
        renderEditor(dashboardCourse.course_events, dashboardCourse, {
            isAdminImpersonating: true
        });

        await waitFor(() => expect(screen.getByRole('switch', { name: /Konkrete Daten angeben/i })).toBeChecked());
        expect(screen.getByDisplayValue('2026-11-06')).toBeInTheDocument();
        expect(screen.getByDisplayValue('8000 Zürich')).toBeInTheDocument();
        expect(screen.getByDisplayValue('Else-Züblin-Strasse 21')).toBeInTheDocument();
    });

    it('still requires a valid date after switching on «Konkrete Daten»', async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);

        renderEditor([], {
            booking_type: 'lead',
            course_locations: [{
                id: 'location-1',
                location_type: 'presence',
                street: 'Bahnhofstrasse 1',
                city: '8000 Zürich',
                canton: 'Zürich',
                sort_order: 0
            }]
        }, {
            isAdminImpersonating: true
        });

        const toggle = await screen.findByRole('switch', { name: /Konkrete Daten angeben/i });
        document.querySelector('form').noValidate = true;

        await act(async () => {
            fireEvent.click(toggle);
            fireEvent.click(screen.getByTestId('save-course'));
        });

        expect(window.alert).toHaveBeenCalledWith('Bitte gib mindestens einen Termin mit Datum an.');
        expect(fetchMock).not.toHaveBeenCalled();
        window.alert.mockClear();
    });

    it('spiegelt die vollständige strukturierte Event-Adresse in course_locations', async () => {
        sessionStorage.clear();
        db.course_events = [];
        db.course_locations = [{
            id: 'location-1',
            course_id: COURSE_ID,
            location_type: 'presence',
            street: 'Else-Züblin-Strasse 21',
            city: '8404 Winterthur',
            canton: 'Zürich',
            sort_order: 0
        }];

        renderEditor([], {
            booking_type: 'lead',
            course_locations: db.course_locations
        }, { isAdminImpersonating: false });

        const toggle = await screen.findByRole('switch', { name: /Konkrete Daten angeben/i });
        document.querySelector('form').noValidate = true;
        await act(async () => {
            fireEvent.click(toggle);
        });

        // Eigener Ort für diesen Termin (abweichend vom Kursort oben).
        const dateInput = startDateInputs()[0];
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: /Anderer Ort für diesen Termin/i }));
        });
        await act(async () => {
            fireEvent.change(dateInput, { target: { value: '2026-10-02' } });
            fireEvent.change(screen.getAllByPlaceholderText('Musterstrasse 12').at(-1), { target: { value: 'Seestrasse 5' } });
            fireEvent.change(inputsForLabel('PLZ / Ort').at(-1), { target: { value: '8810 Horgen' } });
            fireEvent.change(screen.getAllByRole('combobox').at(-1), { target: { value: 'Zürich' } });
            fireEvent.click(screen.getByTestId('save-course'));
        });

        await waitFor(() => expect(db.course_events).toHaveLength(1));
        expect(db.course_events[0].location).toBe('Seestrasse 5, 8810 Horgen');
        expect(db.course_locations).toEqual(expect.arrayContaining([
            expect.objectContaining({
                street: 'Seestrasse 5',
                city: '8810 Horgen',
                canton: 'Zürich'
            })
        ]));
    });

    it('saves a draft without a complete primary category and keeps it unpublished', async () => {
        renderEditor(reloadEventsFromDb(), {
            category_area: '',
            category_specialty: '',
            category_focus: '',
            status: 'draft'
        });

        await waitFor(() => expect(startDateInputs().length).toBe(1));
        document.querySelector('form').noValidate = true;

        await act(async () => {
            fireEvent.click(screen.getByTestId('save-course'));
        });

        expect(window.alert).not.toHaveBeenCalled();
        await waitFor(() => {
            expect(db.courses[0].status).toBe('draft');
            expect(db.courses[0].category_level3_id).toBeNull();
        });
        expect(db.course_category_assignments).toHaveLength(0);
        expect(screen.getByText('Jetzt veröffentlichen').closest('button')).toBeDisabled();
    });

    it('saves the draft first and links the category suggestion to the saved course', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ ok: true })
        });
        vi.stubGlobal('fetch', fetchMock);

        renderEditor(reloadEventsFromDb(), {
            category_area: '',
            category_specialty: '',
            category_focus: '',
            status: 'draft'
        });

        await waitFor(() => expect(startDateInputs().length).toBe(1));
        document.querySelector('form').noValidate = true;
        fireEvent.click(screen.getByRole('button', { name: /Kategorie vorschlagen/i }));

        const suggestionMessage = screen.getByPlaceholderText(/Kreativkurse für Erwachsene/i);
        fireEvent.change(suggestionMessage, { target: { value: 'Für diesen Kurs fehlt eine passende Kategorie rund um kreative Ferienangebote.' } });

        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: /Vorschlag senden & Entwurf speichern/i }));
        });

        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        const request = fetchMock.mock.calls[0][1];
        const body = JSON.parse(request.body);
        expect(body.type).toBe('category-suggestion');
        expect(body.courseId).toBe(COURSE_ID);
        expect(body.message).toContain('kreative Ferienangebote');
        expect(body.suggestion).toBeUndefined();
        expect(db.courses[0].status).toBe('draft');
    });
});


// ---------------------------------------------------------------------------
// Vereinfachtes Kursformular (17.12.2026): 6 Eingaben + «Weitere Details».
// Kernforderung: bestehende Kurse verlieren beim Öffnen und Speichern keine
// Daten — auch wenn das Formular ihre Detailwerte nur noch gruppiert zeigt.
// ---------------------------------------------------------------------------
describe('TeacherForm – vereinfachtes Formular', () => {
    beforeEach(() => {
        cleanup();
        vi.unstubAllGlobals();
        vi.spyOn(window, 'alert').mockImplementation(() => {});
        window.alert.mockClear();
        try { sessionStorage.clear(); } catch { /* ignore */ }
        db.courses = [{ ...baseCourse }];
        db.course_events = [];
        db.course_locations = [];
        db.course_category_assignments = [];
        db.profiles = [];
        restoreCourseFormatAfterRelatedWrite = false;
        ignoreCourseUpdates = false;
    });

    const saveAndSettle = async () => {
        document.querySelector('form').noValidate = true;
        await act(async () => { fireEvent.click(screen.getByTestId('save-course')); });
    };

    const zurichLocation = [{
        id: 'location-1',
        course_id: COURSE_ID,
        location_type: 'presence',
        street: 'Bahnhofstrasse 1',
        city: '8000 Zürich',
        canton: 'Zürich',
        sort_order: 0
    }];

    it('klappt «Weitere Details» beim Öffnen immer zu, auch wenn optionale Werte gespeichert sind', async () => {
        renderEditor([], { objectives: ['Drehen an der Scheibe'], prerequisites: 'Keine', level: 'beginner' });
        const toggle = await screen.findByTestId('toggle-optional-details');
        expect(toggle).toHaveAttribute('aria-expanded', 'false');
        expect(screen.queryByLabelText('Lernziele')).not.toBeInTheDocument();

        await act(async () => { fireEvent.click(toggle); });
        expect(screen.getByLabelText('Lernziele')).toHaveValue('Drehen an der Scheibe');
    });

    it('behält retreat_intensiv beim Speichern ohne Umstellen der Kursart', async () => {
        db.courses = [{ ...baseCourse, privat_kursart: 'retreat_intensiv' }];
        db.course_locations = zurichLocation.map(loc => ({ ...loc }));
        renderEditor([], { privat_kursart: 'retreat_intensiv', course_locations: db.course_locations });

        await waitFor(() => expect(screen.getByRole('radio', { name: 'Mehrtägig / Wochenkurs' })).toBeChecked());
        // Klick auf die bereits aktive Gruppe darf den Detailwert nicht überschreiben.
        await act(async () => { fireEvent.click(screen.getByRole('radio', { name: 'Mehrtägig / Wochenkurs' })); });
        await saveAndSettle();

        await waitFor(() => expect(db.course_locations).toHaveLength(1));
        expect(window.alert).not.toHaveBeenCalled();
        expect(db.courses[0].privat_kursart).toBe('retreat_intensiv');
        expect(db.course_locations[0]).toMatchObject({ street: 'Bahnhofstrasse 1', city: '8000 Zürich', canton: 'Zürich' });
    });

    it('Kinder & Jugend: zeigt 3 Gruppen, Mindestalter direkt bei der Kategorie und behält kindergeburtstag', async () => {
        db.courses = [{ ...baseCourse, category_type: 'kinder', kinder_kursart: 'kindergeburtstag', privat_kursart: null, min_age: 6 }];
        renderEditor([], { category_type: 'kinder', kinder_kursart: 'kindergeburtstag', privat_kursart: null, min_age: 6, course_locations: zurichLocation });

        await waitFor(() => expect(screen.getByRole('radio', { name: 'Einzeltermin / Workshop / Event' })).toBeChecked());
        expect(screen.getAllByRole('radio')).toHaveLength(3);
        expect(screen.getByLabelText(/Mindestalter/)).toHaveValue(6);

        await saveAndSettle();
        await waitFor(() => expect(db.courses[0].min_age).toBe(6));
        expect(db.courses[0].kinder_kursart).toBe('kindergeburtstag');
    });

    it('Kinder & Jugend: Umstellen auf «Feriencamp / Ferienkurs» speichert feriencamp', async () => {
        db.courses = [{ ...baseCourse, category_type: 'kinder', kinder_kursart: 'freizeitkurs', privat_kursart: null, min_age: 8 }];
        renderEditor([], { category_type: 'kinder', kinder_kursart: 'freizeitkurs', privat_kursart: null, min_age: 8, course_locations: zurichLocation });

        const camp = await screen.findByRole('radio', { name: 'Feriencamp / Ferienkurs' });
        await act(async () => { fireEvent.click(camp); });
        await saveAndSettle();
        await waitFor(() => expect(db.courses[0].kinder_kursart).toBe('feriencamp'));
    });

    it('Beruf & Karriere: behält ausbildung unverändert und zeigt «Zertifikat / Ausbildung» aktiv', async () => {
        db.courses = [{ ...baseCourse, category_type: 'professionell', beruf_saeulen: ['ausbildung'], privat_kursart: null }];
        renderEditor([], { category_type: 'professionell', beruf_saeulen: ['ausbildung'], privat_kursart: null, course_locations: zurichLocation });

        await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Zertifikat / Ausbildung' })).toBeChecked());
        expect(screen.getByRole('checkbox', { name: 'Workshop / Eintägig' })).not.toBeChecked();
        await saveAndSettle();
        await waitFor(() => expect(db.course_locations).toHaveLength(1));
        expect(db.courses[0].beruf_saeulen).toEqual(['ausbildung']);
    });

    it('erzeugt Suchbegriffe automatisch, wenn das Feld leer ist', async () => {
        db.courses = [{ ...baseCourse, keywords: '' }];
        renderEditor([], { keywords: '', course_locations: zurichLocation });
        await waitFor(() => expect(screen.getByTestId('save-course')).toBeInTheDocument());

        await saveAndSettle();
        await waitFor(() => expect(db.courses[0].keywords).not.toBe(''));
        expect(window.alert).not.toHaveBeenCalled();
        const terms = db.courses[0].keywords.split(', ');
        expect(terms).toContain('Töpfern');
        expect(terms).toContain('Töpferkurs');
        expect(terms.length).toBeGreaterThanOrEqual(3);
        expect(terms.length).toBeLessThanOrEqual(8);
    });

    it('Preis auf Anfrage: bestehender Anfrage-Kurs mit Preis 0 bleibt beim Speichern bei 0', async () => {
        db.courses = [{ ...baseCourse, price: 0, free_reason: null }];
        renderEditor([], { price: 0, free_reason: null, course_locations: zurichLocation });

        const checkbox = await screen.findByRole('checkbox', { name: 'Preis auf Anfrage' });
        expect(checkbox).toBeChecked();
        expect(screen.getByLabelText(/Preis \(CHF\)/)).toBeDisabled();

        await saveAndSettle();
        await waitFor(() => expect(db.course_locations).toHaveLength(1));
        expect(db.courses[0].price).toBe(0);
        expect(db.courses[0].free_reason).toBeNull();
    });

    it('Preis auf Anfrage: Anhaken setzt den Preis auf leer (NULL)', async () => {
        db.courses = [{ ...baseCourse, price: 150 }];
        renderEditor([], { price: 150, course_locations: zurichLocation });

        const checkbox = await screen.findByRole('checkbox', { name: 'Preis auf Anfrage' });
        expect(checkbox).not.toBeChecked();
        await act(async () => { fireEvent.click(checkbox); });
        await saveAndSettle();
        await waitFor(() => expect(db.courses[0].price).toBeNull());
    });

    it('Preis 0 ohne «auf Anfrage» verlangt eine kurze Begründung und speichert sie als free_reason', async () => {
        db.courses = [{ ...baseCourse, price: 150 }];
        renderEditor([], { price: 150, course_locations: zurichLocation });

        const priceInput = await screen.findByLabelText(/Preis \(CHF\)/);
        await act(async () => { fireEvent.change(priceInput, { target: { value: '0' } }); });
        await saveAndSettle();
        expect(window.alert).toHaveBeenCalledWith(expect.stringMatching(/warum der Kurs kostenlos ist/));

        window.alert.mockClear();
        await act(async () => {
            fireEvent.change(screen.getByLabelText(/Warum kostenlos/), { target: { value: 'Schnupperlektion' } });
        });
        await saveAndSettle();
        await waitFor(() => expect(db.courses[0].free_reason).toBe('Schnupperlektion'));
        expect(db.courses[0].price).toBe(0);
    });

    it('nur Online Live: blendet die Adresse aus und speichert keinen Kanton', async () => {
        db.course_locations = zurichLocation.map(loc => ({ ...loc }));
        renderEditor([], { course_locations: db.course_locations });

        await waitFor(() => expect(screen.getByTestId('main-location')).toBeInTheDocument());
        await act(async () => {
            fireEvent.click(screen.getByRole('checkbox', { name: 'Vor Ort (Präsenz)' }));
            fireEvent.click(screen.getByRole('checkbox', { name: 'Online Live (Zoom, etc.)' }));
        });
        expect(screen.queryByTestId('main-location')).not.toBeInTheDocument();
        expect(screen.queryByLabelText(/Kanton/)).not.toBeInTheDocument();

        await saveAndSettle();
        await waitFor(() => expect(db.courses[0].delivery_types).toEqual(['online_live']));
        expect(window.alert).not.toHaveBeenCalled();
        expect(db.courses[0].canton).toBe('');
        expect(db.course_locations).toHaveLength(1);
        expect(db.course_locations[0]).toMatchObject({ location_type: 'online', canton: null, street: null, city: null });
    });

    it('zeigt das Feld «Webseite» nur bei bezahlten Paketen und behält den Wert bei Basic', async () => {
        db.profiles = [{ id: USER_ID, package_tier: 'basic' }];
        db.courses = [{ ...baseCourse, provider_url: 'https://example.test/kurs' }];
        renderEditor([], { provider_url: 'https://example.test/kurs', course_locations: zurichLocation });

        const toggle = await screen.findByTestId('toggle-optional-details');
        await act(async () => { fireEvent.click(toggle); });
        expect(screen.queryByLabelText('Webseite')).not.toBeInTheDocument();
        await saveAndSettle();
        await waitFor(() => expect(db.course_locations).toHaveLength(1));
        expect(db.courses[0].provider_url).toBe('https://example.test/kurs');

        cleanup();
        db.profiles = [{ id: USER_ID, package_tier: 'pro' }];
        renderEditor([], { provider_url: 'https://example.test/kurs', course_locations: zurichLocation });
        await act(async () => { fireEvent.click(await screen.findByTestId('toggle-optional-details')); });
        await waitFor(() => expect(screen.getByLabelText('Webseite')).toHaveValue('https://example.test/kurs'));
    });

    it('zeigt keine Buchungsart-Auswahl mehr für Anfrage-Kurse', async () => {
        renderEditor([], { course_locations: zurichLocation });
        await waitFor(() => expect(screen.getByTestId('save-course')).toBeInTheDocument());
        expect(screen.queryByRole('radio', { name: /Direktbuchung/ })).not.toBeInTheDocument();
        expect(screen.queryByText('Flexibel')).not.toBeInTheDocument();
        expect(screen.queryByText(/Max\. Buchungen pro 30 Tage/)).not.toBeInTheDocument();
    });

    it('Kategorie-Schnellsuche wählt Typ, Bereich und Spezialgebiet mit einem Klick', async () => {
        renderEditor([], { category_type: 'privat', category_area: '', category_specialty: '', course_locations: zurichLocation });
        const search = await screen.findByLabelText('Kategorie schnell finden');
        await act(async () => { fireEvent.change(search, { target: { value: 'Klavier' } }); });

        const results = screen.getByTestId('category-quick-results');
        const firstHit = results.querySelector('button');
        expect(firstHit).not.toBeNull();
        expect(firstHit.textContent).toMatch(/Klavier/);
        await act(async () => { fireEvent.click(firstHit); });

        expect(screen.getByLabelText('Spezialgebiet (Kategorie 1)').value).toMatch(/Klavier/);
        expect(screen.getByLabelText('Bereich (Kategorie 1)').value).not.toBe('');
        expect(screen.queryByTestId('category-quick-results')).not.toBeInTheDocument();
    });
});

describe('TeacherForm – Termine brauchen einen Kanton (Vor Ort)', () => {
    beforeEach(() => {
        cleanup();
        vi.unstubAllGlobals();
        vi.spyOn(window, 'alert').mockImplementation(() => {});
        window.alert.mockClear();
        try { sessionStorage.clear(); } catch { /* ignore */ }
        db.courses = [{ ...baseCourse }];
        db.course_events = [];
        db.course_locations = [];
        db.course_category_assignments = [];
    });

    it('verlangt beim Einschalten von Terminen ohne Kursort den Kanton', async () => {
        renderEditor([], { course_locations: [] });
        const toggle = await screen.findByRole('switch', { name: /Konkrete Daten angeben/i });
        document.querySelector('form').noValidate = true;
        await act(async () => { fireEvent.click(toggle); });
        await act(async () => {
            fireEvent.change(startDateInputs()[0], { target: { value: '2027-03-01' } });
        });
        await act(async () => { fireEvent.click(screen.getByTestId('save-course')); });
        expect(window.alert).toHaveBeenCalledWith('Bitte gib für deinen Kursort mindestens den Kanton an.');
        expect(db.course_events).toHaveLength(0);

        window.alert.mockClear();
        await act(async () => {
            fireEvent.change(screen.getByTestId('location-canton-0'), { target: { value: 'Bern' } });
        });
        await act(async () => { fireEvent.click(screen.getByTestId('save-course')); });
        await waitFor(() => expect(db.course_events).toHaveLength(1));
        expect(db.course_events[0].canton).toBe('Bern');
        expect(window.alert).not.toHaveBeenCalled();
    });
});

describe('TeacherForm – Mindestalter erscheint nie doppelt', () => {
    beforeEach(() => {
        cleanup();
        vi.unstubAllGlobals();
        try { sessionStorage.clear(); } catch { /* ignore */ }
        db.courses = [{ ...baseCourse }];
        db.course_events = [];
        db.course_locations = [];
        db.course_category_assignments = [];
        db.profiles = [{ id: USER_ID, package_tier: 'pro' }];
    });

    const openDetails = async () => {
        await act(async () => { fireEvent.click(await screen.findByTestId('toggle-optional-details')); });
    };

    it('Kinder & Jugend als Hauptkategorie: nur oben (Pflicht), nicht in «Weitere Details»', async () => {
        renderEditor([], { category_type: 'kinder', kinder_kursart: 'freizeitkurs', privat_kursart: null, min_age: 6 });
        await openDetails();
        const fields = screen.getAllByLabelText(/Mindestalter/);
        expect(fields).toHaveLength(1);
        expect(fields[0]).toHaveAttribute('id', 'course-min-age');
    });

    it('Kinder & Jugend als Zusatzkategorie: ebenfalls nur einmal (oben, optional)', async () => {
        renderEditor([], {
            category_paths: [
                { type: 'privat', area: 'Kreativ', specialty: 'Töpfern', focus: '' },
                { type: 'kinder', area: 'Kreativ', specialty: 'Basteln', focus: '' },
            ],
        });
        await openDetails();
        await waitFor(() => expect(screen.getByText('Zusatzkategorien')).toBeInTheDocument());
        const fields = screen.getAllByLabelText(/Mindestalter/);
        expect(fields).toHaveLength(1);
        expect(fields[0]).toHaveAttribute('id', 'course-min-age');
        expect(screen.getByText('(optional)', { selector: 'label[for="course-min-age"] span' })).toBeInTheDocument();
    });

    it('ohne Kinder & Jugend: Mindestalter nur optional in «Weitere Details»', async () => {
        renderEditor([]);
        await openDetails();
        const fields = screen.getAllByLabelText(/Mindestalter/);
        expect(fields).toHaveLength(1);
        expect(fields[0]).toHaveAttribute('id', 'course-min-age-optional');
    });
});
