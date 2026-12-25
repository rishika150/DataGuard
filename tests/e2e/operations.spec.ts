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
  await expect(investigation).toContainText('30 keys missing downstream and 0 unexpected');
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
  const first = async (list: string) => (await (await page.request.get(`/api/v1/${list}?pageSize=1`)).json()).items[0].id as string;
  const [run, incident] = [await first('runs'), await first('incidents')];
  for (const path of ['/', '/runs', `/runs/${run}`, '/incidents', `/incidents/${incident}`, '/audit', '/sources']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  }
});

test('the overview shows the newest run, healthy then affected', async ({ page }) => {
  await signIn(page, 'OPERATOR');
  const banner = page.getByTestId('banner');
  await startRun(page, 'demo-healthy');
  await page.getByRole('link', { name: 'Overview', exact: true }).click();
  await expect(banner).toContainText('All 13 checks passed');
  await expect(page.getByTestId('key-coverage')).toHaveText('100.00%');
  await expect(page.getByRole('img', { name: /10,000 reference rows, 10,000 downstream rows, net difference 0/ })).toBeVisible();

  await startRun(page, 'demo-affected');
  await page.getByRole('link', { name: 'Overview', exact: true }).click();
  await expect(banner).toContainText('47 orders need review');
  await expect(banner).toContainText('30 missing orders, 12 amount mismatches and 5 duplicate IDs.');
  await expect(page.getByTestId('key-coverage')).toHaveText('99.70%');
  await expect(page.getByTestId('amount-agreement')).toHaveText('99.88%');
  await expect(page.getByTestId('sources-reached')).toHaveText('2 / 2');
  await expect(page.getByRole('img', { name: /net difference −25: −30 missing orders, \+5 excess duplicate rows/ })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Open incidents' }).getByRole('link', { name: /Missing orders/ })).toContainText('30 IDs absent from MongoDB');

  await banner.getByRole('link', { name: 'Review latest run' }).click();
  await expect(page.getByRole('heading', { name: 'Run of demo-affected' })).toBeVisible();
  await page.getByRole('button', { name: 'Amount mismatches' }).click();
  await expect(check(page, 'AMOUNT_MATCH', 'CROSS_SOURCE')).toBeVisible();
  await expect(check(page, 'KEY_COVERAGE', 'CROSS_SOURCE')).toHaveCount(0);
});

test('a healthy newest run does not hide the incidents of an older affected run', async ({ page }) => {
  await signIn(page, 'OPERATOR');
  await startRun(page, 'demo-affected');
  await startRun(page, 'demo-healthy');
  await page.getByRole('link', { name: 'View demo-affected' }).click();
  await expect(page.getByRole('heading', { name: 'Run of demo-affected' })).toBeVisible();
  await page.getByRole('link', { name: 'Overview', exact: true }).click();
  await expect(page.getByTestId('banner')).toContainText('demo-healthy · Latest run');
  await expect(page.getByTestId('banner')).toContainText('All 13 checks passed');
  await expect(page.getByText('Active incidents · all runs')).toBeVisible();
  expect(Number(await page.getByTestId('active-incidents').innerText())).toBeGreaterThanOrEqual(4);
  const missing = page.getByRole('region', { name: 'Open incidents' }).getByRole('link', { name: /Missing orders/ }).first();
  await expect(missing).toContainText('30 IDs absent from MongoDB · demo-affected');
  await expect(page.locator('main')).toContainText(/\d{4} UTC/);
  await page.getByText('Freshness', { exact: true }).click();
  await expect(page.getByText('PostgreSQL was updated within 24 hours of the reference time').first()).toBeVisible();
  await expect(page.locator('main')).not.toContainText('(s)');
  await missing.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Missing orders' })).toBeVisible();
});

test('each way a proposal can come about is labelled', async ({ page }) => {
  await signIn(page, 'OPERATOR');
  await startRun(page, 'demo-affected');
  await check(page, 'KEY_COVERAGE', 'CROSS_SOURCE').getByRole('link', { name: 'open incident' }).click();
  await page.getByRole('button', { name: 'Propose a diagnostic' }).click();
  await expect(page.getByTestId('investigation')).toContainText('Deterministic, no AI');
  // The stack runs with AI off, so the other states are set on a real answer. tests/integration/ai.test.ts produces them.
  await page.route('**/api/v1/incidents/*/investigations', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const [v] = body.items;
    body.items = ['UNAVAILABLE', 'REJECTED', 'LIMITED', 'PROPOSED'].map((aiOutcome, i) => ({
      ...v, id: `00000000-0000-4000-8000-00000000000${i}`, aiOutcome, ...(aiOutcome === 'PROPOSED' && { origin: 'AI', provider: 'openai', model: 'test-model', rationale: '<img src=x onerror=alert(1)>' }),
    }));
    await route.fulfill({ response, json: body });
  });
  await page.reload();
  await expect(page.getByTestId('investigation').locator('.badge.neutral:last-child')).toHaveText([
    'Deterministic, AI unavailable', 'Deterministic, AI answer rejected', 'Deterministic, AI limit reached', 'AI proposal, test-model',
  ]);
  await expect(page.getByText('<img src=x onerror=alert(1)>')).toBeVisible();
});

test('the overview never presents an earlier success as the current state', async ({ page }) => {
  await signIn(page, 'OPERATOR');
  await startRun(page, 'demo-healthy');
  // States that pass too quickly to observe are set on a real answer.
  let newest: Record<string, unknown> | null = {};
  await page.route('**/api/v1/dashboard', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    if (newest === null) Object.assign(body, { recentRuns: [], latestByBatch: [], freshness: [] });
    else body.recentRuns.unshift({ ...body.recentRuns[0], id: '00000000-0000-4000-8000-000000000000', outcome: null, checksPassed: 0, checksTotal: 0, completedAt: null, durationMs: null, ...newest });
    await route.fulfill({ response, json: body });
  });
  const banner = page.getByTestId('banner');
  for (const [state, text] of [['QUEUED', 'Run queued'], ['RUNNING', 'Run in progress'], ['FAILED', 'The run did not finish']]) {
    newest = { state };
    await page.goto('/');
    await expect(banner).toContainText(text!);
    await expect(banner).not.toContainText('passed');
    await expect(page.getByText('From the previous completed run, demo-healthy')).toBeVisible();
  }
  newest = null;
  await page.goto('/');
  await expect(banner).toContainText('No runs yet');
  await expect(page.getByTestId('key-coverage')).toHaveText('n/a');
  await banner.getByRole('link', { name: 'Start the first run' }).click();
  await expect(page.getByRole('button', { name: 'Start run' })).toBeVisible();
});

test('the theme is remembered and the font is served locally', async ({ page }) => {
  const outside: string[] = [];
  page.on('request', (r) => {
    if (new URL(r.url()).origin !== new URL(page.url()).origin && !r.url().startsWith('data:') && page.url() !== 'about:blank') outside.push(r.url());
  });
  await signIn(page, 'VIEWER');
  const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
  const before = await theme();
  await page.getByRole('button', { name: /^Use (dark|light) theme$/ }).click();
  expect(await theme()).not.toBe(before);
  const chosen = await theme();
  await page.reload();
  expect(await theme()).toBe(chosen);
  expect(await page.evaluate(async () => (await document.fonts.load('14px Inter')).length)).toBe(1);
  expect((await page.request.get('/licenses/inter-OFL.txt')).ok()).toBe(true);
  expect(await (await page.request.get('/licenses/packages.md')).text()).toContain('react-dom');
  expect(outside).toEqual([]);
});
