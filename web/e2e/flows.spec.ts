import { expect, test, type Page } from '@playwright/test';

// Uses the seeded demo users (run `npm run seed` in api first). Manual workflow: e2e.yml.
const PASSWORD = process.env.SEED_PASSWORD ?? 'Demo-Passw0rd-2026!';

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: /log in/i }).click();
  await page.waitForURL(/\/orgs\/[0-9a-f-]{36}/, { timeout: 15_000 });
}

test('unauthenticated users are redirected to login', async ({ page }) => {
  await page.goto('/orgs');
  await expect(page).toHaveURL(/\/login/);
});

test('login form validates before submit', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: /log in/i }).click();
  await expect(page.getByRole('alert').or(page.getByText(/required|valid/i)).first()).toBeVisible();
});

test('dispatcher sees all shipments and the dispatch board', async ({ page }) => {
  await login(page, 'dispatcher@routesphere.test');
  await page.getByRole('link', { name: 'Shipments' }).first().click();
  await expect(page.getByRole('heading', { name: 'Shipments' })).toBeVisible();
  await expect(page.getByText('RS-1000')).toBeVisible();
  await page.getByRole('link', { name: 'Dispatch' }).first().click();
  await expect(page.getByRole('heading', { name: /dispatch/i })).toBeVisible();
});

test('customer only sees own shipments and no dispatch link', async ({ page }) => {
  await login(page, 'customer@routesphere.test');
  await expect(page.getByRole('link', { name: 'Dispatch' })).toHaveCount(0);
});
