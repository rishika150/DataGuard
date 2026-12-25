import { expect, type Page } from '@playwright/test';

const need = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set; run the browser tests with npm run verify:stack`);
  return v;
};

export async function signIn(page: Page, role: 'ADMIN' | 'OPERATOR' | 'VIEWER') {
  await page.goto('/');
  await page.getByLabel('Email').fill(need(`SEED_${role}_EMAIL`));
  await page.getByLabel('Password').fill(need(`SEED_${role}_PASSWORD`));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
}

export async function startRun(page: Page, batch: 'demo-healthy' | 'demo-affected') {
  await page.getByRole('link', { name: 'Runs', exact: true }).click();
  await page.getByRole('combobox', { name: 'Batch' }).selectOption({ label: `${batch} (demo)` });
  await page.getByRole('button', { name: 'Start run' }).click();
  await expect(page.getByRole('heading', { name: `Run of ${batch}` })).toBeVisible();
  await expect(page.locator('.run-state')).toContainText('Completed', { timeout: 30_000 });
}

export const check = (page: Page, code: string, scope: string) => page.locator(`li[data-check="${code}"][data-scope="${scope}"]`);
export const metric = (page: Page, code: string, scope: string, name: string) => check(page, code, scope).locator(`[data-metric="${name}"]`);
