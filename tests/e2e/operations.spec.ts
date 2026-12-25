import { expect, test } from '@playwright/test';
import { check, metric, signIn, startRun } from './helpers';

test('healthy batch passes all checks', async ({ page }) => {
  await signIn(page, 'OPERATOR');
  await startRun(page, 'demo-healthy');
  await expect(page.locator('.run-state')).toContainText('Pass');
  await expect(page.locator('li[data-check]')).toHaveCount(13);
  await expect(page.locator('li[data-check] > details > summary .badge')).toHaveText(Array(13).fill('Pass'));
  await expect(page.getByText('Synthetic demo data')).toBeVisible();
});

test('affected batch: evidence, incident, investigation, resolution and audit', async ({ page }) => {
  const violations: string[] = [];
  page.on('console', (m) => {
    if (/content security policy|script-src/i.test(m.text())) violations.push(m.text());
  });
  await signIn(page, 'OPERATOR');
  await startRun(page, 'demo-affected');
  await expect(page.locator('.run-state')).toContainText('Fail');
  await expect(metric(page, 'ROW_COUNT', 'CROSS_SOURCE', 'referenceRows')).toHaveText('10,000');
  await expect(metric(page, 'ROW_COUNT', 'CROSS_SOURCE', 'downstreamRows')).toHaveText('9,975');
  await expect(metric(page, 'KEY_COVERAGE', 'CROSS_SOURCE', 'missing')).toHaveText('30');
  await expect(metric(page, 'KEY_COVERAGE', 'CROSS_SOURCE', 'extra')).toHaveText('0');
  await expect(metric(page, 'DUPLICATE_KEYS', 'DOWNSTREAM', 'duplicateGroups')).toHaveText('5');
  await expect(metric(page, 'AMOUNT_MATCH', 'CROSS_SOURCE', 'mismatches')).toHaveText('12');
  await expect(metric(page, 'AMOUNT_MATCH', 'CROSS_SOURCE', 'comparable')).toHaveText('9,965');
  await expect(check(page, 'KEY_COVERAGE', 'CROSS_SOURCE').locator('.ids li')).toHaveCount(30);

  await check(page, 'KEY_COVERAGE', 'CROSS_SOURCE').getByRole('link', { name: 'open incident' }).click();
  const status = page.getByTestId('incident-status');
  await expect(status).toHaveText('Open');
  await page.getByRole('button', { name: 'Acknowledge' }).click();
  await expect(status).toHaveText('Acknowledged');

  await page.getByRole('button', { name: 'Propose a diagnostic' }).click();
  const investigation = page.getByTestId('investigation');
  await expect(investigation).toContainText('Deterministic, no AI');
  await expect(page.getByText('no model was called')).toBeVisible();
  await expect(investigation.getByRole('button', { name: 'Execute read-only check' })).toHaveCount(0);
  await investigation.getByRole('button', { name: 'Approve' }).click();
  await investigation.getByRole('button', { name: 'Execute read-only check' }).click();
  await expect(investigation).toContainText('Executed', { timeout: 20_000 });
  await expect(investigation).toContainText('30 key(s) missing downstream and 0 unexpected');
  await expect(investigation.getByRole('button')).toHaveCount(0);

  await page.getByLabel('Resolution note').fill('Load segment replayed by the feed team');
  await page.getByRole('button', { name: 'Resolve' }).click();
  await expect(status).toHaveText('Resolved');
  await expect(page.getByText('Load segment replayed by the feed team')).toBeVisible();

  await page.getByRole('link', { name: 'Audit', exact: true }).click();
  for (const action of ['INCIDENT_RESOLVED', 'INVESTIGATION_EXECUTED', 'INVESTIGATION_APPROVED', 'INVESTIGATION_PROPOSED', 'INCIDENT_ACKNOWLEDGED']) {
    await expect(page.locator(`tr[data-action="${action}"]`).first()).toBeVisible();
  }
  expect(violations).toEqual([]);
});

test('evidence says how much of it is shown', async ({ page }) => {
  await signIn(page, 'OPERATOR');
  await startRun(page, 'demo-affected');
  const amounts = check(page, 'AMOUNT_MATCH', 'CROSS_SOURCE');
  await expect(amounts.getByText('Showing 10 of 12 mismatches.')).toBeVisible();
  await expect(amounts.getByRole('row', { name: /ORD-000036/ })).toContainText('+101');
  await amounts.getByRole('button', { name: 'Next' }).click();
  await expect(amounts.getByText('Showing 2 of 12 mismatches.')).toBeVisible();
  await amounts.getByRole('searchbox').fill('ord-000040');
  await expect(amounts.getByText('1 of 12 listed records match.')).toBeVisible();

  // The demo batch stays under the evidence cap, so enlarge a real answer to reach it.
  await page.route('**/api/v1/runs/*', async (route) => {
    const response = await route.fetch();
    const run = await response.json();
    const result = run.results.find((r: { code: string }) => r.code === 'AMOUNT_MATCH');
    result.metrics.mismatches = 1000;
    result.evidence.sampleTruncated = true;
    result.evidence.details.mismatches = Array.from({ length: 50 }, (_, i) => ({ orderId: `BIG-${i}`, reference: 100, downstream: 99 }));
    await route.fulfill({ response, json: run });
  });
  await page.reload();
  await expect(amounts.getByText('Showing 10 of 1,000 mismatches. Evidence is limited to the first 50 records.')).toBeVisible();
  await amounts.getByRole('searchbox').fill('BIG-51');
  await expect(amounts.getByText('The 950 other mismatches cannot be searched here.')).toBeVisible();
});

test('viewer has read-only pages', async ({ page }) => {
  await signIn(page, 'VIEWER');
  await expect(page.getByRole('link', { name: 'Settings' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Runs', exact: true }).click();
  await expect(page.getByText('read-only access')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start run' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Audit', exact: true }).click();
  await expect(page.getByRole('columnheader', { name: 'Actor' })).toHaveCount(0);
  await page.goto('/settings');
  await expect(page.getByText('available to admins only')).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
});

test('demo viewer signs in without credentials when demo mode is on', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'View the read-only demo' }).click();
  await expect(page.getByTestId('account-email')).toHaveText('demo-viewer@dataguard.local');
  await expect(page.getByText('Viewer', { exact: true })).toBeVisible();
});

test('admin toggles the schedule', async ({ page }) => {
  await signIn(page, 'ADMIN');
  await page.getByRole('link', { name: 'Settings' }).click();
  const toggle = page.getByRole('switch');
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('region', { name: 'Schedules' }).getByText('UTC')).toBeVisible();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
});

test('sources are labelled honestly', async ({ page }) => {
  await signIn(page, 'VIEWER');
  await page.getByRole('link', { name: 'Sources', exact: true }).click();
  await expect(page.getByRole('row', { name: /Oracle/ })).toContainText('Not configured');
});

test('errors, loading and wrong credentials are visible', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Email').fill('nobody@example.com');
  await page.getByLabel('Password').fill('not-the-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toContainText('Incorrect email or password');

  await signIn(page, 'VIEWER');
  let release: () => void = () => undefined;
  const held = new Promise<void>((r) => (release = r));
  await page.route('**/api/v1/incidents?**', async (route) => {
    await held;
    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'An internal error occurred', requestId: 'trace-1' } }),
    });
  });
  await page.getByRole('link', { name: 'Incidents', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Loading' })).toBeVisible();
  release();
  await expect(page.getByRole('alert')).toContainText('trace-1');
  await page.unroute('**/api/v1/incidents?**');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('pages fit a phone-width screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await signIn(page, 'VIEWER');
  for (const path of ['/', '/runs', '/incidents', '/audit', '/sources']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  }
});
