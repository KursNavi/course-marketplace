import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true });

async function openForm(page) {
  await page.goto('/playwright/lead-form.html');
  await page.getByRole('button', { name: 'Kurs unverbindlich anfragen' }).first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
}

function trackedErrors(page) {
  return page.evaluate(() => window.__gtagCalls
    .filter((call) => call[0] === 'event' && call[1] === 'lead_form_error')
    .map((call) => ({ field: call[2].error_field, type: call[2].error_type })));
}

test('zeigt verständliche Fehler am Feld und meldet sie als lead_form_error', async ({ page }) => {
  let requests = 0;
  await page.route('**/api/send-lead', (route) => { requests += 1; return route.fulfill({ status: 500, body: '{}' }); });
  await openForm(page);

  await page.getByRole('button', { name: 'Anfrage absenden' }).click();
  await expect(page.getByText('Bitte gib deinen Namen an.')).toBeVisible();
  await expect(page.getByText(/Bitte gib deine E-Mail-Adresse an/)).toBeVisible();
  await expect(page.getByLabel('Name')).toBeFocused();
  expect(await trackedErrors(page)).toEqual([
    { field: 'name', type: 'missing' },
    { field: 'email', type: 'missing' },
  ]);

  await page.getByLabel('Name').fill('Sara Muster');
  await expect(page.getByText('Bitte gib deinen Namen an.')).toHaveCount(0);
  await page.getByLabel('E-Mail-Adresse').fill('sara@example');
  await page.getByRole('button', { name: 'Anfrage absenden' }).click();
  await expect(page.getByText(/sieht unvollständig aus/)).toBeVisible();
  expect(requests).toBe(0);
});

test('Teamevent-Häkchen zeigt die Gruppengrösse und sendet team_event', async ({ page }) => {
  let payload = null;
  await page.route('**/api/send-lead', async (route) => {
    payload = route.request().postDataJSON();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, lead_id: 'lead-xyz', delivery_status: 'accepted' }) });
  });
  await openForm(page);

  // Pflicht sind nur Name und E-Mail; kein Telefonfeld.
  await expect(page.getByRole('dialog').getByRole('textbox', { name: /Telefon/ })).toHaveCount(0);
  await expect(page.getByText('Unverbindlich & kostenlos · Antwort direkt vom Anbieter in der Regel innert 24–48 Stunden')).toBeVisible();

  await expect(page.getByLabel(/Ungefähre Gruppengrösse/)).toHaveCount(0);
  await page.getByLabel('Anfrage für Firmen-Teamevent / Privatgruppe (ab 5 Personen)').check();
  await expect(page.getByLabel(/Ungefähre Gruppengrösse/)).toBeVisible();

  await page.getByLabel('Name').fill('Sara Muster');
  await page.getByLabel('E-Mail-Adresse').fill('sara@example.com');
  await page.getByLabel(/Ungefähre Gruppengrösse/).fill('14');

  // Auf dem Handy bleibt der Absende-Knopf erreichbar und die Seite scrollt nicht seitlich.
  const submit = page.getByRole('button', { name: 'Anfrage absenden' });
  await submit.scrollIntoViewIfNeeded();
  await expect(submit).toBeInViewport();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  await submit.click();
  await expect.poll(() => payload).not.toBeNull();
  expect(payload).toMatchObject({ courseId: 4242, name: 'Sara Muster', email: 'sara@example.com', intent: 'team_event', groupSize: 14 });
});

test('ohne Häkchen wird die Anfrage als Einzelanfrage gesendet', async ({ page }) => {
  let payload = null;
  await page.route('**/api/send-lead', async (route) => {
    payload = route.request().postDataJSON();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, lead_id: 'lead-abc', delivery_status: 'accepted' }) });
  });
  await openForm(page);

  await page.getByLabel('Name').fill('Sara Muster');
  await page.getByLabel('E-Mail-Adresse').fill('sara@example.com');
  await page.getByRole('button', { name: 'Anfrage absenden' }).click();
  await expect.poll(() => payload).not.toBeNull();
  expect(payload.intent).toBe('single_inquiry');
  expect(payload).not.toHaveProperty('groupSize');
  // Bestätigung nennt dieselbe Antwortzeit wie das Formular.
  await expect(page.getByRole('dialog')).toContainText('Antwort erwartet: in der Regel innert 24–48 Stunden');
});

test('Werbe-Angaben überleben den Seitenwechsel bis zur späteren Cookie-Zustimmung', async ({ page }) => {
  let payload = null;
  await page.route('**/api/send-lead', async (route) => {
    payload = route.request().postDataJSON();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, lead_id: 'lead-utm', delivery_status: 'accepted' }) });
  });
  // Einstieg über eine Anzeige, Cookie-Banner noch offen.
  await page.goto('/playwright/lead-form.html?consent_later=1&utm_source=google&utm_medium=cpc&utm_campaign=teamevents-zh&utm_term=teamevent%20zuerich&utm_content=ad-b&gclid=g-789');

  // Wie in der App: Wechsel auf eine Kursseite ohne Neuladen; die Adresse
  // enthält danach keine Werbe-Angaben mehr.
  await page.evaluate(() => window.history.pushState({}, '', '/courses/kunst/bern/4242-schmuckkurs-silberring'));
  // Vor der Zustimmung wird nichts im Browser gespeichert.
  expect(await page.evaluate(() => window.sessionStorage.getItem('kn_attribution_v2'))).toBeNull();

  // Zustimmung erst auf der Kursseite.
  await page.evaluate(() => { window.Cookiebot.consent = { statistics: true, marketing: true }; });

  await page.getByRole('button', { name: 'Kurs unverbindlich anfragen' }).first().click();
  await page.getByLabel('Name').fill('Sara Muster');
  await page.getByLabel('E-Mail-Adresse').fill('sara@example.com');
  await page.getByRole('button', { name: 'Anfrage absenden' }).click();

  await expect.poll(() => payload).not.toBeNull();
  expect(payload.analyticsConsent).toBe(true);
  expect(payload.attribution).toMatchObject({
    source: 'google',
    medium: 'cpc',
    campaign: 'teamevents-zh',
    term: 'teamevent zuerich',
    content: 'ad-b',
    gclid: 'g-789',
    landingPage: '/playwright/lead-form.html',
  });
});

test('bei einem Kinderkurs fehlt das Teamevent-Häkchen, gesendet wird single_inquiry', async ({ page }) => {
  let payload = null;
  await page.route('**/api/send-lead', async (route) => {
    payload = route.request().postDataJSON();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, lead_id: 'lead-kids', delivery_status: 'accepted' }) });
  });
  await page.goto('/playwright/lead-form.html?course=kinder');
  await page.getByRole('button', { name: 'Kurs unverbindlich anfragen' }).first().click();
  await expect(page.getByRole('dialog')).toBeVisible();

  await expect(page.getByLabel('Anfrage für Firmen-Teamevent / Privatgruppe (ab 5 Personen)')).toHaveCount(0);
  await expect(page.getByLabel(/Ungefähre Gruppengrösse/)).toHaveCount(0);
  // Der Rest des Formulars bleibt unverändert.
  await expect(page.getByText('Unverbindlich & kostenlos · Antwort direkt vom Anbieter in der Regel innert 24–48 Stunden')).toBeVisible();

  await page.getByLabel('Name').fill('Sara Muster');
  await page.getByLabel('E-Mail-Adresse').fill('sara@example.com');
  await page.getByRole('button', { name: 'Anfrage absenden' }).click();
  await expect.poll(() => payload).not.toBeNull();
  expect(payload.intent).toBe('single_inquiry');
  expect(payload).not.toHaveProperty('groupSize');
});

test('zeigt einen Serverfehler im Formular und meldet ihn', async ({ page }) => {
  await page.route('**/api/send-lead', (route) => route.fulfill({
    status: 429,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'Bitte warte einige Minuten vor dem nächsten Senden.' }),
  }));
  await openForm(page);

  await page.getByLabel('Name').fill('Sara Muster');
  await page.getByLabel('E-Mail-Adresse').fill('sara@example.com');
  await page.getByRole('button', { name: 'Anfrage absenden' }).click();

  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('Bitte warte einige Minuten');
  expect(await trackedErrors(page)).toEqual([{ field: 'form', type: 'rate_limited' }]);
});
